import { isRocketSilo, type BeltFormData, type ChestFormData, type DrillFormData, type InserterFormData, type MachineFormData } from '@/utils/configForm/formData';
import { effectiveInserterStackSize } from '@/utils/inserterMetadata';
import type { EnableControlOverrideConfig } from 'clock-generator/browser';
import { countsInserterHandOverride, isItemRef, sameItem, type ItemRef, type RecipeRef, type StatedOfEntity } from 'clock-generator/light';
import { contractFieldOf, type LaneField, type LaneNumber } from './belts';
import type { EditorEntity, EntityOf } from './entities';
import type { BuildFacts } from './facts';
import { isAutoEnableRule } from './overrides';

/** Whether a stated value was used, ignored as unused, waiting on an open question/conflict, or not yet read. */
export type FieldState = 'used' | 'unused' | 'waiting' | null;

/** Calculated value behind a field: `none` means no calculated value is known. */
export type ResolvedCalculated<Value> = { kind: 'calculated'; value: Value | null } | { kind: 'none' };

/** Resolved state of one field on an entity or belt lane, combining live statements with the last read. */
export interface ResolvedFieldValue<Value> {
    /** Effective value that counts: stated value when stated, else row value (chosen, held back, or whole build). For `override_stack_size`, positive stated values are capped by researched capacity and values <= 0 yield the calculated hand, while the original statement remains on `entity.stated.override_stack_size`. */
    value: Value | null;
    /** Calculated value from `read.stated` (when present in the last read) or from the row (otherwise). */
    calculated: ResolvedCalculated<Value>;
    /** Whether the open build currently states this field. */
    is_stated: boolean;
    /** State from `read.stated`; `null` when not stated or while a just-made statement awaits its read. */
    state: FieldState;
}

export interface ResolvedValueTypes {
    crafting_speed: number;
    productivity: number;
    energy_consumption_bonus: number;
    speed_bonus: number;
    enable_control: EnableControlOverrideConfig;
    override_stack_size: number;
    front_end_supply: StatedOfEntity['front_end_supply'];
    fuel: ItemRef;
    ore: ItemRef;
    recipe: RecipeRef;
    filters: readonly ItemRef[];
    contents: StatedOfEntity['contents'];
    remove_cargo: boolean;
    output_end: StatedOfEntity['output_end'];
    flow_direction: 0 | 4 | 8 | 12;
    item: ItemRef | null;
    supply_rate: number;
    lane_end: 'dead_end' | 'infinite' | 'unknown';
    sharing: 'shared' | 'per_copy';
    stack_size: number;
    secondary_setpoint: number;
}

export type ResolvedEntityField =
    | 'crafting_speed'
    | 'productivity'
    | 'energy_consumption_bonus'
    | 'speed_bonus'
    | 'enable_control'
    | 'override_stack_size'
    | 'front_end_supply'
    | 'fuel'
    | 'ore'
    | 'recipe'
    | 'filters'
    | 'contents'
    | 'remove_cargo'
    | 'output_end';

export type ResolvedBeltField = 'flow_direction';
export type ResolvedLaneField = LaneField;
export type ResolvedField = ResolvedEntityField | ResolvedBeltField | ResolvedLaneField;

type RowFacts = Pick<BuildFacts, 'whole_row_index' | 'held_back_rows'> & Partial<Pick<BuildFacts, 'held_back_belts' | 'belt_line_of' | 'read_entity_type_of' | 'inserter_hands'>>;
type ResolvedFacts = Pick<BuildFacts, 'stated_map' | 'belt_line_of' | 'whole_row_index' | 'held_back_rows' | 'beltOf'> & Partial<Pick<BuildFacts, 'held_back_belts' | 'read_entity_type_of' | 'inserter_hands'>>;

/** True when the last read had a different entity prototype at this entity number (reused highest number or type change). */
export const hasStaleReadType = (entity: EditorEntity, facts: Pick<RowFacts, 'read_entity_type_of'>): boolean => {
    const prev = facts.read_entity_type_of?.get(entity.entity_number);
    return prev !== undefined && prev !== entity.prototype;
};

/** O(1) lookup of an entity's whole-build row when a chosen section omits it from `entity.row`. */
function wholeRowOf<Entity extends EditorEntity>(entity: Entity, whole_row_index: BuildFacts['whole_row_index']): Entity['row'] {
    if (whole_row_index === null || entity.id === null) return null;
    switch (entity.kind) {
        case 'machine': return (whole_row_index.machines.get(entity.id) ?? null) as Entity['row'];
        case 'drill': return (whole_row_index.drills.get(entity.id) ?? null) as Entity['row'];
        case 'inserter': return (whole_row_index.inserters.get(entity.id) ?? null) as Entity['row'];
        case 'belt': return (whole_row_index.belts.get(entity.id) ?? null) as Entity['row'];
        case 'chest': return (whole_row_index.chests.get(entity.id) ?? null) as Entity['row'];
        default: return null;
    }
}

/** O(1) lookup of an entity's held-back row (open question / waiting drill; belts keyed by `line.first`). */
function heldBackRowOf<Entity extends EditorEntity>(entity: Entity, facts: RowFacts): Entity['row'] {
    if (entity.kind === 'belt') {
        const line = facts.belt_line_of?.get(entity.entity_number);
        if (line !== undefined && facts.held_back_belts !== undefined) {
            return (facts.held_back_belts.get(line) ?? null) as Entity['row'];
        }
        return (entity.id === null ? null : facts.held_back_rows?.belts.get(entity.id) ?? null) as Entity['row'];
    }
    if (facts.held_back_rows === null || entity.id === null) return null;
    switch (entity.kind) {
        case 'drill': return (facts.held_back_rows.drills.get(entity.id) ?? null) as Entity['row'];
        case 'inserter': return (facts.held_back_rows.inserters.get(entity.id) ?? null) as Entity['row'];
        default: return null;
    }
}

/** O(1) row lookup: chosen section row, then held-back row, then whole-build row. Returns null if the last read had a different type at this number. */
export function entityRowOf<Entity extends EditorEntity>(entity: Entity, facts: RowFacts): Entity['row'] {
    if (hasStaleReadType(entity, facts)) return null;
    if (entity.row !== null) return entity.row;
    return (heldBackRowOf(entity, facts) ?? wholeRowOf(entity, facts.whole_row_index)) as Entity['row'];
}

/** Stated-entry map key matching `buildStatedMap` in `model/facts.ts`. */
const entityStatedKey = (entity_number: number, field: string): string => `entity:${entity_number}:${field}`;
const beltStatedKey = (line: number | undefined, entity_number: number): string =>
    line !== undefined ? `belt:${line}:flow_direction` : `belt_tile:${entity_number}:flow_direction`;
const laneStatedKey = (line: number | undefined, entity_number: number, lane: LaneNumber, field: string): string =>
    line !== undefined ? `lane:${line}:${lane}:${contractFieldOf(field)}` : `lane_tile:${entity_number}:${lane}:${contractFieldOf(field)}`;

const NONE_CALCULATED: ResolvedCalculated<never> = { kind: 'none' };

type RowLookupResult<Value> = { found: false } | { found: true; value: Value | null };

function entityRowValueOf(entity: EditorEntity, facts: RowFacts, field: ResolvedEntityField): RowLookupResult<unknown> {
    if (hasStaleReadType(entity, facts)) return { found: false };
    const row = entityRowOf(entity, facts);
    if (row === null) {
        if (entity.kind === 'inserter' && field === 'override_stack_size') {
            const hand = facts.inserter_hands?.get(entity.prototype);
            return hand !== undefined ? { found: true, value: hand } : { found: false };
        }
        return { found: false };
    }
    switch (entity.kind) {
        case 'machine': {
            const machine = row as MachineFormData;
            switch (field) {
                case 'crafting_speed': return { found: true, value: machine.crafting_speed };
                case 'productivity': return { found: true, value: machine.productivity };
                case 'energy_consumption_bonus': return { found: true, value: machine.energy_consumption_bonus ?? null };
                case 'fuel': return { found: true, value: machine.fuel ?? null };
                case 'recipe': return { found: true, value: machine.recipe };
                default: return { found: false };
            }
        }
        case 'drill': {
            const drill = row as DrillFormData;
            switch (field) {
                case 'speed_bonus': return { found: true, value: drill.speed_bonus };
                case 'productivity': return { found: true, value: drill.productivity };
                case 'enable_control': return { found: true, value: drill.overrides?.enable_control ?? null };
                case 'ore': return { found: true, value: drill.mined_item_name ?? null };
                default: return { found: false };
            }
        }
        case 'inserter': {
            const inserter = row as InserterFormData;
            switch (field) {
                case 'override_stack_size':
                    return inserter.stack_size !== undefined && Number.isFinite(inserter.stack_size)
                        ? { found: true, value: inserter.stack_size }
                        : { found: false };
                case 'enable_control': return { found: true, value: inserter.overrides?.enable_control ?? null };
                case 'front_end_supply':
                    return inserter.source.type === 'belt'
                        ? { found: true, value: inserter.source.front_end_supply ?? null }
                        : { found: false };
                case 'filters': return { found: true, value: inserter.filters ?? null };
                default: return { found: false };
            }
        }
        case 'chest': {
            const chest = row as ChestFormData;
            if (!isRocketSilo(chest)) return { found: false };
            switch (field) {
                case 'crafting_speed': return { found: true, value: chest.crafting_speed ?? 1 };
                case 'productivity': return { found: true, value: chest.productivity ?? 0 };
                case 'remove_cargo': return { found: true, value: chest.remove_cargo ?? false };
                default: return { found: false };
            }
        }
        default:
            return { found: false };
    }
}

function laneRowValueOf(entity: EditorEntity, facts: ResolvedFacts, field: ResolvedLaneField, lane: LaneNumber): RowLookupResult<unknown> {
    if (entity.kind !== 'belt') return { found: false };
    const belt_row = entityRowOf(entity, facts) as BeltFormData | null;
    if (belt_row === null) return { found: false };
    const stated_belt = facts.beltOf(entity);
    const from_held_back = entity.row === null && heldBackRowOf(entity, facts) !== null;
    // Held-back belt rows always store physical lanes in [1, 2] order (`assemble-build.ts`).
    const at = stated_belt?.lanes[lane - 1].at ?? (from_held_back ? lane - 1 : null);
    if (at === null) return { found: false };
    const lane_row = belt_row.lanes[at];
    if (lane_row === undefined) return { found: false };
    switch (field) {
        case 'item': return { found: true, value: lane_row.ingredient };
        case 'stack_size': return { found: true, value: lane_row.stack_size };
        case 'supply_rate': return { found: true, value: lane_row.supply_rate ?? null };
        case 'lane_end': return { found: true, value: lane_row.lane_end?.kind ?? null };
        case 'sharing': return { found: true, value: lane_row.sharing ?? null };
        case 'secondary_setpoint': return { found: true, value: lane_row.consumption_per_second ?? null };
    }
}

function combine<Value>(
    is_stated: boolean,
    stated_value: Value | undefined,
    entry: { state: 'used' | 'unused' | 'waiting'; calculated: ResolvedCalculated<unknown> } | undefined,
    row_result: RowLookupResult<unknown>,
    cap_with_calculated = false,
): ResolvedFieldValue<Value> {
    const row_value = row_result.found ? row_result.value as Value | null : null;
    const effectiveOf = (stated: Value | undefined, calculated: ResolvedCalculated<Value>): Value | null => {
        if (stated === undefined) return null;
        if (cap_with_calculated && typeof stated === 'number') {
            if (!countsInserterHandOverride(stated)) {
                return calculated.kind === 'calculated' ? calculated.value : row_value;
            }
            if (calculated.kind === 'calculated' && typeof calculated.value === 'number') {
                return Math.min(stated, calculated.value) as Value;
            }
        }
        return stated;
    };
    if (entry !== undefined) {
        const calculated = entry.calculated as ResolvedCalculated<Value>;
        if (is_stated) {
            return { value: effectiveOf(stated_value, calculated), calculated, is_stated: true, state: entry.state };
        }
        // Cleared just now while waiting for the next read: keep the last read's calculated value so it does not flash the old override.
        const value = calculated.kind === 'calculated' ? calculated.value : row_value;
        return { value, calculated, is_stated: false, state: null };
    }
    const calculated: ResolvedCalculated<Value> = row_result.found ? { kind: 'calculated', value: row_value } : NONE_CALCULATED;
    if (is_stated) {
        // Stated just now while waiting for the next read: the last read's row is its calculated value.
        return { value: effectiveOf(stated_value, calculated), calculated, is_stated: true, state: null };
    }
    return { value: row_value, calculated, is_stated: false, state: null };
}

function statedEntityValueOf(entity: EditorEntity, field: ResolvedEntityField): unknown {
    const raw = (entity.stated as Partial<Record<string, unknown>>)[field];
    if (field === 'enable_control' && raw !== undefined && isAutoEnableRule(raw)) {
        return undefined;
    }
    return raw;
}

/**
 * Single model function returning the effective value, calculated value, stated flag, and read state
 * for any entity field, belt `flow_direction`, or belt lane field.
 */
export function resolvedFieldOf<Field extends ResolvedEntityField | ResolvedBeltField>(
    entity: EditorEntity,
    facts: ResolvedFacts,
    field: Field,
): ResolvedFieldValue<ResolvedValueTypes[Field]>;
export function resolvedFieldOf<Field extends ResolvedLaneField>(
    entity: EditorEntity,
    facts: ResolvedFacts,
    field: Field,
    lane: LaneNumber,
): ResolvedFieldValue<ResolvedValueTypes[Field]>;
export function resolvedFieldOf(
    entity: EditorEntity,
    facts: ResolvedFacts,
    field: ResolvedField,
    lane?: LaneNumber,
): ResolvedFieldValue<unknown> {
    if (field === 'flow_direction') {
        const belt = entity.kind === 'belt' ? facts.beltOf(entity) : null;
        const values = belt?.flow_direction ?? [];
        const stale_type = hasStaleReadType(entity, facts);
        const line = facts.belt_line_of.get(entity.entity_number);
        const entry = stale_type ? undefined : facts.stated_map.get(beltStatedKey(line, entity.entity_number));
        const belt_row = !stale_type && entity.kind === 'belt' ? entityRowOf(entity, facts) as BeltFormData | null : null;
        const row_result: RowLookupResult<unknown> = belt_row === null ? { found: false } : { found: true, value: belt_row.flow_direction ?? null };
        if (values.length > 1) {
            return { value: null, calculated: NONE_CALCULATED, is_stated: true, state: 'waiting' };
        }
        return combine(values.length === 1, values[0]?.value, entry, row_result);
    }
    if (lane !== undefined) {
        const lane_field = field as ResolvedLaneField;
        const belt = entity.kind === 'belt' ? facts.beltOf(entity) : null;
        const values = belt?.lanes[lane - 1].stated[lane_field] ?? [];
        const stale_type = hasStaleReadType(entity, facts);
        const line = facts.belt_line_of.get(entity.entity_number);
        const entry = stale_type ? undefined : facts.stated_map.get(laneStatedKey(line, entity.entity_number, lane, lane_field));
        const row_result = stale_type ? { found: false as const } : laneRowValueOf(entity, facts, lane_field, lane);
        if (values.length > 1) {
            return { value: null, calculated: NONE_CALCULATED, is_stated: true, state: 'waiting' };
        }
        return combine(values.length === 1, values[0]?.value, entry, row_result);
    }
    const entity_field = field as ResolvedEntityField;
    const stated_value = statedEntityValueOf(entity, entity_field);
    const is_stated = stated_value !== undefined;
    const stale_type = hasStaleReadType(entity, facts);
    const entry = stale_type ? undefined : facts.stated_map.get(entityStatedKey(entity.entity_number, entity_field));
    const row_result = stale_type ? { found: false as const } : entityRowValueOf(entity, facts, entity_field);
    // Ground inserters have `calculated: none` in `read.stated` while `read.inserter_hands` still knows their researched hand by type.
    const effective_entry = entity_field === 'override_stack_size' && entry !== undefined && entry.calculated.kind === 'none' && row_result.found
        ? { ...entry, calculated: { kind: 'calculated' as const, value: row_result.value } }
        : entry;
    return combine(is_stated, stated_value, effective_entry, row_result, entity_field === 'override_stack_size');
}

/**
 * The hand size that counts by the last read, for List and picture: of the inserter's row, also held back or outside the
 * chosen section, else what that read had stated for it, never above the capacity of its type. Null where that read says
 * nothing of it.
 */
export function readHandOf(entity: EditorEntity, facts: RowFacts & Pick<BuildFacts, 'stated_map' | 'inserter_hands'>): number | null {
    if (entity.kind !== 'inserter' || hasStaleReadType(entity, facts)) return null;
    const row = entityRowOf(entity, facts);
    if (row !== null) {
        const hand = effectiveInserterStackSize(row);
        return Number.isFinite(hand) ? hand : null;
    }
    const capacity = facts.inserter_hands.get(entity.prototype) ?? null;
    const stated = facts.stated_map.get(entityStatedKey(entity.entity_number, 'override_stack_size'));
    if (stated?.field !== 'override_stack_size' || !countsInserterHandOverride(stated.value)) return capacity;
    return capacity === null ? stated.value : Math.min(stated.value, capacity);
}

/** Convenience helper extracting a nullable calculated value (returning `null` for `kind: 'none'`). */
export const calculatedValueOf = <Value>(resolved: ResolvedFieldValue<Value>): Value | null =>
    resolved.calculated.kind === 'calculated' ? resolved.calculated.value : null;

/** Convenience helper extracting a calculated value with a field-specific fallback when `calculated` is `{ kind: 'calculated', value: null }`. */
export const calculatedValueOr = <Value>(resolved: ResolvedFieldValue<Value>, when_null: Value): Value | null =>
    resolved.calculated.kind === 'calculated' ? (resolved.calculated.value ?? when_null) : null;

/**
 * Shown value of a resolved field: stated value, else calculated value (including a calculated `null`), else `fallback`
 * from the last read's row only when no calculated value is known. When settled with `null`, returns `when_null`.
 */
export const settledValueOf = <Value>(
    field: ResolvedFieldValue<Value>,
    fallback: Value | null | undefined,
    when_null: Value | null = null,
): Value | null =>
    field.is_stated || field.calculated.kind === 'calculated'
        ? (field.value ?? when_null)
        : (field.value ?? fallback ?? null);

/** True when the last read carried a statement for this belt lane field that the open build no longer states. */
export function isClearedLaneField(
    entity: EditorEntity,
    facts: Pick<BuildFacts, 'stated_map' | 'belt_line_of' | 'beltOf'> & Partial<Pick<BuildFacts, 'read_entity_type_of'>>,
    field: ResolvedLaneField,
    lane: LaneNumber,
): boolean {
    if (entity.kind !== 'belt' || hasStaleReadType(entity, facts)) return false;
    const values = facts.beltOf(entity)?.lanes[lane - 1].stated[field] ?? [];
    if (values.length > 0) return false;
    const line = facts.belt_line_of.get(entity.entity_number);
    return facts.stated_map.has(laneStatedKey(line, entity.entity_number, lane, field));
}

export type InserterFilterOrigin = 'automatic' | 'set' | 'blacklist' | 'set-empty';

export interface InserterFiltersOrigin {
    /** Effective items this inserter moves */
    items: ItemRef[];
    /** Whether the filter was set by the user or worked out automatically */
    origin: InserterFilterOrigin;
    /** Consistent short origin label shared across General, Connections, and List */
    label: 'Automatic' | 'Set' | 'Block list' | 'No filter (set by hand)';
    /** Shown when `items` is empty so the origin stays visible whether automatic, blocked, or cleared */
    empty_label: 'Automatic · No items inferred' | 'None (Block list)' | 'No filter (set by hand)' | 'Set';
}

/**
 * Single source of truth for whether an inserter's filters are user-set or worked out by the page,
 * and which items it moves. Reads `entity.stated` (never `row.filters` for origin).
 */
export function inserterFiltersOriginOf(
    entity: EntityOf<'inserter'>,
    row: InserterFormData | null,
    inferred: readonly ItemRef[],
): InserterFiltersOrigin {
    const stated = entity.stated.filters;
    const mode = entity.stated.filter_mode;
    if (mode === 'blacklist' && stated !== undefined && stated.length > 0) {
        const items = inferred.filter(item => !stated.some(blocked => sameItem(blocked, item)));
        return { items, origin: 'blacklist', label: 'Block list', empty_label: 'None (Block list)' };
    }
    if (stated !== undefined) {
        if (stated.length === 0) return { items: [], origin: 'set-empty', label: 'No filter (set by hand)', empty_label: 'No filter (set by hand)' };
        return { items: [...stated], origin: 'set', label: 'Set', empty_label: 'Set' };
    }
    const items = inferred.length > 0 ? [...inferred] : (row?.filters?.filter(isItemRef) ?? []);
    return { items, origin: 'automatic', label: 'Automatic', empty_label: 'Automatic · No items inferred' };
}
