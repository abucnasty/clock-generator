import { ChestType, isItemQuality, type EditData, type ItemRef, type RecipeRef } from 'clock-generator/light';
import type { LayoutBuild } from 'clock-generator/browser';
import type {
    BeltFormData,
    ChestFormData,
    ContainerChestFormData,
    DrillFormData,
    InserterFormData,
    MachineFormData,
    SlotFilterFormData,
} from '@/utils/configForm/formData';
import { isBufferChest, isContainerChest, isInfinityChest, isRocketSilo } from '@/utils/configForm/formData';
import { containerSlotCount } from '@/utils/containerSlotFilters';
import { describeEnableRule } from '@/utils/enableRuleLabel';
import { inferInserterItems } from '@/utils/inferInserterItems';
import { beltRoleLine, inputLaneEnds, type FormLaneFacts } from '@/utils/laneFacts';
import { burnsFuel, craftingMachineOf } from '@/utils/machinePrototype';
import { nearLaneItems } from '@/utils/nearLane';
import type { CraftingMachineData, RecipeLookup } from '@/worker/types';
import {
    chestInfinityRowsOf,
    chestRequestRowsOf,
    chestSlotFilterRowsOf,
    rawRecordDisplayOf,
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
    isClearedLaneField,
    readHandOf,
    resolvedFieldOf,
    settledValueOf,
    type InserterFiltersOrigin,
    type ResolvedFieldValue,
    type ResolvedValueTypes,
} from './resolved';

type RowFacts = Pick<BuildFacts, 'stated_map' | 'belt_line_of' | 'whole_row_index' | 'whole_rows' | 'held_back_rows' | 'held_back_belts' | 'beltOf' | 'read_entity_type_of' | 'inserter_hands' | 'read_state'>;

export interface ShownChestList {
    name: string;
    lines: readonly { item: ItemRef | null; text: string }[];
}

export type ShownEnableControl = NonNullable<InserterFormData['overrides']>['enable_control'];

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
    container_summary: ContainerChestFormData | null;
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

/** Single view of a chest shared by General and List: combines `entityRowOf` with live chest filters and stated fields. */
export function shownChestOf(
    entity: EntityOf<'chest'>,
    build: LayoutBuild,
    facts: RowFacts,
    known_items?: ReadonlySet<string>,
    edit_data?: EditData | null,
): ShownChest {
    const row = entityRowOf(entity, facts);
    const in_clock = entity.row !== null;
    const outside_section = !in_clock && row !== null;
    const stale_type = hasStaleReadType(entity, facts);
    const infinity = chestInfinityRowsOf(build, entity.entity_number);
    const requests = chestRequestRowsOf(build, entity.entity_number, known_items);
    const slot_filters = chestSlotFilterRowsOf(build, entity.entity_number);
    const crafting_speed = resolvedFieldOf(entity, facts, 'crafting_speed');
    const productivity = resolvedFieldOf(entity, facts, 'productivity');
    const remove_cargo_field = resolvedFieldOf(entity, facts, 'remove_cargo');

    const is_infinity = entity.prototype === 'infinity-chest' || (row !== null && isInfinityChest(row));
    const is_rocket_silo = entity.prototype === 'rocket-silo' || (row !== null && isRocketSilo(row));
    const silo_row = row !== null && isRocketSilo(row) ? row : null;
    const live_contents = entity.stated.contents ?? [];
    const live_slot_filters = slot_filters.counted;
    const live_remove_cargo = Boolean(settledValueOf(remove_cargo_field, silo_row !== null ? Boolean(silo_row.remove_cargo) : false));
    const unknown_recipe_quality = is_rocket_silo ? rawRecordDisplayOf(build, entity.entity_number).unknown_recipe_quality : null;
    const live_recipe_quality = entity.stated.recipe_quality ?? (unknown_recipe_quality !== null ? silo_row?.recipe_quality : 'normal');
    const live_quality = isItemQuality(entity.quality) ? entity.quality : (row !== null && 'quality' in row ? row.quality : undefined);

    const requested_items: readonly ItemRef[] = stale_type
        ? []
        : requests.counted.length > 0
            ? requests.counted.map(({ item }) => item)
            : (entity.stated.requests ?? []);

    const named_items: readonly ItemRef[] = stale_type
        ? []
        : is_infinity
            ? infinity.rows.map(({ item }) => item)
            : row !== null && isBufferChest(row)
                ? (row.item_filter ? [row.item_filter] : [])
                : [
                    ...live_slot_filters.filter(filter => !filter.blocked).map(({ item }) => item),
                    ...live_contents.map(({ item }) => item),
                ].filter((item): item is ItemRef => item !== null);

    const speed_value = stale_type
        ? null
        : settledValueOf(crafting_speed, silo_row !== null ? (silo_row.crafting_speed ?? 1) : null, is_rocket_silo ? 1 : null);
    const productivity_value = stale_type
        ? null
        : settledValueOf(productivity, silo_row !== null ? (silo_row.productivity ?? 0) : null, is_rocket_silo ? 0 : null);

    const container_summary: ContainerChestFormData | null = stale_type || row === null || !isContainerChest(row)
        ? null
        : isRocketSilo(row)
            ? {
                ...row,
                crafting_speed: speed_value ?? undefined,
                productivity: productivity_value ?? undefined,
                recipe_quality: live_recipe_quality,
                remove_cargo: live_remove_cargo,
                contents: live_contents.map(({ item, count }) => ({ item, count })),
            }
            : (() => {
                const quality = row.type === ChestType.CARGO_WAGON ? (live_quality ?? row.quality) : undefined;
                const total = containerSlotCount(row.type === ChestType.CARGO_WAGON ? { type: row.type, quality } : { type: row.type });
                const by_slot = new Map<number, SlotFilterFormData>(
                    live_slot_filters
                        .filter(({ slot }) => slot >= 1 && slot <= total)
                        .map(({ slot, item, blocked }) => [slot, blocked ? { slot, blocked: true } : { slot, item }]),
                );
                if (row.type === ChestType.CARGO_WAGON && entity.stated.slot_limit !== undefined) {
                    for (let slot = entity.stated.slot_limit + 1; slot <= total; slot++) {
                        by_slot.set(slot, { slot, blocked: true });
                    }
                }
                return {
                    ...row,
                    ...(row.type === ChestType.CARGO_WAGON && { quality }),
                    slot_filters: [...by_slot.values()],
                    contents: live_contents.flatMap(entry => 'slot' in entry ? [{ slot: entry.slot, item: entry.item, count: entry.count }] : []),
                };
            })();

    const details_lists: ShownChestList[] = stale_type ? [] : is_infinity
        ? [{
            name: 'Filters',
            lines: infinity.rows.map(({ item, count }) => ({ item, text: `stock ${count}` })),
        }]
        : is_rocket_silo
            ? [{
                name: 'Starts with',
                lines: live_contents.map(({ item, count }) => ({ item, text: `${count}` })),
            }]
            : row !== null && isContainerChest(row)
                ? [
                    {
                        name: 'Slot filters',
                        lines: live_slot_filters.map(({ item, slot, blocked }) => ({ item, text: `slot ${slot}${blocked ? ', blocked' : ''}` })),
                    },
                    {
                        name: 'Starts with',
                        lines: live_contents.map(entry => ({ item: entry.item, text: 'slot' in entry ? `${entry.count} in slot ${entry.slot}` : `${entry.count}` })),
                    },
                ]
                : [
                    ...(live_slot_filters.length > 0
                        ? [{ name: 'Slot filters', lines: live_slot_filters.map(({ item, slot, blocked }) => ({ item, text: `slot ${slot}${blocked ? ', blocked' : ''}` })) }]
                        : []),
                    ...(live_contents.length > 0
                        ? [{ name: 'Starts with', lines: live_contents.map(entry => ({ item: entry.item, text: 'slot' in entry ? `${entry.count} in slot ${entry.slot}` : `${entry.count}` })) }]
                        : []),
                ];

    const prototype_slots = edit_data?.[entity.prototype]?.inventory_size;
    return {
        row,
        in_clock,
        outside_section,
        stale_type,
        is_infinity,
        is_rocket_silo,
        chest_type: row?.type ?? null,
        buffer_storage_size: row !== null && isBufferChest(row) ? (entity.stated.slot_limit ?? prototype_slots ?? row.storage_size) : null,
        buffer_item_filter: row !== null && isBufferChest(row) ? (row.item_filter ?? null) : null,
        container_summary,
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
    enable_control: ShownEnableControl;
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
    const enable_control: ShownEnableControl = stale_type
        ? undefined
        : (settledValueOf(enable_field, row?.overrides?.enable_control) ?? undefined);
    const enabled_text = stale_type
        ? null
        : enable_control !== undefined || row !== null
            ? describeEnableRule(enable_control).summary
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
        enable_control,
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

    const speed = stale_type ? null : settledValueOf(speed_field, row?.crafting_speed);
    const productivity = stale_type ? null : settledValueOf(productivity_field, row?.productivity);
    const energy = stale_type
        ? null
        : settledValueOf(
            energy_field,
            row !== null && burnsFuel(row, crafting_machines) ? (row.energy_consumption_bonus ?? 0) : null,
            is_burner ? 0 : null,
        );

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
    enable_control: ShownEnableControl;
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

    const ore = stale_type ? null : settledValueOf(ore_field, row?.mined_item_name);
    const speed_bonus = stale_type ? null : settledValueOf(speed_field, row?.speed_bonus);
    const productivity = stale_type ? null : settledValueOf(productivity_field, row?.productivity);
    const enable_control: ShownEnableControl = stale_type
        ? undefined
        : (settledValueOf(enable_field, row?.overrides?.enable_control) ?? undefined);
    const enabled_text = stale_type
        ? null
        : enable_control !== undefined || row !== null
            ? describeEnableRule(enable_control).summary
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
        enable_control,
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
    end_cleared: boolean;
    has_row_end: boolean;
    supply_field: ResolvedFieldValue<ResolvedValueTypes['supply_rate']>;
    supply_rate: number | undefined;
    has_row_supply: boolean;
    sharing_field: ResolvedFieldValue<ResolvedValueTypes['sharing']>;
    sharing_cleared: boolean;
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
    const flow_direction = stale_type
        ? null
        // Keep the row's direction while joined belt tiles state conflicting directions.
        : (stated_belt?.flow_direction.length ?? 0) > 1
            ? (row?.flow_direction ?? null)
            : settledValueOf(flow_field, row?.flow_direction);

    const makeLane = (at: 0 | 1): ShownBeltLane => {
        const lane_num = (stated_belt?.lanes.find(entry => entry.at === at)?.lane ?? (at + 1)) as 1 | 2;
        const row_lane = row?.lanes[at] ?? null;
        const item_field = resolvedFieldOf(entity, facts, 'item', lane_num);
        const stack_field = resolvedFieldOf(entity, facts, 'stack_size', lane_num);
        const end_field = resolvedFieldOf(entity, facts, 'lane_end', lane_num);
        const supply_field = resolvedFieldOf(entity, facts, 'supply_rate', lane_num);
        const sharing_field = resolvedFieldOf(entity, facts, 'sharing', lane_num);
        const secondary_field = resolvedFieldOf(entity, facts, 'secondary_setpoint', lane_num);
        return {
            at,
            lane_num,
            row_lane,
            item_field,
            item: stale_type ? null : settledValueOf(item_field, row_lane?.ingredient),
            stack_field,
            stack_size: stale_type ? null : settledValueOf(stack_field, row_lane?.stack_size),
            end_field,
            end_cleared: isClearedLaneField(entity, facts, 'lane_end', lane_num),
            has_row_end: row_lane?.lane_end !== undefined,
            supply_field,
            supply_rate: settledValueOf(supply_field, row_lane?.supply_rate) ?? undefined,
            has_row_supply: row_lane?.supply_rate !== undefined,
            sharing_field,
            sharing_cleared: isClearedLaneField(entity, facts, 'sharing', lane_num),
            secondary_field,
            consumption_per_second: settledValueOf(secondary_field, row_lane?.consumption_per_second) ?? undefined,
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

export interface LaneFactDisplay<Value> {
    /** Which of the three rules decided this display value. */
    case: 'cleared-calculated' | 'unused-or-overridden' | 'reader';
    /** Effective value to show (`undefined` when cleared to no calculated value or when the reader has none). */
    value: Value | undefined;
    /** Whether the reader accepted this statement so Details should display it as stated rather than automatic. */
    is_stated: boolean;
}

/**
 * Single rule deciding what a belt lane fact (`lane_end` or `sharing`) displays across Details, Role, input-lane count,
 * General, and Lanes:
 * 1. Cleared since the last read (`cleared`): use the known calculated value; without one, keep the last read's result.
 * 2. Stated but marked unused/waiting by the reader, or overridden by another value (`overridden`): keep the reader's effective fact.
 * 3. Everything else, and every current read: keep the reader's result untouched.
 */
export function shownLaneFactOf<Value>(
    field: ResolvedFieldValue<Value>,
    cleared: boolean,
    reader_value: Value | undefined,
    row_value: Value | undefined,
    overridden = false,
): LaneFactDisplay<Value> {
    if (cleared) {
        if (field.calculated.kind === 'calculated') {
            return { case: 'cleared-calculated', value: field.calculated.value ?? undefined, is_stated: false };
        }
        return { case: 'reader', value: row_value ?? reader_value, is_stated: false };
    }
    if (field.is_stated && (field.state === 'unused' || field.state === 'waiting' || overridden)) {
        return { case: 'unused-or-overridden', value: reader_value ?? row_value, is_stated: false };
    }
    return {
        case: 'reader',
        value: reader_value ?? row_value,
        is_stated: field.is_stated && field.state === 'used',
    };
}

/** Effective reader role line for a belt, shared by List and General via `shownLaneFactOf`. */
export function shownBeltRoleOf(
    shown: ShownBelt,
    belt_id: number | null,
    lane_facts: FormLaneFacts | null,
    copies: number,
): string | null {
    if (belt_id === null) return null;
    // an empty lane has the role of the other one, and is nobody's but where the drops of the copies read it
    return beltRoleLine(shown.lanes.flatMap(lane => {
        const fact = lane_facts?.of(belt_id, (lane.at + 1) as 1 | 2);
        if (lane.item === null && !fact?.drop_spacing) return [];
        if (fact === undefined) return [undefined];
        const sharing = shownLaneFactOf(lane.sharing_field, lane.sharing_cleared, fact.sharing, lane.row_lane?.sharing).value ?? fact.sharing;
        return sharing === fact.sharing ? [fact] : [{ ...fact, sharing }];
    }), copies);
}

/** Input and buffer lane end counts adjusted via `shownLaneFactOf` before the next read finishes. */
export function shownInputLaneEndsOf(
    shown_belts: Iterable<ShownBelt>,
    lane_facts: FormLaneFacts | null,
    input_ends: ReturnType<typeof inputLaneEnds>,
): ReturnType<typeof inputLaneEnds> {
    if (lane_facts === null || input_ends === null) return input_ends;
    const by_clocked_id = new Map<number, ShownBelt>();
    for (const shown of shown_belts) {
        if (shown.clocked_id !== null) by_clocked_id.set(shown.clocked_id, shown);
    }
    const lanes = lane_facts.lanes.map(fact => {
        const shown_lane = by_clocked_id.get(fact.belt_id)?.lanes[fact.lane - 1];
        if (shown_lane === undefined) return fact;
        const end = shownLaneFactOf(
            shown_lane.end_field,
            shown_lane.end_cleared,
            fact.end,
            shown_lane.row_lane?.lane_end?.kind,
            shown_lane.consumption_per_second !== undefined,
        ).value ?? fact.end;
        return end === fact.end ? fact : { ...fact, end };
    });
    return inputLaneEnds({ of: lane_facts.of, lanes });
}
