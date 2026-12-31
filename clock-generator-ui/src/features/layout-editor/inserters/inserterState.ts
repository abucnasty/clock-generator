import { editInOneStep, EnableControlMode, sameItem, type ItemRef, type LayoutEdit } from 'clock-generator/light';
import type { ResearchBonuses } from 'clock-generator/browser';
import type { CopyFromOption } from '@/components/fields/EnableControlModal';
import type { EnableControlOverride, InserterFormData, MachineFormData } from '@/utils/configForm/formData';
import { editableRule } from '@/utils/enableControlDraft';
import { effectiveInserterStackSize } from '@/utils/inserterMetadata';
import { decimalInputToken } from '@/utils/numberText';
import { isFrontPickup } from '@/utils/pickupGeometry';
import { sortedJson } from '@/utils/sortedJson';
import { firstOfEach, type EditorEntity, type EntityOf } from '../model/entities';
import type { BuildFacts } from '../model/facts';
import { stateEdit } from '../model/statements';

export type InserterEntity = EntityOf<'inserter'>;
export type Quality = MachineFormData['quality'];
export type FrontEndSupply = NonNullable<InserterEntity['stated']['front_end_supply']>;

/** All supported inserter prototypes have 5 filter slots. */
export const MAX_INSERTER_FILTERS = 5;

/** The active enable rule override on an inserter; `undefined` when unset or stored as `AUTO`. */
export function effectiveRuleOf(entity: InserterEntity): EnableControlOverride | undefined {
    const rule = entity.stated.enable_control;
    return rule === undefined || rule.mode === EnableControlMode.AUTO ? undefined : rule;
}

/** True when the inserter has a non-Auto enable rule override. */
export const hasRuleOverride = (entity: InserterEntity): boolean => effectiveRuleOf(entity) !== undefined;

/** True when the inserter has an explicit hand-size override. */
export const hasHandOverride = (entity: InserterEntity): boolean => entity.stated.override_stack_size !== undefined;

/** Equal vs differing value across a non-empty list of inserters, keeping `undefined` distinct from mixed. */
export function sharedValue<Value>(entities: readonly InserterEntity[], pick: (entity: InserterEntity, index: number) => Value): { kind: 'same'; value: Value } | { kind: 'mixed' } {
    const first = pick(entities[0], 0);
    const key = sortedJson(first);
    for (let index = 1; index < entities.length; index++) {
        if (sortedJson(pick(entities[index], index)) !== key) return { kind: 'mixed' };
    }
    return { kind: 'same', value: first };
}

/** Researched hand capacity of a prototype without an override, matching `researchedHand` when the row is unavailable. */
function researchedCapacityOf(prototype: string, bonuses: ResearchBonuses | null): number | null {
    if (bonuses === null) return null;
    if (prototype === 'stack-inserter') return 1 + 4 + bonuses.bulk_inserter_capacity_bonus;
    if (prototype === 'bulk-inserter') return 1 + bonuses.bulk_inserter_capacity_bonus;
    if (prototype === 'inserter' || prototype === 'fast-inserter' || prototype === 'long-handed-inserter') return 1 + bonuses.inserter_stack_size_bonus;
    return null;
}

/** The calculated hand size of an inserter (what Reset returns to), or null when unknown. */
export function calculatedHandSizeOf(entity: InserterEntity, calculated_row: InserterFormData | null, bonuses: ResearchBonuses | null): number | null {
    const researched = researchedCapacityOf(entity.prototype, bonuses);
    if (researched !== null) return researched;
    if (calculated_row !== null) {
        const size = effectiveInserterStackSize(calculated_row);
        if (Number.isFinite(size)) return size;
    }
    if (entity.row !== null && entity.stated.override_stack_size === undefined && entity.row.prototype === entity.prototype) {
        const size = effectiveInserterStackSize(entity.row);
        if (Number.isFinite(size)) return size;
    }
    return null;
}

/** Parses hand-size input text; only whole positive integers commit to the build. */
export function parseHandSizeText(text: string): { kind: 'empty' } | { kind: 'valid'; value: number } | { kind: 'invalid'; message: string } {
    const trimmed = text.trim();
    if (trimmed === '') return { kind: 'empty' };
    const token = decimalInputToken(trimmed);
    const value = Number(token);
    if (/^\d+$/.test(token) && Number.isSafeInteger(value) && value >= 1) return { kind: 'valid', value };
    return { kind: 'invalid', message: 'Enter a whole number of 1 or more.' };
}

/** The inserter's read row in the active section, falling back to the whole-build read when excluded by a chosen section. */
export function inserterRowOf(entity: InserterEntity, facts: Pick<BuildFacts, 'whole_rows'>): InserterFormData | null {
    if (entity.row !== null) return entity.row;
    if (entity.id === null || facts.whole_rows === null) return null;
    return facts.whole_rows.inserters.find(row => row.id === entity.id) ?? null;
}

/** Inserters in `entities` whose current or whole-build read has a front-straight-end belt pickup. */
export const frontPickupEntitiesOf = (entities: readonly InserterEntity[], facts: Pick<BuildFacts, 'whole_rows'>): InserterEntity[] =>
    entities.filter(entity => {
        const row = inserterRowOf(entity, facts);
        return row !== null && isFrontPickup(row.source);
    });

/** Whether a stated field on an inserter currently has no effect and should be shown as unused with Remove. */
export function unusedInserterFieldsOf(entity: InserterEntity, facts: BuildFacts): { front_end_supply: boolean; filter_mode: boolean; enable_control: boolean } {
    const flagged = new Set(facts.unused.filter(entry => entry.entity_number === entity.entity_number).map(entry => entry.field));
    const current = facts.read_state === 'current';
    const row = inserterRowOf(entity, facts);
    const front_active = row !== null && isFrontPickup(row.source);
    const has_filters = (entity.stated.filters?.length ?? 0) > 0;
    return {
        front_end_supply: entity.stated.front_end_supply !== undefined && (flagged.has('front_end_supply') || (current && !front_active)),
        filter_mode: entity.stated.filter_mode !== undefined && !has_filters,
        enable_control: hasRuleOverride(entity) && flagged.has('enable_control'),
    };
}

/** Copy-from choices for the enable rule dialog, read from live `entities` so recent edits are immediately copyable. */
export function ruleCopySourcesOf(all_entities: readonly EditorEntity[], exclude_numbers: ReadonlySet<number>, labelOf: (entity: EditorEntity) => string): CopyFromOption[] {
    const sources: CopyFromOption[] = [];
    for (const entity of all_entities) {
        if (entity.kind !== 'inserter' || exclude_numbers.has(entity.entity_number)) continue;
        const override = effectiveRuleOf(entity);
        if (override !== undefined) sources.push({ label: labelOf(entity), override });
    }
    return sources;
}

/** Stated filter list for comparison across inserters, keeping `undefined` (unset) distinct from `[]` (no filter). */
export const statedFiltersOf = (entity: InserterEntity): readonly ItemRef[] | undefined => entity.stated.filters;

/** True when an inserter explicitly states no filters (`[]`), distinct from unset (`undefined`). */
export const isStatedNoFilters = (entity: InserterEntity): boolean =>
    entity.stated.filters !== undefined && entity.stated.filters.length === 0;

/** Normalized filter mode for comparison across inserters (only meaningful when explicit filter items exist). */
export const activeFilterModeOf = (entity: InserterEntity): 'whitelist' | 'blacklist' | null =>
    (entity.stated.filters?.length ?? 0) === 0 ? null : entity.stated.filter_mode === 'blacklist' ? 'blacklist' : 'whitelist';

/** Editable rule comparison key across inserters (`undefined` for Auto). */
export const comparableRuleOf = (entity: InserterEntity): EnableControlOverride | undefined => editableRule(effectiveRuleOf(entity));

/** Summarizes a multi-entity selection so mixed selections can offer keeping only the inserters. */
export function selectionInserterSummary(entities: readonly EditorEntity[], selection: ReadonlySet<number>): {
    total_selected: number;
    inserters: InserterEntity[];
    is_mixed: boolean;
} {
    const chosen = firstOfEach(entities.filter(({ entity_number }) => selection.has(entity_number)));
    const inserters = chosen.filter((entity): entity is InserterEntity => entity.kind === 'inserter');
    return {
        total_selected: chosen.length,
        inserters,
        is_mixed: chosen.length > 1 && inserters.length > 0 && inserters.length < chosen.length,
    };
}

/** Items the inserter moves from filters or inferred items, deduplicated. */
export function effectiveMovedItemsOf(filters: readonly ItemRef[] | undefined, filter_mode: 'whitelist' | 'blacklist' | undefined, inferred: readonly ItemRef[]): ItemRef[] {
    const explicit = filters?.filter(Boolean) ?? [];
    if (explicit.length > 0 && filter_mode !== 'blacklist') return [...explicit];
    return inferred.filter(item => !explicit.some(entry => sameItem(entry, item)));
}

/**
 * Single-step edit for setting or clearing inserter filter items.
 * Non-empty item edits never write `filter_mode` (single or bulk, ordinary or circuit-controlled).
 * Clearing all items clears `filter_mode` only on ordinary inserters (returning to Automatic) while
 * leaving each circuit-controlled inserter's independent blueprint `filter_mode` intact.
 */
export function editInserterFilters(
    entities: readonly InserterEntity[],
    facts: Pick<BuildFacts, 'circuit_filters'>,
    next: readonly ItemRef[] | undefined,
): LayoutEdit {
    const cleaned = next?.filter(Boolean);
    if (cleaned && cleaned.length > 0) {
        return stateEdit(entities.map(entity => entity.entity_number), { filters: cleaned });
    }
    const ordinary_numbers: number[] = [];
    const circuit_numbers: number[] = [];
    for (const entity of entities) {
        if (facts.circuit_filters.has(entity.entity_number)) circuit_numbers.push(entity.entity_number);
        else ordinary_numbers.push(entity.entity_number);
    }
    const edits = [
        ...(ordinary_numbers.length > 0 ? [stateEdit(ordinary_numbers, { filters: [], filter_mode: undefined })] : []),
        ...(circuit_numbers.length > 0 ? [stateEdit(circuit_numbers, { filters: [] })] : []),
    ];
    return edits.length === 1 ? edits[0] : editInOneStep(edits);
}
