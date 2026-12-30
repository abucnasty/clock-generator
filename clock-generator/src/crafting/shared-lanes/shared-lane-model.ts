import { type ItemRef } from "../../data/item-ref";
import { type WindowCycle } from "../../common/subtick-window-cycle";
import { Config } from "../../config";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { EntityId } from "../../entities";
import { ItemName } from "../../data";
import { Logger } from "../../common/logger";
import { OpenRange } from "../../data-types";
import { clockSeamInputs, type ClockTrialOptions } from "../trial/trial-core";
import { withRoomForTheOutput } from "../trial/room-for-the-output";
import { copiesLossRun, copiesTakesRun, orbitJudgingOn } from "../plan/run-backend";
import type { RunOptions } from "../plan/unclocked-run-types";
import { FlowDirection, LaneRow, SharedLaneLayout } from "./shared-lane-layout";
import { alongFlow, laneHasPathPositions, pathPositionOf } from "./shared-lane-lanes";
import type { DisturbanceTrialOptions, LossOutcome } from "../trial/disturbance-trial";

/** A hand that an inserter put down, at the tick it did */
export interface HandDropped {
    readonly tick: number;
    readonly item: ItemName | null;
    readonly items: number;
}

/** The inserters of one copy on one lane of a row (`rowMembersOf`) */
export interface CopyLaneMembers {
    /** The copy, counted from 1 at the lane's entry (the config's own), as a part copy's verdict and a loss count it */
    copy: number;
    /** The ids of the copy's inserters that take from the lane, in the order of the flow */
    takers: string[];
}

/**
 * The inserters of each copy on a lane of a row, copy 1 first: one entry for each copy the row holds, with no takers for a copy
 * that takes from a stock of its own (a run with fewer copies on the lanes, `sharedLaneRunsOf`'s `copies_on_lanes`)
 */
export function rowMembersOf(row: LaneRow): CopyLaneMembers[] {
    return Array.from({ length: row.copies }, (_, index) => ({
        copy: index + 1,
        takers: row.takers.filter(taker => taker.copy === index).map(taker => taker.inserter_id),
    }));
}

/** How a lane of a run of the copies was laid out (`LaneRow`), as a lane row of the result names it: one for each reading and layout that ran */
export interface LaneRowLayout {
    /** The reading of the lanes of unknown end: 0 with each as a dead end, 1 with each the copies share as an infinite end */
    reading: number;
    /** The layout of that reading, counted from 0, one for each way the items move (`sharedLaneRunsOf`) */
    layout_index: number;
    /** The end the lane was run with */
    run_as: "dead_end" | "infinite";
    flow: FlowDirection;
    copies: number;
    step_tiles: number;
    step_stated: boolean;
    members: CopyLaneMembers[];
}

/**
 * Whether the layout's partial copy holds takers chosen by the config's array order: it has a partial copy, and a lane the
 * copies share has two or more takers in a copy, which neither all state a path position nor all stand at a map position;
 * or two of them stand at one place along the flow (inserters on both sides of the belt), one in the partial copy and one
 * not, so that which of them is upstream is the array's order. Its members are then assumed (FIO-6), and the verdict of the
 * copies says so ("copy membership assumed").
 */
export function copyMembershipAssumed(config: Config, layout: SharedLaneLayout): boolean {
    const part = layout.copies.later.find(holds => holds !== "whole");
    if (part === undefined) return false;
    const inserterOf = (id: string) => config.inserters.find((inserter, index) => EntityId.forInserter(inserter.id ?? index + 1).id === id);
    return layout.rows.some(row => {
        const first = row.takers.filter(taker => taker.copy === 0);
        if (row.copies < 2 || first.length < 2) return false;
        const inserters = first.map(taker => inserterOf(taker.inserter_id));
        const path_ordered = laneHasPathPositions(config, row.belt_id, row.lane);
        if (!path_ordered && !inserters.every(inserter => inserter?.position !== undefined)) return true;
        const at = first.map((_, k) => path_ordered ? pathPositionOf(inserters[k]!.source, row.lane)! : alongFlow(inserters[k]!.position!, row.flow));
        return first.some((taker, k) => first.some((other, j) => part.has(taker.inserter_id) && !part.has(other.inserter_id)
            && Math.abs(at[k] - at[j]) < 1e-9));
    });
}

/** The per-copy takes, stops, hand movements and output belt from one run on all the shared lanes. */
export function runOnSharedLanes(config: Config, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle,
    layout: SharedLaneLayout, window_cycles: number, logger: Logger,
    ends?: { item: ItemRef; inserter_ids: ReadonlySet<number> } | null): ReturnType<typeof copiesTakesRun> {
    const input = copiesSpanSeamInput(config, windows, window_cycle, layout, window_cycles, logger);
    return copiesTakesRun(ends === undefined ? input : { ...input, layout: { ...layout,
        record_ends: ends === null ? null : [ends.item, [...ends.inserter_ids]] } });
}

/** The config a run of the copies is made on (`runOnSharedLanes`), from the config without its outside supply: its clock windows not derived */
function copiesRunConfigOf(clocked: Config): Config {
    return { ...clocked, overrides: { ...clocked.overrides, derive_clock_windows: false } };
}

/**
 * The shared-lane run uses the layout's copy count and aligns its fill to whole windows.
 */
function copiesRunOptionsOf(layout: SharedLaneLayout, window_cycles: number, disturbance_trial?: DisturbanceTrialOptions,
    go_on_at?: RunOptions["go_on_at"], membership_assumed = false): ClockTrialOptions {
    return {
        simulate_window_cycles: window_cycles, record_histories: false, factorio_states: false, build_copies: layout.copies,
        align_fill: true,
        ...(disturbance_trial !== undefined && { disturbance_trial: { ...disturbance_trial,
            copies: { lanes: [], ...(membership_assumed && { membership_assumed: true as const }) } } }),
        ...(go_on_at !== undefined && { go_on_at }),
    };
}

/**
 * `clockSeamInputs` of a run that the shared-lane check reads for its rate, of the copies or of one copy alone: never with
 * whole repeats judged. Such a run ends with its first whole repeat, which can put two readings of the copies at one tick, so
 * that a loss that goes on does not grow between them. Its warm-up can also stop sooner, which leaves the last reading
 * fewer window cycles to show a taker short.
 */
export function rateRunSeamInputs(config: Config, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle, logger: Logger,
    options: ClockTrialOptions): [Config, RunOptions] {
    return clockSeamInputs(config, windows, window_cycle, logger, { ...options, ...(orbitJudgingOn() && { orbit_judging: false }) });
}

/**
 * What the loss trials on the copies found (`runOnSharedLanes(...).disturbance_trial` with no reader of the caller): the run of
 * the copies, through the run backend's hook above the run seam (plan/run-backend.ts `copiesLossRun`). With no backend installed
 * it is `runOnSharedLanes` as it is. The hook is given the run's seam input, made by the same steps `runOnSharedLanes` and
 * `runClockOnBuild` take before the seam (`clockSeamInputs`), and the layout, which the core expands itself. A chest that only
 * fills has room for all of the trials, as in those of one copy (`disturbanceTrialOf`).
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
    return copiesLossRun(copiesLossSeamInput(withRoomForTheOutput(config), windows, window_cycle, layout, window_cycles, logger, disturbance_trial));
}

/**
 * The seam input of the ladder run of the copies `runOnSharedLanes` makes with these arguments, a reader and its stops
 * (`go_on_at`, its `goOn` the caller's: the request sends the stop asked in its place), and no loss trials: as
 * `copiesLossSeamInput`, through `rateRunSeamInputs`, with the layout as given
 */
export function ladderSeamInput(config: Config, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle, layout: SharedLaneLayout,
    window_cycles: number, logger: Logger, go_on_at: NonNullable<RunOptions["go_on_at"]>): CopiesSeamOf {
    const options = copiesRunOptionsOf(layout, window_cycles, undefined, go_on_at);
    const [seam_config, seam_options] = rateRunSeamInputs(copiesRunConfigOf(withoutOutsideSupply(config)), windows, window_cycle, logger, options);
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
    const [seam_config, seam_options] = rateRunSeamInputs(copiesRunConfigOf(withoutOutsideSupply(config)), windows, window_cycle, logger, options);
    return { config: seam_config, options: seam_options, layout, record_config: config };
}

/**
 * The config, run options and shared-lane layout of a loss trial before it selects any early stops.
 */
export function copiesLossSeamInput(config: Config, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle, layout: SharedLaneLayout,
    window_cycles: number, logger: Logger, disturbance_trial: DisturbanceTrialOptions): CopiesSeamOf {
    const options = copiesRunOptionsOf(layout, window_cycles, disturbance_trial, undefined, copyMembershipAssumed(config, layout));
    const [seam_config, seam_options] = clockSeamInputs(copiesRunConfigOf(withoutOutsideSupply(config)), windows, window_cycle, logger, options);
    return { config: seam_config, options: seam_options, layout, record_config: config };
}
