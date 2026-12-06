import { type WindowCycle } from "../common/subtick-window-cycle";
import assert from "../common/assert";
import { pickupLaneLength } from "../common/belt-pickup-layout";
import { Config } from "../config";
import { outsideSupplyOf, withoutOutsideSupply } from "../config/outside-supply";
import { TargetType } from "../config/schema";
import { EntityId } from "../entities";
import { fullResearchHandSize, inserterSpecFor, rotationTicks } from "../entities/inserter/metadata/inserter-spec";
import { DEFAULT_INSERTER_QUALITY, InserterType } from "../entities/inserter/metadata/inserter-type";
import { laneFactsOfConfig } from "../entities/traits/build-traits";
import { BeltPickupStock } from "../state/belt-pickup-stock";
import { EntityState } from "../state/entity-state";
import { SharedLane, SharedLaneFeeder } from "../state/shared-lane";
import { FactorioDataService, ItemName } from "../data";
import type { TileSize } from "../data/factorio-data-types";
import type { InserterArchetype } from "../simulation/archetypes/inserter";
import type { AfterInsertersTick } from "../simulation/world";
import { BuildCopies, copyNumberOf } from "./sequence/build-copies";
import { Logger } from "../common/logger";
import { OpenRange } from "../data-types";
import { SimulationContext } from "./sequence/simulation-context";
import { clockSeamInputs, runClockOnBuild, type ClockTrialOptions } from "./trial";
import { copiesLossRun, copiesTakesRun } from "./plan/run-backend";
import type { RunOptions } from "./plan/unclocked-run";
import { alongFlow } from "./shared-lane-lanes";
import type { CopiesOnSharedLanes, DisturbanceTrialOptions, LossOutcome } from "./disturbance-trial";
import { installOutputBelt, OutputBeltRun } from "./output-belt-run";

/** A hand that an inserter put down, at the tick it did */
export interface HandDropped {
    readonly tick: number;
    readonly item: ItemName;
    readonly items: number;
}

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
 * their drop positions. Each one's arm is its prototype's and quality's (`rotationTicks`), and its hand is its stack size
 * or what all research gives. Empty where the config states none, or one without a drop spot on the lane: the lane then
 * takes its items as a flow at its supply rate.
 */
export function laneFeedersOf(config: Config, belt_id: number, lane: 1 | 2): SharedLaneFeeder[] {
    const supply = outsideSupplyOf(config);
    const on_lane = config.inserters.flatMap((inserter, index) => supply.inserters.has(index) && inserter.sink.type === TargetType.BELT
        && inserter.sink.id === belt_id && inserter.sink.drop?.lane === lane ? [{ inserter, position: inserter.sink.drop.position }] : []);
    if (on_lane.length === 0) return [];
    const upstream = Math.min(...on_lane.map(it => it.position));
    return on_lane.sort((a, b) => a.position - b.position).map(({ inserter, position }) => {
        const prototype = inserter.prototype ?? InserterType.STACK_INSERTER, quality = inserter.quality ?? DEFAULT_INSERTER_QUALITY;
        return {
            spot_tiles: position - upstream, hand_items: inserter.stack_size ?? fullResearchHandSize(prototype),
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

/** Whether an inserter that takes from a belt takes the lane's item, by its filters */
function takesItem(inserter: Config["inserters"][number], item: string): boolean {
    return inserter.filters === undefined || inserter.filters.length === 0
        || (inserter.filter_mode === "blacklist" ? !inserter.filters.includes(item) : inserter.filters.includes(item));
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
 * Where along the lane a taker reaches is its position on the map along the way the lane flows: an inserter at the side
 * of a straight belt reaches the belt tile beside it, so the tile's middle is the inserter's position along the flow.
 * The copies stand downstream of each other in the order they are numbered, the copy of the config first; the part copy
 * stands last, with the takers of it that stand furthest upstream (`partCopyOf`). The row is straight: a row folded
 * back on itself or mirrored is not expressed, and is run as if it were straight.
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
        if (belt === undefined || item === undefined || item === "") return [];
        const along = (position: { x: number; y: number }) => alongFlow(position, flow);
        const of_lane = config.inserters.flatMap((inserter, index) => inserter.source.type === "belt" && inserter.source.id === belt_id && takesItem(inserter, item)
            ? [{ inserter, index }] : []);
        if (of_lane.length === 0) return [];
        const positioned = of_lane.every(({ inserter }) => inserter.position !== undefined);
        const takers = of_lane.map(({ inserter, index }, order) => ({
            inserter_id: EntityId.forInserter(inserter.id ?? index + 1).id,
            at: positioned ? along(inserter.position!) : order,
            length: inserter.source.type === "belt"
                ? pickupLaneLength(inserter.source.pickup_layout ?? "side-straight", lane, inserter.source.pickup_length ?? 1) : 1,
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

/** The per-copy takes, stops, hand movements and output belt from one run on all the shared lanes. */
export function runOnSharedLanes(config: Config, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle,
    layout: SharedLaneLayout, window_cycles: number, logger: Logger): ReturnType<typeof copiesTakesRun> {
    return copiesTakesRun(copiesSpanSeamInput(config, windows, window_cycle, layout, window_cycles, logger));
}

/** The config a run of the copies is made on (`runOnSharedLanes`), from the config without its outside supply: its clock windows not derived */
function copiesRunConfigOf(clocked: Config): Config {
    return { ...clocked, overrides: { ...clocked.overrides, derive_clock_windows: false } };
}

/**
 * The options a run of the copies is made with (`runOnSharedLanes`), in their order: `copies` is both the run's shared lanes and
 * the trial's (`on_context` fills it before the first tick)
 */
function copiesRunOptionsOf(layout: SharedLaneLayout, window_cycles: number, disturbance_trial?: DisturbanceTrialOptions,
    go_on_at?: RunOptions["go_on_at"]): ClockTrialOptions {
    return {
        simulate_window_cycles: window_cycles, record_histories: false, factorio_states: false, build_copies: layout.copies,
        align_fill: true,
        ...(disturbance_trial !== undefined && { disturbance_trial: { ...disturbance_trial, copies: { lanes: [] } } }),
        ...(go_on_at !== undefined && { go_on_at }),
    };
}

/**
 * What the loss trials on the copies found (`runOnSharedLanes(...).disturbance_trial` with no reader of the caller): the run of
 * the copies, through the run backend's hook above the run seam (plan/run-backend.ts `copiesLossRun`). With no backend installed
 * it is `runOnSharedLanes` as it is. The hook is given the run's seam input, made by the same steps `runOnSharedLanes` and
 * `runClockOnBuild` take before the seam (`clockSeamInputs`), and the layout, which the core expands itself.
 */
export function lossOutcomeOnSharedLanes(
    config: Config,
    windows: Map<string, OpenRange[]>,
    window_cycle: WindowCycle,
    layout: SharedLaneLayout,
    window_cycles: number,
    logger: Logger,
    disturbance_trial: DisturbanceTrialOptions,
): LossOutcome {
    return copiesLossRun(copiesLossSeamInput(config, windows, window_cycle, layout, window_cycles, logger, disturbance_trial));
}

/**
 * The seam input of the ladder run of the copies `runOnSharedLanes` makes with these arguments, a reader and its stops
 * (`go_on_at`, its `goOn` the caller's: the request sends the stop asked in its place), and no loss trials: as
 * `copiesLossSeamInput`, through `clockSeamInputs`, with the layout as given
 */
export function ladderSeamInput(config: Config, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle, layout: SharedLaneLayout,
    window_cycles: number, logger: Logger, go_on_at: NonNullable<RunOptions["go_on_at"]>): CopiesSeamOf {
    const options = copiesRunOptionsOf(layout, window_cycles, undefined, go_on_at);
    const [seam_config, seam_options] = clockSeamInputs(copiesRunConfigOf(withoutOutsideSupply(config)), windows, window_cycle, logger, options);
    return { config: seam_config, options: seam_options, layout, record_config: config };
}

/**
 * A run of the copies as the hooks above the run seam rebuild it: the seam's config and options, the layout as given, and the
 * config `runOnSharedLanes` was given (`record_config`), which its `installSharedLanes` reads
 */
interface CopiesSeamOf {
    config: Config;
    options: RunOptions;
    layout: SharedLaneLayout;
    record_config: Config;
}

/**
 * The seam input of the span run of the copies `runOnSharedLanes` makes with these arguments and a reader (`copiesSpanOf`), no
 * stops and no loss trials: as `ladderSeamInput`, with no `go_on_at`
 */
export function copiesSpanSeamInput(config: Config, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle, layout: SharedLaneLayout,
    window_cycles: number, logger: Logger): CopiesSeamOf {
    const options = copiesRunOptionsOf(layout, window_cycles);
    const [seam_config, seam_options] = clockSeamInputs(copiesRunConfigOf(withoutOutsideSupply(config)), windows, window_cycle, logger, options);
    return { config: seam_config, options: seam_options, layout, record_config: config };
}

/**
 * The seam input of the loss run on the copies `runOnSharedLanes` makes with these arguments, no reader and no stops of its own
 * (`go_on_at`): the config and options it gives `runClockOnBuild` (with an `on_context` of its own: the request names a function,
 * not which), through the steps `runClockOnBuild` takes before the seam (`clockSeamInputs`), and the layout as given
 */
export function copiesLossSeamInput(config: Config, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle, layout: SharedLaneLayout,
    window_cycles: number, logger: Logger, disturbance_trial: DisturbanceTrialOptions): CopiesSeamOf {
    const options = copiesRunOptionsOf(layout, window_cycles, disturbance_trial);
    const [seam_config, seam_options] = clockSeamInputs(copiesRunConfigOf(withoutOutsideSupply(config)), windows, window_cycle, logger, options);
    return { config: seam_config, options: seam_options, layout, record_config: config };
}
