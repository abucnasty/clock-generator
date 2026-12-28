import type { BuildCopies } from "../sequence/build-copies";
import assert from "../../common/assert";
import { configuredPickupLaneLength } from "../../common/belt-pickup-layout";
import { dropSpotLaneOf } from "../../common/belt-drop-spot";
import { TargetType } from "../../common/enable-control-types";
import type { Config } from "../../config";
import { feedersFromOutside, outsideSupplyOf } from "../../config/outside-supply";
import { FactorioDataService } from "../../data";
import type { TileSize } from "../../data/factorio-data-types";
import { EntityId } from "../../entities";
import { beltDropSize, effectiveHandSize } from "../../entities/inserter/inserter";
import { configuredHandSize, inserterSpecFor, rotationTicks } from "../../entities/inserter/metadata/inserter-spec";
import { DEFAULT_INSERTER_QUALITY, InserterType } from "../../entities/inserter/metadata/inserter-type";
import type { SharedLaneFeeder } from "./lane-feeder";
import { alongFlow, laneHasPathPositions, modelLanesOf, pathPositionOf, takersOf } from "./shared-lane-lanes";
import type { ModelLane } from "./shared-lane-lanes";

/**
 * Which lanes the copies of a build share, in which readings of their ends, and how each lies as a row: the takers of every
 * copy and their places along it. Calculated from the config alone. It loads neither the simulator nor a check of a clock, so
 * that code that only calculates can use it (shared-lane-layout.test.ts).
 */

/** A map direction as a unit step: the way a lane's items flow */
export interface FlowDirection {
    readonly x: number;
    readonly y: number;
}

/** One taker of one copy on a lane of the row, and the stretch of the lane it reaches */
export interface RowTaker {
    /** Which copy of the row, 0 the most upstream, which is the config's own */
    readonly copy: number;
    /** The config's inserter that the copy's taker is a copy of */
    readonly inserter_id: string;
    /** The downstream edge of its reach, in tiles from the lane's entry */
    readonly edge_tiles: number;
    readonly length_tiles: number;
}

/** A lane the copies share, laid out as a row: its takers of every copy, in tiles from its entry */
export interface LaneRow {
    readonly belt_id: number;
    readonly lane: 1 | 2;
    readonly length_tiles: number;
    /** Copies on the lane, the part copy counted as one */
    readonly copies: number;
    /** The way the lane's items move */
    readonly flow: FlowDirection;
    /** Tiles from one copy to the next along the lane */
    readonly step_tiles: number;
    /** Whether the step is the config's `copy_offset`, or one the layout assumed for want of it */
    readonly step_stated: boolean;
    readonly takers: readonly RowTaker[];
    /** The inserters that put the lane's items onto it, where the config states them (`laneFeedersOf`) */
    readonly feeders?: readonly SharedLaneFeeder[];
}

/** The feeders of each lane of a build that has any, by `laneKeyOf` (`laneFeedersOfConfig`) */
export type LaneFeeders = ReadonlyMap<string, readonly SharedLaneFeeder[]>;

const laneKeyOf = (belt_id: number, lane: 1 | 2) => `${belt_id}/${lane}`;

/**
 * The feeders of every lane of a config that states any (`laneFeedersOf`): taken from the config as given, before its
 * outside supply is left out of the build that is clocked, so that the runs of the copies have them
 */
export function laneFeedersOfConfig(config: Config): LaneFeeders {
    return new Map(config.belts.flatMap(belt => ([1, 2] as const).flatMap(lane => {
        const feeders = laneFeedersOf(config, belt.id, lane);
        return feeders.length === 0 ? [] : [[laneKeyOf(belt.id, lane), feeders] as const];
    })));
}

/**
 * The feeders of a lane: the config's outside supply (outside-supply.ts, inserters from a chest nothing drops into) that
 * drops onto the lane, with a drop spot (`drop`) on it. They stand once for the row, upstream of copy 1: the most upstream
 * one at the lane's entry (its `supply_tiles` before copy 1's pickup), the others downstream of it by the distance between
 * their drop positions. Each one's arm is its prototype's and quality's (`rotationTicks`), and its hand and what it puts
 * down at once are those of its kind on the lane (`effectiveHandSize`, `beltDropSize`). Empty where the config states
 * none, or one without a drop spot on the lane: the lane then takes its items as a flow at its supply rate. So does a lane that an inserter with enable windows of its own drops onto:
 * that one is part of every copy, and the feeders beside it alone would give the lane less than it states.
 */
export function laneFeedersOf(config: Config, belt_id: number, lane: 1 | 2): SharedLaneFeeder[] {
    const supply = outsideSupplyOf(config);
    const dropsOntoLane = ({ sink }: Config["inserters"][number]) => sink.type === TargetType.BELT && sink.id === belt_id
        && (sink.drop === undefined || dropSpotLaneOf(sink.drop) === lane);
    const on_lane = config.inserters.flatMap((inserter, index) => supply.inserters.has(index) && dropsOntoLane(inserter)
        && inserter.sink.type === TargetType.BELT && inserter.sink.drop !== undefined
        ? [{ inserter, position: inserter.sink.drop.position }] : []);
    const part_of_the_build = [...feedersFromOutside(config).inserters].some(index => !supply.inserters.has(index) && dropsOntoLane(config.inserters[index]));
    const lane_config = config.belts.find(belt => belt.id === belt_id)?.lanes[lane - 1];
    const item = lane_config?.ingredient;
    if (on_lane.length === 0 || part_of_the_build || lane_config === undefined || item === undefined || item === null) return [];
    const upstream = Math.min(...on_lane.map(it => it.position));
    return on_lane.sort((a, b) => a.position - b.position).map(({ inserter, position }) => {
        const prototype = inserter.prototype ?? InserterType.STACK_INSERTER, quality = inserter.quality ?? DEFAULT_INSERTER_QUALITY;
        const drop_items = beltDropSize(prototype, lane_config.stack_size);
        return {
            spot_tiles: position - upstream, hand_items: effectiveHandSize(configuredHandSize(inserter), item, drop_items), drop_items,
            rotation_ticks: rotationTicks(prototype, quality), pickup_ticks: inserterSpecFor(prototype, quality).machine.pickup.ticks,
        };
    });
}

/** A lane the layout lays out, the way its items move, and whether the copies share it or each copy has a lane of its own */
export interface LaidOutLane {
    readonly belt_id: number;
    readonly lane: 1 | 2;
    readonly flow: FlowDirection;
    /** Whether every copy takes from it; a lane one copy alone takes from holds the takers of the config's copy */
    readonly shared: boolean;
}

/** The lanes laid out as rows, and the copies a run of them holds */
export interface SharedLaneLayout {
    readonly rows: readonly LaneRow[];
    readonly copies: BuildCopies;
}

/** The lane between the entry and the first reach, in tiles, where the lane states no `supply_tiles`: the entry stands a tile upstream of the row */
const ENTRY_TILES = 1;

/** The longer side of an entity in tiles: the config does not say which way a machine is turned */
const longerSide = (size: TileSize) => Math.max(size.tile_width, size.tile_height);

/**
 * The tiles one copy takes along a belt, for a config that gives no spacing and no positions: the longer side of its
 * widest machine or drill, as the game data gives their sizes (a machine that names no prototype has no size). A copy
 * with no machine or drill of known size gets the smallest that the game data has, the nearest that copies can stand.
 */
function copyWidthTiles(config: Config): number {
    const machines = config.machines.flatMap(machine => {
        const prototype = machine.prototype === undefined ? null : FactorioDataService.findCraftingMachine(machine.prototype);
        return prototype === null ? [] : [longerSide(prototype)];
    });
    const drills = (config.drills?.configs ?? []).map(drill => longerSide(FactorioDataService.getMiningDrillSpec(drill.type)));
    const known = [...machines, ...drills];
    if (known.length > 0) return Math.max(...known);
    return Math.min(...[...FactorioDataService.getAllCraftingMachines(), ...FactorioDataService.getAllMiningDrills()].map(longerSide));
}

/**
 * The entities of the config a part copy holds: its share of the takers of each shared lane, with the machines they
 * feed: the takers `chosen`, every machine, chest and drill that their sinks need, found upstream through what
 * feeds them (inserters, a machine that places its results itself, drills), and the inserters that take the results of
 * those machines to a belt, a chest or one of those machines. A taker of a shared lane that is not chosen stays out.
 */
function partCopyOf(config: Config, chosen: ReadonlySet<string>, lane_takers: ReadonlySet<string>): Set<string> {
    const inserters = config.inserters.map((inserter, index) => ({ id: EntityId.forInserter(inserter.id ?? index + 1).id, inserter }));
    const endId = (end: { type: string; id: number }) => end.type === "machine" ? EntityId.forMachine(end.id).id
        : end.type === "chest" ? EntityId.forChest(end.id).id : EntityId.forBelt(end.id).id;
    const held = new Set<string>(chosen);
    const nodes: string[] = [];
    const reach = (id: string) => { if (!held.has(id)) { held.add(id); nodes.push(id); } };
    for (const { id, inserter } of inserters) if (chosen.has(id) && inserter.sink.type !== "belt") reach(endId(inserter.sink));
    while (nodes.length > 0) {
        const node = nodes.pop()!;
        for (const { id, inserter } of inserters) {
            if (endId(inserter.sink) !== node || (lane_takers.has(id) && !chosen.has(id))) continue;
            held.add(id);
            if (inserter.source.type !== "belt") reach(endId(inserter.source));
        }
        for (const machine of config.machines) {
            if (machine.result_target !== undefined && endId(machine.result_target) === node) reach(EntityId.forMachine(machine.id).id);
        }
        for (const drill of config.drills?.configs ?? []) if (endId(drill.target) === node) held.add(EntityId.forDrill(drill.id).id);
    }
    for (const { id, inserter } of inserters) {
        if (inserter.source.type !== "belt" && held.has(endId(inserter.source)) && (inserter.sink.type === "belt" || held.has(endId(inserter.sink)))) held.add(id);
        if (inserter.sink.type === "chest" && held.has(id)) held.add(endId(inserter.sink));
    }
    for (const machine of config.machines) {
        if (held.has(EntityId.forMachine(machine.id).id) && machine.result_target !== undefined) held.add(endId(machine.result_target));
    }
    for (const belt of config.belts) held.add(EntityId.forBelt(belt.id).id);
    return held;
}

/**
 * The lanes `lanes` names laid out as rows, and the copies a run of them holds: copies stand in a row along every lane
 * they share, `copy_offset` apart, or end to end from the config's positions when it is unset, else one copy's width
 * apart; a part copy
 * holds that part of a copy's takers on each lane, rounded up for each taker, with the machines they feed.
 *
 * If every taker states a path position, its reach is centered there. Otherwise, a taker's place is its map position
 * along the flow: an inserter beside a straight belt reaches the middle of that tile.
 * The copies stand downstream of each other in the order they are numbered, the copy of the config first; the part copy
 * stands last, with the takers of it that stand furthest upstream (`partCopyOf`).
 *
 * A lane one copy alone takes from (per copy, or a build of one copy) holds the takers of the config's copy only.
 * It needs no spacing along it, and may run across `copy_offset`; a lane that more than one copy shares needs one.
 *
 * A config without the positions of a lane's takers has the takers of a copy a tile apart in the config's order, and the
 * copies one copy's width apart (`copyWidthTiles`), unless `copy_offset` says how far apart they stand. The width is
 * never less than a tile for each taker, so that the takers of two copies never stand on one tile.
 *
 * The lane starts where its items come on: its `supply_tiles` before the middle of copy 1's pickup tile, so that the belt
 * from the feeders to copy 1 and its stock are on the lane, and a supply stop stops the items there, as the game's
 * feeders do. A lane that states none starts a tile before the first reach.
 */
export function sharedLaneLayoutOf(config: Config, lanes: readonly LaidOutLane[], lane_feeders?: LaneFeeders): SharedLaneLayout {
    const offset = config.setpoint.copy_offset;
    const copies = config.setpoint.copies;
    const whole = Math.floor(copies), part = copies - whole;

    const copy_width = offset === undefined ? copyWidthTiles(config) : 0;
    const laid = lanes.flatMap(({ belt_id, lane, flow, shared }) => {
        const belt = config.belts.find(it => it.id === belt_id);
        const item = belt?.lanes[lane - 1]?.ingredient;
        if (belt === undefined || item === undefined || item === null) return [];
        const along = (position: { x: number; y: number }) => alongFlow(position, flow);
        const of_lane = takersOf(config, belt_id, lane);
        if (of_lane.length === 0) return [];
        const path_ordered = laneHasPathPositions(config, belt_id, lane);
        const positioned = of_lane.every(({ inserter }) => inserter.position !== undefined);
        const takers = of_lane.map(({ inserter, index }, order) => ({
            inserter_id: EntityId.forInserter(inserter.id ?? index + 1).id,
            at: path_ordered ? pathPositionOf(inserter.source, lane)! : positioned ? along(inserter.position!) : order,
            length: inserter.source.type === "belt"
                ? configuredPickupLaneLength(inserter.source, lane) : 1,
        })).sort((a, b) => a.at - b.at);
        const positions = [...config.machines, ...config.inserters, ...(config.chests ?? []), ...(config.drills?.configs ?? [])]
            .flatMap(entity => "position" in entity && entity.position !== undefined ? [along(entity.position)] : []);
        // one copy to the next, along the flow: copy_offset where it is given, else the copy's own length from its
        // positions, else the width of a copy
        const step = offset !== undefined ? Math.abs(along(offset))
            : positioned ? Math.max(...positions) - Math.min(...positions) + 1 : Math.max(copy_width, takers.length);
        // the step places the copies after the first, so only a lane that more than one copy shares needs it: a lane one copy
        // alone takes from may run any way, across copy_offset too
        assert(step > 0 || !(shared && copies > 1), `The copies on lane ${lane} of belt ${belt_id} need copy_offset along the lane`);
        return [{ belt_id, lane, flow, shared, takers, step, item, supply_tiles: belt.lanes[lane - 1].supply_tiles }];
    });

    // the part copy: its share of each shared lane's takers, those furthest upstream, and what they need
    const shared_lanes = laid.filter(it => it.shared);
    const lane_takers = new Set(shared_lanes.flatMap(it => it.takers.map(taker => taker.inserter_id)));
    const chosen = new Set(shared_lanes.flatMap(it => it.takers.slice(0, Math.ceil(part * it.takers.length - 1e-9)).map(taker => taker.inserter_id)));
    const part_copy = part > 0 && shared_lanes.length > 0 ? partCopyOf(config, chosen, lane_takers) : null;
    const copy_count = shared_lanes.length === 0 ? 1 : whole + (part_copy !== null ? 1 : 0);

    const rows = laid.map(({ belt_id, lane, flow, shared, takers, step, supply_tiles }) => {
        const placed: { copy: number; inserter_id: string; middle: number; low: number; high: number }[] = [];
        for (let copy = 0; copy < (shared ? copy_count : 1); copy++) {
            const of_copy = copy < whole ? takers : takers.filter(taker => part_copy!.has(taker.inserter_id));
            for (const taker of of_copy) {
                const middle = taker.at + copy * step;
                placed.push({ copy, inserter_id: taker.inserter_id, middle, low: middle - taker.length / 2, high: middle + taker.length / 2 });
            }
        }
        // the lane starts where the items come onto it: the supply length before copy 1's pickup tile, the first taker's
        // middle, where the config states it (the schema refuses one inside a pickup); else a tile before the first reach
        const first_reach = Math.min(...placed.map(it => it.low));
        const entry = supply_tiles === undefined ? first_reach - ENTRY_TILES : placed[0].middle - supply_tiles;
        assert(entry <= first_reach + 1e-9, `Lane ${lane} of belt ${belt_id} states supply_tiles ${supply_tiles}, which puts its supply inside copy 1's pickup`);
        const end = Math.max(...placed.map(it => it.high));
        const feeders = lane_feeders?.get(laneKeyOf(belt_id, lane)) ?? laneFeedersOf(config, belt_id, lane);
        return {
            belt_id, lane, flow, copies: shared ? copy_count : 1, length_tiles: end - entry, step_tiles: step, step_stated: offset !== undefined,
            takers: placed.map(it => ({ copy: it.copy, inserter_id: it.inserter_id, edge_tiles: it.high - entry, length_tiles: it.high - it.low })),
            ...(feeders.length > 0 && { feeders }),
        };
    });
    const later = Array.from({ length: copy_count - 1 }, (_, index): "whole" | ReadonlySet<string> => index + 1 < whole ? "whole" : part_copy!);
    return { rows, copies: { later } };
}

/**
 * Where a row's lane is cut into lines (`SharedLaneLines`), in tiles from its entry: the lane's `underground_entrances`, which
 * the config states in tiles from the middle of copy 1's pickup tile (the most upstream taker of the config's copy). An
 * entrance at or upstream of the lane's entry is left out: the stretch before it is not part of the lane. Null for a lane
 * that states none, or a row of one copy (whose lane is no row of copies). An entrance at or past the lane's end, the last
 * copy's reach, is refused.
 */
export function lineEndsOf(row: LaneRow, entrances: readonly number[] | undefined): number[] | null {
    if (entrances === undefined || row.copies < 2) return null;
    const first = row.takers[0];
    const middle = first.edge_tiles - first.length_tiles / 2;
    const cuts = entrances.map(entrance => middle + entrance);
    const past = entrances.filter((_, at) => cuts[at] >= row.length_tiles - 1e-9);
    assert(past.length === 0, `Lane ${row.lane} of belt ${row.belt_id} states underground entrances at ${past.join(", ")} tiles from copy 1's pickup, `
        + `at or past the lane's end at ${row.length_tiles - middle} tiles, the last copy's reach. Remove them: only an entrance with an exit `
        + "after it, upstream of the last copy, cuts the lane.");
    const inside = cuts.filter(cut => cut > 1e-9);
    return inside.length === 0 ? null : inside;
}

/**
 * The config with each lane of unknown end as one reading has it: a dead end in reading 0, an infinite end in reading 1.
 * A lane of known end is run as it is.
 */
export function configUnder(config: Config, lanes: readonly ModelLane[], reading: number): Config {
    return { ...config, belts: config.belts.map(belt => {
        const unknown = lanes.filter(lane => lane.belt_id === belt.id && lane.stated.kind === "unknown");
        if (unknown.length === 0) return belt;
        return { ...belt, lanes: belt.lanes.map((lane, index) => {
            const model = unknown.find(it => it.lane === index + 1);
            if (model === undefined) return lane;
            // a lane the copies do not share is run as a dead end only: the run of one copy reads it as an infinite end
            return { ...lane, lane_end: reading === 1 && model.shared ? { kind: "infinite" } : { kind: "dead_end" } };
        }) as typeof belt.lanes };
    }) };
}

/** The axis along which the copies stand: copy_offset's, else the one the takers of belts spread along most, else x */
function rowAxisOf(config: Config): FlowDirection {
    const offset = config.setpoint.copy_offset;
    if (offset !== undefined && (offset.x !== 0 || offset.y !== 0)) {
        return Math.abs(offset.x) >= Math.abs(offset.y) ? { x: 1, y: 0 } : { x: 0, y: 1 };
    }
    const positions = config.inserters.flatMap(inserter => inserter.source.type === "belt" && inserter.position !== undefined ? [inserter.position] : []);
    const spread = (values: number[]) => values.length === 0 ? 0 : Math.max(...values) - Math.min(...values);
    return spread(positions.map(it => it.y)) > spread(positions.map(it => it.x)) ? { x: 0, y: 1 } : { x: 1, y: 0 };
}

/**
 * A lane with stated flow or path order has a fixed direction. The remaining lanes run both ways along the copies' axis.
 */
export function laidOutLanesOf(config: Config, lanes: readonly ModelLane[]): LaidOutLane[][] {
    const axis = rowAxisOf(config);
    const ways = lanes.every(lane => lane.flow !== null || lane.path_ordered) ? [axis] : [axis, { x: -axis.x, y: -axis.y }];
    return ways.map(way => lanes.map(({ belt_id, lane, shared, flow, path_ordered }) => ({ belt_id, lane, shared, flow: flow ?? (path_ordered ? axis : way) })));
}

/**
 * The runs of the copies the verdict makes, before any is made: the lanes it judges (`modelLanesOf`), and for each reading of
 * the lanes of unknown end (a dead end, then an infinite end, where one the copies share has an unknown end) the config under
 * it and its layouts, one for each way the items move, those with the same rows once.
 */
export function sharedLaneRunsOf(config: Config, copies_on_lanes?: number, feeders?: LaneFeeders): { lanes: { belt_id: number; lane: 1 | 2; shared: boolean }[]; readings: { under: Config; layouts: SharedLaneLayout[] }[] } {
    const lanes = modelLanesOf(config);
    // fewer copies on the lanes: the takers of the copies after the first `copies_on_lanes` leave the rows and take from stocks of their own
    const onLanes = (layout: SharedLaneLayout): SharedLaneLayout => copies_on_lanes === undefined ? layout
        : { ...layout, rows: layout.rows.map(row => ({ ...row, takers: row.takers.filter(taker => taker.copy < copies_on_lanes) })) };
    if (lanes.length === 0) return { lanes, readings: [] };
    const readings = lanes.some(lane => lane.stated.kind === "unknown" && lane.shared) ? 2 : 1;
    return { lanes, readings: Array.from({ length: readings }, (_, reading) => {
        const under = configUnder(config, lanes, reading);
        // a layout whose rows are those of one run already is not run again: the same rows give the same run
        const layouts = [...new Map(laidOutLanesOf(under, lanes).map(laid => onLanes(sharedLaneLayoutOf(under, laid, feeders))).map(layout => [JSON.stringify(layout), layout])).values()];
        return { under, layouts };
    }) };
}
