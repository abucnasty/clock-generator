import { ItemMap, sameItem } from '../../data/item-ref';
import type { ItemRef } from '../../data/item-ref';
import { outputLinesEvidenceOf, type OutputLinesEvidence } from '../plan/core-result';
import { windowCycleTicks, type WindowCycle } from '../../common/subtick-window-cycle';
import type { Config } from '../../config';
import type { Logger } from '../../common/logger';
import Fraction, { fraction } from '../../data-types/fraction';
import { EntityId } from '../../entities';
import { laneFactsOfConfig } from '../../entities/traits/build-traits';
import { fractionOf } from '../../entities/traits/ratio';
import type { SerializableClockWindows } from '../clock/clock';
import { windowMap } from '../installation';
import { buildToNameOf } from '../names/build-names';
import { modelLanesOf } from './shared-lane-lanes';
import { LaneFeeders, LaneRow, type LaneRowLayout, rowMembersOf, SharedLaneLayout, sharedLaneLayoutOf } from './shared-lane-model';
import type { SharedLanesForLog } from './shared-lane-log';
import { longRunWindowCyclesOf } from '../trial/trial-long-run';
import { statesOutputLines } from '../plan/run-backend';
import { SHARED_LANES_JUDGED_BY_RATE } from './shared-lane-judge-switch';
import { configUnder, describeSharedLaneLoss, laidOutLanesOf, noteAssumedSteps, refillsInTime } from './shared-lane-verdict-types';
import type { BehindTarget, JoinFull, RateJudgeOpenCase, SharedLaneJudgement, SharedLaneLoss, SharedLaneLossFacts, SharedLaneProvenance } from './shared-lane-verdict-types';
import { RATE_GRAIN, behindKey, behindTargetIn, copiesMadeIn, copiesRunOf, cycleStart, deliveredRunOf, forLog, handJoinCausedBehind, howFarBehind, joinIsTheCause, judgedCopiesMade, ladderRunOf, lanesForLog, linesInstalled, madeOnce, outputEndsOf, outputItemsOf, rateBehind, rateOpenCaseOf, readingForLog, routingOf, runAlone, shortfallsOf, targetRatesOf, targetSwingsInCycleOf, targetSwingsOf, withoutOutputBelt } from './shared-lane-verdict-runs';
import type { AloneRun, RunOfCopies, Shortfall, TargetRates } from './shared-lane-verdict-runs';
import { growing, rateBehindSince } from './shared-lane-rate-growth';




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
    const windows = windowMap(clock_windows);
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
        : { lines: undefined, losses: outputBeltLossesOf(config, run, referenceOf, rates, ends.item, window_cycle_ticks) };
    const found = losses.map(({ loss, facts }) => ({ loss: { ...loss, text: describeSharedLaneLoss(loss, build) }, facts }));
    const copies_made = judgedCopiesMade([{ made: copiesMadeIn(run), losses: found.length }]);
    const provenance: SharedLaneProvenance = { runs: [{ reading: 0, layout_index: 0, window_cycles: run.window_cycles, judged_window: [run.from, run.to],
        judge_mode: "alone_comparison", output_belt: config.output_belt !== undefined, output_lines: run.output_lines !== undefined, lanes: [] }],
        loss_runs: found.map(() => 0), ...(output_lines !== undefined && { output_lines_run: 0 }), row_layouts: {} };
    return { losses: found.map(it => it.loss), loss_facts: found.map(it => it.facts), fast_check_passes: true, simulated: true, longer_run: false, lanes: [], provenance,
        ...(run.join_waits !== undefined && run.join_waits.size > 0 && { join_waits: [...run.join_waits].sort(([a], [b]) => a - b).map(([copy, waits]) => ({ copy, ...waits })) }),
        ...(copies_made !== undefined && { copies_made }), ...(output_lines !== undefined && { output_lines }) };
}



/** The losses of a run on the output belt its config states, one for each copy that the output belt puts behind (`handJoinCausedBehind`) */
function outputBeltLossesOf(config: Config, run: RunOfCopies, reference: () => RunOfCopies, rates: TargetRates, item: ItemRef, window_cycle_ticks: number): JudgedLoss[] {
    return handJoinCausedBehind(run, reference, rates).map(behind => outputBeltLossOf(config, run, reference(), rates, item, behind, window_cycle_ticks));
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



/** The case a build is, of those the rate judge can tell before a run (`RateJudgeOpenCase`); null where it is none */
export function rateOpenCaseOfBuild(config: Config): RateJudgeOpenCase | null {
    const ends = outputEndsOf(config);
    return rateOpenCaseOf(config, ends === null ? null : targetRatesOf(config, ends));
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
    const windows = windowMap(clock_windows);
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
    // the target rates, worked out once and only where a taker's shortfall is a loss or the config states its output belt or output lines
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
    /** The losses of a judged run with those of its output belt or its output lines, kept with its evidence (`judgedWithLines`) */
    const judgedIn = (at: RunAt, run: RunOfCopies, found: Judged[], reference: () => RunOfCopies): Judged[] => {
        if ((run.output_lines !== undefined || config.output_belt !== undefined) && rates === undefined) rates = ends === null ? null : targetRatesOf(config, ends);
        const { losses: with_lines, lines } = judgedWithLines(config, run, found, reference, rates ?? null, ends?.item ?? null, window_cycle_ticks);
        const losses = config.output_belt === undefined || ends === null || !rates ? with_lines
            : [...with_lines, ...outputBeltLossesOf(config, run, reference, rates, ends.item, window_cycle_ticks)];
        losses.forEach(loss => run_of_loss.set(loss, judged_runs.length));
        judged_runs.push({ run, losses: losses.length, ...(lines !== undefined && { lines }), at });
        return losses;
    };
    // with the rate judge on: how it judged the clock, or the open case that left it to the comparison with one copy alone
    let by_rate: SharedLaneJudgement["by_rate"];
    // the steps the runs of the copies put the copies at where the config gives none: kept on the judgement as evidence
    const assumed_steps = new Map<string, { belt_id: number; lane: 1 | 2; tiles: Set<number> }>();
    const judged = (found: Judged[], longer_run: boolean): SharedLaneJudgement => {
        // the worst first: the most items short of the run of one copy; those of the stated output belt after the lanes' own
        const onStatedBelt = ({ loss }: { loss: SharedLaneLoss }) => loss.on_output_belt === true && loss.output_line === undefined;
        // the runs of the other readings and layouts find a copy's loss there again, and a taker's loss can name its full join already
        const at_belt = new Set<number>();
        const sorted = found.map(judged_loss => ({ loss: { ...judged_loss.loss, text: describeSharedLaneLoss(judged_loss.loss, build) }, facts: judged_loss.facts,
            run: run_of_loss.get(judged_loss) ?? null }))
            .sort((a, b) => Number(onStatedBelt(a)) - Number(onStatedBelt(b)) || (b.loss.alone_items - b.loss.items) - (a.loss.alone_items - a.loss.items))
            .filter(it => {
                const known = at_belt.has(it.loss.copy);
                if (it.loss.join_full !== undefined) at_belt.add(it.loss.copy);
                return !known || !onStatedBelt(it);
            });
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
     * target by more than the grain. Each reading is counted from the start of the first (`rateBehindSince`). A loss
     * stands where one grew by more than the grain at each doubling; it names the takers short of the run of one copy alone
     * by more than one hand, made only then. Where none is, the loss cannot be named by its lane, and the comparison with the
     * run alone judges the clock (`no_taker_short`).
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
                let first: RunOfCopies | undefined;
                let at_once: BehindTarget[] = [], at_twice: BehindTarget[] = [];
                let grew = new Set<string>();
                const ladder = ladderRunOf(under, lanes, layout, windows, window_cycle, window_cycles, logger, ends, for_log ? { reading, errors: log_errors } : null,
                    (run, multiple) => {
                        if (multiple === 1) {
                            first = run;
                            at_once = rateBehind(deliveredRunOf(run), rates!);
                            return at_once.some(it => it.behind > RATE_GRAIN);
                        }
                        at_twice = rateBehindSince(first!, run, rates!);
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
                const { run: four, alone, whole } = ladder.four;
                waitsOf(four);
                const reference = madeOnce(() => shortfallsOf(withoutOutputBelt(under), lanes, layout, alone, windows, window_cycle, 4 * window_cycles, logger, ends));
                const again = new Set(growing(at_twice, rateBehindSince(first!, whole, rates!)).map(behindKey).filter(key => grew.has(key)));
                // each as far behind as in the window cycles its loss is judged over
                const grew_again = rateBehind(deliveredRunOf(four), rates!).filter(it => again.has(behindKey(it))).sort((a, b) => b.behind - a.behind);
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
