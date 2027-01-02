import { isItemRef, sameItem } from "../../data/item-ref";
import { type ItemRef } from "../../data/item-ref";
import { withByProductLanes } from "../../config/by-product-lanes";
import { setpointsOf } from "../../config/setpoints-of";
import { Config } from "../../config/schema";
import { InserterConfig } from "../../config";
import { fraction } from "../../data-types/fraction";
import {
    CapacityGroup,
    ContainerNode,
    DrillNode,
    EdgeFloorFacts,
    EdgeFloorStanding,
    FactsStanding,
    InserterEdge,
    InserterLandsIn,
    LaneNode,
    MachineNode,
    NodeProductionFacts,
    PlacementEdge,
    PlannerEdge,
    PlannerFacts,
    PlannerNode,
} from "../../data-types/planner-facts";
import { EntityId } from "../../entities/entity-id";
import { EntityType } from "../../entities/entity-type";
import { buildTraits, ChestTraits, ConfigTraits, DrillTraits, InserterTraits, LaneTraits, MachineTraits } from "../../entities/traits/build-traits";
import { laneKey } from "../../entities/traits/lane";
import { PlacementTrait } from "../../entities/traits/placement";
import { ProductionTrait } from "../../entities/traits/production";
import { ratioOf } from "../../entities/traits/ratio";
import { TRAIT_BASIS } from "../../entities/traits/trait-basis";
import { beltOutputOf, fastestSingleItemHand } from "./belt-output";

/** The standings, best first: a floor stands only from "measured" up (P3 2.2 item 4) */
const STANDINGS: readonly FactsStanding[] = ["measured", "game-rule", "game-data", "config", "derived", "assumed", "label"];

const FLOOR_STANDING: EdgeFloorStanding = {
    pickup: TRAIT_BASIS["timing.by_item.floor.pickup"].standing,
    drop: TRAIT_BASIS["timing.by_item.floor.drop"].standing,
    cycle: TRAIT_BASIS["timing.by_item.floor.cycle"].standing,
};

/** A floor's figure where its standing is "measured" or better, else null: nothing may refuse a build on it */
function standing(value: number | null, of: FactsStanding): number | null {
    return STANDINGS.indexOf(of) <= STANDINGS.indexOf("measured") ? value : null;
}

function productionOf(production: ProductionTrait): NodeProductionFacts {
    return { ...production, crafts_per_second: ratioOf(fraction(production.speed).divide(production.energy_required)) };
}

function machineNode(t: MachineTraits): MachineNode {
    return {
        key: t.entity, kind: "machine", entity: t.entity,
        production: productionOf(t.production),
        yield: t.yield,
        input_limits: t.input_limits,
        output_block: t.output_block,
        recipe_selection: t.recipe_selection.mode,
        placement: t.placement,
        energy: t.energy,
        spoilage: t.spoilage,
        loop: t.loop,
    };
}

function drillNode(t: DrillTraits): DrillNode {
    return {
        key: t.entity, kind: "drill", entity: t.entity,
        production: productionOf(t.production),
        yield: t.yield,
        placement: t.placement,
        energy: t.energy,
    };
}

function laneNode(t: LaneTraits): LaneNode {
    return { key: t.lane.key, kind: "lane", entity: t.entity, lane: t.lane, spoilage: t.spoilage };
}

function containerNode(t: ChestTraits): ContainerNode {
    return { key: t.entity, kind: "container", entity: t.entity, storage: t.storage, spoilage: t.spoilage };
}

/** The node key of an inserter's machine or chest end */
function endKey(end: { type: string; id: number }): string {
    return end.type === EntityType.MACHINE ? EntityId.forMachine(end.id).id : EntityId.forChest(end.id).id;
}

/** Where an item an inserter drops lands in its sink, by the sink's traits: the first input limit that names it */
function landsIn(sink: InserterConfig["sink"], item: ItemRef, traits: ConfigTraits): InserterLandsIn | null {
    if (sink.type === EntityType.BELT) return "lane";
    const node = traits[endKey(sink)];
    if (node?.kind === "machine") {
        const limit = node.input_limits.limits.find(it => sameItem(it.item, item));
        return limit === undefined ? null : limit.kind === "fuel" ? "fuel" : "ingredients";
    }
    if (node?.kind === "chest") {
        const storage = node.storage;
        if (storage.input_slots?.limits.some(it => sameItem(it.item, item)) === true) return "input-slots";
        return !Array.isArray(storage.accepts) || storage.accepts.filter(isItemRef).some(entry => sameItem(entry, item)) ? "storage" : null;
    }
    return null;
}

/**
 * The edges of an inserter, one per item it carries, in the order it takes them. The lane it takes an item from is the
 * lane of its source belt that carries the item, its nearest lane where both do; the lane it drops on is the lane its
 * hand of the item is rounded to (timing.by_item's sink lane). For a proven single-item cadence, the floor and ceiling
 * use the fastest legal hand. The other floors are the traits'.
 */
function inserterEdges(config: InserterConfig, id: number, t: InserterTraits, traits: ConfigTraits,
    outputOf: ReturnType<typeof beltOutputOf>, belts_of_fillers: ReadonlyMap<number, number>): InserterEdge[] {
    const { source, sink } = config;
    return t.hand.by_item.map(({ item, hand }, index) => {
        const timing = t.timing.by_item[index];
        const near = source.type === EntityType.BELT && source.near_lane !== undefined ? laneKey(source.id, source.near_lane) : null;
        const from = source.type !== EntityType.BELT ? endKey(source)
            : near !== null && timing.source_lanes.includes(near) ? near
                : timing.source_lanes[0] ?? laneKey(source.id, source.near_lane ?? 1);
        const to = sink.type !== EntityType.BELT ? endKey(sink)
            : timing.sink_lane ?? laneKey(sink.id, 1);
        const splitter_feeders = source.type === EntityType.BELT ? (source.splitter_feeds ?? []).flatMap(feed =>
            sameItem(feed.item, item) && feed.belt !== source.id && belts_of_fillers.get(feed.inserter) === feed.belt
                && timing.source_lanes.includes(laneKey(source.id, feed.lane))
                ? [EntityId.forInserter(feed.inserter).id] : []) : [];
        const pickup = standing(timing.floor.pickup, FLOOR_STANDING.pickup);
        const output = outputOf(config, id, item, t.hand.max_belt_stack_size);
        const fastest = output?.cadence && pickup !== null && hand > 0
            ? fastestSingleItemHand(output.speed, hand, pickup, t.timing.rotation_ticks) : null;
        const drop = standing(fastest?.drop ?? timing.floor.drop, FLOOR_STANDING.drop);
        const floor: EdgeFloorFacts = {
            pickup,
            drop,
            cycle: standing(pickup === null || drop === null ? null : fastest?.cycle ?? timing.floor.cycle,
                FLOOR_STANDING.cycle),
        };
        const { prototype, quality, nominal, research, items, full_hand, wait_for_full_hand, grab_less_to_match_belt_stack, max_belt_stack_size } = t.hand;
        return {
            key: `${t.entity}/${index + 1}`,
            via: "inserter",
            entity: t.entity,
            group: t.throughput.capacity_group,
            item,
            from,
            to,
            from_lanes: [...timing.source_lanes],
            ...(splitter_feeders.length > 0 && { splitter_feeders }),
            lands_in: landsIn(sink, item, traits),
            hand: { prototype, quality, by_item: hand, nominal, research, items, full_hand, wait_for_full_hand, grab_less_to_match_belt_stack, max_belt_stack_size },
            rotation_ticks: t.timing.rotation_ticks,
            planned: { ...t.timing.planned, per_second: t.throughput.by_item[index].planned_per_second },
            floor,
            floor_standing: { ...FLOOR_STANDING },
            ...(fastest !== null && { timed_belt_hand: fastest.hand }),
            ...(output !== null && output.lanes.length > 0 && { output_lanes: output.lanes }),
            ceiling: floor.cycle === null ? null
                : fastest !== null ? ratioOf(fraction(fastest.hand * 60).divide(floor.cycle))
                    : t.throughput.by_item[index].items_per_second_ceiling,
            belt_pickup_calibrated: t.timing.belt_pickup_calibrated,
            enable_latency_ticks: t.timing.enable_latency_ticks,
        };
    });
}

/** The edges of a placer into its target, one per result; none for a placer without a target, which keeps its results */
function placementEdges(entity: string, placement: PlacementTrait | null): PlacementEdge[] {
    if (placement === null || placement.target === null) return [];
    const target = placement.target;
    return placement.per_result.map((result, index) => ({
        key: `placement:${entity}/${index + 1}`,
        via: "placement",
        entity,
        item: result.item,
        from: entity,
        to: target,
        lands_in: result.lands_in,
        into_machine_stop: result.into_machine_stop,
        mechanism: placement.mechanism,
        ceiling: null,
    }));
}

/**
 * The planner facts of a config: its traits (buildTraits) as nodes and edges. A projection of the traits and of the
 * config's layout (which entity an inserter takes from and drops into, where it drops on a belt). It reads no simulation
 * state.
 */
export function toPlannerFacts(given: Config): PlannerFacts {
    const config = withByProductLanes(given);
    const traits = buildTraits(config);
    const nodes: PlannerNode[] = [
        ...config.belts.flatMap(belt => ([1, 2] as const).map(lane => laneNode(traits[laneKey(belt.id, lane)] as LaneTraits))),
        ...config.machines.map(machine => machineNode(traits[EntityId.forMachine(machine.id).id] as MachineTraits)),
        ...(config.chests ?? []).map(chest => containerNode(traits[EntityId.forChest(chest.id).id] as ChestTraits)),
        ...(config.drills?.configs ?? []).map(drill => drillNode(traits[EntityId.forDrill(drill.id).id] as DrillTraits)),
    ];

    const has_single_item_drops = config.inserters.some((inserter, index) => inserter.sink.type === EntityType.BELT
        && (traits[EntityId.forInserter(inserter.id ?? index + 1).id] as InserterTraits).hand.max_belt_stack_size === 1);
    const outputOf = config.output_lines !== undefined || has_single_item_drops ? beltOutputOf(config) : () => null;
    const belts_of_fillers = new Map(config.inserters.flatMap((arm, index) => arm.sink.type === EntityType.BELT
        ? [[arm.id ?? index + 1, arm.sink.id] as const] : []));
    const inserter_edges = config.inserters.map((inserter, index) => {
        const id = inserter.id ?? index + 1;
        return inserterEdges(inserter, id, traits[EntityId.forInserter(id).id] as InserterTraits, traits, outputOf, belts_of_fillers);
    });
    const edges: PlannerEdge[] = [
        ...inserter_edges.flat(),
        ...nodes.flatMap(node => node.kind === "machine" || node.kind === "drill" ? placementEdges(node.entity, node.placement) : []),
    ];
    const capacity_groups: CapacityGroup[] = inserter_edges.filter(group => group.length > 0).map(group => ({
        group: group[0].group,
        edges: group.map(edge => ({ edge: edge.key, item: edge.item, hand: edge.timed_belt_hand ?? edge.hand.by_item, floor_cycle: edge.floor.cycle })),
    }));

    const [target, ...others] = setpointsOf(config);
    const taken_lanes = new Set(inserter_edges.flat().filter(edge => sameItem(edge.item, target.item)).flatMap(edge => edge.from_lanes));
    const takenTargetLanes = (states: (lane: Config["belts"][number]["lanes"][number]) => boolean) => config.belts.flatMap(belt => belt.lanes.flatMap((lane, index) =>
        states(lane) && sameItem(lane.ingredient, target.item) && taken_lanes.has(laneKey(belt.id, index + 1)) ? [laneKey(belt.id, index + 1)] : []));
    const endless_target_lanes = takenTargetLanes(lane => lane.lane_end?.kind === "infinite");
    const supplied_target_lanes = takenTargetLanes(lane => lane.supply_rate !== undefined && lane.supply_rate > 0);
    return {
        schema: 1,
        target: { item: target.item, counts: target.counts, items_per_second: target.items_per_second, copies: config.setpoint.copies, per_copy: ratioOf(target.per_copy) },
        ...(others.length > 0 && {
            other_targets: others.map(({ item, counts, items_per_second, per_copy }) => ({ item, counts, items_per_second, per_copy: ratioOf(per_copy) })),
        }),
        ...(endless_target_lanes.length > 0 && { endless_target_lanes }),
        ...(supplied_target_lanes.length > 0 && { supplied_target_lanes }),
        nodes,
        edges,
        capacity_groups,
    };
}
