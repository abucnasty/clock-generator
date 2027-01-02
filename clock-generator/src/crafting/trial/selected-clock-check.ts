import type { UnusedMachine } from '../sequence/unplanned-inserter-clock';
import type { Config } from '../../config';
import type { Logger } from '../../common/logger';
import type { OpenRange } from '../../data-types';
import { sameItem } from '../../data/item-ref';
import { gcdNumberSigned } from '../../data-types/fraction';
import { rateDecimal } from '../../config/setpoint-rate';
import type { ClockAlternative } from '../alternatives/alternatives-types';
import { verificationPlanningConfigOf } from '../candidates/round-robin-polling-primitive-policy';
import type { SerializableClockWindows } from '../clock/clock';
import { isInternalError } from '../shared-lanes/copies-verdict';
import { windowMap, withWitnessDeciderOrder } from '../installation';
import { fractionalSwingsOf, withTrialWiring, type FractionalSwings } from '../plan/unclocked-run-types';
import { createEntityRegistryFromConfig } from '../sequence/config-registry';
import { targetItemOf } from '../sequence/cycle/target-ends';
import { exportShortfallsOfStock, quietLogger, runClockOnBuild, withWindowsCutAway, type ClockTrialOptions, type WindowsCutAway } from './trial-core';
import { FREE_RUNNING_CHECK_TICKS, longRunOfFreeRunningBuild, targetOutputOf, withLongRunsEndedWhereTheyFail } from './trial-long-run';
import { EVERY_START_LIMIT } from './every-start-limit';
import type { StockRecording } from '../wake-ups/machine-stock';
import { withRoomForTheOutput } from './room-for-the-output';
import { exportedProductsOf, missingExportItems, PROVEN_CYCLE_TOLERANCE, type ExportedProduct, type ExportShortfall } from './export-delivery';

/**
 * The last check of the selected clock (docs/stability.md): a longer run from the start every clock is judged from, then runs
 * from a build that filled up without its clock, with the clock at places spread evenly over its window cycle. A clock can
 * hold in every check before it and fall short here, in its output or in what it puts on an export belt: it loses a hand only every hundred window cycles, or only when the
 * build is full as the clock starts. The places are a sample, so the check proves nothing of the places between them: a long
 * window cycle is checked thinly, and a loss that begins after the run is not found.
 *
 * It runs one copy of the build, without the inserters that feed its belts from outside: a belt counts as supplied, as its lanes
 * state. What copies take from each other on a shared lane is not in it. A clock rounded down to whole ticks that was not tried
 * on its own window cycle does not get the check (`finishedClockOf`).
 *
 * A clock that falls short is not selected (search/ordinary/planner.ts). It stays in the list as unstable, with the rate it fell
 * to, and the next clock is checked; where its close windows were merged or its windows tightened, the clock from before that
 * step takes its place. A clock whose tightening is refused so is tightened once more, with this check at each step. If no clock
 * passes, the one nearest to the setpoint is selected. A clock without an answer keeps its verdict.
 */

/** One tick more than the usual long run, which is what lifts its cap of 120 window cycles (`longRunWindowCyclesOf`) */
const JUDGED_START_TICKS = FREE_RUNNING_CHECK_TICKS + 1;

/** Half an hour of game time: a loss from a full build can begin a hundred window cycles after the start */
const FULL_START_TICKS = 3 * FREE_RUNNING_CHECK_TICKS;

/** What the sums of a fractional clock or of a fluid can be off, in items */
const FLOAT_ERROR = 1e-6;

/** Places in the window cycle that the clock starts at on a full build */
const FULL_START_PLACES = 16;

/** The clock as it is exported, on the config its other checks run on */
export interface CheckedClock {
    config: Config;
    windows: Map<string, OpenRange[]>;
    window_cycle_ticks: number;
    /** What the clock counts before it starts again, in parts of a tick: `scale` window cycles in `ticks` whole ticks */
    counter: { ticks: number; scale: number };
    expected_output_items: number;
    swings: FractionalSwings;
    /** The clock was made from an output witness, whose deciders are built in an order of their own */
    witness_decider_order?: boolean;
}

/** How a run starts: `judged` is the start every clock is judged from (`overrides.judged_start`), `full` a build that filled until its output was blocked */
export interface CheckedStart {
    build: "judged" | "full";
    /** Where the clock stands at the first tick, in the parts of its counter */
    place: number;
}

export interface ClockLoss {
    start: CheckedStart["build"];
    /** The tick of its window cycle the clock stood at when the run started */
    clock_tick: number;
    /** What the clock makes from this start, a window cycle on average, of the items it has to make */
    output_items_per_window_cycle: number;
    expected_output_items: number;
    /** The export belts that go on getting less than is taken off them; only where the clock makes the items it has to make */
    export_shortfalls?: ExportShortfall[];
    /**
     * The other products that fell short as well, where the clock does not make the items it has to make: beside the loss of
     * the first product, for the products a listed clock shows. No verdict reads it; only where there are some.
     */
    products_short?: ExportShortfall[];
}

/** A loss with its rate: items a second over all copies, and that rate less the setpoint */
export interface RatedClockLoss extends ClockLoss {
    items_per_second: number;
    rate_off_target: number;
}

/** `none`: a run gave no answer, which says nothing about the clock */
export type SelectedClockCheck<L extends ClockLoss = ClockLoss> = { answer: "holds" } | { answer: "none" } | { answer: "falls_short"; loss: L };

/** What stays with a clock that the check did not pass (`ClockAssessment.longer_run`) */
export type LongerRunResult = Exclude<SelectedClockCheck<RatedClockLoss>, { answer: "holds" }>;

/** A finished clock as plain data, with what the check reads of it: the same for a run in this process and for a worker */
export interface FinishedClock extends Omit<CheckedClock, "config" | "windows">, WindowsCutAway {
    clock_windows: SerializableClockWindows;
    wired_inserters: number[];
    /** The machines that the target does not need; absent where there are none */
    unused_machines?: UnusedMachine[];
    /**
     * The output swings the clock is verified on (`verificationPlanningConfigOf`), and the output cycles it was made on where a
     * search set them (`withPlanningPeriod`). Without `lcm` the cycles are the plan's own, and without `terminal_swing_count`
     * the swings are: a planned count that is not whole (Euclidean Swings) is left out.
     */
    planned: { terminal_swing_count?: number; lcm?: number };
}

/**
 * A listed clock as the check takes it: the clock its blueprint runs, with a subtick clock's counter or, rounded down, on whole
 * ticks. Undefined for a rounded clock that was not tried on its own window cycle: its checks are of another clock.
 */
export function finishedClockOf({ result, rounded }: Pick<ClockAlternative, "result" | "rounded">): FinishedClock | undefined {
    if (rounded !== undefined && !rounded.tried_on_its_window_cycle) return undefined;
    const { ticks, exact_ticks } = result.simulation_duration;
    const { windows_cut_away }: typeof result & WindowsCutAway = result;
    const window_cycle_ticks = rounded?.window_cycle_ticks ?? ticks;
    const subtick = rounded === undefined ? result.subtick : undefined;
    if (subtick === undefined && !Number.isInteger(window_cycle_ticks)) return undefined;
    // the check plans the build from the user's config, which does not have the period that a search set
    const { terminal_swing_count, lcm = result.used_lcm === result.computed_lcm ? undefined : result.used_lcm } =
        verificationPlanningConfigOf({} as Config, result).overrides ?? {};
    return {
        clock_windows: result.clock_windows, window_cycle_ticks,
        counter: subtick === undefined ? { ticks: window_cycle_ticks, scale: 1 }
            : { ticks: subtick.clock.window_cycle_ticks, scale: subtick.clock.scale },
        expected_output_items: result.stability_check.expected_output_items,
        swings: fractionalSwingsOf(result.output_cycle_plan, rounded === undefined ? exact_ticks : undefined),
        wired_inserters: (subtick ?? result).schedule.inserter_combinators.flatMap(decider => decider.inserter_ids),
        ...(result.unused_machines !== undefined && { unused_machines: result.unused_machines }),
        ...(windows_cut_away !== undefined && { windows_cut_away }),
        planned: { ...(terminal_swing_count !== undefined && { terminal_swing_count }), ...(lcm !== undefined && { lcm }) },
        ...(result.output_witness !== undefined && { witness_decider_order: true }),
    };
}

/**
 * The whole check of one finished clock on its build. It reads nothing of the other clocks. A run that cannot be made gives no
 * answer; an error of the generator itself is thrown.
 */
export function checkFinishedClock(config: Config, clock: FinishedClock, logger: Logger, report?: (done: number, of: number) => void,
    starts: readonly CheckedStart[] = sampledStartsOf(clock.counter.ticks)): SelectedClockCheck<RatedClockLoss> {
    const { clock_windows, wired_inserters, unused_machines, windows_cut_away, planned, ...rest } = clock;
    const wired = new Set(wired_inserters.map(id => `inserter:${id}`));
    const build = withWindowsCutAway(withTrialWiring({ ...config, overrides: { ...config.overrides, ...planned } }, () => wired, unused_machines), { windows_cut_away });
    let check: SelectedClockCheck;
    try {
        check = checkSelectedClock({ ...rest, config: build, windows: windowMap(clock_windows) }, logger, report, starts);
    } catch (error) {
        if (isInternalError(error)) throw error;
        logger.log(`The longer run gave no answer: ${error instanceof Error ? error.message : String(error)}`);
        return { answer: "none" };
    }
    if (check.answer !== "falls_short") return check;
    const items_per_second = check.loss.output_items_per_window_cycle * 60 * (config.setpoint.copies ?? 1) / clock.window_cycle_ticks;
    return { answer: "falls_short", loss: { ...check.loss, items_per_second,
        rate_off_target: items_per_second - rateDecimal(config.setpoint.items_per_second) } };
}

/**
 * Tells whether a finished clock holds from every place of its counter, from the judged start and from a full build. A clock is tried
 * until its first start that falls short. A run without an answer counts as one that falls short, and so does a clock with more
 * starts than the clocks before it left of `EVERY_START_LIMIT`.
 */
export function everyStartCheck(config: Config, logger: Logger): (clock: FinishedClock) => boolean {
    let left = EVERY_START_LIMIT;
    return clock => {
        const starts = everyStartOf(clock.counter.ticks);
        if (starts.length > left) return false;
        let held = 0;
        const { answer } = checkFinishedClock(config, clock, logger, done => { held = done; }, starts);
        left -= Math.min(starts.length, held + 1);
        return answer === "holds";
    };
}

/** Every start of a counter once. Neighbouring places often fall short together, so the order spreads out over a long counter. */
export function everyStartOf(counter_ticks: number): CheckedStart[] {
    // near the golden section of the counter, and without a common divisor, so that it meets every place
    let step = Math.max(1, Math.round(counter_ticks * 0.618));
    while (gcdNumberSigned(step, counter_ticks) !== 1) step++;
    return Array.from({ length: counter_ticks }, (_, index) => index * step % counter_ticks)
        .flatMap(place => [{ build: "full" as const, place }, { build: "judged" as const, place }]);
}

/** The places a clock starts at on a full build: evenly over its counter, or every one of a counter with fewer */
export function startPlacesOf(counter_ticks: number): number[] {
    const count = Math.min(FULL_START_PLACES, counter_ticks);
    return Array.from({ length: count }, (_, index) => Math.round(index * counter_ticks / count));
}

/**
 * Whether a clock that came up `missing` items short over a number of window cycles loses for good: more than a hand is
 * missing, and over twice as many window cycles more than half as much again. A dip that passes adds nothing to it.
 */
export function lossGoesOn(missing: number, missing_in_twice: number, hand: number): boolean {
    return missing > hand && missing_in_twice > 1.5 * missing;
}

/**
 * The products whose loss goes on, each by the hand of its fillers and takers: counted over `ticks`, then over twice as
 * many. The recording starts `lead_ticks` before both, because a drop or a pickup is a change from one tick to the next: one
 * on the first counted tick shows only against the tick before it, and the run is not known to repeat.
 */
function exportLossesThatGoOn(exported: readonly ExportedProduct[], { ticks, lead_ticks }: { ticks: number; lead_ticks: number }, stock: StockRecording): ExportShortfall[] {
    const shortIn = (counted_ticks: number) => exportShortfallsOfStock(exported, stock,
        { first_tick: lead_ticks, bin_ticks: null, ticks: lead_ticks + counted_ticks, count: 1, proven: false });
    const once = shortIn(ticks);
    return once.length === 0 ? [] : shortIn(2 * ticks).filter(later => {
        const before = once.find(it => sameItem(it.item, later.item));
        const { hand } = exported.find(it => sameItem(it.item, later.item))!;
        return before !== undefined && lossGoesOn(missingExportItems(before, ticks), missingExportItems(later, 2 * ticks), hand);
    });
}

/** What the clock loses from one start; null where it holds, `"none"` where it has no long run */
export function lossFrom(clock: CheckedClock, start: CheckedStart, logger: Logger): ClockLoss | null | "none" {
    const { windows, window_cycle_ticks, counter, expected_output_items } = clock;
    const config = withRoomForTheOutput(clock.config);
    const full = start.build === "full";
    const quiet = quietLogger(logger);
    const options: ClockTrialOptions = {
        ...clock.swings,
        // the run that fills the build takes no exact window cycle, which says nothing of one of whole ticks
        ...(full && Number.isInteger(window_cycle_ticks) && { exact_window_cycle: undefined }),
        ...(full && { keep_output_buffers: true, cold_start: false }),
        main_clock_shift: (counter.ticks - start.place) % counter.ticks / counter.scale,
    };
    const check_ticks = full ? FULL_START_TICKS : JUDGED_START_TICKS;
    return withWitnessDeciderOrder(clock.witness_decider_order === true, () => {
        const run = withLongRunsEndedWhereTheyFail(() =>
            longRunOfFreeRunningBuild(config, windows, window_cycle_ticks, expected_output_items, quiet, check_ticks, options, "hands"));
        if (run === null) return "none";
        if (run.keeps_up) return null;
        const clock_tick = start.place / counter.scale;
        const at = `from the ${start.build} start with the clock at tick ${clock_tick}`;
        // a run that repeats does for good what it did: one item short over the repeat adds up without end, and window cycles
        // that are only uneven lose nothing
        if (run.proven) {
            const loss = { start: start.build, clock_tick, expected_output_items, output_items_per_window_cycle: run.output_items_per_window_cycle };
            // the long run also names a belt for a bin more than a hand short, which the rest of the repeat can make good
            const repeat_ticks = run.cycle_window_cycles! * window_cycle_ticks;
            const export_shortfalls = run.export_shortfalls?.filter(it => missingExportItems(it, repeat_ticks) > PROVEN_CYCLE_TOLERANCE) ?? [];
            if (run.span_items < -FLOAT_ERROR) return export_shortfalls.length > 0 ? { ...loss, products_short: export_shortfalls } : loss;
            if (export_shortfalls.length > 0) return { ...loss, export_shortfalls };
            logger.log(`Longer run ${at}: nothing is missing over the ${run.cycle_window_cycles} periods that repeat`);
            return null;
        }
        // counted again over whole counters, after as many window cycles as the run had
        const cycles = Math.ceil(check_ticks / window_cycle_ticks / counter.scale) * counter.scale;
        const registry = createEntityRegistryFromConfig(config), target = targetItemOf(config.setpoint);
        const { hand } = targetOutputOf(target, registry);
        const exported = exportedProductsOf(config, registry);
        const recount = (warmup_window_cycles: number, simulate_window_cycles: number, recorded: ClockTrialOptions = {}) =>
            runClockOnBuild(config, windows, window_cycle_ticks, quiet, {
                ...options, warmup_window_cycles, simulate_window_cycles, factorio_states: false, record_histories: false, ...recorded,
            });
        const missingIn = (window_cycles: number) =>
            expected_output_items * window_cycles - recount(cycles, window_cycles).stability_check.actual_output_items;
        // as far as the long run that fell short lets the output be off, and never less than the rounding of a fluid's sum
        const allowed = Math.max(hand, FLOAT_ERROR);
        const missing = missingIn(cycles);
        // the other products whose loss goes on, over the same run
        const exportLosses = () => exported.length === 0 ? [] : exportLossesThatGoOn(exported, { ticks: cycles / counter.scale * counter.ticks, lead_ticks: counter.ticks },
            recount(cycles - counter.scale, 2 * cycles + counter.scale, { machine_stock: true, stock_detail: "hands" }).machine_stock!);
        if (missing <= allowed || !lossGoesOn(missing, missingIn(2 * cycles), allowed)) {
            const export_shortfalls = exportLosses();
            if (export_shortfalls.length > 0) {
                // a dip that passes, or what a hand on the edge of the count moves, is no other rate; a surplus is
                const output_items_per_window_cycle = expected_output_items - (missing < -allowed ? missing / cycles : 0);
                logger.log(`Longer run ${at}: a product gets less than is taken off its belts over ${2 * cycles} periods, and the loss goes on`);
                return { start: start.build, clock_tick, expected_output_items, output_items_per_window_cycle, export_shortfalls };
            }
            logger.log(`Longer run ${at}: it fell short, and the loss does not go on`);
            return null;
        }
        logger.log(`Longer run ${at}: ${missing} of ${expected_output_items * cycles} items missing over ${cycles} periods, and the loss goes on`);
        const products_short = exportLosses();
        return { start: start.build, clock_tick, expected_output_items, output_items_per_window_cycle: expected_output_items - missing / cycles,
            ...(products_short.length > 0 && { products_short }) };
    });
}

/** The starts of the check of the selected clock */
function sampledStartsOf(counter_ticks: number): CheckedStart[] {
    return [{ build: "judged", place: 0 }, ...startPlacesOf(counter_ticks).map(place => ({ build: "full" as const, place }))];
}

/** Tries the clock from each start until one falls short or gives no answer; `report` is told how many of them are done */
export function checkSelectedClock(clock: CheckedClock, logger: Logger, report?: (done: number, of: number) => void,
    starts: readonly CheckedStart[] = sampledStartsOf(clock.counter.ticks)): SelectedClockCheck {
    for (const [index, start] of starts.entries()) {
        const loss = lossFrom(clock, start, logger);
        if (loss === "none") return { answer: "none" };
        if (loss !== null) return { answer: "falls_short", loss };
        report?.(index + 1, starts.length);
    }
    return { answer: "holds" };
}
