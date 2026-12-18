import { ItemMap, ItemSet, sameItem } from "../data/item-ref";
import { type ItemRef } from "../data/item-ref";
import { outputLinesEvidenceOf, queuedHandsOf, type OutputLinesEvidence, type OutputLinesRouting } from "./plan/core-result";
import { windowCycleTicks, type WindowCycle } from "../common/subtick-window-cycle";
import { Config } from "../config";
import { Logger } from "../common/logger";
import { OpenRange } from "../data-types";
import Fraction, { fraction } from "../data-types/fraction";
import { Entity, EntityId } from "../entities";
import { laneFactsOfConfig } from "../entities/traits/build-traits";
import { FlowDirection, LaneEnd } from "../entities/traits/lane-facts";
import { fractionOf } from "../entities/traits/ratio";
import { beltSpeedOf, tilesPerTickOf } from "../entities/belt/belt-speed";
import { handOfItem, traitsOf, traitsOfMachine } from "../entities/traits/traits-of";
import { SerializableClockWindows } from "./clock";
import { computeMachineTargetRates } from "./machine-target-rates";
import { OutputCyclePlan } from "./sequence/cycle/output-cycle";
import { targetInsertersOf, targetItemOf, targetMachinesOf } from "./sequence/cycle/target-ends";
import { createEntityRegistryFromConfig } from "./sequence/config-registry";
import { buildToNameOf } from "./build-names";
import { capitalized, inserterNameInText, theName, lanesInSentence, NO_BUILD, textWords, type BuildToName } from "./entity-name";
import { droppedOnto, ModelLane, modelLanesOf, takenLanesOf, takenTogether, takerSpacingUnknown } from "./shared-lane-lanes";
import { copiesSpanSeamInput, HandDropped, LaidOutLane, LaneFeeders, ladderSeamInput, LaneRow, type LaneRowLayout, rowMembersOf, runOnSharedLanes, SharedLaneLayout,
    sharedLaneLayoutOf } from "./shared-lane-model";
import type { OutputBeltRun } from "./output-belt-run";
import { claimedStacksOf, clockLaneLoadOf, CopySpacing, FillOfOpening, laneFillOf, LoggedRun, pickupPhasesOf,
    SharedLanesForLog } from "./shared-lane-log";
import { TargetProductionRate } from "./target-production-rate";
import { clockSeamInputs, longRunWindowCyclesOf } from "./trial";
import { aloneLaneRun, copiesSpanRun, ladderLaneRun, statesOutputLines } from "./plan/run-backend";
import { lossLimitOf } from "./disturbance-trial";
import { SHARED_LANES_JUDGED_BY_RATE } from "./shared-lane-judge-switch";

/**
 * Whether a clock holds on the lanes its copies share. One run holds every copy of the build, each with its own machines
 * and inserters, `copy_offset` apart along the lanes they share; each such lane runs tick by tick with every copy's
 * takers on it, whatever its end (crafting/shared-lane-model.ts). A copy that loses swings there fails the clock.
 *
 * The lanes judged: every lane a belt pickup takes from that the copies share (`sharing`) and that two or more takers take
 * from, counting those of every copy (`takenTogether`): the takers of several copies, or several takers of a build of one
 * copy, each where its position puts it, under its end. A lane of a build of one copy whose takers do not all have positions
 * is not run with them together (`takerSpacingUnknown`). A lane of unknown end is run as a dead end and as an infinite end in turn, and the clock has to hold under both. A
 * lane of unknown end that the copies do not share is run with the takers of one copy on it as a dead end (the run of one
 * copy reads it as an infinite end). A belt the build drops onto is left out: its entry would be the drops, which the
 * model does not run (`droppedOntoSharedLanes`).
 *
 * A lane whose belt states its `flow_direction` is run with its items moving that way; a lane whose belt does not is run
 * with them moving each way along the copies in turn, and the clock has to hold both ways. A run whose rows are those of a run
 * made already is not made again: the same rows give the same run.
 *
 * The refill arithmetic of the lane (`refillsInTime`) is worked out on the run of one copy and reported beside the
 * verdict, but it skips nothing: on the samples with their input lanes read as dead ends it said every lane refills in
 * time for clocks under which the model has a copy lose swings, so it proves nothing yet. It never fails a clock alone.
 *
 * Each copy's takers are judged over the whole window cycles of the clock in the second half of a long run, against the
 * same inserter in a run of one copy alone, with a stock of each lane of its own. A taker that puts down fewer items of the
 * lane's item there is short. A copy whose hands come a few ticks after those of the copy alone has one hand unfinished at
 * the end of the judged span: that is a lag, not a loss. In a longer run that hand can fall on another inserter of the
 * copy. Measured on the inserter build of three copies (INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK): a clock the game
 * holds is short by one hand or none at 1, 2 and 4 times the run (16, 0 and 16 items); a clock the game fails is short by
 * 1,024, 2,000 and 3,920. So:
 * - no taker short: no loss, and no other run;
 * - a taker short by more than one hand of its own for the lane's item, which the end of the span does not make: a loss,
 *   and no other run;
 * - every taker short by at most one hand: the runs with a shortfall are made again for twice the window cycles. A taker
 *   short there by more than one hand of its own is a loss; a taker short there by at most one hand is a lag.
 * A drift too slow to make a taker short by more than one hand in twice the run passes.
 *
 * A taker short of the run of one copy is not by itself output lost: the copy alone can still be filling a machine's stock
 * in the judged span, and take more there than its steady rate, while a copy on the shared lanes filled it earlier and
 * takes less. Measured on the inserter build (Time-Study Windows on 72 ticks): copy 3's ore inserter is short by 48 items
 * (3 hands), every machine and output inserter of every copy keeps its target rate, and the game holds the clock. What a
 * clock is held to is that each machine meets its target rate, to supply its sink or the output inserters the setpoint
 * counts at. So a loss stands only where, in the same run of the copies and over the same judged window cycles, a machine
 * of a copy is behind its target rate by more than one craft, or an output inserter of a copy by more than one hand
 * (`behindTargetIn`). A part copy's machine can have fewer takers than a whole copy's, and makes only what they take: it
 * is held to the whole copy's target times the share of the machine's takers' transfers that the part copy holds. A part
 * copy's output inserter is held to its own target. Where none is behind, the shortfall is stock moved between the runs,
 * and the clock holds. The condition reads only the runs made above: it adds no run, and a clock that no taker's
 * shortfall fails holds whatever its rates. Where the targets cannot be worked out, the loss stands.
 *
 * What each copy's taker got, and what each copy's machines and output inserters made, is read through one function,
 * `copyLaneTakes`, and nowhere else.
 *
 * Where the config states its output belt, each copy's output inserter puts its stacks onto it (output-belt-run.ts). A
 * copy whose side belt is full at its join onto the output belt holds its hand: its machines fill up and its takers take
 * less from the lanes. Where such a copy's output inserter held a hand in the judged window cycles, the run is made once
 * more with each output inserter on a tile of its own (the run before the output belt). Where the output belt makes the
 * entity the loss names further behind by more than one craft or hand, the loss says that its join is full
 * (`join_full`), not that the lane gives it too few items; else it names the lane, and gives the held hands beside it
 * (`side_belt_waits`).
 *
 * A build that states its output belt and shares no lane the model runs is run on its output belt alone
 * (`judgedOnOutputBelt`): with no taker, a copy's output inserter behind its target there, by the output belt, is the loss.
 *
 * The rate judge (#733), behind its switch (shared-lane-judge-switch.ts): each machine's rate against its target is the
 * first judge, and the run of one copy alone is made only to name a loss. Each run of the copies is made for the long run's
 * window cycles; where a machine of a copy is behind its target by more than one craft, or an output inserter by more than
 * one hand, again for twice as many, and where one of them grew by more than that, for four times as many. A loss stands
 * where a machine or an output inserter fell further behind by more than one craft or hand at each doubling: a shortfall
 * that grows with the span. One that stays in a band (a machine with productivity, whose crafts come in bursts) holds, and
 * so does one only ahead, as a stock fills. The loss names the takers short of the run of one copy alone by more than one
 * hand, in the run four times as long. The cases #733 leaves open keep the comparison with the run alone
 * (`RateJudgeOpenCase`): a part copy, fuel, an item that spoils, targets that cannot be worked out, and a loss with no
 * taker short. A copy's output inserters are judged together (`rateBehind`), over whole window cycles.
 */

/** What one taker of one copy put down of a lane's item in a run of the copies on their shared lanes */
export interface CopyLaneTake {
    belt_id: number;
    lane: 1 | 2;
    item: ItemRef;
    /** The copy, counted from the lane's entry: 0 is the config's own */
    copy: number;
    /** The config's inserter that the copy's taker is a copy of */
    inserter_id: string;
    /** Its hands of the lane's item, at the ticks of the run */
    hands: readonly HandDropped[];
}

/** What one machine of one copy made, or one output inserter of one copy put down of the target's item, in a run of the copies */
export interface CopyMade {
    /** The copy, counted from the lane's entry: 0 is the config's own */
    copy: number;
    kind: "machine" | "output_inserter";
    /** The config's machine or inserter that the copy's is a copy of */
    id: number;
    /** The crafts it finished, or the items it put down, at the ticks of the run */
    counts: readonly { tick: number; amount: number }[];
}

/** The output inserters of a config, by number, and the item of its target: where a copy's output is counted */
interface OutputEnds {
    item: ItemRef;
    inserter_ids: ReadonlySet<number>;
}

/** A tick in which a taker's hand held items, waited at its pickup or for its machine, and took nothing */
export interface StoppedTick {
    tick: number;
    /** The item the hand held */
    item: ItemRef;
    /** "lane_empty": the reach of the item's lane held no stack; "machine_full": the machine's output was full; "other" */
    stop: "lane_empty" | "machine_full" | "other";
}

/** What the stop recorder kept of one taker of one copy */
export interface TakerStops {
    copy: number;
    inserter_id: string;
    stopped: StoppedTick[];
    /** The ticks its hand took items, by item: where the gap a take leaves starts */
    pickups: ItemMap<number[]>;
}


/**
 * What each copy's pickup inserter got on each shared lane: the hands of the lane's item each taker of each copy put down
 * in a run of the clock with every copy of the layout built and the rows' lanes shared, and the run's last tick; and, in
 * the same run, the crafts of each copy's machines and the items of the target each copy's output inserters put down
 * (`made`); and what stopped each taker's hand where it took nothing (`stops`, recordStops) with every hand of each taker
 * (`taker_hands`). The verdict reads the copies' figures here alone, so that where they come from can change in this function only.
 */
export function copyLaneTakes(config: Config, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle, layout: SharedLaneLayout,
    window_cycles: number, logger: Logger, ends: OutputEnds | null = null): CopyLaneTakes {
    return runOnSharedLanes(config, windows, window_cycle, layout, window_cycles, logger, ends);
}

/** What `copyLaneTakes` gives of a run of the copies */
export interface CopyLaneTakes {
    takes: CopyLaneTake[];
    made: CopyMade[];
    last_tick: number;
    output_belt?: OutputBeltRun;
    /** The core's member of the output lines, where the config states them */
    output_lines?: unknown;
    stops: TakerStops[];
    taker_hands: ReadonlyMap<string, readonly HandDropped[]>;
}


/** One taker of one copy that loses swings on a lane the copies share */
export interface SharedLaneLoss {
    belt_id: number;
    /** The lane, 1 or 2; the first, where the taker takes the item from both lanes of the belt (`other_lanes`) */
    lane: number;
    lane_end: LaneEnd["kind"];
    /** The end the lane was run under, for a lane of unknown end: a dead end or an infinite end */
    run_as: "dead_end" | "infinite";
    /**
     * The other lane of the belt that the taker takes the item from, where it takes it from both: the loss is one for the
     * taker and the item, as a hand of it cannot be told by the lane it came from, and its counts are the taker's swings with
     * the item. Absent where the taker takes the item from one lane.
     */
    other_lanes?: { lane: number; lane_end: LaneEnd["kind"]; run_as: "dead_end" | "infinite" }[];
    item: ItemRef;
    /** Copies that take from the lane, as the config counts them (5.5); one on a lane only one copy takes from */
    copies: number;
    /** The copy, counted from the lane's entry: 1 is the config's own */
    copy: number;
    inserter_id: number;
    /** Items of the lane's item the taker put down in the judged window cycles */
    items: number;
    /** What the inserter put down in them in a run of one copy alone */
    alone_items: number;
    /** The taker's swings with the item in the judged window cycles: the hands of it the run of the copies keeps */
    swings: number;
    /** Its swings with the item in them in the run of one copy alone */
    alone_swings: number;
    /** Of `swings`, those with fewer items than a full hand of the taker for the item */
    short_swings: number;
    window_cycles: number;
    /** The way the items flow, as a map direction */
    flow: FlowDirection;
    /**
     * The machine or output inserter furthest behind its target rate in the same run of the copies, which makes the
     * shortfall a loss; absent only where the targets could not be worked out
     */
    behind?: BehindTarget;
    /**
     * Where the config states its output belt and the copy's output inserter held hands in the judged window cycles, and
     * the output belt is the cause: its side belt is full at its join onto the output belt. That makes the copy short, not
     * the lane. The output belt is the cause where the copy's machine or output inserter that the loss names is further
     * behind by more than one craft or hand than in the same run with each output inserter on a tile of its own.
     */
    join_full?: JoinFull;
    /**
     * Where the copies share no lane the check runs and the config states its output belt (`judgedOnOutputBelt`): the loss
     * is that of the copy's output inserters on the output belt, not of a taker. `inserter_id` is its output inserter furthest
     * behind; `belt_id` the belt it drops onto, and `lane` the first lane of it with the target's item; `items` and `swings`
     * its output inserters' over the judged window cycles, against the run with each on a tile of its own (`alone_items`,
     * `alone_swings`); `join_full` the swings of its output inserters, those that waited for room on the output belt, and
     * those their target needs.
     */
    on_output_belt?: true;
    /** The judged miss of this inserter on a terminal output lane. */
    output_line?: NonNullable<OutputLinesEvidence["misses"]>[number];
    /** The hands the copy's side belt held where the output belt is not the cause: a fact beside the lane's shortfall */
    side_belt_waits?: JoinFull;
    /** The sentence the result shows */
    text: string;
}

/** The hands of a copy's output inserter that its side belt held, as it was full at its join onto the output belt */
export interface JoinFull {
    /** Hands held in the judged window cycles: their stacks went down later than on a free side belt */
    held_hands: number;
    /** Hands of the output inserter in them */
    hands: number;
    /**
     * Where the side belt is the cause (`SharedLaneLoss.join_full`): the hands the copy's output inserters' target puts down in
     * the judged window cycles, from the target rates; absent where they cannot be worked out
     */
    target_swings?: number;
}

/** A machine or an output inserter of a copy behind its target rate over the judged window cycles of a run of the copies */
export interface BehindTarget {
    /** The copy, counted from the lane's entry: 1 is the config's own */
    copy: number;
    kind: "machine" | "output_inserter";
    /** The config's machine or inserter */
    id: number;
    /** Crafts it finished, or items of the target it put down, in the judged window cycles */
    made: number;
    /** What its target rate makes or puts down in them */
    target: number;
    /** Crafts behind for a machine, hands behind for an output inserter: more than one */
    behind: number;
}

/**
 * The lanes the copies share could not be checked: the check stopped with an error (a config it cannot lay out the
 * copies of, for one). A clock is never taken to hold on lanes that were not checked, so this is a loss of its own.
 */
export interface SharedLanesNotChecked {
    kind: "not_checked";
    /** The message of the error the check stopped with */
    reason: string;
    /** The sentence the result shows */
    text: string;
    /**
     * `missing_feature`: the simulator does not run this check yet (its refusal says so, `isMissingFeature`): a feature the
     * generator does not have, not a fault of the build or the clock; absent for any other error
     */
    code?: "missing_feature";
}

/** What keeps a clock from being stable on the lanes its copies share: a taker that loses swings, or lanes that could not be checked */
export type ClockSharedLaneLoss = SharedLaneLoss | SharedLanesNotChecked;

/** The loss of a clock whose shared lanes could not be checked, for the reason given, with its code where it has one */
export function sharedLanesNotChecked(reason: string, code?: SharedLanesNotChecked["code"]): SharedLanesNotChecked {
    const end = /[.!?]$/.test(reason) ? "" : ".";
    if (code === "missing_feature") {
        return { kind: "not_checked", reason, text: `The generator cannot do a check of the lanes its copies share at this time: ${reason}${end}`, code };
    }
    return { kind: "not_checked", reason, text: `The lanes its copies share could not be checked: ${reason}${end}` };
}

/** Whether the loss is that the lanes could not be checked, not a taker that loses swings */
export function isNotChecked(loss: ClockSharedLaneLoss): loss is SharedLanesNotChecked {
    return "kind" in loss && loss.kind === "not_checked";
}

/**
 * What stopped the hand of one taker of one copy in the window cycles where it made fewer swings than in the run of one
 * copy alone, read in the same run of the copies (`StopRecorder`). A window cycle counts as many missed swings as it has
 * fewer swings than the run alone; `gap` and `machine_full` count missed swings, and a swing that shows both counts in
 * `both` as well as in each.
 */
export interface MissedSwingStops {
    /** Missed swings over the window cycles with fewer swings than the run alone */
    missed: number;
    /** Of them, those whose hand found the reach of its item's lane empty while it filled */
    lane_empty: number;
    /** Of those, the ones whose empty reach the copy before left: it took that item the ticks an item takes from it before */
    gap_from_copy_before: number;
    /** Of them, those whose hand held items while the machine it puts into had its output full */
    machine_full: number;
    /** Of them, those that show both an empty reach and a full output */
    both: number;
    /** Of them, those that show neither */
    neither: number;
    /** The items whose lanes the empty reaches were on */
    lane_items: ItemRef[];
    /** The items whose lanes the copy before's gaps were on */
    gap_items: ItemRef[];
}

/**
 * What stopped the missed swings of a window cycle, as its stops show them (a closed list): `gap` the gap that the copy
 * before leaves on the lane; `full` the output of the machine the inserter puts into is full; `both` the two; `neither`
 * neither of them
 */
export type MissedSwingCause = "gap" | "full" | "both" | "neither";

/** A window cycle of the judged span in which one taker of one copy made fewer swings than in the run of one copy alone */
export interface MissedInWindowCycle {
    /** The window cycle of the span, from 1 */
    window_cycle: number;
    /** The swings it made fewer than the run alone */
    missed: number;
    cause: MissedSwingCause;
    /** Whether the hand found the reach of a lane empty in the window cycle, the copy before's gap or not */
    lane_empty: boolean;
}

/**
 * The swings of one taker of one copy over the judged span, window cycle by window cycle (`missedSwingStops`): the items it
 * takes in the run of one copy alone, its swings in each window cycle there, and each window cycle where the run of the
 * copies makes fewer, with what its stops show. A missed swing is a missed hand of the taker: it has no item of its own.
 */
export interface TakerSwings {
    items: ItemRef[];
    /** Its swings in each window cycle of the span in the run alone */
    alone: number[];
    missed: MissedInWindowCycle[];
}

/** What a run of the copies shows of one loss, beside the loss: kept for the result's rows and parts (checked-lanes.ts) */
export interface SharedLaneLossFacts {
    /** One hand of the taker for the loss's item */
    hand: number;
    /** What stopped the taker's hand in its missed swings, over all its items; absent where the run has no such record */
    stops?: MissedSwingStops;
    /** The taker's swings over the span, swing by swing, from the same record as `stops`; absent where `stops` is */
    swings?: TakerSwings;
    /**
     * Where the output belt is the loss's cause (`join_full`): the output swings of the copy's output inserters in each
     * window cycle of the span (their hands on the output belt, by the tick they come), and those its target gives it in one
     */
    output_swings?: { made: number[]; gives: number };
    /** Tiles from one copy to the next along the loss's lane, and the ticks an item takes over them */
    step_tiles: number;
    travel_ticks: number;
    /**
     * Where the output belt is the loss's cause (`join_full`): the same taker's swings in the run with each output inserter on
     * a tile of its own, which the verdict makes to find the cause; absent where that taker is not short there
     */
    without_output_belt?: { swings: number; alone_swings: number };
    /** Where the output belt is the cause: the swings of the output inserters in the run of one copy alone, over the judged span */
    alone_output_swings?: number;
}

/** What the fast check and the model said of one clock, for a comparison of the two */
export interface SharedLaneJudgement {
    losses: SharedLaneLoss[];
    /** For each loss, in the same order, what the run of the copies shows beside it */
    loss_facts?: SharedLaneLossFacts[];
    /**
     * Where the config states its output belt and the copies were run: each copy's hands that its side belt held over the
     * judged window cycles, and its hands there, the most of any run of the copies the verdict judged by
     */
    join_waits?: { copy: number; held_hands: number; hands: number }[];
    /** Whether the refill arithmetic says every lane refills in time after every enable window (reported; it skips nothing) */
    fast_check_passes: boolean;
    /** Whether the model ran */
    simulated: boolean;
    /**
     * Whether the copies were run again for twice the window cycles: only where some taker was short in the first run, and
     * none by more than one hand
     */
    longer_run: boolean;
    /** Lanes the model runs, by "belt/lane" */
    lanes: string[];
    /**
     * What the output inserters of all the copies put down of the target's item over the judged span of the run the verdict
     * judged by (`judgedCopiesMade`). Absent where no output inserter is recorded, where the span is empty, and in a
     * judgement with fewer copies on the lanes.
     */
    copies_made?: CopiesMade;
    /** Where the config's `output_lines` installed: their status and evidence over the run the verdict judged by, its misses among them */
    output_lines?: OutputLinesEvidence;
    /**
     * Only where the maker log asked for it (`judgeSharedLanes` with `for_log`): the facts of the lanes and the missed swings
     * of the runs the check made (shared-lane-log.ts). No result reads it.
     */
    for_log?: SharedLanesForLog;
    /**
     * Only with the rate judge switched on (shared-lane-judge-switch.ts): how it judged the clock. `spans`: the window cycles
     * of the runs of the copies it made, the most of any layout of the lanes (1, 2 or 4 times the long run's); `open_case`:
     * the case of #733 it does not judge yet, for which the comparison with the run of one copy alone judged the clock.
     */
    by_rate?: { spans: number[]; open_case?: undefined } | { open_case: RateJudgeOpenCase; spans?: undefined };
    /**
     * The step between neighbouring copies, in tiles along the copy direction, that the layouts of the runs of the copies
     * used on each lane more than one copy shares, where the config gives no `copy_offset` (`sharedLaneLayoutOf`'s step):
     * the evidence that a lane was run at an assumed copy spacing. Each lane's steps, sorted, once each. Absent where no
     * run of the copies used an assumed step.
     */
    copy_steps?: CopyStepsOfLane[];
    /**
     * What the lane rows of the result say each row's state comes from (checked-lanes.ts): the runs of the copies the verdict
     * judged by, the run each loss stood in, and how each lane was laid out in the runs. Absent from a judgement the check of
     * the shared lanes did not make (a test's own). It changes no loss and no verdict.
     */
    provenance?: SharedLaneProvenance;
}

/** One run of the copies the verdict judged by (`SharedLaneJudgement.provenance`) */
export interface JudgedRunRecord {
    /** The reading of the lanes of unknown end and the layout of that reading the run was made on (`LaneRowLayout`) */
    reading: number;
    layout_index: number;
    /** The judged window cycles, by count and from the tick `from` up to, not including, the tick `to` */
    window_cycles: number;
    judged_window: [number, number];
    /** Whether the run was judged by the rate judge, or by the comparison with the run of one copy alone */
    judge_mode: "alone_comparison" | "rate_judge";
    /** Whether the run held the config's output belt (its hand section) */
    output_belt: boolean;
    /** Whether the run read the config's output lines */
    output_lines: boolean;
    /** The lanes the run laid out, by "belt/lane"; none on a run of the output belt alone */
    lanes: string[];
}

/** Where a judgement's figures come from (`SharedLaneJudgement.provenance`) */
export interface SharedLaneProvenance {
    runs: JudgedRunRecord[];
    /** For each loss, in the order of `losses`, the run it stood in (an index of `runs`); null where none is known */
    loss_runs: (number | null)[];
    /** The run whose evidence of the output lines the judgement keeps (`output_lines`), an index of `runs` */
    output_lines_run?: number;
    /** How each lane was laid out in the runs, by "belt/lane": one for each reading and layout, in the order they ran */
    row_layouts: Record<string, LaneRowLayout[]>;
}

/** The steps an assumed copy spacing put the copies at on one lane, in the runs of the copies (`SharedLaneJudgement.copy_steps`) */
interface CopyStepsOfLane {
    belt_id: number;
    lane: 1 | 2;
    steps_tiles: number[];
}

/** The steps of the layouts' rows that hold the takers of more than one copy at a step the config does not give, added to `steps` by "belt/lane" */
function noteAssumedSteps(steps: Map<string, { belt_id: number; lane: 1 | 2; tiles: Set<number> }>, layouts: readonly SharedLaneLayout[]): void {
    for (const row of layouts.flatMap(layout => layout.rows)) {
        // the step places the copies after the first: only a row with the takers of two or more copies on it used it
        if (row.step_stated || new Set(row.takers.map(taker => taker.copy)).size < 2) continue;
        const key = `${row.belt_id}/${row.lane}`;
        const known = steps.get(key) ?? { belt_id: row.belt_id, lane: row.lane, tiles: new Set<number>() };
        known.tiles.add(row.step_tiles);
        steps.set(key, known);
    }
}

/**
 * The cases of #733 the rate judge does not judge yet, which keep the comparison with a run of one copy alone:
 * - `part_copy`: a part copy's machine feeds a share of its takers, and a target for it is not settled;
 * - `fuel`: a machine burns fuel, and the fuel is not counted in the targets;
 * - `spoiling_item`: an item of the build spoils, or is consumed elsewhere, so a machine's target is not what it makes;
 * - `targets_unknown`: the target rates cannot be worked out;
 * - `no_taker_short`: a machine or an output inserter falls further behind at each doubling of the run and no taker is short
 *   of the run of one copy alone by more than one hand, so the loss cannot be named by its lane.
 * An output inserter that puts down one swing in a window cycle and two in the next is not a case of its own: a clock opens
 * the same windows in every window cycle, so such a pattern comes from the crafts (productivity makes them in bursts), and
 * the judge counts a copy's output over whole window cycles, the pattern's included. Where the span ends inside the
 * pattern, the copy is behind by at most the pattern's hands at every length: a band, which holds.
 */
export type RateJudgeOpenCase = "part_copy" | "fuel" | "spoiling_item" | "targets_unknown" | "no_taker_short";

/** What the output inserters of all the copies put down of the target's item in one run of the copies, over its judged span */
export interface CopiesMade {
    /** Items a second: the items over the span's ticks */
    items_per_second: number;
    /** The span, in window cycles */
    window_cycles: number;
}

/**
 * The lanes the copies share that the model leaves out because the build drops onto their belt, for the result to name
 * as not checked
 */
export function droppedOntoSharedLanes(config: Config): { belt_id: number; lane: 1 | 2 }[] {
    const facts = laneFactsOfConfig(config);
    const dropped = droppedOnto(config);
    return takenLanesOf(config).filter(({ belt_id, lane }) => dropped.has(belt_id) && facts.of(belt_id, lane).sharing === "shared"
        && takenTogether(config, belt_id, lane) && !takerSpacingUnknown(config, belt_id, lane));
}

/**
 * The spacing the check of the shared lanes puts the copies at on each lane they share, where the config does not give
 * `copy_offset`: the copy's length from its positions, or the width of a copy (`sharedLaneLayoutOf`). Empty where the
 * config gives it, where it has one copy, or no lane is shared.
 */
export function assumedCopySpacings(config: Config): { belt_id: number; lane: 1 | 2; tiles: number }[] {
    // the spacing places the copies after the first: a build of one copy has none to place, whatever its takers
    if (config.setpoint.copy_offset !== undefined || !(config.setpoint.copies > 1)) return [];
    const lanes = modelLanesOf(config).filter(lane => lane.shared);
    if (lanes.length === 0) return [];
    try {
        return sharedLaneLayoutOf(config, laidOutLanesOf(config, lanes)[0]).rows.map(row => ({ belt_id: row.belt_id, lane: row.lane, tiles: row.step_tiles }));
    } catch {
        return [];
    }
}

/**
 * The config with each lane of unknown end as one reading has it: a dead end in reading 0, an infinite end in reading 1.
 * A lane of known end is run as it is.
 */
function configUnder(config: Config, lanes: readonly ModelLane[], reading: number): Config {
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
function laidOutLanesOf(config: Config, lanes: readonly ModelLane[]): LaidOutLane[][] {
    const axis = rowAxisOf(config);
    const ways = lanes.every(lane => lane.flow !== null || lane.path_ordered) ? [axis] : [axis, { x: -axis.x, y: -axis.y }];
    return ways.map(way => lanes.map(({ belt_id, lane, shared, flow, path_ordered }) => ({ belt_id, lane, shared, flow: flow ?? (path_ordered ? axis : way) })));
}

/** The ticks from one enable window of the lane's takers opening to the next, and the window each tick belongs to */
interface LaneWindow { start: number; end: number }

/** The enable windows of a lane's takers as the lane sees them: theirs joined where they touch or overlap, by when they open */
function laneWindowsOf(ranges: readonly { start: number; end: number }[], window_cycle_ticks: number): LaneWindow[] {
    const joined: LaneWindow[] = [];
    for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
        const last = joined[joined.length - 1];
        if (last !== undefined && range.start <= last.end + 1) last.end = Math.max(last.end, range.end);
        else joined.push({ start: range.start, end: range.end });
    }
    // a window that runs over the end of the window cycle goes on at its beginning: it opens at its later part
    if (joined.length > 1 && joined[0].start === 0 && joined[joined.length - 1].end >= window_cycle_ticks - 1) {
        const first = joined.shift()!;
        joined[joined.length - 1].end = first.end;
    }
    return joined;
}

/** Ticks from window `k` opening to the next window opening */
function gapOf(windows: readonly LaneWindow[], k: number, window_cycle_ticks: number): number {
    return k + 1 < windows.length ? windows[k + 1].start - windows[k].start : windows[0].start + window_cycle_ticks - windows[k].start;
}

/** The window a tick of the window cycle belongs to: the last that opened at or before it, the last of the window cycle before the first */
function windowAt(windows: readonly LaneWindow[], position: number): number {
    let found = windows.length - 1;
    for (let k = 0; k < windows.length && windows[k].start <= position; k++) found = k;
    return found;
}

/**
 * The refill arithmetic of the lanes that carry one item of one belt (the rule #725 was found with): in each opening of an
 * enable window of their takers, every taker of every copy takes what the same inserter took in that opening in the run of
 * one copy; the lanes bring those items back at their supply rate. Whether they are back before the next window opens,
 * after every opening of the judged half; a refill exactly as long as the gap passes.
 */
function refillsInTime(rows: readonly LaneRow[], supply_per_second: Fraction, pickups: ReadonlyMap<string, readonly HandDropped[]>,
    item: ItemRef, clock_windows: SerializableClockWindows, window_cycle_ticks: number, from: number, last_tick: number): boolean {
    const takers = rows.flatMap(row => row.takers);
    const ids = [...new Set(takers.map(taker => taker.inserter_id))];
    const windows = laneWindowsOf(ids.flatMap(id => clock_windows[id] ?? [{ start: 0, end: Math.ceil(window_cycle_ticks) - 1 }]), window_cycle_ticks);
    if (windows.length === 0) return true;
    return fillAfterOpenings(takers, windows, supply_per_second, pickups, item, window_cycle_ticks, from, last_tick).every(it => it.in_time);
}

/**
 * The arithmetic of `refillsInTime` for each opening of the judged half, in the order the openings are first met: what
 * every taker of every copy takes in it, as ticks of the supply, against the ticks to the next window opening
 */
function fillAfterOpenings(takers: readonly LaneRow["takers"][number][], windows: readonly LaneWindow[], supply_per_second: Fraction,
    pickups: ReadonlyMap<string, readonly HandDropped[]>, item: ItemRef, window_cycle_ticks: number, from: number, last_tick: number): FillOfOpening[] {
    // what one inserter took in each opening, then summed over every taker of every copy
    const per_opening = new Map<string, number>();
    for (const taker of takers) {
        for (const pickup of pickups.get(taker.inserter_id) ?? []) {
            if (!sameItem(pickup.item, item)) continue;
            const k = windowAt(windows, pickup.tick % window_cycle_ticks);
            const opening = Math.floor((pickup.tick - windows[k].start) / window_cycle_ticks);
            const opens_at = opening * window_cycle_ticks + windows[k].start;
            if (opens_at < from || opens_at + gapOf(windows, k, window_cycle_ticks) > last_tick) continue;
            per_opening.set(`${opening}/${k}`, (per_opening.get(`${opening}/${k}`) ?? 0) + pickup.items);
        }
    }
    const per_tick = supply_per_second.divide(60);
    return [...per_opening].map(([key, items]) => {
        const k = Number(key.split("/")[1]);
        const refill = fraction(items).divide(per_tick), gap = gapOf(windows, k, window_cycle_ticks);
        const late = Number.isInteger(gap) ? refill.subtract(gap).get_numerator > 0 : refill.toDecimal() > gap;
        return { window: k, opens: windows[k].start, gap_ticks: gap, fill_ticks: refill.toDecimal(), in_time: !late };
    });
}

/** The fill of the lanes of one item of one belt, for the log: `fillAfterOpenings` by window, and whether all of it is in time */
function laneFillForLog(belt_id: number, rows: readonly LaneRow[], supply_per_second: Fraction, pickups: ReadonlyMap<string, readonly HandDropped[]>,
    item: ItemRef, clock_windows: SerializableClockWindows, window_cycle_ticks: number, from: number, last_tick: number) {
    const takers = rows.flatMap(row => row.takers);
    const ids = [...new Set(takers.map(taker => taker.inserter_id))];
    const windows = laneWindowsOf(ids.flatMap(id => clock_windows[id] ?? [{ start: 0, end: Math.ceil(window_cycle_ticks) - 1 }]), window_cycle_ticks);
    const lanes = rows.map(row => row.lane);
    if (windows.length === 0) return laneFillOf(belt_id, item, lanes, [], true);
    const openings = fillAfterOpenings(takers, windows, supply_per_second, pickups, item, window_cycle_ticks, from, last_tick);
    return laneFillOf(belt_id, item, lanes, openings, openings.every(it => it.in_time));
}

/** A map direction as a word: east, west, south or north */
function directionWord(flow: FlowDirection): string {
    return flow.x > 0 ? "east" : flow.x < 0 ? "west" : flow.y > 0 ? "south" : "north";
}

/** "1,234" */
const counted = (value: number) => value.toLocaleString("en-US");

/**
 * "The iron gear wheel lane ends in a dead end.", "Both lanes of the iron ore belt end in an infinite end.", or each lane with
 * its end where they differ
 */
function endsSentence(loss: Omit<SharedLaneLoss, "text">, build: BuildToName): string {
    const lanes = [{ lane: loss.lane, lane_end: loss.lane_end, run_as: loss.run_as }, ...loss.other_lanes ?? []];
    const end = (it: typeof lanes[number], many: boolean) => {
        const run_as = it.run_as === "dead_end" ? "a dead end" : "an infinite end";
        return it.lane_end === "unknown" ? `${many ? "have" : "has"} an unknown end. ${many ? "They are" : "It is"} checked as ${run_as}.` : `${many ? "end" : "ends"} in ${run_as}.`;
    };
    const named = (of: typeof lanes) => capitalized(lanesInSentence(of.map(it => ({ belt_id: loss.belt_id, lane: it.lane })), build));
    if (lanes.length > 1 && lanes.every(it => it.lane_end === lanes[0].lane_end && it.run_as === lanes[0].run_as)) {
        return `${named(lanes)} ${end(lanes[0], true)}`;
    }
    return lanes.map(it => `${named([it])} ${end(it, false)}`).join(" ");
}

/** "misses 3 of its 65 swings with iron gear wheel in 65 window cycles", with the swings that carry fewer items where there are */
function missedSwings(loss: Omit<SharedLaneLoss, "text">, item: string): string {
    const fewer = loss.short_swings > 0 ? `, and ${counted(loss.short_swings)} of the swings it makes ${loss.short_swings === 1 ? "carries" : "carry"} fewer items,` : "";
    return `misses ${counted(Math.max(0, loss.alone_swings - loss.swings))} of its ${counted(loss.alone_swings)} swings with ${item}${fewer} in ${loss.window_cycles} window cycles.`;
}

/**
 * "The advanced circuit lane ends in a dead end. The 6 copies take advanced circuit from it. When the belt flows east, copy 3
 * from the entry does not get sufficient items. Its inserter that takes advanced circuit and sulfur misses 70 of its 210 swings
 * with advanced circuit in 50 window cycles." At a join: "The side belt of copy 4 from the entry is full at its join onto the
 * output belt. Its output inserter waits for room in 84 of its 336 swings in 63 window cycles. It misses 42 of the 378 swings
 * its target needs." A loss is said in swings, not in items or crafts; a lane and an inserter by their items (entity-name.ts:
 * `build`, the config's). One fact a sentence; the game's names of items have no plural.
 */
export function describeSharedLaneLoss(loss: Omit<SharedLaneLoss, "text">, build: BuildToName = NO_BUILD): string {
    if (loss.output_line !== undefined && loss.join_full !== undefined) {
        const { held_hands, hands, target_swings } = loss.join_full;
        const copy = loss.copy > 1 ? ` of copy ${loss.copy}` : "";
        const place = loss.output_line.belt === undefined ? "the output lines" : `lane ${loss.lane} of belt ${loss.belt_id}`;
        const missed = Math.max(0, (target_swings ?? hands) - hands);
        return `Inserter ${loss.inserter_id}${copy} misses ${missed} ${missed === 1 ? "swing" : "swings"} on ${place}. `
            + `${held_hands} ${held_hands === 1 ? "hand waits" : "hands wait"} for room.`;
    }
    if (loss.join_full !== undefined && loss.on_output_belt === true) {
        // the output inserters of a copy together, in line on the output belt or on side belts: no taker, no entry
        const { held_hands, hands, target_swings } = loss.join_full;
        const missed = target_swings === undefined || target_swings <= hands ? ""
            : ` They miss ${counted(target_swings - hands)} of the ${counted(target_swings)} swings their target needs.`;
        return `The output belt has no room where the output inserters of ${loss.copies > 1 ? `copy ${loss.copy}` : "the build"} drop. `
            + `They wait for room in ${counted(held_hands)} of their ${counted(hands)} swings in ${loss.window_cycles} window cycles.${missed}`;
    }
    if (loss.join_full !== undefined) {
        const { held_hands, hands, target_swings } = loss.join_full;
        const missed = target_swings === undefined || target_swings <= hands ? ""
            : ` It misses ${counted(target_swings - hands)} of the ${counted(target_swings)} swings its target needs.`;
        return `The side belt of copy ${loss.copy} from the entry is full at its join onto the output belt. `
            + `Its output inserter waits for room in ${counted(held_hands)} of its ${counted(hands)} swings in ${loss.window_cycles} window cycles.${missed}`;
    }
    const item = textWords().item(loss.item);
    const them = loss.other_lanes === undefined ? "it" : "them";
    const inserter = inserterNameInText(loss.inserter_id, build);
    const waits = loss.side_belt_waits === undefined ? ""
        : ` Its output inserter also waits for room on its side belt in ${counted(loss.side_belt_waits.held_hands)} of its ${counted(loss.side_belt_waits.hands)} swings.`;
    if (loss.copies === 1) {
        return `${endsSentence(loss, build)} The build takes ${item} from ${them}. `
            + `When the belt flows ${directionWord(loss.flow)}, ${theName(inserter)} does not get sufficient items. It ${missedSwings(loss, item)}${waits}`;
    }
    return `${endsSentence(loss, build)} The ${loss.copies} copies take ${item} from ${them}. `
        + `When the belt flows ${directionWord(loss.flow)}, copy ${loss.copy} from the entry does not get sufficient items. `
        + `Its ${inserter} ${missedSwings(loss, item)}${waits}`;
}

/** The tick window cycle `k` of the clock starts in: the clock stands at 0 in the run's first tick */
const cycleStart = (k: number, window_cycle_ticks: number) => Math.ceil(k * window_cycle_ticks - 1e-9);

/** The hands put down from tick `from` up to, not including, tick `to` */
const handsIn = (hands: readonly HandDropped[], from: number, to: number) => hands.filter(hand => hand.tick >= from && hand.tick < to);

/** Items of the hands */
const itemsOf = (hands: readonly HandDropped[]) => hands.reduce((sum, hand) => sum + hand.items, 0);

/** What one taker of one copy put down short of the run of one copy, over the judged window cycles of one run of the copies */
interface Shortfall {
    /** Items short of the run of one copy */
    short: number;
    /** One hand of the taker for the lane's item */
    hand: number;
    loss: Omit<SharedLaneLoss, "text">;
    /** What the run shows beside the loss (`SharedLaneLossFacts`), the parts a later run adds left out */
    facts: SharedLaneLossFacts;
}

/** The run of one copy alone: what each taker put down, the run's last tick, and the hand of each taker for an item */
export interface AloneRun {
    recorders: Map<string, { hands: HandDropped[]; pickups: HandDropped[]; hand_ends: number[] }>;
    last_tick: number;
    handOf: (inserter_id: string, item: ItemRef) => number;
}

/**
 * Runs one copy alone, with a stock of each lane of its own, recording the takers named and the output inserters named
 * (`output_ids`: the copy's output swings alone, for a loss whose cause is the output belt); recorders change nothing in the run.
 * Through the run backend's hook above the seam (plan/run-backend.ts `aloneLaneRun`), given the run's seam input
 * (`clockSeamInputs`, the steps `runClockOnBuild` takes before the seam); with no backend installed, the run as it is.
 */
export function runAlone(under: Config, taker_ids: readonly string[], windows: Map<string, OpenRange[]>, window_cycle: WindowCycle,
    window_cycles: number, logger: Logger, output_ids: readonly string[] = []): AloneRun {
    const config: Config = { ...under, overrides: { ...under.overrides, derive_clock_windows: false } };
    const ids = [...new Set([...taker_ids, ...output_ids])];
    const [seam_config, options] = clockSeamInputs(config, windows, window_cycle, logger, {
        simulate_window_cycles: window_cycles, record_histories: false, factorio_states: false, align_fill: true,
    });
    return aloneLaneRun({ config: seam_config, options, ids, taker_ids });
}

/** One run of the copies, read over its judged window cycles: the takers short of the run of one copy, and what each copy made */
export interface RunOfCopies {
    shortfalls: Shortfall[];
    made: CopyMade[];
    /** The judged window cycles, from the tick `from` up to, not including, the tick `to` */
    from: number;
    to: number;
    /** The judged window cycles, by count */
    window_cycles: number;
    /** What each copy after the config's own holds, in order: every entity, or the ids of the entities a part copy holds */
    holds: SharedLaneLayout["copies"]["later"];
    /** Where the config states its output belt: by the copy (1 the config's own), the hands its side belt held in the span */
    join_full?: ReadonlyMap<number, JoinFull>;
    /** Where the config states its output belt: every copy's held hands and hands in the span, held or not */
    join_waits?: ReadonlyMap<number, JoinFull>;
    /** Where the config states its output belt: by the copy, its hands on the output belt in each window cycle of the span */
    output_swings?: ReadonlyMap<number, number[]>;
    /** Only where the maker log asked for it: the run as the log gives it, its count of losses left at 0 */
    for_log?: LoggedRun;
    /** Where the config's `output_lines` installed: their status and evidence over the judged window */
    output_lines?: OutputLinesEvidence;
    /** The core's member the evidence is read from, for the verdict's reading of it with the planned hands */
    lines_member?: unknown;
}

/** How the copies stand along a row in the run: `copy_offset`, else the length of a copy from the positions of the row's takers, else its width */
function spacingOf(config: Config, row: LaneRow): CopySpacing {
    if (row.step_stated) return "copy_offset";
    const takers = new Set(row.takers.map(taker => taker.inserter_id));
    const positioned = config.inserters.every((inserter, index) => !takers.has(EntityId.forInserter(inserter.id ?? index + 1).id) || inserter.position !== undefined);
    return positioned ? "copy_length" : "copy_width";
}

/**
 * The run of the copies as the log gives it: its span, and on each row the copies share the stacks they claim, from the
 * pickups of the run of one copy alone and the copies' reaches, with the motion of the lane at each copy's reach from
 * the record of the four conditions
 */
function loggedRunOf(under: Config, reading: number, layout: SharedLaneLayout, alone: AloneRun, clock_windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number, window_cycles: number, first_cycle: number, end_cycle: number): LoggedRun {
    const from = cycleStart(first_cycle, window_cycle_ticks), to = cycleStart(end_cycle, window_cycle_ticks);
    const claimed_stacks = layout.rows.filter(row => row.copies > 1).flatMap(row => {
        const belt = under.belts.find(it => it.id === row.belt_id)!;
        const item = belt.lanes[row.lane - 1].ingredient;
        if (item === null) return [];
        const ids = [...new Set(row.takers.map(taker => taker.inserter_id))];
        const phases = new Map(ids.map(id => [id, pickupPhasesOf(alone.recorders.get(id)?.pickups ?? [], item, from, to, window_cycle_ticks)] as const));
        return [claimedStacksOf({ row, item, spacing: spacingOf(under, row), tiles_per_tick: tilesPerTickOf(beltSpeedOf(belt.type)), window_cycle_ticks, phases,
            takers_without_windows: ids.filter(id => (clock_windows.get(id) ?? []).length === 0) })];
    });
    const flow = layout.rows[0]?.flow ?? { x: 0, y: 0 };
    return { reading, flow: [flow.x, flow.y], window_cycles, first_cycle, end_cycle, losses: 0, claimed_stacks };
}

/**
 * The takers of the copies that put down fewer items of their lane's item than the run of one copy alone, over the whole
 * window cycles of the clock in the second half of both runs, and what each copy's machines and output inserters made
 */
function shortfallsOf(under: Config, lanes: readonly ModelLane[], layout: SharedLaneLayout, alone: AloneRun, windows: Map<string, OpenRange[]>,
    window_cycle: WindowCycle, window_cycles: number, logger: Logger, ends: OutputEnds | null, for_log: { reading: number; errors: string[] } | null = null): RunOfCopies {
    return shortfallsSpanOf(under, lanes, layout, alone, windows, window_cycle, window_cycles, logger, ends, for_log).run;
}

/** A run of the copies as the judge reads it, and the last tick its judged span is read up to */
export interface CopiesSpan {
    run: RunOfCopies;
    last_tick: number;
}

/** `shortfallsOf`, with the last tick it judged up to */
export function shortfallsSpanOf(under: Config, lanes: readonly ModelLane[], layout: SharedLaneLayout, alone: AloneRun, windows: Map<string, OpenRange[]>,
    window_cycle: WindowCycle, window_cycles: number, logger: Logger, ends: OutputEnds | null, for_log: { reading: number; errors: string[] } | null = null): CopiesSpan {
    const taken = copyLaneTakes(under, windows, window_cycle, layout, window_cycles, logger, ends);
    return shortfallsViewOf(under, lanes, layout, alone, windows, windowCycleTicks(window_cycle), window_cycles, taken, for_log);
}

/** What `shortfallsOf` reads of a run of the copies that is over, from what its recorders kept (`copyLaneTakes`) */
function shortfallsViewOf(under: Config, lanes: readonly ModelLane[], layout: SharedLaneLayout, alone: AloneRun, windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number, window_cycles: number, taken: CopyLaneTakes, for_log: { reading: number; errors: string[] } | null): CopiesSpan {
    const facts = laneFactsOfConfig(under);
    const { takes, made, last_tick, output_belt, output_lines, stops, taker_hands } = taken;
    const last = Math.min(alone.last_tick, last_tick);
    const first_cycle = Math.ceil(last / 2 / window_cycle_ticks), end_cycle = Math.floor((last + 1) / window_cycle_ticks + 1e-9);
    const from = cycleStart(first_cycle, window_cycle_ticks), to = cycleStart(end_cycle, window_cycle_ticks);
    const holds = layout.copies.later;
    const join_full = output_belt === undefined ? undefined : joinFullOf(output_belt, from, to);
    const join_waits = output_belt === undefined ? undefined : joinWaitsOf(output_belt, from, to);
    const output_swings = output_belt === undefined ? undefined : outputSwingsOf(output_belt, first_cycle, end_cycle, window_cycle_ticks);
    const logged_run = for_log === null ? undefined
        : forLog(() => loggedRunOf(under, for_log.reading, layout, alone, windows, window_cycle_ticks, window_cycles, first_cycle, end_cycle), for_log.errors);
    const joins = { ...(join_full !== undefined && { join_full }), ...(join_waits !== undefined && { join_waits }), ...(output_swings !== undefined && { output_swings }),
        ...(logged_run !== undefined && { for_log: logged_run }), ...linesOver(under, output_lines, from, to) };
    const span = Math.max(0, end_cycle - first_cycle);
    if (end_cycle <= first_cycle) return { run: { shortfalls: [], made, from, to, window_cycles: span, holds, ...joins }, last_tick: last };
    // a taker that takes one item from both lanes of its belt has the same hands on both: a hand cannot be told by its lane,
    // so it makes one loss for the item, which names both lanes
    const by_taker = new Map<string, ItemMap<CopyLaneTake[]>>();
    const take_groups: CopyLaneTake[][] = [];
    for (const take of takes) {
        const key = `${take.copy}|${take.inserter_id}|${take.belt_id}`;
        const by_item = by_taker.get(key) ?? new ItemMap<CopyLaneTake[]>();
        const group = by_item.get(take.item);
        if (group === undefined) {
            const next = [take];
            by_item.set(take.item, next);
            take_groups.push(next);
        } else group.push(take);
        by_taker.set(key, by_item);
    }
    const shortfalls = take_groups.flatMap(([take, ...others]) => {
        const alone_hands = handsIn((alone.recorders.get(take.inserter_id)?.hands ?? []).filter(hand => sameItem(hand.item, take.item)), from, to);
        const hands = handsIn(take.hands, from, to);
        const alone_items = itemsOf(alone_hands), items = itemsOf(hands);
        if (items >= alone_items) return [];
        const hand = alone.handOf(take.inserter_id, take.item);
        const lane = lanes.find(it => it.belt_id === take.belt_id && it.lane === take.lane)!;
        const row = layout.rows.find(it => it.belt_id === take.belt_id && it.lane === take.lane)!;
        const runAs = (of: 1 | 2) => facts.of(take.belt_id, of).lane_end.kind === "dead_end" ? "dead_end" as const : "infinite" as const;
        const other_lanes = others.map(other => ({ lane: other.lane, lane_end: lanes.find(it => it.belt_id === other.belt_id && it.lane === other.lane)!.stated.kind,
            run_as: runAs(other.lane) }));
        const loss = { belt_id: take.belt_id, lane: take.lane, lane_end: lane.stated.kind, run_as: runAs(take.lane),
            ...(other_lanes.length > 0 && { other_lanes }), item: take.item,
            copies: lane.shared ? under.setpoint.copies : 1, copy: take.copy + 1,
            inserter_id: Number(take.inserter_id.slice("inserter:".length)), items, alone_items,
            swings: hands.length, alone_swings: alone_hands.length, short_swings: hands.filter(it => it.items < hand).length,
            window_cycles: end_cycle - first_cycle, flow: row.flow };
        const step_tiles = row.step_tiles;
        const taker = row.takers.find(it => it.copy === take.copy && it.inserter_id === take.inserter_id)!;
        const tiles_a_tick = tilesPerTickOf(beltSpeedOf(under.belts.find(belt => belt.id === take.belt_id)!.type));
        const of_taker = stops.find(it => it.copy === take.copy && it.inserter_id === take.inserter_id);
        const loss_facts: SharedLaneLossFacts = { hand, step_tiles, travel_ticks: step_tiles / tiles_a_tick,
            ...(of_taker !== undefined && missedSwingStops(of_taker, stops.filter(it => it.copy === take.copy - 1),
                alone.recorders.get(take.inserter_id)?.hands ?? [], taker_hands.get(`${take.copy}|${take.inserter_id}`) ?? [],
                { first_cycle, end_cycle, window_cycle_ticks, travel_ticks: step_tiles / tiles_a_tick, reach_ticks: taker.length_tiles / tiles_a_tick })) };
        return [{ short: alone_items - items, hand, loss, facts: loss_facts }];
    });
    return { run: { shortfalls, made, from, to, window_cycles: span, holds, ...joins }, last_tick: last };
}

/**
 * What the output inserters of all the copies put down of the target's item over the judged span of a run of the copies;
 * null where the span is empty or no output inserter is recorded
 */
function copiesMadeIn(run: RunOfCopies): CopiesMade | null {
    const outputs = run.made.filter(it => it.kind === "output_inserter");
    if (!(run.to > run.from) || outputs.length === 0) return null;
    const items = outputs.reduce((sum, { counts }) => counts.reduce((of, it) => it.tick >= run.from && it.tick < run.to ? of + it.amount : of, sum), 0);
    return { items_per_second: items / (run.to - run.from) * 60, window_cycles: run.window_cycles };
}

/**
 * The rate of the copies a judgement gives, of the runs the verdict judged by (one for each layout of the lanes and each
 * reading of an unknown lane end, the longer run where it was made), each with the losses that stood in it: of the runs
 * with a loss that stood, else of all, the one whose copies made the fewest items a second; the first of equals.
 * Undefined where no run has a rate.
 */
export function judgedCopiesMade(runs: readonly { made: CopiesMade | null; losses: number }[]): CopiesMade | undefined {
    const with_loss = runs.filter(it => it.losses > 0);
    const candidates = (with_loss.length > 0 ? with_loss : runs).flatMap(it => it.made === null ? [] : [it.made]);
    return candidates.reduce<CopiesMade | undefined>((low, it) => low === undefined || it.items_per_second < low.items_per_second ? it : low, undefined);
}

/** The window cycle a tick is in: the last that starts at or before it */
const cycleOf = (tick: number, window_cycle_ticks: number) => {
    let k = Math.floor(tick / window_cycle_ticks);
    while (k > 0 && cycleStart(k, window_cycle_ticks) > tick) k--;
    while (cycleStart(k + 1, window_cycle_ticks) <= tick) k++;
    return k;
};

/**
 * What stopped a taker's hand in the window cycles of the judged span in which it made fewer swings (hands of any of its
 * items) than the same inserter in the run of one copy alone: a window cycle with n fewer swings counts n missed swings,
 * each with what its stopped ticks show (`TakerStops`). An empty reach is the copy before's gap where a taker of that copy
 * took the held item the ticks an item takes from it to this copy before, within the ticks an item takes over the reach. Read from the records of the runs made; it makes no run.
 * With the counts, the same window cycle by window cycle (`TakerSwings`).
 */
function missedSwingStops(taker: TakerStops, before: readonly TakerStops[], alone_hands: readonly HandDropped[], hands: readonly HandDropped[],
    span: { first_cycle: number; end_cycle: number; window_cycle_ticks: number; travel_ticks: number; reach_ticks: number }): { stops: MissedSwingStops; swings: TakerSwings } {
    const { first_cycle, end_cycle, window_cycle_ticks, travel_ticks, reach_ticks } = span;
    const perCycle = (ticks: readonly number[]) => {
        const counts = new Map<number, number>();
        for (const tick of ticks) {
            const k = cycleOf(tick, window_cycle_ticks);
            if (k >= first_cycle && k < end_cycle) counts.set(k, (counts.get(k) ?? 0) + 1);
        }
        return counts;
    };
    const alone = perCycle(alone_hands.map(it => it.tick)), copies = perCycle(hands.map(it => it.tick));
    const missed_cycles: MissedInWindowCycle[] = [];
    const stopped = new Map<number, StoppedTick[]>();
    for (const it of taker.stopped) {
        const k = cycleOf(it.tick, window_cycle_ticks);
        if (k >= first_cycle && k < end_cycle) stopped.set(k, [...stopped.get(k) ?? [], it]);
    }
    const fromBefore = (it: StoppedTick) => before.some(other => (other.pickups.get(it.item) ?? []).some(pickup => Math.abs(it.tick - pickup - travel_ticks) <= reach_ticks));
    const found: MissedSwingStops = { missed: 0, lane_empty: 0, gap_from_copy_before: 0, machine_full: 0, both: 0, neither: 0, lane_items: [], gap_items: [] };
    const items = new ItemSet(), gap_items = new ItemSet();
    for (let k = first_cycle; k < end_cycle; k++) {
        const fewer = (alone.get(k) ?? 0) - (copies.get(k) ?? 0);
        if (fewer <= 0) continue;
        const of_cycle = stopped.get(k) ?? [];
        const empty = of_cycle.filter(it => it.stop === "lane_empty");
        const full = of_cycle.some(it => it.stop === "machine_full");
        empty.forEach(it => items.add(it.item));
        found.missed += fewer;
        if (empty.length > 0) found.lane_empty += fewer;
        const gaps = empty.filter(fromBefore);
        gaps.forEach(it => gap_items.add(it.item));
        if (gaps.length > 0) found.gap_from_copy_before += fewer;
        if (full) found.machine_full += fewer;
        if (empty.length > 0 && full) found.both += fewer;
        if (empty.length === 0 && !full) found.neither += fewer;
        const cause: MissedSwingCause = gaps.length > 0 ? (full ? "both" : "gap") : full ? "full" : "neither";
        missed_cycles.push({ window_cycle: k - first_cycle + 1, missed: fewer, cause, lane_empty: empty.length > 0 });
    }
    found.lane_items = [...items];
    found.gap_items = [...gap_items];
    const alone_by_cycle = Array.from({ length: Math.max(0, end_cycle - first_cycle) }, (_, i) => alone.get(first_cycle + i) ?? 0);
    return { stops: found, swings: { items: [...new ItemSet(alone_hands.flatMap(it => it.item === null ? [] : [it.item]))], alone: alone_by_cycle, missed: missed_cycles } };
}

/**
 * The config with each output inserter dropping on a tile of its own: the run of the copies as it was before the output belt,
 * with neither the hand section (`output_belt`) nor the output lines (`output_lines`)
 */
function withoutOutputBelt(config: Config): Config {
    const { output_belt: _output_belt, output_lines: _output_lines, ...without } = config as Config & { output_lines?: unknown };
    return without as Config;
}

/** The config's `output_lines` as the reader routes by them, where it states them with lines */
function routingOf(config: Config): OutputLinesRouting | undefined {
    const section = (config as Config & { output_lines?: OutputLinesRouting }).output_lines;
    return section !== undefined && Array.isArray(section.lines) ? section : undefined;
}

/** The output lines' evidence over `[from, to)`, where the core gave their member, routed by the config's lines */
function linesOver(config: Config, output_lines: unknown, from: number, to: number): { output_lines?: OutputLinesEvidence; lines_member?: unknown } {
    if (output_lines === undefined || output_lines === null) return {};
    const section = routingOf(config);
    return { output_lines: outputLinesEvidenceOf(output_lines, [from, to], section === undefined ? {} : { section }), lines_member: output_lines };
}

/** Whether the output lines installed in a run: a drop of them has the status `graph` */
function linesInstalled(run: RunOfCopies): boolean {
    return run.output_lines?.statuses.some(it => it.status === "graph") === true;
}

/** `deliveredRunOf` of each run read so far: a run is read once for each end, and never changed */
const delivered_runs = new WeakMap<RunOfCopies, RunOfCopies>();

/**
 * The run as its output lines deliver: each output inserter's items of a hand that met a queue (`queuedHandsOf`) counted at
 * the tick the hand crossed its merges, not at its puts, and not at all where it had not crossed by the judged window's end;
 * the items of a hand that met no queue at their puts (free travel). The run as it is where no line installed. Made once
 * for each run, with the queued hands gathered once by inserter and copy.
 */
export function deliveredRunOf(run: RunOfCopies): RunOfCopies {
    if (run.lines_member === undefined || !linesInstalled(run)) return run;
    const known = delivered_runs.get(run);
    if (known !== undefined) return known;
    const queued = queuedHandsOf(run.lines_member, run.to);
    // each put of a queued hand, by inserter and copy, to the tick its hand crossed
    const crossings = new Map<string, Map<number, number | null>>();
    for (const hand of queued.filter(it => it.puts.length > 0)) {
        const key = `${hand.inserter}|${hand.copy}`;
        const crossing = crossings.get(key) ?? new Map<number, number | null>();
        for (const put of hand.puts) crossing.set(put, hand.crossed);
        crossings.set(key, crossing);
    }
    const delivered = crossings.size === 0 ? run : { ...run, made: run.made.map(entry => {
        const crossing = entry.kind === "output_inserter" ? crossings.get(`${entry.id}|${entry.copy + 1}`) : undefined;
        if (crossing === undefined) return entry;
        const counts = entry.counts.flatMap(it => {
            if (!crossing.has(it.tick)) return [it];
            const at = crossing.get(it.tick)!;
            return at === null ? [] : [{ tick: at, amount: it.amount }];
        }).sort((a, b) => a.tick - b.tick);
        return { ...entry, counts };
    }) };
    delivered_runs.set(run, delivered);
    return delivered;
}

/**
 * One run of the copies, read over the whole window cycles of the second half of the run: every copy of `layout` built, on
 * the lanes of its rows (none for a run on the output belt alone), each output inserter putting its stacks onto the output
 * belt where `config` states it, else on a tile of its own; what each copy's machines and output inserters made, and its
 * hands on the output belt. It makes no run of one copy alone, so it finds no taker short.
 */
function copiesRunOf(config: Config, layout: SharedLaneLayout, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle, window_cycles: number,
    logger: Logger, ends: OutputEnds | null): RunOfCopies {
    return copiesSpanOf(config, layout, windows, window_cycle, window_cycles, logger, ends).run;
}

/** `copiesRunOf`, with the last tick it judged up to */
export function copiesSpanOf(config: Config, layout: SharedLaneLayout, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle, window_cycles: number,
    logger: Logger, ends: OutputEnds | null): CopiesSpan {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    // through the run backend's hook above the seam (plan/run-backend.ts `copiesSpanRun`); with none installed, the run as it is
    return copiesSpanRun(copiesSpanSeamInput(config, windows, window_cycle, layout, window_cycles, logger),
        (made, last_tick, output_belt, output_lines) => ({ run: copiesViewOf(config, layout, made, last_tick, window_cycle_ticks, output_belt, output_lines), last_tick }));
}

/** What `copiesRunOf` reads of a run of the copies whose last tick so far is `last_tick` */
function copiesViewOf(config: Config, layout: SharedLaneLayout, made: CopyMade[], last_tick: number, window_cycle_ticks: number, output_belt: OutputBeltRun | undefined,
    output_lines: unknown): RunOfCopies {
    const first_cycle = Math.ceil(last_tick / 2 / window_cycle_ticks), end_cycle = Math.floor((last_tick + 1) / window_cycle_ticks + 1e-9);
    const from = cycleStart(first_cycle, window_cycle_ticks), to = cycleStart(end_cycle, window_cycle_ticks);
    return { shortfalls: [], made, from, to, window_cycles: Math.max(0, end_cycle - first_cycle), holds: layout.copies.later,
        ...(output_belt !== undefined && { join_full: joinFullOf(output_belt, from, to), join_waits: joinWaitsOf(output_belt, from, to),
            output_swings: outputSwingsOf(output_belt, first_cycle, end_cycle, window_cycle_ticks) }), ...linesOver(config, output_lines, from, to) };
}

/**
 * The rate judge's runs of the copies on one layout (`judgedByRate`) as one run from tick 0 of four times the long run's
 * window cycles. At the end of the long run's window cycles, and of twice as many, it is read as a run of that length
 * (`copiesSpanOf`) and goes on only where `goOn` says so. Where it runs to its end, it is read as `shortfallsSpanOf` reads its
 * run, against the run of one copy alone that `aloneOf` gives then. Recorders change nothing in a run, and nothing before
 * an end reads how long the run is: each reading is that of a run made for its own window cycles. An end is where such a
 * run has run its last tick, the repeat of its stability check included (`go_on_at`). A run stopped at an end runs that
 * repeat on as it ends, and its recorders record it, so each reading at an end is made when the run is asked there.
 */
export function ladderRunOf(under: Config, lanes: readonly ModelLane[], layout: SharedLaneLayout, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle,
    window_cycles: number, logger: Logger, ends: OutputEnds | null, for_log: { reading: number; errors: string[] } | null,
    goOn: (run: RunOfCopies, multiple: 1 | 2) => boolean, aloneOf: () => AloneRun): { spans: CopiesSpan[]; four?: CopiesSpan & { alone: AloneRun } } {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    const end_counts = [window_cycles, 2 * window_cycles];
    const judge = (span: CopiesSpan, count: number) => goOn(span.run, count === window_cycles ? 1 : 2);
    // through the run backend's hook above the seam (plan/run-backend.ts `ladderLaneRun`); with none installed, the run as it is
    return ladderLaneRun<CopiesSpan, CopiesSpan & { alone: AloneRun }>({
        input: () => ladderSeamInput(under, windows, window_cycle, layout, 4 * window_cycles, logger, { window_cycles: end_counts, stop_at: null }),
        window_cycles: end_counts,
        // a config's output belt: its hands done by the end's tick, from the core's `copies` member (run-backend.ts `ladderCoreCalls`)
        spanOf: (made, last_tick, output_belt, output_lines) => ({ run: copiesViewOf(under, layout, made, last_tick, window_cycle_ticks, output_belt, output_lines), last_tick }),
        fourOf: taken => {
            const alone = aloneOf();
            return { ...shortfallsViewOf(under, lanes, layout, alone, windows, window_cycle_ticks, 4 * window_cycles, taken, for_log), alone };
        },
    }, judge);
}

/** Items of the target's item that copy `copy`'s output inserters put down over the judged window cycles of `run` */
function outputItemsOf(run: RunOfCopies, copy: number): number {
    return run.made.filter(it => it.copy + 1 === copy && it.kind === "output_inserter")
        .reduce((sum, { counts }) => counts.reduce((of, it) => it.tick >= run.from && it.tick < run.to ? of + it.amount : of, sum), 0);
}

/**
 * Judges a clock on the output belt alone, for a build that states its output belt and whose copies share no lane the check
 * runs (`modelLanesOf` is empty). One run holds every copy, each output inserter putting its stacks onto the output belt
 * (output-belt-run.ts). A copy's output inserter that is behind its target rate there by more than one hand
 * (`behindTargetIn`) is a loss where the output belt is the cause: the same run with each output inserter on a tile of its
 * own, made only then, has it behind by more than one hand less (`joinIsTheCause`). The loss is one for each copy, named by its
 * output inserter furthest behind, with the swings of the copy's output inserters and those that waited for room
 * (`join_full`). A build of a part copy is not run: the layout of a part copy comes from the lanes it shares.
 */
function judgedOnOutputBelt(config: Config, clock_windows: SerializableClockWindows, window_cycle: WindowCycle, logger: Logger): SharedLaneJudgement {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    const copies = config.setpoint.copies;
    if (!Number.isInteger(copies)) throw new Error(`the copies share no lane, and the output belt is not run with a part copy (${copies} copies)`);
    const build = buildToNameOf(config);
    const windows = new Map(Object.entries(clock_windows).map(([id, ranges]) => [id, ranges.map(range => OpenRange.from(range.start, range.end))] as const));
    const window_cycles = longRunWindowCyclesOf(window_cycle_ticks, undefined, typeof window_cycle === "number" ? undefined : window_cycle);
    const ends = outputEndsOf(config);
    const rates = ends === null ? null : targetRatesOf(config, ends);
    if (ends === null || rates === null) throw new Error("the target rates of the output inserters cannot be worked out, so the output belt cannot be judged");
    const layout: SharedLaneLayout = { rows: [], copies: { later: Array.from({ length: copies - 1 }, () => "whole" as const) } };
    const run = copiesRunOf(config, layout, windows, window_cycle, window_cycles, logger, ends);
    // a clock is never taken to hold on a run with nothing judged
    if (!(run.to > run.from)) throw new Error("the run of the output belt has no whole window cycle to judge");
    // output lines of which no component installed: judged as a build with no output belt is, with their statuses
    if (config.output_belt === undefined && !linesInstalled(run)) {
        return { losses: [], fast_check_passes: true, simulated: false, longer_run: false, lanes: [], ...(run.output_lines !== undefined && { output_lines: run.output_lines }) };
    }
    let reference: RunOfCopies | undefined;
    const referenceOf = () => reference ??= copiesRunOf(withoutOutputBelt(config), layout, windows, window_cycle, window_cycles, logger, ends);
    const { losses, lines: output_lines } = config.output_belt === undefined
        ? judgedWithLines(config, run, [], referenceOf, rates, ends.item, window_cycle_ticks)
        : { lines: undefined, losses: handJoinCausedBehind(run, referenceOf, rates).map(behind =>
            outputBeltLossOf(config, run, referenceOf(), rates, ends.item, behind, window_cycle_ticks)) };
    const found = losses.map(({ loss, facts }) => ({ loss: { ...loss, text: describeSharedLaneLoss(loss, build) }, facts }));
    const copies_made = judgedCopiesMade([{ made: copiesMadeIn(run), losses: found.length }]);
    const provenance: SharedLaneProvenance = { runs: [{ reading: 0, layout_index: 0, window_cycles: run.window_cycles, judged_window: [run.from, run.to],
        judge_mode: "alone_comparison", output_belt: config.output_belt !== undefined, output_lines: run.output_lines !== undefined, lanes: [] }],
        loss_runs: found.map(() => 0), ...(output_lines !== undefined && { output_lines_run: 0 }), row_layouts: {} };
    return { losses: found.map(it => it.loss), loss_facts: found.map(it => it.facts), fast_check_passes: true, simulated: true, longer_run: false, lanes: [], provenance,
        ...(run.join_waits !== undefined && run.join_waits.size > 0 && { join_waits: [...run.join_waits].sort(([a], [b]) => a - b).map(([copy, waits]) => ({ copy, ...waits })) }),
        ...(copies_made !== undefined && { copies_made }), ...(output_lines !== undefined && { output_lines }) };
}

/**
 * The loss of copy `behind.copy` on the output belt or its output lines, named by its output inserter furthest behind
 * (`behind`), against the run with each output inserter on a tile of its own (`reference`)
 */
function outputBeltLossOf(config: Config, run: RunOfCopies, reference: RunOfCopies, rates: TargetRates, item: ItemRef, behind: BehindTarget,
    window_cycle_ticks: number, miss?: NonNullable<OutputLinesEvidence["misses"]>[number]): { loss: Omit<SharedLaneLoss, "text">; facts: SharedLaneLossFacts } {
    const index = config.inserters.findIndex((inserter, at) => (inserter.id ?? at + 1) === behind.id);
    const sink = config.inserters[index].sink;
    const belt = config.belts.find(it => sink.type === "belt" && it.id === sink.id) ?? config.belts.find(it => it.lanes.some(lane => sameItem(lane.ingredient, item)))!;
    const lane = (miss?.lane ?? (belt.lanes.findIndex(it => sameItem(it.ingredient, item)) + 1 || 1)) as 1 | 2;
    const hand = rates.output_inserters.get(behind.id)!.hand;
    // the two runs can end at other ticks, so their judged spans differ: the run on tiles of their own over the span of
    // the run on the output belt, at its rate
    const span = (it: RunOfCopies) => it.to - it.from;
    const items = miss === undefined ? outputItemsOf(run, behind.copy) : behind.made;
    const reference_items = miss === undefined ? outputItemsOf(reference, behind.copy) : (howFarBehind(reference, rates)
        .find(it => it.copy === behind.copy && it.kind === "output_inserter" && it.id === behind.id)?.made ?? 0);
    const alone_items = span(reference) > 0 ? Math.round(reference_items / span(reference) * span(run)) : 0;
    const swings = Math.round(items / hand);
    const target_swings = miss === undefined ? targetSwingsOf(run, rates, behind.copy) : Math.round(behind.target / hand);
    const made = miss === undefined ? run.output_swings?.get(behind.copy) : undefined;
    const gives = targetSwingsInCycleOf(run, rates, behind.copy, window_cycle_ticks);
    const loss: Omit<SharedLaneLoss, "text"> = { belt_id: miss?.belt ?? belt.id, lane, lane_end: "infinite", run_as: "infinite", item, copies: config.setpoint.copies, copy: behind.copy,
        inserter_id: behind.id, items, alone_items, swings, alone_swings: Math.round(alone_items / hand), short_swings: 0,
        window_cycles: run.window_cycles, flow: { x: 0, y: 0 }, behind, on_output_belt: true,
        ...(miss !== undefined && { output_line: miss }),
        // the swings of all the copy's output inserters, of which those its side belts or drop tiles held
        join_full: { held_hands: miss === undefined ? (run.join_waits?.get(behind.copy)?.held_hands ?? 0)
            : (run.output_lines?.waits.filter(it => it.inserter === miss.inserter && it.copy === miss.copy).length ?? 0), hands: swings, ...(target_swings !== undefined && { target_swings }) } };
    const facts: SharedLaneLossFacts = { hand, step_tiles: 0, travel_ticks: 0, alone_output_swings: Math.round(alone_items / hand),
        ...(made !== undefined && gives !== undefined && { output_swings: { made, gives } }) };
    return { loss, facts };
}

/**
 * The output lines' evidence of a judged run, read by the general reader (`outputLinesEvidenceOf`) with the config's lines,
 * the target rates (each terminal's planned hands) and the keys missed: each output inserter of a copy behind its target by
 * more than one hand beyond the run without the output lines (`joinIsTheCause`, the run made only where one is behind). Its
 * misses are null where the lines did not install or no run without them can be made.
 */
export function linesJudgedIn(config: Config, run: RunOfCopies, reference: (() => RunOfCopies) | undefined, rates: TargetRates | null): OutputLinesEvidence | undefined {
    if (run.output_lines === undefined || run.lines_member === undefined) return run.output_lines;
    const section = routingOf(config);
    const judged = reference !== undefined && rates !== null && linesInstalled(run);
    const graph = new Set(run.output_lines.statuses.filter(it => it.status === "graph").map(it => `${it.inserter}/${it.copy}`));
    const behind = judged ? behindTargetIn(deliveredRunOf(run), rates).filter(it => it.kind === "output_inserter" && graph.has(`${it.id}/${it.copy}`)) : [];
    const missed = !judged ? undefined : behind.length === 0 ? [] : behind.filter(it => joinIsTheCause(it, reference(), rates)).map(it => ({ inserter: it.id, copy: it.copy }));
    return outputLinesEvidenceOf(run.lines_member, [run.from, run.to], {
        ...(section !== undefined && { section }), ...(rates !== null && { rateOf: (id: number) => rates.output_inserters.get(id) }), ...(missed !== undefined && { missed }),
    });
}

/** The copies whose side belt held a hand of their output inserter from tick `from` up to, not including, `to` */
function joinFullOf(output_belt: OutputBeltRun, from: number, to: number): Map<number, JoinFull> {
    const full = new Map<number, JoinFull>();
    for (const [copy, hands] of output_belt.hands) {
        const in_span = hands.filter(hand => hand.arrival >= from && hand.arrival < to);
        const held_hands = in_span.filter(hand => output_belt.held(hand)).length;
        if (held_hands > 0) full.set(copy, { held_hands, hands: in_span.length });
    }
    return full;
}

/** Every copy's hands on the output belt from tick `from` up to, not including, `to`, and those its side belt held */
function joinWaitsOf(output_belt: OutputBeltRun, from: number, to: number): Map<number, JoinFull> {
    const waits = new Map<number, JoinFull>();
    for (const [copy, hands] of output_belt.hands) {
        const in_span = hands.filter(hand => hand.arrival >= from && hand.arrival < to);
        waits.set(copy, { held_hands: in_span.filter(hand => output_belt.held(hand)).length, hands: in_span.length });
    }
    return waits;
}

/** Every copy's hands on the output belt in each window cycle from `first_cycle` up to, not including, `end_cycle`, by the tick they come */
function outputSwingsOf(output_belt: OutputBeltRun, first_cycle: number, end_cycle: number, window_cycle_ticks: number): Map<number, number[]> {
    const swings = new Map<number, number[]>();
    for (const [copy, hands] of output_belt.hands) {
        const counts = Array.from({ length: Math.max(0, end_cycle - first_cycle) }, () => 0);
        for (const hand of hands) {
            const k = cycleOf(hand.arrival, window_cycle_ticks);
            if (k >= first_cycle && k < end_cycle) counts[k - first_cycle]++;
        }
        swings.set(copy, counts);
    }
    return swings;
}

/** The output inserters of a config and the item of its target (target-ends.ts); null where they cannot be worked out */
function outputEndsOf(config: Config): OutputEnds | null {
    try {
        const registry = createEntityRegistryFromConfig(config);
        const target = targetItemOf(config.setpoint);
        const inserter_ids = new Set(targetMachinesOf(target, registry).flatMap(machine => targetInsertersOf(machine, target, registry).map(inserter => inserter.entity_id.number)));
        return { item: target.item, inserter_ids };
    } catch {
        return null;
    }
}

/** One inserter that takes from a machine, and the hands it moves in one output cycle of one copy */
interface MachineTaker {
    inserter_id: string;
    transfers: number;
}

/**
 * The target rates of one copy: crafts a second of each machine, and items of the target a second of each output inserter,
 * with its hand; and the takers of each machine, with their transfers
 */
export interface TargetRates {
    crafts_per_second: ReadonlyMap<number, number>;
    output_inserters: ReadonlyMap<number, { items_per_second: number; hand: number }>;
    /** The inserters that take from each machine, by the config's machine number */
    takers: ReadonlyMap<number, readonly MachineTaker[]>;
}

/**
 * The target rates of one copy of the config: each machine's from the planner's at-target rates (`computeMachineTargetRates`)
 * over what one of its crafts makes of its main product, and each output inserter's from the output cycle's transfers of the
 * target's item. Null where the planner cannot work them out.
 */
export function targetRatesOf(config: Config, ends: OutputEnds): TargetRates | null {
    try {
        const traits = traitsOf(config);
        const crafts_per_second = new Map(computeMachineTargetRates(config).map(rate => [rate.machine_id,
            rate.output_rate_per_second / traitsOfMachine(traits, EntityId.forMachine(rate.machine_id).id).yield.results[0].expected_per_craft]));
        const registry = createEntityRegistryFromConfig(config);
        const cycle = OutputCyclePlan.forRates(TargetProductionRate.fromConfig(config.setpoint), registry, config);
        const seconds = cycle.total_duration_ticks.divide(60);
        const output_inserters = new Map<number, { items_per_second: number; hand: number }>();
        // the machine each inserter of the config takes from, by the inserter's id
        const source_machines = new Map(config.inserters.flatMap((inserter, index) => inserter.source.type === "machine"
            ? [[EntityId.forInserter(inserter.id ?? index + 1).id, inserter.source.id] as const] : []));
        const takers = new Map<number, MachineTaker[]>();
        for (const transfer of cycle.entity_transfer_map.values()) {
            const number = transfer.entity.entity_id.number;
            if (!Entity.isInserter(transfer.entity)) continue;
            const machine = source_machines.get(transfer.entity.entity_id.id);
            if (machine !== undefined) {
                takers.set(machine, [...takers.get(machine) ?? [], { inserter_id: transfer.entity.entity_id.id, transfers: transfer.total_transfer_count.toDecimal() }]);
            }
            if (!ends.inserter_ids.has(number)) continue;
            const of_target = transfer.item_transfers.find(it => sameItem(it.item_name, ends.item));
            if (of_target === undefined) continue;
            const hand = handOfItem(traits, transfer.entity.entity_id.id, ends.item);
            output_inserters.set(number, { items_per_second: of_target.transfer_count.multiply(hand).divide(seconds).toDecimal(), hand });
        }
        return { crafts_per_second, output_inserters, takers };
    } catch {
        return null;
    }
}

/** The rounding of a float rate times a span, below which a figure counts as on its target: not an allowance */
const ROUNDING = 1e-9;

/**
 * The share of a whole copy's target that a machine of a copy is held to: all of it for a whole copy; for a part copy, the
 * share of the machine's takers' transfers that the part copy holds. A machine that no inserter takes from, or whose
 * takers move nothing in the output cycle, is held to all of it.
 */
function machineShareOf(holds: "whole" | ReadonlySet<string>, takers: readonly MachineTaker[] | undefined): number {
    if (holds === "whole" || takers === undefined) return 1;
    const all = takers.reduce((sum, taker) => sum + taker.transfers, 0);
    if (!(all > 0)) return 1;
    return takers.reduce((sum, taker) => holds.has(taker.inserter_id) ? sum + taker.transfers : sum, 0) / all;
}

/**
 * The machines of every copy behind their target rate by more than one craft, and the output inserters of every copy
 * behind theirs by more than one hand, over the judged window cycles of one run of the copies; the furthest behind first.
 * A part copy's machine is held to the whole copy's target times the share of the machine's takers' transfers that the
 * part copy holds (`machineShareOf`): a machine of which it holds two of four equal takers is held to half. An output
 * inserter of a part copy is held to its own target, as one of a whole copy.
 */
export function behindTargetIn(run: RunOfCopies, rates: TargetRates): BehindTarget[] {
    return howFarBehind(run, rates).filter(it => it.behind > 1 + ROUNDING).sort((a, b) => b.behind - a.behind);
}

/** How far each machine and output inserter of every copy is behind its target over the judged window cycles, ahead or not */
function howFarBehind(run: RunOfCopies, rates: TargetRates): BehindTarget[] {
    const seconds = (run.to - run.from) / 60;
    return run.made.flatMap(({ copy, kind, id, counts }): BehindTarget[] => {
        const made = counts.reduce((sum, it) => it.tick >= run.from && it.tick < run.to ? sum + it.amount : sum, 0);
        if (kind === "machine") {
            const rate = rates.crafts_per_second.get(id);
            if (rate === undefined) return [];
            const target = rate * seconds * machineShareOf(copy === 0 ? "whole" : run.holds[copy - 1] ?? "whole", rates.takers.get(id));
            return [{ copy: copy + 1, kind, id, made, target, behind: target - made }];
        }
        const output = rates.output_inserters.get(id);
        if (output === undefined) return [];
        const target = output.items_per_second * seconds;
        return [{ copy: copy + 1, kind, id, made, target, behind: (target - made) / output.hand }];
    });
}

/** The grain of the rate judge: one craft of a machine, one hand of an output inserter (ruling 258's unit, not set on any clock) */
const RATE_GRAIN = 1 + ROUNDING;

/** The case of #733 a build is, of those the rate judge can tell before a run (`RateJudgeOpenCase`); null where it is none */
export function rateOpenCaseOfBuild(config: Config): RateJudgeOpenCase | null {
    const ends = outputEndsOf(config);
    return rateOpenCaseOf(config, ends === null ? null : targetRatesOf(config, ends));
}

function rateOpenCaseOf(config: Config, rates: TargetRates | null): RateJudgeOpenCase | null {
    if (!Number.isInteger(config.setpoint.copies)) return "part_copy";
    if (rates === null || rates.output_inserters.size === 0) return "targets_unknown";
    const registry = createEntityRegistryFromConfig(config);
    if (registry.getAll().some(entity => Entity.isMachine(entity) && entity.fuel_slot !== undefined)) return "fuel";
    if (lossLimitOf(registry) !== null) return "spoiling_item";
    return null;
}

/** The machines and output inserters of a run, by copy, kind and id */
const behindKey = (it: { copy: number; kind: string; id: number }) => `${it.copy}|${it.kind}|${it.id}`;

/**
 * What the rate judge reads of one run of the copies: each machine of each copy against its target (`howFarBehind`), and
 * the output inserters of each copy together against the sum of their targets, in hands of the largest of them, named by
 * the first. A clock can give one output inserter of a machine the hands another's target counts (two output inserters
 * into one chest): a copy's output is judged over all of them, never inserter by inserter.
 */
export function rateBehind(run: RunOfCopies, rates: TargetRates): BehindTarget[] {
    const each = howFarBehind(run, rates);
    const outputs = new Map<number, { id: number; made: number; target: number; hand: number }>();
    for (const it of each.filter(it => it.kind === "output_inserter")) {
        const hand = rates.output_inserters.get(it.id)!.hand;
        const known = outputs.get(it.copy);
        outputs.set(it.copy, known === undefined ? { id: it.id, made: it.made, target: it.target, hand }
            : { id: Math.min(known.id, it.id), made: known.made + it.made, target: known.target + it.target, hand: Math.max(known.hand, hand) });
    }
    return [...each.filter(it => it.kind === "machine"),
        ...[...outputs].map(([copy, it]): BehindTarget => ({ copy, kind: "output_inserter", id: it.id, made: it.made, target: it.target, behind: (it.target - it.made) / it.hand }))];
}

/**
 * The machines and output inserters whose behind side grew from `before` to `after` by more than the grain, and that are
 * behind by more than the grain in `after`: the behind side only, so a machine that runs ahead as its stock fills never counts
 */
export function growing(before: readonly BehindTarget[], after: readonly BehindTarget[]): BehindTarget[] {
    const was = new Map(before.map(it => [behindKey(it), it.behind] as const));
    return after.filter(it => it.behind > RATE_GRAIN && it.behind - (was.get(behindKey(it)) ?? 0) > RATE_GRAIN);
}

/**
 * The hands that the target rates of copy `copy`'s output inserters put down over the judged window cycles of `run`, to the
 * nearest whole hand; undefined where the copy has no output inserter with a target
 */
function targetSwingsOf(run: RunOfCopies, rates: TargetRates, copy: number): number | undefined {
    const seconds = (run.to - run.from) / 60;
    const of_copy = run.made.filter(it => it.copy + 1 === copy && it.kind === "output_inserter").flatMap(it => {
        const output = rates.output_inserters.get(it.id);
        return output === undefined ? [] : [output.items_per_second * seconds / output.hand];
    });
    return of_copy.length === 0 ? undefined : Math.round(of_copy.reduce((sum, it) => sum + it, 0));
}

/**
 * The hands that the target rates of copy `copy`'s output inserters put down in one window cycle, to the ninth decimal place;
 * undefined where the copy has no output inserter with a target
 */
function targetSwingsInCycleOf(run: RunOfCopies, rates: TargetRates, copy: number, window_cycle_ticks: number): number | undefined {
    const of_copy = run.made.filter(it => it.copy + 1 === copy && it.kind === "output_inserter").flatMap(it => {
        const output = rates.output_inserters.get(it.id);
        return output === undefined ? [] : [output.items_per_second * window_cycle_ticks / 60 / output.hand];
    });
    return of_copy.length === 0 ? undefined : Math.round(of_copy.reduce((sum, it) => sum + it, 0) * 1e9) / 1e9;
}

/**
 * The output inserter that names each copy's loss on its hand-stated output belt: of the copy's output inserters behind
 * their target in `run` (`behindTargetIn`, the furthest first), the first whose shortfall the belt or the lines make
 * (`joinIsTheCause` against `reference`, asked only where one is behind).
 */
function handJoinCausedBehind(run: RunOfCopies, reference: () => RunOfCopies, rates: TargetRates): BehindTarget[] {
    const chosen = new Map<number, BehindTarget>();
    for (const behind of behindTargetIn(run, rates)) {
        if (behind.kind !== "output_inserter" || chosen.has(behind.copy)) continue;
        if (joinIsTheCause(behind, reference(), rates)) chosen.set(behind.copy, behind);
    }
    return [...chosen.values()];
}

/**
 * Whether the output belt makes a copy's entity further behind: by more than one craft or hand (the measure of
 * behindTargetIn) against the same run with each output inserter dropping on a tile of its own (`reference`)
 */
function joinIsTheCause(behind: BehindTarget, reference: RunOfCopies, rates: TargetRates): boolean {
    const there = howFarBehind(reference, rates).find(it => it.copy === behind.copy && it.kind === behind.kind && it.id === behind.id);
    return there === undefined || behind.behind - there.behind > 1 + ROUNDING;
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

/** A loss the lanes judge found, before its words */
export interface JudgedLoss { loss: Omit<SharedLaneLoss, "text">; facts: SharedLaneLossFacts }

/** Add each graph miss to the input-lane losses of this run, even when the rate judge finds no growing loss. */
export function judgedWithLines(config: Config, run: RunOfCopies, found: JudgedLoss[], reference: (() => RunOfCopies) | undefined, rates: TargetRates | null,
    item: ItemRef | null, window_cycle_ticks: number): { losses: JudgedLoss[]; lines?: OutputLinesEvidence } {
    const lines = linesJudgedIn(config, run, reference, rates);
    let losses = found;
    if (lines?.misses?.length && reference !== undefined && rates !== null && item !== null) {
        const delivered = deliveredRunOf(run);
        const behind = new Map(behindTargetIn(delivered, rates).filter(it => it.kind === "output_inserter").map(it => [`${it.id}/${it.copy}`, it]));
        const alone = reference();
        losses = [...found, ...lines.misses.map(miss => outputBeltLossOf(config, delivered, alone, rates,
            item, behind.get(`${miss.inserter}/${miss.copy}`)!, window_cycle_ticks, miss))];
    }
    return { losses, ...(lines !== undefined && { lines }) };
}

/** `make`, made at its first call and kept */
function madeOnce<T>(make: () => T): () => T {
    let made: { value: T } | undefined;
    return () => (made ??= { value: make() }).value;
}

/** A part of the log, made where it can be: an error of it goes to `errors` and never into the judgement */
function forLog<T>(make: () => T, errors: string[]): T | undefined {
    try {
        return make();
    } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
        return undefined;
    }
}

/**
 * What the log gives of one reading of the lanes from its run of one copy alone: for each item of each belt, the lane load
 * of the clock and the fill after each opening of its takers' windows, over the judged half of the run as the fast check
 * reads it
 */
function readingForLog(under: Config, reading: number, groups: readonly { rows: LaneRow[]; supply: Fraction; item: ItemRef }[], alone: AloneRun,
    pickups: ReadonlyMap<string, readonly HandDropped[]>, clock_windows: SerializableClockWindows, window_cycle_ticks: number, from_tick: number): SharedLanesForLog["readings"][number] {
    const first_cycle = Math.ceil(alone.last_tick / 2 / window_cycle_ticks), end_cycle = Math.floor((alone.last_tick + 1) / window_cycle_ticks + 1e-9);
    const lane_load = groups.flatMap(group => {
        const ids = [...new Set(group.rows.flatMap(row => row.takers.map(taker => taker.inserter_id)))];
        const load = clockLaneLoadOf({ belt_id: group.rows[0].belt_id, item: group.item, lanes: group.rows.map(row => row.lane),
            copies: group.rows.some(row => row.copies > 1) ? under.setpoint.copies : 1, supply_per_second: group.supply,
            taker_pickups: ids.map(id => alone.recorders.get(id)?.pickups ?? []), window_cycle_ticks, first_cycle, end_cycle });
        return load === null ? [] : [load];
    });
    const fill = groups.map(group => laneFillForLog(group.rows[0].belt_id, group.rows, group.supply, pickups, group.item, clock_windows, window_cycle_ticks, from_tick, alone.last_tick));
    return { reading, lane_load, fill };
}

/** What the judgement keeps for the log: the readings, each run judged by with the losses that stood in it, and each loss's missed swings with its run */
function lanesForLog(readings: SharedLanesForLog["readings"], judged_runs: readonly { run: RunOfCopies; losses: number }[]): Omit<SharedLanesForLog, "errors"> {
    const logged_runs = judged_runs.filter(it => it.run.for_log !== undefined);
    return { readings, runs: logged_runs.map(it => ({ ...it.run.for_log!, losses: it.losses })) };
}

/**
 * Judges a clock on the lanes its copies share (see the module's description). The runs it makes are decided by the
 * takers' shortfalls alone; a loss they find stands only where a machine or an output inserter of a copy is behind its
 * target rate in the same run (`standing`).
 */
export function judgeSharedLanes(config: Config, clock_windows: SerializableClockWindows, window_cycle: WindowCycle, logger: Logger,
    options: { copies_on_lanes?: number; for_log?: boolean; by_rate?: boolean; feeders?: LaneFeeders } = {}): SharedLaneJudgement {
    return judgedOnLanes(config, clock_windows, window_cycle, logger, options.copies_on_lanes, new Map(), options.for_log === true,
        options.by_rate ?? SHARED_LANES_JUDGED_BY_RATE, options.feeders);
}

/**
 * What the runs of the copies and of one copy alone are made on, as `judgeSharedLanes` makes them: the lanes the model
 * runs, the clock's windows, the long run's window cycles, the output ends and the ids of the output inserters
 */
export function ladderInputsOf(config: Config, clock_windows: SerializableClockWindows, window_cycle: WindowCycle) {
    const windows = new Map(Object.entries(clock_windows).map(([id, ranges]) => [id, ranges.map(range => OpenRange.from(range.start, range.end))] as const));
    const window_cycles = longRunWindowCyclesOf(windowCycleTicks(window_cycle), undefined, typeof window_cycle === "number" ? undefined : window_cycle);
    const ends = outputEndsOf(config);
    const output_ids = ends === null ? [] : [...ends.inserter_ids].map(id => EntityId.forInserter(id).id);
    return { lanes: modelLanesOf(config), windows, window_cycles, ends, output_ids };
}

/** The reading and layout a judged run of the copies was made on, and the lanes it laid out (`JudgedRunRecord`) */
interface RunAt {
    reading: number;
    layout_index: number;
    lanes: string[];
}

const runAt = (reading: number, layout_index: number, layout: SharedLaneLayout): RunAt =>
    ({ reading, layout_index, lanes: layout.rows.map(row => `${row.belt_id}/${row.lane}`) });

/**
 * `judgeSharedLanes`, with the runs of one copy alone kept in `alone_runs` by the reading and the window cycles they run:
 * such a run does not depend on the copies on the lanes, so a caller that judges one clock with several counts of copies
 * makes each once
 */
function judgedOnLanes(config: Config, clock_windows: SerializableClockWindows, window_cycle: WindowCycle, logger: Logger,
    copies_on_lanes: number | undefined, alone_runs: Map<string, AloneRun>, for_log = false, by_rate_on = false, feeders?: LaneFeeders): SharedLaneJudgement {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    const lanes = modelLanesOf(config);
    const keys = lanes.map(lane => `${lane.belt_id}/${lane.lane}`);
    if (lanes.length === 0) {
        // a build whose copies share no lane is run on its output belt alone, where it states one or its output lines
        const belt = config.output_belt !== undefined || statesOutputLines(config as { output_lines?: unknown });
        return !belt || copies_on_lanes !== undefined ? { losses: [], fast_check_passes: true, simulated: false, longer_run: false, lanes: keys }
            : judgedOnOutputBelt(config, clock_windows, window_cycle, logger);
    }
    const build = buildToNameOf(config);
    const { windows, window_cycles, ends, output_ids } = ladderInputsOf(config, clock_windows, window_cycle);
    // the target rates, worked out once and only where a taker's shortfall is a loss
    let rates: TargetRates | null | undefined;
    /** A loss and what the run shows beside it */
    type Judged = JudgedLoss;
    /** The swings of copy `copy`'s output inserters of the target's item in the run alone, over the judged span of `run` */
    const aloneOutputSwings = (alone: AloneRun, run: RunOfCopies) => ends === null ? undefined
        : output_ids.reduce((sum, id) => sum + (alone.recorders.get(id)?.hand_ends ?? []).filter(tick => tick >= run.from && tick < run.to).length, 0);
    /**
     * The losses the takers of one run of the copies make that stand: each with the machine or output inserter furthest
     * behind its target in that run, of the loss's own copy where one of it is behind, and none where none is behind
     * (stock moved between the runs, not output lost). Where the target rates cannot be worked out, every loss stands as
     * the takers make it.
     */
    const standing = (run: RunOfCopies, shortfalls: readonly Shortfall[], alone: AloneRun, reference: () => RunOfCopies): Judged[] => {
        if (shortfalls.length === 0) return [];
        if (rates === undefined) rates = ends === null ? null : targetRatesOf(config, ends);
        if (rates === null) return shortfalls.map(shortfall => ({ loss: shortfall.loss, facts: shortfall.facts }));
        const behind = behindTargetIn(run, rates);
        // the run with each output inserter on a tile of its own, made only where a copy's side belt held a hand
        let without: RunOfCopies | undefined;
        return behind.length === 0 ? [] : shortfalls.map(shortfall => ((): Judged => {
            const { loss, facts } = shortfall;
            const of_copy = behind.find(it => it.copy === loss.copy) ?? behind[0];
            const held = run.join_full?.get(loss.copy);
            if (held === undefined) return { loss: { ...loss, behind: of_copy }, facts };
            without ??= reference();
            if (!joinIsTheCause(of_copy, without, rates!)) return { loss: { ...loss, behind: of_copy, side_belt_waits: held }, facts };
            const target_swings = targetSwingsOf(run, rates!, loss.copy);
            // the same taker in the run without the output belt, which the cause is read from: short there too, or not
            const there = without.shortfalls.find(it => it.loss.copy === loss.copy && it.loss.inserter_id === loss.inserter_id
                && it.loss.belt_id === loss.belt_id && it.loss.lane === loss.lane);
            const alone_output_swings = aloneOutputSwings(alone, run);
            const made = run.output_swings?.get(loss.copy);
            const gives = targetSwingsInCycleOf(run, rates!, loss.copy, window_cycle_ticks);
            return { loss: { ...loss, behind: of_copy, join_full: { ...held, ...(target_swings !== undefined && { target_swings }) } },
                facts: { ...facts, ...(there !== undefined && { without_output_belt: { swings: there.loss.swings, alone_swings: there.loss.alone_swings } }),
                    ...(alone_output_swings !== undefined && { alone_output_swings }),
                    ...(made !== undefined && gives !== undefined && { output_swings: { made, gives } }) } };
        })());
    };
    // each copy's waits at its join, the most of any run of the copies the verdict judged by
    const join_waits = new Map<number, JoinFull>();
    const waitsOf = (run: RunOfCopies) => {
        for (const [copy, waits] of run.join_waits ?? []) {
            const known = join_waits.get(copy);
            if (known === undefined || waits.held_hands > known.held_hands) join_waits.set(copy, waits);
        }
    };
    // the first run of each reading: the run of one copy, and the copies on each layout of the lanes, with their shortfalls
    const first: { reading: number; under: Config; taker_ids: string[]; alone: AloneRun; runs: { layout: SharedLaneLayout; at: RunAt; run: RunOfCopies }[] }[] = [];
    let fast_check_passes = true;
    // for the maker log: the lane load and the fill of each reading, from its run of one copy alone, and what could not be read
    const readings_log: SharedLanesForLog["readings"] = [];
    const log_errors: string[] = [];
    const aloneOf = (reading: number, under: Config, taker_ids: readonly string[], cycles: number): AloneRun => {
        const key = `${reading}|${cycles}|${taker_ids.join(",")}`;
        if (!alone_runs.has(key)) alone_runs.set(key, runAlone(under, taker_ids, windows, window_cycle, cycles, logger, output_ids));
        return alone_runs.get(key)!;
    };
    // each run the verdict judged by, with the losses that stood in it: for the rate of the copies, read only where all
    // the copies are on the lanes
    const judged_runs: { run: RunOfCopies; losses: number; lines?: OutputLinesEvidence; at: RunAt }[] = [];
    // for the lane rows (`provenance`): the judged run each loss stood in, by its place in `judged_runs`, and how each lane was laid out
    const run_of_loss = new WeakMap<Judged, number>();
    const row_layouts = new Map<string, LaneRowLayout[]>();
    const noteLayouts = (reading: number, layouts: readonly SharedLaneLayout[]) => {
        layouts.forEach((layout, layout_index) => layout.rows.forEach(row => {
            const key = `${row.belt_id}/${row.lane}`;
            const lane = lanes.find(it => it.belt_id === row.belt_id && it.lane === row.lane);
            const run_as = lane === undefined || lane.stated.kind === "unknown" ? (reading === 1 && lane?.shared === true ? "infinite" as const : "dead_end" as const) : lane.stated.kind;
            const known = row_layouts.get(key) ?? [];
            known.push({ reading, layout_index, run_as, flow: { x: row.flow.x + 0, y: row.flow.y + 0 }, copies: row.copies, step_tiles: row.step_tiles, step_stated: row.step_stated,
                members: rowMembersOf(row) });
            row_layouts.set(key, known);
        }));
    };
    /** The losses of a judged run with those of its output lines, kept with its evidence (`judgedWithLines`) */
    const judgedIn = (at: RunAt, run: RunOfCopies, found: Judged[], reference?: () => RunOfCopies): Judged[] => {
        if (run.output_lines !== undefined && rates === undefined) rates = ends === null ? null : targetRatesOf(config, ends);
        const { losses, lines } = judgedWithLines(config, run, found, reference, rates ?? null, ends?.item ?? null, window_cycle_ticks);
        losses.forEach(loss => run_of_loss.set(loss, judged_runs.length));
        judged_runs.push({ run, losses: losses.length, ...(lines !== undefined && { lines }), at });
        return losses;
    };
    // with the rate judge on: how it judged the clock, or the open case that left it to the comparison with one copy alone
    let by_rate: SharedLaneJudgement["by_rate"];
    // the steps the runs of the copies put the copies at where the config gives none: kept on the judgement as evidence
    const assumed_steps = new Map<string, { belt_id: number; lane: 1 | 2; tiles: Set<number> }>();
    const judged = (found: Judged[], longer_run: boolean): SharedLaneJudgement => {
        // the worst first: the most items short of the run of one copy
        const sorted = found.map(judged_loss => ({ loss: { ...judged_loss.loss, text: describeSharedLaneLoss(judged_loss.loss, build) }, facts: judged_loss.facts,
            run: run_of_loss.get(judged_loss) ?? null }))
            .sort((a, b) => (b.loss.alone_items - b.loss.items) - (a.loss.alone_items - a.loss.items));
        const copies_made = copies_on_lanes === undefined ? judgedCopiesMade(judged_runs.map(it => ({ made: copiesMadeIn(it.run), losses: it.losses }))) : undefined;
        // the output lines' evidence of the run the verdict took its losses from: the first judged run with a loss, else the last
        const lines_run = judged_runs.find(it => it.losses > 0 && it.lines !== undefined) ?? [...judged_runs].reverse().find(it => it.lines !== undefined);
        const lines = lines_run?.lines;
        const judge_mode = by_rate?.spans !== undefined ? "rate_judge" as const : "alone_comparison" as const;
        const provenance: SharedLaneProvenance = {
            runs: judged_runs.map(({ run, at }) => ({ reading: at.reading, layout_index: at.layout_index, window_cycles: run.window_cycles, judged_window: [run.from, run.to],
                judge_mode, output_belt: config.output_belt !== undefined, output_lines: run.output_lines !== undefined, lanes: at.lanes })),
            loss_runs: sorted.map(it => it.run),
            ...(lines_run !== undefined && { output_lines_run: judged_runs.indexOf(lines_run) }),
            row_layouts: Object.fromEntries([...row_layouts].sort(([a], [b]) => a.localeCompare(b))),
        };
        return { losses: sorted.map(it => it.loss), loss_facts: sorted.map(it => it.facts), fast_check_passes, simulated: true, longer_run, lanes: keys,
            ...(lines !== undefined && { output_lines: lines }),
            ...(join_waits.size > 0 && { join_waits: [...join_waits].sort(([a], [b]) => a - b).map(([copy, waits]) => ({ copy, held_hands: waits.held_hands, hands: waits.hands })) }),
            ...(copies_made !== undefined && { copies_made }),
            ...(for_log && { for_log: { ...lanesForLog(readings_log, judged_runs), errors: [...log_errors] } }),
            ...(by_rate !== undefined && { by_rate }),
            ...(assumed_steps.size > 0 && { copy_steps: [...assumed_steps.values()].map(({ belt_id, lane, tiles }) => ({ belt_id, lane, steps_tiles: [...tiles].sort((a, b) => a - b) }))
                .sort((a, b) => a.belt_id - b.belt_id || a.lane - b.lane) }),
            provenance };
    };
    if (by_rate_on) {
        rates = ends === null ? null : targetRatesOf(config, ends);
        const open = rateOpenCaseOf(config, rates);
        const rated = open === null ? judgedByRate() : { open_case: open };
        if ("judgement" in rated) return rated.judgement;
        // the comparison with the run alone judges by its own runs only
        judged_runs.length = 0;
        join_waits.clear();
        row_layouts.clear();
        by_rate = { open_case: rated.open_case };
        logger.log(`The rate judge leaves the lanes the copies share to the run of one copy alone: ${rated.open_case}`);
    }
    /**
     * The rate judge (see the module's description): each run of the copies, for each reading and layout, made for the long
     * run's window cycles, then twice and four times as many only where a machine or an output inserter is behind its
     * target by more than the grain. A loss stands where one grew by more than the grain at each doubling; it names the
     * takers short of the run of one copy alone by more than one hand, made only then. Where none is, the loss cannot be
     * named by its lane, and the comparison with the run alone judges the clock (`no_taker_short`).
     */
    function judgedByRate(): { judgement: SharedLaneJudgement } | { open_case: RateJudgeOpenCase } {
        const found: Judged[] = [];
        let most = 1;
        for (const [reading, { under, layouts }] of sharedLaneRunsOf(config, copies_on_lanes, feeders).readings.entries()) {
            const taker_ids = [...new Set(layouts[0].rows.flatMap(row => row.takers.map(taker => taker.inserter_id)))];
            noteAssumedSteps(assumed_steps, layouts);
            noteLayouts(reading, layouts);
            for (const [layout_index, layout] of layouts.entries()) {
                const at = runAt(reading, layout_index, layout);
                // one run of the copies, read at the end of the long run and of twice its window cycles, and on to four times
                // as many only where a machine or an output inserter is behind there by more than the grain and that grew
                let at_once: BehindTarget[] = [], at_twice: BehindTarget[] = [];
                let grew = new Set<string>();
                const ladder = ladderRunOf(under, lanes, layout, windows, window_cycle, window_cycles, logger, ends, for_log ? { reading, errors: log_errors } : null,
                    (run, multiple) => {
                        if (multiple === 1) {
                            at_once = rateBehind(deliveredRunOf(run), rates!);
                            return at_once.some(it => it.behind > RATE_GRAIN);
                        }
                        at_twice = rateBehind(deliveredRunOf(run), rates!);
                        grew = new Set(growing(at_once, at_twice).map(behindKey));
                        return grew.size > 0;
                    },
                    () => aloneOf(reading, under, taker_ids, 4 * window_cycles));
                const [once, twice] = ladder.spans.map(it => it.run);
                // the run of the copies without the output lines over as many window cycles: the reference of a graph miss. Where
                // nothing grew at each doubling the rate judge names no input loss. The graph's misses still count.
                const referenceAt = (multiple: number) => madeOnce(() => copiesRunOf(withoutOutputBelt(under), layout, windows, window_cycle, multiple * window_cycles, logger, ends));
                if (twice === undefined) {
                    waitsOf(once);
                    found.push(...judgedIn(at, once, [], referenceAt(1)));
                    continue;
                }
                most = Math.max(most, 2);
                if (ladder.four === undefined) {
                    waitsOf(twice);
                    found.push(...judgedIn(at, twice, [], referenceAt(2)));
                    continue;
                }
                most = 4;
                const { run: four, alone } = ladder.four;
                waitsOf(four);
                const reference = madeOnce(() => shortfallsOf(withoutOutputBelt(under), lanes, layout, alone, windows, window_cycle, 4 * window_cycles, logger, ends));
                const grew_again = growing(at_twice, rateBehind(deliveredRunOf(four), rates!)).filter(it => grew.has(behindKey(it))).sort((a, b) => b.behind - a.behind);
                if (grew_again.length === 0) {
                    found.push(...judgedIn(at, four, [], reference));
                    continue;
                }
                const named = standing(four, four.shortfalls.filter(it => it.short > it.hand), alone, reference);
                if (named.length === 0) return { open_case: "no_taker_short" };
                // each loss with what grew at each doubling: of its own copy where one of it grew; with the output lines' misses of
                // the inserters and copies no loss names
                found.push(...judgedIn(at, four, named.map(it => ({ ...it, loss: { ...it.loss, behind: grew_again.find(g => g.copy === it.loss.copy) ?? grew_again[0] } })),
                    reference));
            }
        }
        by_rate = { spans: [1, 2, 4].filter(multiple => multiple <= most).map(multiple => multiple * window_cycles) };
        return { judgement: judged(found, most > 1) };
    }
    for (const [reading, { under, layouts }] of sharedLaneRunsOf(config, copies_on_lanes, feeders).readings.entries()) {
        noteAssumedSteps(assumed_steps, layouts);
        noteLayouts(reading, layouts);
        const facts = laneFactsOfConfig(under);
        const taker_ids = [...new Set(layouts[0].rows.flatMap(row => row.takers.map(taker => taker.inserter_id)))];
        const alone = aloneOf(reading, under, taker_ids, window_cycles);
        // the fast check, for each item of each belt: the lanes that carry it, their supply summed
        const pickups = new Map([...alone.recorders].filter(([id]) => taker_ids.includes(id)).map(([id, recorder]) => [id, recorder.pickups]));
        const from_tick = cycleStart(Math.ceil(alone.last_tick / 2 / window_cycle_ticks), window_cycle_ticks);
        const groups = new Map<number, ItemMap<{ rows: LaneRow[]; supply: Fraction; item: ItemRef }>>();
        for (const row of layouts[0].rows) {
            const item = under.belts.find(belt => belt.id === row.belt_id)!.lanes[row.lane - 1].ingredient;
            if (item === null) continue;
            const by_item = groups.get(row.belt_id) ?? new ItemMap<{ rows: LaneRow[]; supply: Fraction; item: ItemRef }>();
            const group = by_item.get(item) ?? { rows: [], supply: fraction(0), item };
            group.rows.push(row);
            group.supply = group.supply.add(fractionOf(facts.of(row.belt_id, row.lane).supply_rate));
            by_item.set(item, group);
            groups.set(row.belt_id, by_item);
        }
        const group_rows = [...groups.values()].flatMap(items => [...items.values()]);
        fast_check_passes &&= group_rows.every(group => refillsInTime(group.rows, group.supply, pickups, group.item, clock_windows, window_cycle_ticks, from_tick, alone.last_tick));
        if (for_log) {
            const logged = forLog(() => readingForLog(under, reading, group_rows, alone, pickups, clock_windows, window_cycle_ticks, from_tick), log_errors);
            if (logged !== undefined) readings_log.push(logged);
        }
        first.push({ reading, under, taker_ids, alone, runs: layouts.map((layout, layout_index) => ({ layout, at: runAt(reading, layout_index, layout),
            run: shortfallsOf(under, lanes, layout, alone, windows, window_cycle, window_cycles, logger, ends, for_log ? { reading, errors: log_errors } : null) })) });
    }
    const shortfalls = first.flatMap(it => it.runs.flatMap(({ run }) => run.shortfalls));
    // no taker short, or one short by more than a hand, which the end of the judged span does not make: judged as it is,
    // each run's losses standing where a machine or an output inserter of that run is behind its target
    if (shortfalls.length === 0 || shortfalls.some(it => it.short > it.hand)) {
        first.forEach(it => it.runs.forEach(({ run }) => waitsOf(run)));
        return judged(first.flatMap(it => it.runs.flatMap(({ layout, at, run }) => {
            const reference = madeOnce(() => shortfallsOf(withoutOutputBelt(it.under), lanes, layout, it.alone, windows, window_cycle, window_cycles, logger, ends));
            return judgedIn(at, run, standing(run, run.shortfalls, it.alone, reference), reference);
        })), false);
    }
    // every taker short by at most one hand: the runs with a shortfall again, twice as long, and a loss where a taker is
    // short there by more than one hand of its own (the unfinished hand at the span's end can fall on another taker) and a
    // machine or an output inserter of the longer run is behind its target
    const found: Judged[] = [];
    for (const { reading, under, taker_ids, runs } of first) {
        const short_runs = runs.filter(({ run }) => run.shortfalls.length > 0);
        runs.filter(({ run }) => run.shortfalls.length === 0).forEach(({ layout, at, run }) => {
            waitsOf(run);
            found.push(...judgedIn(at, run, [], madeOnce(() => shortfallsOf(withoutOutputBelt(under), lanes, layout, first.find(it => it.reading === reading)!.alone,
                windows, window_cycle, window_cycles, logger, ends))));
        });
        if (short_runs.length === 0) continue;
        const alone = aloneOf(reading, under, taker_ids, 2 * window_cycles);
        for (const { layout, at } of short_runs) {
            const longer = shortfallsOf(under, lanes, layout, alone, windows, window_cycle, 2 * window_cycles, logger, ends, for_log ? { reading, errors: log_errors } : null);
            waitsOf(longer);
            const reference = madeOnce(() => shortfallsOf(withoutOutputBelt(under), lanes, layout, alone, windows, window_cycle, 2 * window_cycles, logger, ends));
            found.push(...judgedIn(at, longer, standing(longer, longer.shortfalls.filter(shortfall => shortfall.short > shortfall.hand), alone, reference), reference));
        }
    }
    return judged(found, true);
}
