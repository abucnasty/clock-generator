import { ItemMap, sameItem } from '../data/item-ref';
import type { ItemRef } from '../data/item-ref';
import type { OutputLinesEvidence } from './plan/core-result';
import type { WindowCycle } from '../common/subtick-window-cycle';
import type { Config } from '../config';
import type { Logger } from '../common/logger';
import type { OpenRange } from '../data-types';
import Fraction, { fraction } from '../data-types/fraction';
import { laneFactsOfConfig } from '../entities/traits/build-traits';
import type { FlowDirection, LaneEnd } from '../entities/traits/lane-facts';
import type { SerializableClockWindows } from './clock';
import { capitalized, inserterNameInText, theName, lanesInSentence, NO_BUILD, textWords, type BuildToName } from './entity-name';
import { droppedOnto, ModelLane, modelLanesOf, takenLanesOf, takenTogether, takerSpacingUnknown } from './shared-lane-lanes';
import { HandDropped, LaidOutLane, LaneRow, type LaneRowLayout, runOnSharedLanes, SharedLaneLayout, sharedLaneLayoutOf } from './shared-lane-model';
import type { OutputBeltRun } from './output-belt-run';
import { FillOfOpening, laneFillOf, SharedLanesForLog } from './shared-lane-log';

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
 * and no other run;
 * - every taker short by at most one hand: the runs with a shortfall are made again for twice the window cycles. A taker
 * short there by more than one hand of its own is a loss; a taker short there by at most one hand is a lag.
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
 * The rate judge, behind its switch (shared-lane-judge-switch.ts): each machine's rate against its target is the
 * first judge, and the run of one copy alone is made only to name a loss. Each run of the copies is made for the long run's
 * window cycles; where a machine of a copy is behind its target by more than one craft, or an output inserter by more than
 * one hand, again for twice as many, and where one of them grew by more than that, for four times as many. A loss stands
 * where a machine or an output inserter fell further behind by more than one craft or hand at each doubling: a shortfall
 * that grows with the span. One that stays in a band (a machine with productivity, whose crafts come in bursts) holds, and
 * so does one only ahead, as a stock fills. The loss names the takers short of the run of one copy alone by more than one
 * hand, in the run four times as long. The cases leaves open keep the comparison with the run alone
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
export interface OutputEnds {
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
 * the case it does not judge yet, for which the comparison with the run of one copy alone judged the clock.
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
export function noteAssumedSteps(steps: Map<string, { belt_id: number; lane: 1 | 2; tiles: Set<number> }>, layouts: readonly SharedLaneLayout[]): void {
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
 * The cases the rate judge does not judge yet, which keep the comparison with a run of one copy alone:
 * - `part_copy`: a part copy's machine feeds a share of its takers, and a target for it is not settled;
 * - `fuel`: a machine burns fuel, and the fuel is not counted in the targets;
 * - `spoiling_item`: an item of the build spoils, or is consumed elsewhere, so a machine's target is not what it makes;
 * - `targets_unknown`: the target rates cannot be worked out;
 * - `no_taker_short`: a machine or an output inserter falls further behind at each doubling of the run and no taker is short
 * of the run of one copy alone by more than one hand, so the loss cannot be named by its lane.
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
 * The refill arithmetic of the lanes that carry one item of one belt (the rule was found with): in each opening of an
 * enable window of their takers, every taker of every copy takes what the same inserter took in that opening in the run of
 * one copy; the lanes bring those items back at their supply rate. Whether they are back before the next window opens,
 * after every opening of the judged half; a refill exactly as long as the gap passes.
 */
export function refillsInTime(rows: readonly LaneRow[], supply_per_second: Fraction, pickups: ReadonlyMap<string, readonly HandDropped[]>,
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
export function laneFillForLog(belt_id: number, rows: readonly LaneRow[], supply_per_second: Fraction, pickups: ReadonlyMap<string, readonly HandDropped[]>,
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
