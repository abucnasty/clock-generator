import { isRocketSilo, type BeltFormData, type ChestFormData, type DrillFormData, type EnableControlOverride, type InserterFormData, type MachineFormData } from '@/utils/configForm/formData';
import type { EnableControlOverrideConfig } from 'clock-generator/browser';
import { countsInserterHandOverride, sameItem, sameRecipe, type ItemRef, type RecipeRef, type StatedOfEntity } from 'clock-generator/light';
import { contractFieldOf, type LaneField, type LaneNumber } from './belts';
import type { EditorEntity } from './entities';
import type { BuildFacts } from './facts';
import { isAutoEnableRule } from './overrides';
import { sortedJson } from '@/utils/sortedJson';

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

/** O(1) row lookup: chosen section row, then held-back row, then whole-build row, with open edits applied once. Returns null if the last read had a different type at this number. */
export function entityRowOf<Entity extends EditorEntity>(entity: Entity, facts: RowFacts & Partial<Pick<ResolvedFacts, 'stated_map' | 'beltOf'>>): Entity['row'] {
    if (hasStaleReadType(entity, facts)) return null;
    const raw = entity.row !== null ? rawOf(entity.row) : (heldBackRowOf(entity, facts) ?? wholeRowOf(entity, facts.whole_row_index));
    if (raw === null) return null;
    if (facts.stated_map !== undefined && facts.belt_line_of !== undefined && facts.beltOf !== undefined) {
        return applyOpenEditsToRow(entity, raw, facts as ResolvedFacts) as Entity['row'];
    }
    return raw as Entity['row'];
}

/** Stated-entry map key matching `buildStatedMap` in `model/facts.ts`. */
const entityStatedKey = (entity_number: number, field: string): string => `entity:${entity_number}:${field}`;
const beltStatedKey = (line: number | undefined, entity_number: number): string =>
    line !== undefined ? `belt:${line}:flow_direction` : `belt_tile:${entity_number}:flow_direction`;
const laneStatedKey = (line: number | undefined, entity_number: number, lane: LaneNumber, field: string): string =>
    line !== undefined ? `lane:${line}:${lane}:${contractFieldOf(field)}` : `lane_tile:${entity_number}:${lane}:${contractFieldOf(field)}`;

const NONE_CALCULATED: ResolvedCalculated<never> = { kind: 'none' };

type RowLookupResult<Value> = { found: false } | { found: true; value: Value | null };

/** Maps any edited row created by `withOpenEdits` back to its underlying raw read row (kept private to `model/`). */
const raw_row_of = new WeakMap<object, object>();

const rawOf = <Row>(row: Row): Row =>
    row !== null && typeof row === 'object' ? ((raw_row_of.get(row) as Row | undefined) ?? row) : row;

function rawEntityRowOf<Entity extends EditorEntity>(entity: Entity, facts: RowFacts): Entity['row'] {
    if (hasStaleReadType(entity, facts)) return null;
    if (entity.row !== null) return rawOf(entity.row);
    return (heldBackRowOf(entity, facts) ?? wholeRowOf(entity, facts.whole_row_index)) as Entity['row'];
}

function entityRowValueOf(entity: EditorEntity, facts: RowFacts, field: ResolvedEntityField): RowLookupResult<unknown> {
    if (hasStaleReadType(entity, facts)) return { found: false };
    const row = rawEntityRowOf(entity, facts);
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
    const belt_row = rawEntityRowOf(entity, facts) as BeltFormData | null;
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
        const belt_row = !stale_type && entity.kind === 'belt' ? rawEntityRowOf(entity, facts) as BeltFormData | null : null;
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

/** Convenience helper extracting a nullable calculated value (returning `null` for `kind: 'none'`). */
export const calculatedValueOf = <Value>(resolved: ResolvedFieldValue<Value>): Value | null =>
    resolved.calculated.kind === 'calculated' ? resolved.calculated.value : null;

/** Convenience helper extracting a calculated value with a field-specific fallback when `calculated` is `{ kind: 'calculated', value: null }`. */
export const calculatedValueOr = <Value>(resolved: ResolvedFieldValue<Value>, when_null: Value): Value | null =>
    resolved.calculated.kind === 'calculated' ? (resolved.calculated.value ?? when_null) : null;

const sameOptionalItem = (a: ItemRef | null | undefined, b: ItemRef | null | undefined): boolean =>
    (a == null && b == null) || (a != null && b != null && sameItem(a, b));

const sameOptionalRecipe = (a: RecipeRef | null | undefined, b: RecipeRef | null | undefined): boolean =>
    (a == null && b == null) || (a != null && b != null && sameRecipe(a, b));

const sameJson = (a: unknown, b: unknown): boolean => a === b || sortedJson(a) === sortedJson(b);

function optionalOf<Value>(resolved: ResolvedFieldValue<Value>): Value | undefined {
    if (resolved.is_stated) return resolved.value ?? undefined;
    if (resolved.calculated.kind === 'calculated') return resolved.calculated.value ?? undefined;
    return undefined;
}

function withEnableOverride<Row extends { overrides?: { enable_control?: EnableControlOverride } }>(
    row: Row,
    resolved: ResolvedFieldValue<EnableControlOverrideConfig>,
): Row {
    const next_rule = optionalOf(resolved) as EnableControlOverride | undefined;
    const prev_rule = row.overrides?.enable_control;
    if (sameJson(next_rule, prev_rule)) return row;
    if (next_rule !== undefined) {
        return { ...row, overrides: { ...row.overrides, enable_control: next_rule } };
    }
    if (row.overrides === undefined) return row;
    const { enable_control: _removed, ...rest } = row.overrides;
    void _removed;
    return { ...row, overrides: Object.keys(rest).length === 0 ? undefined : rest };
}

/**
 * Returns `row` unchanged (same object reference) when every editable field already matches the live open build
 * against the last read. Otherwise returns a shallow clone with the open edits applied.
 */
function applyOpenEditsToRow<Entity extends EditorEntity>(entity: Entity, row: NonNullable<Entity['row']>, facts: ResolvedFacts): NonNullable<Entity['row']> {
    switch (entity.kind) {
        case 'machine': {
            const m = row as MachineFormData;
            const speed = resolvedFieldOf(entity, facts, 'crafting_speed').value ?? m.crafting_speed;
            const prod = resolvedFieldOf(entity, facts, 'productivity').value ?? m.productivity;
            const energy = optionalOf(resolvedFieldOf(entity, facts, 'energy_consumption_bonus'));
            const fuel = optionalOf(resolvedFieldOf(entity, facts, 'fuel'));
            const r_recipe = resolvedFieldOf(entity, facts, 'recipe');
            const recipe = r_recipe.is_stated ? (r_recipe.value ?? null) : (r_recipe.calculated.kind === 'calculated' ? (r_recipe.calculated.value ?? null) : m.recipe);
            if (Object.is(speed, m.crafting_speed) && Object.is(prod, m.productivity) && Object.is(energy, m.energy_consumption_bonus)
                && sameOptionalItem(fuel, m.fuel) && sameOptionalRecipe(recipe, m.recipe)) {
                return row;
            }
            return { ...m, crafting_speed: speed, productivity: prod, energy_consumption_bonus: energy, fuel, recipe } as NonNullable<Entity['row']>;
        }
        case 'drill': {
            const d = row as DrillFormData;
            const speed_bonus = resolvedFieldOf(entity, facts, 'speed_bonus').value ?? d.speed_bonus;
            const prod = resolvedFieldOf(entity, facts, 'productivity').value ?? d.productivity;
            const r_ore = resolvedFieldOf(entity, facts, 'ore');
            const mined = r_ore.is_stated ? r_ore.value : (r_ore.calculated.kind === 'calculated' ? r_ore.calculated.value : d.mined_item_name);
            const next_with_enable = withEnableOverride(d, resolvedFieldOf(entity, facts, 'enable_control'));
            if (next_with_enable === d && Object.is(speed_bonus, d.speed_bonus) && Object.is(prod, d.productivity) && sameOptionalItem(mined, d.mined_item_name)) {
                return row;
            }
            return { ...next_with_enable, speed_bonus, productivity: prod, mined_item_name: mined } as unknown as NonNullable<Entity['row']>;
        }
        case 'inserter': {
            const ins = row as InserterFormData;
            const r_hand = resolvedFieldOf(entity, facts, 'override_stack_size');
            const stack_size = r_hand.value ?? ins.stack_size;
            const r_filters = resolvedFieldOf(entity, facts, 'filters');
            const filters = r_filters.is_stated ? (r_filters.value ? [...r_filters.value] : undefined) : ins.filters;
            const r_front = resolvedFieldOf(entity, facts, 'front_end_supply');
            const next_front = optionalOf(r_front);
            const source_changed = ins.source.type === 'belt' && !Object.is(next_front, ins.source.front_end_supply);
            const next_with_enable = withEnableOverride(ins, resolvedFieldOf(entity, facts, 'enable_control'));
            if (next_with_enable === ins && Object.is(stack_size, ins.stack_size) && !source_changed && sameJson(filters, ins.filters)) {
                return row;
            }
            return {
                ...next_with_enable,
                stack_size,
                filters,
                ...(source_changed && ins.source.type === 'belt' && { source: { ...ins.source, front_end_supply: next_front } }),
            } as unknown as NonNullable<Entity['row']>;
        }
        case 'chest': {
            const c = row as ChestFormData;
            if (!isRocketSilo(c)) return row;
            const r_speed = resolvedFieldOf(entity, facts, 'crafting_speed');
            const speed = r_speed.is_stated ? (r_speed.value ?? c.crafting_speed) : (r_speed.calculated.kind === 'calculated' ? (r_speed.calculated.value ?? c.crafting_speed) : c.crafting_speed);
            const r_prod = resolvedFieldOf(entity, facts, 'productivity');
            const prod = r_prod.is_stated ? (r_prod.value ?? c.productivity) : (r_prod.calculated.kind === 'calculated' ? (r_prod.calculated.value ?? c.productivity) : c.productivity);
            const r_cargo = resolvedFieldOf(entity, facts, 'remove_cargo');
            const raw_cargo = optionalOf(r_cargo);
            const speed_same = Object.is(speed, c.crafting_speed) || (!r_speed.is_stated && c.crafting_speed === undefined && speed === 1);
            const prod_same = Object.is(prod, c.productivity) || (!r_prod.is_stated && c.productivity === undefined && prod === 0);
            const cargo_same = Object.is(raw_cargo, c.remove_cargo) || (!r_cargo.is_stated && c.remove_cargo === undefined && raw_cargo === false);
            if (speed_same && prod_same && cargo_same) return row;
            return {
                ...c,
                crafting_speed: speed_same ? c.crafting_speed : speed,
                productivity: prod_same ? c.productivity : prod,
                remove_cargo: cargo_same ? c.remove_cargo : raw_cargo,
            } as NonNullable<Entity['row']>;
        }
        case 'belt': {
            const b = row as BeltFormData;
            const flow_direction = optionalOf(resolvedFieldOf(entity, facts, 'flow_direction'));
            const stated_belt = facts.beltOf(entity);
            let lanes_changed = false;
            const next_lanes = b.lanes.map((lane_row, at) => {
                const physical = stated_belt?.lanes.find(l => l.at === at)?.lane ?? ((at + 1) as LaneNumber);
                const r_item = resolvedFieldOf(entity, facts, 'item', physical);
                const ingredient = r_item.is_stated ? r_item.value : (r_item.calculated.kind === 'calculated' ? r_item.calculated.value : lane_row.ingredient);
                const stack_size = resolvedFieldOf(entity, facts, 'stack_size', physical).value ?? lane_row.stack_size;
                const supply_rate = optionalOf(resolvedFieldOf(entity, facts, 'supply_rate', physical));
                const end_kind = optionalOf(resolvedFieldOf(entity, facts, 'lane_end', physical));
                const lane_end = end_kind !== undefined ? { kind: end_kind } : undefined;
                const sharing = optionalOf(resolvedFieldOf(entity, facts, 'sharing', physical));
                const consumption_per_second = optionalOf(resolvedFieldOf(entity, facts, 'secondary_setpoint', physical));
                if (sameOptionalItem(ingredient, lane_row.ingredient)
                    && Object.is(stack_size, lane_row.stack_size)
                    && Object.is(supply_rate, lane_row.supply_rate)
                    && lane_end?.kind === lane_row.lane_end?.kind
                    && Object.is(sharing, lane_row.sharing)
                    && Object.is(consumption_per_second, lane_row.consumption_per_second)) {
                    return lane_row;
                }
                lanes_changed = true;
                return { ...lane_row, ingredient, stack_size, supply_rate, lane_end, sharing, consumption_per_second };
            });
            if (!lanes_changed && Object.is(flow_direction, b.flow_direction)) return row;
            return { ...b, flow_direction, ...(lanes_changed ? { lanes: next_lanes } : {}) } as unknown as NonNullable<Entity['row']>;
        }
        default:
            return row;
    }
}

function withRow(entity: EditorEntity, row: EditorEntity['row']): EditorEntity {
    switch (entity.kind) {
        case 'machine': return { ...entity, row: row as MachineFormData | null };
        case 'drill': return { ...entity, row: row as DrillFormData | null };
        case 'inserter': return { ...entity, row: row as InserterFormData | null };
        case 'belt': return { ...entity, row: row as BeltFormData | null };
        case 'chest': return { ...entity, row: row as ChestFormData | null };
        default: return entity;
    }
}

/**
 * Gives every entity a single `row` that already includes open edits relative to the last read.
 * Entities whose statements match the last read keep the exact same object and row reference.
 */
export function withOpenEdits(entities: readonly EditorEntity[], facts: ResolvedFacts): readonly EditorEntity[] {
    let changed = false;
    const next = entities.map(entity => {
        if (hasStaleReadType(entity, facts)) {
            if (entity.row === null) return entity;
            changed = true;
            return withRow(entity, null);
        }
        if (entity.row === null) return entity;
        const raw_row = rawOf(entity.row);
        const next_row = applyOpenEditsToRow(entity, raw_row, facts);
        if (next_row === raw_row) return entity;
        raw_row_of.set(next_row, raw_row);
        changed = true;
        return withRow(entity, next_row);
    });
    return changed ? next : entities;
}
