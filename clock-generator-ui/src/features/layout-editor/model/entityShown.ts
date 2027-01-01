import type { ItemRef, RecipeRef } from 'clock-generator/light';
import type { LayoutBuild } from 'clock-generator/browser';
import type {
    BeltFormData,
    ChestFormData,
    DrillFormData,
    InserterFormData,
    MachineFormData,
} from '@/utils/configForm/formData';
import { isBufferChest, isContainerChest, isInfinityChest, isRocketSilo } from '@/utils/configForm/formData';
import { describeEnableRule } from '@/utils/enableRuleLabel';
import { inferInserterItems } from '@/utils/inferInserterItems';
import { burnsFuel, craftingMachineOf } from '@/utils/machinePrototype';
import { nearLaneItems } from '@/utils/nearLane';
import type { CraftingMachineData, RecipeLookup } from '@/worker/types';
import {
    chestInfinityRowsOf,
    chestRequestRowsOf,
    chestSlotFilterRowsOf,
    type ChestInfinityRows,
    type ChestRequestRows,
    type ChestSlotFilterRows,
} from './chestFilters';
import { rowsOf, type EditorEntity, type EntityOf } from './entities';
import type { BuildFacts } from './facts';
import {
    entityRowOf,
    hasStaleReadType,
    inserterFiltersOriginOf,
    readHandOf,
    resolvedFieldOf,
    type InserterFiltersOrigin,
    type ResolvedFieldValue,
    type ResolvedValueTypes,
} from './resolved';

type RowFacts = Pick<BuildFacts, 'stated_map' | 'belt_line_of' | 'whole_row_index' | 'whole_rows' | 'held_back_rows' | 'held_back_belts' | 'beltOf' | 'read_entity_type_of' | 'inserter_hands' | 'read_state'>;

export interface ShownChestList {
    name: string;
    lines: readonly { item: ItemRef | null; text: string }[];
}

export interface ShownChest {
    row: ChestFormData | null;
    in_clock: boolean;
    outside_section: boolean;
    stale_type: boolean;
    is_infinity: boolean;
    is_rocket_silo: boolean;
    chest_type: ChestFormData['type'] | null;
    buffer_storage_size: number | null;
    buffer_item_filter: ItemRef | null;
    infinity: ChestInfinityRows;
    requests: ChestRequestRows;
    slot_filters: ChestSlotFilterRows;
    requested_items: readonly ItemRef[];
    named_items: readonly ItemRef[];
    crafting_speed: ResolvedFieldValue<ResolvedValueTypes['crafting_speed']>;
    productivity: ResolvedFieldValue<ResolvedValueTypes['productivity']>;
    speed_value: number | null;
    productivity_value: number | null;
    details_lists: readonly ShownChestList[];
}

function rowNamedItems(row: ChestFormData): ItemRef[] {
    const items = isBufferChest(row) ? [row.item_filter]
        : isInfinityChest(row) ? row.item_filter.map(({ item_name }) => item_name)
            : [...isRocketSilo(row) ? [] : (row.slot_filters ?? []).map(filter => 'item' in filter ? filter.item : null), ...(row.contents ?? []).map(({ item }) => item)];
    return items.filter((item): item is ItemRef => item !== null && item !== undefined);
}

/** Single view of a chest shared by General and List: combines `entityRowOf` with live chest filters and stated fields. */
export function shownChestOf(
    entity: EntityOf<'chest'>,
    build: LayoutBuild,
    facts: RowFacts,
    known_items?: ReadonlySet<string>,
): ShownChest {
    const row = entityRowOf(entity, facts);
    const in_clock = entity.row !== null;
    const outside_section = !in_clock && row !== null;
    const stale_type = hasStaleReadType(entity, facts);
    const infinity = chestInfinityRowsOf(build, entity.entity_number);
    const requests = chestRequestRowsOf(build, entity.entity_number, known_items);
    const slot_filters = chestSlotFilterRowsOf(build, entity.entity_number);
    const contents_field = resolvedFieldOf(entity, facts, 'contents');
    const crafting_speed = resolvedFieldOf(entity, facts, 'crafting_speed');
    const productivity = resolvedFieldOf(entity, facts, 'productivity');

    const is_infinity = entity.prototype === 'infinity-chest' || (row !== null && isInfinityChest(row));
    const is_rocket_silo = entity.prototype === 'rocket-silo' || (row !== null && isRocketSilo(row));

    const requested_items: readonly ItemRef[] = stale_type
        ? []
        : requests.counted.length > 0
            ? requests.counted.map(({ item }) => item)
            : (entity.stated.requests ?? []);

    const named_items: readonly ItemRef[] = stale_type
        ? []
        : is_infinity
            ? infinity.rows.map(({ item }) => item)
            : row !== null
                ? (slot_filters.counted.length > 0 || contents_field.is_stated
                    ? [
                        ...slot_filters.counted.map(({ item }) => item),
                        ...(contents_field.is_stated ? (contents_field.value ?? []).map(({ item }) => item) : (isContainerChest(row) ? (row.contents ?? []).map(({ item }) => item) : [])),
                    ].filter((item): item is ItemRef => item !== null)
                    : rowNamedItems(row))
                : [
                    ...slot_filters.counted.map(({ item }) => item),
                    ...(contents_field.value ?? []).map(({ item }) => item),
                ].filter((item): item is ItemRef => item !== null);

    const speed_value = stale_type
        ? null
        : (crafting_speed.value ?? (row !== null && isRocketSilo(row) ? (row.crafting_speed ?? 1) : null));
    const productivity_value = stale_type
        ? null
        : (productivity.value ?? (row !== null && isRocketSilo(row) ? (row.productivity ?? 0) : null));

    const details_lists: ShownChestList[] = stale_type ? [] : is_infinity
        ? [{
            name: 'Filters',
            lines: infinity.rows.map(({ item, count }) => ({ item, text: `stock ${count}` })),
        }]
        : is_rocket_silo
            ? [{
                name: 'Starts with',
                lines: ((contents_field.is_stated ? contents_field.value : (row !== null && isRocketSilo(row) ? row.contents : contents_field.value)) ?? []).map(({ item, count }) => ({ item, text: `${count}` })),
            }]
            : row !== null && isContainerChest(row)
                ? [
                    {
                        name: 'Slot filters',
                        lines: (slot_filters.counted.length > 0
                            ? slot_filters.counted.map(({ item, slot, blocked }) => ({ item, text: `slot ${slot}${blocked ? ', blocked' : ''}` }))
                            : (row.slot_filters ?? []).map(filter => ({ item: 'item' in filter ? filter.item ?? null : null, text: `slot ${filter.slot}${filter.blocked ? ', blocked' : ''}` }))),
                    },
                    {
                        name: 'Starts with',
                        lines: contents_field.is_stated
                            ? (contents_field.value ?? []).map(entry => ({ item: entry.item, text: 'slot' in entry ? `${entry.count} in slot ${entry.slot}` : `${entry.count}` }))
                            : (row.contents ?? []).map(({ item, count, slot }) => ({ item, text: `${count} in slot ${slot}` })),
                    },
                ]
                : [
                    ...(slot_filters.counted.length > 0
                        ? [{ name: 'Slot filters', lines: slot_filters.counted.map(({ item, slot, blocked }) => ({ item, text: `slot ${slot}${blocked ? ', blocked' : ''}` })) }]
                        : []),
                    ...((contents_field.value?.length ?? 0) > 0
                        ? [{ name: 'Starts with', lines: contents_field.value!.map(entry => ({ item: entry.item, text: 'slot' in entry ? `${entry.count} in slot ${entry.slot}` : `${entry.count}` })) }]
                        : []),
                ];

    return {
        row,
        in_clock,
        outside_section,
        stale_type,
        is_infinity,
        is_rocket_silo,
        chest_type: row?.type ?? null,
        buffer_storage_size: row !== null && isBufferChest(row) ? row.storage_size : null,
        buffer_item_filter: row !== null && isBufferChest(row) ? (row.item_filter ?? null) : null,
        infinity,
        requests,
        slot_filters,
        requested_items,
        named_items,
        crafting_speed,
        productivity,
        speed_value,
        productivity_value,
        details_lists,
    };
}

export interface ShownInserter {
    row: InserterFormData | null;
    in_clock: boolean;
    clocked_id: number | null;
    clocked_row: InserterFormData | null;
    stale_type: boolean;
    read_rows: ReturnType<typeof rowsOf> | null;
    source: InserterFormData['source'] | null;
    sink: InserterFormData['sink'] | null;
    inferred: ItemRef[];
    moves: InserterFiltersOrigin;
    hand_field: ResolvedFieldValue<ResolvedValueTypes['override_stack_size']>;
    hand: number | null;
    hand_is_set: boolean;
    supply_field: ResolvedFieldValue<ResolvedValueTypes['front_end_supply']>;
    enable_field: ResolvedFieldValue<ResolvedValueTypes['enable_control']>;
    enabled_text: string | null;
    calculated_enabled_text: string | null;
    near_lane_items: readonly (ItemRef | null)[] | null;
}

/** Single view of an inserter shared by General, Connections, and List. */
export function shownInserterOf(
    entity: EntityOf<'inserter'>,
    entities: readonly EditorEntity[],
    facts: RowFacts,
    getRecipeInfo: RecipeLookup,
    crafting_machines: CraftingMachineData,
    active_rows?: ReturnType<typeof rowsOf>,
): ShownInserter {
    const row = entityRowOf(entity, facts);
    const in_clock = entity.row !== null;
    const stale_type = hasStaleReadType(entity, facts);
    const read_rows = row === null ? null : (in_clock ? (active_rows ?? rowsOf(entities)) : facts.whole_rows);
    const inferred = row === null || read_rows === null
        ? []
        : inferInserterItems(row, read_rows.machines, read_rows.belts, read_rows.chests, getRecipeInfo, read_rows.inserters, crafting_machines, read_rows.drills);
    const moves = inserterFiltersOriginOf(entity, row, inferred);
    const hand_field = resolvedFieldOf(entity, facts, 'override_stack_size');
    const hand = stale_type ? null : (readHandOf(entity, facts) ?? hand_field.value);
    const hand_is_set = hand_field.is_stated;
    const supply_field = resolvedFieldOf(entity, facts, 'front_end_supply');
    const enable_field = resolvedFieldOf(entity, facts, 'enable_control');
    const enabled_text = stale_type
        ? null
        : enable_field.is_stated || enable_field.calculated.kind === 'calculated'
            ? describeEnableRule(enable_field.value ?? undefined).summary
            : row !== null
                ? describeEnableRule(row.overrides?.enable_control).summary
                : null;
    const calculated_enabled_text = enable_field.calculated.kind === 'calculated'
        ? describeEnableRule(enable_field.calculated.value ?? undefined).summary
        : null;
    const near_lane_items = row === null || read_rows === null ? null : nearLaneItems(row.source, read_rows.belts);

    return {
        row,
        in_clock,
        clocked_id: entity.row?.id ?? null,
        clocked_row: entity.row,
        stale_type,
        read_rows,
        source: row?.source ?? null,
        sink: row?.sink ?? null,
        inferred,
        moves,
        hand_field,
        hand,
        hand_is_set,
        supply_field,
        enable_field,
        enabled_text,
        calculated_enabled_text,
        near_lane_items,
    };
}

export interface ShownMachine {
    row: MachineFormData | null;
    in_clock: boolean;
    clocked_id: number | null;
    clocked_row: MachineFormData | null;
    stale_type: boolean;
    is_furnace: boolean;
    is_burner: boolean;
    recipe: RecipeRef | null;
    result_target: MachineFormData['result_target'] | null;
    speed_field: ResolvedFieldValue<ResolvedValueTypes['crafting_speed']>;
    speed: number | null;
    productivity_field: ResolvedFieldValue<ResolvedValueTypes['productivity']>;
    productivity: number | null;
    energy_field: ResolvedFieldValue<ResolvedValueTypes['energy_consumption_bonus']>;
    energy: number | null;
    fuel_field: ResolvedFieldValue<ResolvedValueTypes['fuel']>;
}

/** Single view of a machine shared by General and List. */
export function shownMachineOf(
    entity: EntityOf<'machine'>,
    facts: RowFacts,
    crafting_machines: CraftingMachineData,
): ShownMachine {
    const row = entityRowOf(entity, facts);
    const in_clock = entity.row !== null;
    const stale_type = hasStaleReadType(entity, facts);
    const is_furnace = craftingMachineOf(crafting_machines, entity.prototype)?.type === 'furnace';
    const is_burner = burnsFuel({ prototype: entity.prototype }, crafting_machines);
    const recipe = is_furnace
        ? (row?.recipe ?? null)
        : (entity.stated.recipe ?? (facts.read_state === 'current' && row?.prototype === entity.prototype ? row.recipe : null));
    const speed_field = resolvedFieldOf(entity, facts, 'crafting_speed');
    const productivity_field = resolvedFieldOf(entity, facts, 'productivity');
    const energy_field = resolvedFieldOf(entity, facts, 'energy_consumption_bonus');
    const fuel_field = resolvedFieldOf(entity, facts, 'fuel');

    const speed = stale_type ? null : (speed_field.value ?? row?.crafting_speed ?? null);
    const productivity = stale_type ? null : (productivity_field.value ?? row?.productivity ?? null);
    const energy = stale_type
        ? null
        : energy_field.is_stated || energy_field.calculated.kind === 'calculated'
            ? (energy_field.value ?? (burnsFuel({ prototype: entity.prototype }, crafting_machines) ? 0 : null))
            : row !== null && burnsFuel(row, crafting_machines)
                ? (row.energy_consumption_bonus ?? 0)
                : null;

    return {
        row,
        in_clock,
        clocked_id: entity.row?.id ?? null,
        clocked_row: entity.row,
        stale_type,
        is_furnace,
        is_burner,
        recipe,
        result_target: row?.result_target ?? null,
        speed_field,
        speed,
        productivity_field,
        productivity,
        energy_field,
        energy,
        fuel_field,
    };
}

export interface ShownDrill {
    row: DrillFormData | null;
    in_clock: boolean;
    clocked_id: number | null;
    clocked_row: DrillFormData | null;
    stale_type: boolean;
    target: DrillFormData['target'] | null;
    ore_field: ResolvedFieldValue<ResolvedValueTypes['ore']>;
    ore: ItemRef | null;
    speed_field: ResolvedFieldValue<ResolvedValueTypes['speed_bonus']>;
    speed_bonus: number | null;
    productivity_field: ResolvedFieldValue<ResolvedValueTypes['productivity']>;
    productivity: number | null;
    enable_field: ResolvedFieldValue<ResolvedValueTypes['enable_control']>;
    enabled_text: string | null;
    calculated_enabled_text: string | null;
}

/** Single view of a mining drill shared by General and List. */
export function shownDrillOf(entity: EntityOf<'drill'>, facts: RowFacts): ShownDrill {
    const row = entityRowOf(entity, facts);
    const in_clock = entity.row !== null;
    const stale_type = hasStaleReadType(entity, facts);
    const ore_field = resolvedFieldOf(entity, facts, 'ore');
    const speed_field = resolvedFieldOf(entity, facts, 'speed_bonus');
    const productivity_field = resolvedFieldOf(entity, facts, 'productivity');
    const enable_field = resolvedFieldOf(entity, facts, 'enable_control');

    const ore = stale_type ? null : (ore_field.value ?? row?.mined_item_name ?? null);
    const speed_bonus = stale_type ? null : (speed_field.value ?? row?.speed_bonus ?? null);
    const productivity = stale_type ? null : (productivity_field.value ?? row?.productivity ?? null);
    const enabled_text = stale_type
        ? null
        : enable_field.is_stated || enable_field.calculated.kind === 'calculated'
            ? describeEnableRule(enable_field.value ?? undefined).summary
            : row !== null
                ? describeEnableRule(row.overrides?.enable_control).summary
                : null;
    const calculated_enabled_text = enable_field.calculated.kind === 'calculated'
        ? describeEnableRule(enable_field.calculated.value ?? undefined).summary
        : null;

    return {
        row,
        in_clock,
        clocked_id: entity.row?.id ?? null,
        clocked_row: entity.row,
        stale_type,
        target: row?.target ?? null,
        ore_field,
        ore,
        speed_field,
        speed_bonus,
        productivity_field,
        productivity,
        enable_field,
        enabled_text,
        calculated_enabled_text,
    };
}

export interface ShownBeltLane {
    at: 0 | 1;
    lane_num: 1 | 2;
    row_lane: BeltFormData['lanes'][number] | null;
    item_field: ResolvedFieldValue<ResolvedValueTypes['item']>;
    item: ItemRef | null;
    stack_field: ResolvedFieldValue<ResolvedValueTypes['stack_size']>;
    stack_size: number | null;
    end_field: ResolvedFieldValue<ResolvedValueTypes['lane_end']>;
    end_kind: ResolvedValueTypes['lane_end'] | undefined;
    has_row_end: boolean;
    supply_field: ResolvedFieldValue<ResolvedValueTypes['supply_rate']>;
    supply_rate: number | undefined;
    has_row_supply: boolean;
    sharing_field: ResolvedFieldValue<ResolvedValueTypes['sharing']>;
    sharing: ResolvedValueTypes['sharing'] | undefined;
    secondary_field: ResolvedFieldValue<ResolvedValueTypes['secondary_setpoint']>;
    consumption_per_second: number | undefined;
}

export interface ShownBelt {
    row: BeltFormData | null;
    in_clock: boolean;
    clocked_id: number | null;
    stale_type: boolean;
    prototype: string;
    strategy: NonNullable<BeltFormData['strategy']>;
    flow_field: ResolvedFieldValue<ResolvedValueTypes['flow_direction']>;
    flow_direction: ResolvedValueTypes['flow_direction'] | null;
    lanes: readonly [ShownBeltLane, ShownBeltLane];
}

/** Single view of a belt shared by General, Lanes, and List. */
export function shownBeltOf(entity: EntityOf<'belt'>, facts: RowFacts): ShownBelt {
    const row = entityRowOf(entity, facts);
    const in_clock = entity.row !== null;
    const stale_type = hasStaleReadType(entity, facts);
    const stated_belt = facts.beltOf(entity);
    const flow_field = resolvedFieldOf(entity, facts, 'flow_direction');
    const flow_direction = stale_type ? null : (flow_field.value ?? row?.flow_direction ?? null);

    const makeLane = (at: 0 | 1): ShownBeltLane => {
        const lane_num = (stated_belt?.lanes.find(entry => entry.at === at)?.lane ?? (at + 1)) as 1 | 2;
        const row_lane = row?.lanes[at] ?? null;
        const item_field = resolvedFieldOf(entity, facts, 'item', lane_num);
        const stack_field = resolvedFieldOf(entity, facts, 'stack_size', lane_num);
        const end_field = resolvedFieldOf(entity, facts, 'lane_end', lane_num);
        const supply_field = resolvedFieldOf(entity, facts, 'supply_rate', lane_num);
        const sharing_field = resolvedFieldOf(entity, facts, 'sharing', lane_num);
        const secondary_field = resolvedFieldOf(entity, facts, 'secondary_setpoint', lane_num);
        const settled = <Value,>(field: ResolvedFieldValue<Value>, fallback: Value | null | undefined): Value | null =>
            field.is_stated || field.calculated.kind === 'calculated' ? field.value : (field.value ?? fallback ?? null);
        return {
            at,
            lane_num,
            row_lane,
            item_field,
            item: stale_type ? null : settled(item_field, row_lane?.ingredient),
            stack_field,
            stack_size: stale_type ? null : settled(stack_field, row_lane?.stack_size),
            end_field,
            end_kind: settled(end_field, row_lane?.lane_end?.kind) ?? undefined,
            has_row_end: row_lane?.lane_end !== undefined,
            supply_field,
            supply_rate: settled(supply_field, row_lane?.supply_rate) ?? undefined,
            has_row_supply: row_lane?.supply_rate !== undefined,
            sharing_field,
            sharing: settled(sharing_field, row_lane?.sharing) ?? undefined,
            secondary_field,
            consumption_per_second: settled(secondary_field, row_lane?.consumption_per_second) ?? undefined,
        };
    };

    return {
        row,
        in_clock,
        clocked_id: entity.row?.id ?? null,
        stale_type,
        prototype: row?.type ?? entity.prototype,
        strategy: row?.strategy ?? 'normal',
        flow_field,
        flow_direction,
        lanes: [makeLane(0), makeLane(1)],
    };
}
