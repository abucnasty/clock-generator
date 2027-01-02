import { itemLabel, sameItem } from '../../data/item-ref';
import type { InserterTimetableRecord } from '../run-log/timetable';
import type { Ratio } from '../../entities/traits/ratio';
import { targetInsertersOf, targetItemOf, targetMachinesOf, type TargetItem } from '../sequence/cycle/target-ends';
import type { Config, EnableControlOverrideConfig } from '../../config';
import { createEntityRegistryFromConfig } from '../sequence/config-registry';
import { OpenRange } from '../../data-types';
import { Entity, EntityId, handSizeFor, type ReadableEntityRegistry } from '../../entities';
import { laneItemsOf, takersOf } from '../../config/splitter-feeds';
import { Logger, default_logger } from '../../common/logger';
import type { StockDetail, StockRecording } from '../wake-ups/machine-stock';
import { countedInserters, type CountedInserter, type InserterCounters } from '../wake-ups/inserter-counters';
import { longRunCounts, wakeCountRequestOf, type WakeCount } from '../wake-ups/wake-count';
import {
    LONG_RUN_MAX_TICKS, LONG_RUN_SETTLE_SHARE, SINGLE_COPY_SCOPE, assessTargetProduction,
    attachRowWitness, judgeLongRun, judgeProvenCycle, longRunWindowCycles, outputReasonOf,
    recordSpanProof, wholeOutputRepeats,
    type ClockRunProof, type OutputReason, type StartUpShortfall, type TargetProduction,
} from '../assessment';
import { DisturbanceTrial, DisturbanceTrialOptions, DisturbanceTrialReport, disturbanceTrialsOf, ExcessLoss, LossOutcome, lossLimitOf, reportOf, type SkippedTrial, withEveryTrialCounted } from './disturbance-trial';
import { SerializableClockWindows, rotateRanges } from '../clock/clock';
import { subtickClockForWindowCycle, type SubtickWindowCycle } from '../../common/subtick-window-cycle';
import { orbitJudgingOn } from '../plan/run-backend';
import { TARGET_RATE_TOLERANCE } from '../search';
import { SIMULATION_BUDGET_TICKS } from '../plan/clock-window-cycle-limit';
import type { FractionalSwings, RunOptions, SimulationStabilityCheck } from '../plan/unclocked-run-types';
import { provenRepeatBin } from '../plan/unclocked-run-helpers';
import { runBuild, trialRunOf, type TrialRun } from '../plan/unclocked-run-build';
import { CLOCK_STARTS, ClockStart, StartDependence, StartOutcome, cycleOf, startVerdictOf, startsReachingTarget } from './start-dependence';
import { withChestDrillWindows } from '../generate/chest-drill-windows';
import type { FullOutputChest } from './full-output-chests';
import { ExportedProduct, ExportShortfall, exportedProductsOf, type ProductRatesOfRun } from './export-delivery';
import { ResultsTaken, resultTakersOf, resultsTakenOf } from '../explain/results-taken';
import { WakeUpsFromStarts, hasStockTheClockDoesNotSet, meanInserterCounters, rememberStartCounters, wakeUpsFromStarts } from '../wake-ups/wake-ups-from-starts';
import { withTickPurpose } from '../run-log/tick-ledger';
import { clockBuildInputs, clockBuildRun, exportShortfallsOfStock, heldOfItem, productRatesOfStock, quietLogger, runClockOnBuild } from './trial-core';
import type { ClockTrialOptions } from './trial-core';
import { windowMap } from '../installation';
import { withRoomForTheOutput } from './room-for-the-output';

/** Ticks a clock is run on its own to see that the build keeps up: ten minutes of game time */
export const FREE_RUNNING_CHECK_TICKS = 36000;

/**
 * Ticks the long run lasts when it verifies a clock WITH the windows of the inserters of a loop (see
 * `trialWithLoopWindows`): twice the standard check, the length of one game recording. The windows are an
 * optimisation, so they have to clear a longer run than the clock they are added to: with the standard length a
 * variant of the agricultural science sample (egg biochambers at speed 72, stack size 12 on the inserters into the
 * science biochamber) kept windows that came up a hand or more short in two window cycles of 200. A longer run is still not
 * a proof, only a smaller chance of keeping windows that drift.
 */
export const LOOP_WINDOW_CHECK_TICKS = 2 * FREE_RUNNING_CHECK_TICKS;

/**
 * The long run stops at this many window cycles: a drift shows within a hundred, and short window cycles would run thousands.
 * A fractional window cycle is run for more of them where it takes more for the judged part to hold one whole repeat of
 * the window cycle, up to LONG_RUN_MAX_TICKS (see longRunWindowCycles).
 */
const LONG_RUN_MAX_WINDOW_CYCLES = 120;

/** Window cycles the long run of a clock of this window cycle lasts when it is asked to cover `check_ticks` ticks (see longRunWindowCycles) */
export function longRunWindowCyclesOf(window_cycle_ticks: number, check_ticks: number = FREE_RUNNING_CHECK_TICKS, exact?: Ratio): number {
    const max_window_cycles = Math.floor((SIMULATION_BUDGET_TICKS - 1) / window_cycle_ticks);
    // a longer check than the standard one is not cut short by the cap on window cycles, which short window cycles would hit first
    const wanted_window_cycles = Math.ceil(check_ticks / window_cycle_ticks);
    return longRunWindowCycles(window_cycle_ticks, subtickClockForWindowCycle(window_cycle_ticks, exact), Math.min(check_ticks > FREE_RUNNING_CHECK_TICKS ? wanted_window_cycles : Math.min(LONG_RUN_MAX_WINDOW_CYCLES, wanted_window_cycles), max_window_cycles), max_window_cycles);
}

/**
 * Whether the long run of a clock of this window cycle counts no wake-ups whatever its windows (`longRunInputsOf` gives
 * null): without orbit judging, one window cycle covers the standard check; with it, the whole-tick bin of the window
 * cycle alone is longer than the longest long run, and the bin of a build with clocks of its own is no shorter. Arithmetic
 * only: nothing is planned or run.
 */
export function isWakeLessLongRunPeriod(window_cycle_ticks: number, exact?: Ratio): boolean {
    if (!orbitJudgingOn()) {
        return longRunWindowCyclesOf(window_cycle_ticks, FREE_RUNNING_CHECK_TICKS, exact) <= 1;
    }
    const repeat = subtickClockForWindowCycle(window_cycle_ticks, exact);
    const base_bin_ticks = repeat === null ? Math.floor(window_cycle_ticks) : repeat.window_cycle_ticks;
    return base_bin_ticks > Math.min(SIMULATION_BUDGET_TICKS - 1, LONG_RUN_MAX_TICKS);
}

export type LongRunLimit = "no_repeat" | "budget_cap" | "unsupported_control" | "excessive_lcm" | "failed_fill";

function orbitHorizon(config: Config, window_cycle_ticks: number, repeat: SubtickWindowCycle | null, exact?: Ratio) {
    const proof = provenRepeatBin(config, window_cycle_ticks, exact);
    const bin = proof ?? (repeat === null
        ? { ticks: Math.ceil(window_cycle_ticks), window_cycles: Math.ceil(window_cycle_ticks) / window_cycle_ticks }
        : { ticks: repeat.window_cycle_ticks, window_cycles: repeat.scale });
    const max_ticks = Math.min(SIMULATION_BUDGET_TICKS - 1, LONG_RUN_MAX_TICKS);
    const end = Math.min(max_ticks, Math.max(36_000, 52 * bin.ticks));
    const seek = Math.max(40 * bin.ticks, 14_400);
    const seek_cap = Math.min(LONG_RUN_MAX_TICKS - 2 * bin.ticks, SIMULATION_BUDGET_TICKS - 1);
    const fixed = ({ overrides }: { overrides?: { enable_control?: EnableControlOverrideConfig } }) => {
        const control = overrides?.enable_control;
        return control?.mode === "ALWAYS" || (control?.mode === "CLOCKED" && control.window_cycle_ticks !== undefined);
    };
    const supported = config.inserters.every(fixed) && (config.drills?.configs ?? []).every(fixed);
    const limit: LongRunLimit = !supported ? "unsupported_control" : proof === null ? "excessive_lcm"
        : seek >= seek_cap ? "budget_cap" : "no_repeat";
    return { bin, end, seek_repeat: proof !== null && Math.min(seek, seek_cap) >= bin.ticks, limit };
}

let ends_where_it_fails = false;

/** Makes checks of which a caller reads only whether the build keeps up: a long run ends at the first bin whose output is off */
export function withLongRunsEndedWhereTheyFail<T>(check: () => T): T {
    const outer = ends_where_it_fails;
    ends_where_it_fails = true;
    try {
        return check();
    } finally {
        ends_where_it_fails = outer;
    }
}

/** The bins that `judgeLongRun` judges in a run of this many window cycles; none where it has no bin of whole ticks */
export function stopOffOutputOf(window_cycles: number, window_cycle_ticks: number, repeat: SubtickWindowCycle | null, expected_per_window_cycle: number,
    hand: number): RunOptions["stop_off_output"] {
    const bin = Number.isInteger(window_cycle_ticks) ? { ticks: window_cycle_ticks, window_cycles: 1 }
        : repeat === null ? null : { ticks: repeat.window_cycle_ticks, window_cycles: repeat.scale };
    if (bin === null) return undefined;
    const settled = Math.floor(window_cycles / LONG_RUN_SETTLE_SHARE);
    // a run of two window cycles is judged from its start: tick 0, never the -0 that rounding up gives, which the core refuses
    const from_tick = Math.max(0, Math.ceil(settled * window_cycle_ticks - 1e-9));
    return { from_tick, bin_ticks: bin.ticks, expected: expected_per_window_cycle * bin.window_cycles, tolerance: hand };
}

type LongRunStart = FractionalSwings & Pick<ClockTrialOptions, "competing_takers_order" | "decider_order" | "main_clock_shift">;

/** Build the request of the long run of a clock. */
export function longRunInputsOf(config: Config, windows: Map<string, OpenRange[]>, window_cycle_ticks: number, logger: Logger,
    check_ticks: number, start: LongRunStart, stock_detail: StockDetail, record_timetable: boolean = false) {
    const repeat = subtickClockForWindowCycle(window_cycle_ticks, start.exact_window_cycle);
    const window_cycles = longRunWindowCyclesOf(window_cycle_ticks, check_ticks, start.exact_window_cycle);
    const enabled = orbitJudgingOn();
    if (!enabled && window_cycles <= 1) return null;
    const [built, clock_options] = clockBuildInputs(config, windows, window_cycle_ticks, logger, start);
    const orbit = enabled ? orbitHorizon(built, window_cycle_ticks, repeat, start.exact_window_cycle) : undefined;
    if (orbit !== undefined && orbit.bin.ticks > orbit.end) return null;
    // counted in the core where the span counted is the one of `rateObservationOf` without a trailing span
    const counted = orbit === undefined && stock_detail !== "hands" ? countedInserters(config) : undefined;
    const wake_count = counted && wakeCountRequestOf(counted);
    const optionsOf = (simulate_window_cycles: number, observation_ticks?: number, detect_repeat = observation_ticks === undefined): RunOptions =>
        ({ ...clock_options, simulate_window_cycles, machine_stock: true, factorio_states: false, detect_repeat,
            // the wake-ups are counted over the repeat after the one that ends the run (`rateObservationOf`); "hands" counts none
            ...(detect_repeat && stock_detail !== "hands" && { record_next_repeat: true }),
            ...(detect_repeat && wake_count !== undefined && { wake_count }),
            ...(observation_ticks !== undefined && { observation_ticks }),
            stock_detail, record_histories: false, without_output_lines: true,
            // the one-copy log's timetable (`keepTimetable`): the core counts the run as the same run without it
            ...(record_timetable && { record_timetable: true, log_timetable: true }) });
    return { built, repeat, orbit, optionsOf, counted,
        first: optionsOf(orbit === undefined ? window_cycles : orbit.end / window_cycle_ticks, orbit?.end, orbit?.seek_repeat) };
}

function recordedOutputOf(recorded: StockRecording, { output_ids, fluid_machines, target_item, taker_ids, item }: ReturnType<typeof targetOutputOf>) {
    // of a hand that carries other items too, the target alone; "hands" records no items of a hand that carries one kind
    const of = (it: StockRecording["inserters"][number], target: TargetItem["item"] | undefined) => target === undefined || it.held_item.length === 0 ? it.held : heldOfItem(it, target);
    // what a taker has taken so far, as a count that falls by each pickup: a rise of what its hand holds of the target
    const taken = (held: readonly number[]) => {
        let sum = 0;
        return held.map((items, t) => sum -= t > 0 && items > held[t - 1] ? items - held[t - 1] : 0);
    };
    return {
        held: recorded.inserters.filter(it => output_ids.has(it.inserter_id)).map(it => of(it, target_item)),
        produced: recorded.machines.flatMap(machine =>
            fluid_machines.has(machine.machine_id) && machine.fluid_produced !== undefined ? [machine.fluid_produced] : [])
            .concat(taker_ids.size === 0 ? [] : recorded.inserters.filter(it => taker_ids.has(it.inserter_id)).map(it => taken(of(it, item)))),
    };
}

interface LongRunExtraChecks {
    exported: readonly ExportedProduct[];
    result_takers?: ReturnType<typeof resultTakersOf>;
    window_cycle_ticks: number;
}

function longRunExtraChecks(recorded: StockRecording, bins: ReturnType<typeof judgeProvenCycle>, proved: boolean,
    { exported, result_takers, window_cycle_ticks }: LongRunExtraChecks) {
    // A repeat that starts at tick zero ends in the state it started from: its last tick supplies the hand before a drop on the first.
    const wrap = proved && bins.first_judged_tick === 0;
    const prefix = wrap ? 1 : 0;
    const judged_bins = { first_tick: bins.first_judged_tick + prefix, bin_ticks: bins.bin_ticks, ticks: recorded.ticks + prefix, count: bins.judged.length, proven: proved };
    const export_shortfalls = exportShortfallsOfStock(exported, recorded, judged_bins, wrap);
    const results_taken = result_takers === undefined ? undefined : resultsTakenOf(recorded, result_takers, bins.first_judged_tick, window_cycle_ticks);
    const results_kept_up = results_taken === undefined || results_taken.every(it => it.waiting_ticks === 0 && it.takers.every(taker => !taker.short));
    return { export_shortfalls, results_taken, results_kept_up, product_rates: () => productRatesOfStock(exported, recorded, judged_bins, wrap) };
}

/** Keep only the judgment inputs alive while the proof row can still be selected. */
export interface SpanProofInputs {
    output: ReturnType<typeof targetOutputOf>;
    expected_output_items: number;
    first_tick_drops: number | undefined;
    fluid_ok: boolean;
    extras: LongRunExtraChecks;
}

export function spanProofPasses(inputs: SpanProofInputs, recorded: StockRecording, repeat: NonNullable<TrialRun["state_repeat"]>): boolean {
    const { held, produced } = recordedOutputOf(recorded, inputs.output);
    const verdict = judgeProvenCycle(held, recorded.ticks, repeat, inputs.expected_output_items, inputs.output.hand, inputs.first_tick_drops, produced);
    const amount = assessTargetProduction(verdict, true);
    const { export_shortfalls, results_kept_up } = longRunExtraChecks(recorded, verdict, true, inputs.extras);
    return inputs.fluid_ok && verdict.keeps_up && (amount?.valid ?? true) && export_shortfalls.length === 0 && results_kept_up;
}

/**
 * What puts out the target, what takes it back, and how many items the output may be off: the largest hand of what is
 * counted in an output inserter or a taker, none where machines make a fluid. The takers take the target, counted as made,
 * back off the belts the output inserters drop it onto, directly or through a splitter (`takersOf`): what they take does not
 * leave the build.
 */
export function targetOutputOf(target: TargetItem, registry: Pick<ReadableEntityRegistry, "getAll">) {
    const output_ids = new Set(targetMachinesOf(target, registry)
        .flatMap(machine => targetInsertersOf(machine, target, registry).map(inserter => inserter.entity_id.id)));
    const output_inserters = registry.getAll().filter(Entity.isInserter).filter(inserter => output_ids.has(inserter.entity_id.id));
    const fluid_machines = new Set(targetMachinesOf(target, registry)
        .filter(machine => machine.output.output_block === null).map(machine => machine.entity_id.id));
    // the target, where it counts as made and an output inserter carries other items beside it
    const target_item = target.counts !== "destroyed" && output_inserters.some(it => it.filtered_items.size > 1) ? target.item : undefined;
    const belts = [...new Set(output_inserters.flatMap(it => EntityId.isBelt(it.sink.entity_id) ? [it.sink.entity_id.number] : []))];
    const takers = target.counts === "destroyed" || belts.length === 0 ? []
        : takersOf(registry.getAll().filter(Entity.isInserter), belts, target.item, output_inserters, laneItemsOf(registry));
    // without a `target_item` all that an output inserter drops is counted
    const hand = fluid_machines.size > 0 ? 0 : Math.max(1, ...output_inserters.flatMap(inserter =>
        (target_item === undefined ? [...inserter.filtered_items] : [target_item]).map(item => handSizeFor(inserter, item))),
        ...takers.map(taker => handSizeFor(taker, target.item)));
    return { output_ids, fluid_machines, hand, target_item, taker_ids: new Set(takers.map(it => it.entity_id.id)), item: target.item };
}

/**
 * A build does not always repeat with its clock, so one window cycle says little about it: in game builds with inserters
 * left always enabled held their rate for thousands of ticks before a window cycle came up a hand or two short, and a
 * machine with spare speed can drift for dozens of window cycles. The clock is run for ten minutes of game time or 120
 * window cycles instead, longer for a fractional window cycle whose repeat needs it, and judged on what follows the first third:
 * in bins of whole ticks (a window cycle, or the repeat of a fractional one), none more than a hand off what it expects
 * and all of them together within a hand.
 *
 * The run watches for the simulation state repeating at a bin boundary (see `detect_repeat`): a build on fixed
 * clocks repeats forever from a repeated state, so the run stops there and the bins of the repeating cycle are
 * judged instead, as a proof (`proven`) rather than a sample — every cycle bin within a hand, and the cycle as a
 * whole exactly at its expected output (see judgeProvenCycle). A run that never repeats within its window cycles is
 * judged as before.
 */
export function longRunOfFreeRunningBuild(
    config: Config,
    decider_windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number,
    expected_output_items: number,
    logger: Logger,
    check_ticks: number = FREE_RUNNING_CHECK_TICKS,
    /** How the run starts; by default the judged start (`overrides.judged_start`) with the default orders */
    start: LongRunStart = {},
    /** What the caller reads of the stock: the stock it gets is recorded in no more detail */
    stock_detail: StockDetail = "full",
    /** A reader put into each run's context before its first tick (the maker log's); it changes nothing in the run */
    keepTimetable?: (records: InserterTimetableRecord[]) => void,
    observe_proof = false,
): {
    keeps_up: boolean;
    /** The run ended where its output fell off (`withLongRunsEndedWhereTheyFail`): it does not keep up, and no other figure here is of a whole run */
    ended_early: boolean;
    /** Actual controls passed to the long run, for comparing a preview with its candidate. */
    built: Config;
    /** The judged span's amount under the strict target amount, which `keeps_up` requires */
    target_production: TargetProduction | undefined;
    /** Under the strict target amount, on a proven run: the items short before its repeat starts, where any were */
    start_up_shortfall: StartUpShortfall | undefined;
    output_items_per_window_cycle: number;
    /** Items the output inserters dropped in each judged bin */ judged: number[];
    off_bins: number;
    span_items: number;
    stock: StockRecording;
    /** The stock and bounds to read for per-minute counters, independently of the output judgment. */
    rateObservation: (sample_bin_ticks?: number | null) => RateObservation;
    /** The core's own count of the wake-ups, over the span `rateObservation` gives without a bin */
    wake_count?: { count: WakeCount; counted: readonly CountedInserter[] };
    /** The judged bins have a repeat, with the safety horizon recorded when a drift check was requested. */
    proven: boolean;
    proof: ClockRunProof;
    limit: LongRunLimit | undefined;
    /** Where the mean output is the expected output and one or more bins are off it by more than the tolerance (`outputReasonOf`) */
    output_reason: OutputReason | undefined;
    /** Clock window cycles in the proven repeating cycle; null when the run never repeated */
    cycle_window_cycles: number | null;
    /** Tick of the run the first judged bin starts at, for judging the same window the verdict is of */
    first_judged_tick: number;
    /**
     * The clock tick of the game at that first judged tick (`AsBuiltStabilityCheck.clock_tick_at_first_judged`); undefined
     * where a clock starts again with the recorded run (`BuildRun.every_clock_runs_through`)
     */
    clock_tick_at_first_judged: number | undefined;
    /** The chests the output goes into that nothing empties and that were full where the run ended */
    full_output_chests: FullOutputChest[] | undefined;
    /** The export belts that received less than their consumers take over the judged part; undefined when none did */
    export_shortfalls: ExportShortfall[] | undefined;
    /** What each product that leaves on belts got a second over the judged part, of one copy; empty where there is none */
    product_rates: ProductRatesOfRun;
    /** For a target that counts an item destroyed: what was taken of the results its machines place, over the judged part */
    results_taken: ResultsTaken[] | undefined;
} | null {
    // every build: a machine with spare speed over its plan can drift for dozens of window cycles before it shows
    const registry = createEntityRegistryFromConfig(config);
    const inputs = longRunInputsOf(config, decider_windows, window_cycle_ticks, logger, check_ticks, start, stock_detail, keepTimetable !== undefined);
    if (inputs === null) return null;
    const { built, repeat, orbit, optionsOf, first, counted } = inputs;
    // what the output inserters drop, counted as the recordings of a build are: by whole window cycles of the clock that
    // is built, which for a fractional window cycle is the subtick clock and its repeat (see long-run.ts)
    // (or, for a target that counts an item destroyed, what the inserters that bring it in from outside drop)
    const target = targetItemOf(config.setpoint);
    // Count at the same boundary as the plan: after an output buffer, not where machines fill it. Machines sharing
    // a buffer share its takers too, so each taker contributes only once.
    const output = targetOutputOf(target, registry);
    const { fluid_machines, hand } = output;
    // only its stock is read, which names the state of every inserter itself
    const runOf = (options: RunOptions, stop_off_output?: RunOptions["stop_off_output"]) => {
        const observe = observe_proof && options.detect_repeat;
        const build_run = withTickPurpose("long_run", () => runBuild(built,
            { ...options, ...(observe && { observe_repeat_proof: true }), ...(stop_off_output !== undefined && { stop_off_output }) }));
        if (keepTimetable && build_run.timetable) keepTimetable(build_run.timetable);
        return { build_run, run: trialRunOf(build_run) };
    };
    const window_cycles = first.simulate_window_cycles!;
    let simulated_window_cycles = window_cycles;
    // only where the output inserters' drops are the whole judgment of a bin, and the bins are those of `judgeLongRun`
    const stop_off_output = ends_where_it_fails && orbit === undefined && fluid_machines.size === 0 && target.counts !== "destroyed"
        ? stopOffOutputOf(window_cycles, window_cycle_ticks, repeat, expected_output_items, hand) : undefined;
    let { build_run, run } = runOf(first, stop_off_output);
    if (!run.machine_stock) {
        return null;
    }
    const ended_early = stop_off_output !== undefined && run.state_repeat === undefined
        && build_run.recorded_duration.ticks < Math.floor(window_cycles * window_cycle_ticks);
    const judged = (recorded: StockRecording, state_repeat: TrialRun["state_repeat"], first_tick_drops: number = 0) => {
        const { held, produced } = recordedOutputOf(recorded, output);
        // the first third of the run carries its start-up, which a loop can take a dozen window cycles to work out of, as a
        // build does in game before a recording is settled; a build is judged by what follows: the span as a whole has
        // to come out within a hand, and no bin further off than a hand. A run that repeated is judged on its cycle.
        const verdict = state_repeat !== undefined
            ? judgeProvenCycle(held, recorded.ticks, state_repeat, expected_output_items, hand, first_tick_drops, produced)
            : judgeLongRun(held, recorded.ticks, window_cycle_ticks, repeat, expected_output_items, hand, first_tick_drops, produced, orbit?.bin);
        // under the strict amount the judged span must move its target in all: a proven cycle as it is, the settled bins
        // of a sample over whole repeats of its output where it repeats in them (`wholeOutputRepeats`)
        const amount = state_repeat !== undefined || orbit !== undefined
            ? assessTargetProduction(verdict, state_repeat !== undefined) : sampledAmountOf(verdict);
        return { held, produced, verdict, amount };
    };
    let { held, produced, verdict, amount: target_production } = judged(run.machine_stock, run.state_repeat, build_run.output_dropped_at_first_tick);
    // Under the strict amount a sample short by a hand or less is run on, up to the cap the long run is lengthened to
    // (LONG_RUN_MAX_TICKS), for its repeat: where the repeat is proven the amount is judged on it alone, so a start-up
    // loss inside the sampled span is not charged as rate; where it is not, the sample stands as it was judged.
    if (!ended_early && orbit === undefined && target_production !== undefined && !target_production.valid && run.state_repeat === undefined && target_production.shortfall <= hand) {
        const longest = Math.min(Math.floor(LONG_RUN_MAX_TICKS / window_cycle_ticks), Math.floor((SIMULATION_BUDGET_TICKS - 1) / window_cycle_ticks));
        if (longest > window_cycles) {
            const longer = runOf(optionsOf(longest));
            logger.log(`Free running build short by ${target_production.shortfall} (a hand or less) over ${window_cycles} periods: run on for ${longest}, `
                + (longer.run.state_repeat !== undefined ? "its repeat is proven" : "no repeat proven, the sample stands"));
            if (longer.run.state_repeat !== undefined && longer.run.machine_stock) {
                ({ build_run, run } = longer);
                simulated_window_cycles = longest;
                ({ held, produced, verdict, amount: target_production } = judged(longer.run.machine_stock, run.state_repeat, build_run.output_dropped_at_first_tick));
            }
        }
    }
    const stock = run.machine_stock!;
    const proven = run.state_repeat !== undefined;
    const cycle_window_cycles = run.state_repeat === undefined ? null : run.state_repeat.cycle_bins * run.state_repeat.window_cycles_per_bin;
    // the mean is the expected output to within the rate tolerance of the ranking, which is over all the copies: the
    // long run is of one copy
    const output_reason = outputReasonOf(verdict, TARGET_RATE_TOLERANCE * window_cycle_ticks / 60 / (config.setpoint.copies ?? 1), cycle_window_cycles);
    const start_up_shortfall = proven
        ? startUpShortfallOf(held, verdict.first_judged_tick, window_cycle_ticks, expected_output_items, build_run.output_dropped_at_first_tick, produced)
        : undefined;
    // the products are judged in the bins of the output: their belts have to receive their rate in every bin
    const extras = {
        exported: exportedProductsOf(config, registry),
        result_takers: target.counts === "destroyed" ? resultTakersOf(registry) : undefined,
        window_cycle_ticks,
    };
    const { export_shortfalls, results_taken, results_kept_up, product_rates } = longRunExtraChecks(stock, verdict, proven, extras);
    if (export_shortfalls.length > 0) {
        logger.log(`Free running build: ${export_shortfalls.map(it => `${it.belt_ids === undefined ? `belt ${it.belt_id}` : `belts ${it.belt_ids.join(", ")}`} got ${Number(it.delivered_per_second.toFixed(2))} ${itemLabel(it.item)} a second, consumers take ${it.expected_per_second}`).join("; ")}`);
    }
    const bins = verdict.bin_ticks === null ? "span(s)" : verdict.window_cycles_per_bin === 1 ? "periods" : `repeats of ${verdict.window_cycles_per_bin} periods (${verdict.bin_ticks} ticks)`;
    logger.log(`Free running build${ended_early ? ", ended where its output fell off," : ""} over ${verdict.judged.length} ${bins}${proven ? " (repeats forever)" : ""}: moved ${verdict.total} of ${verdict.expected_total}, ${verdict.off_bins.length} more than a hand off the expected ${verdict.expected_per_bin} (${verdict.off_bins.map(it => `${it.index}: ${it.items}`).join(", ") || "none"})`);
    if (!results_kept_up) {
        logger.log(`Free running build: results not taken out as they came: ${JSON.stringify(results_taken)}`);
    }
    const proof = run.repeat_proof;
    const sampled_bin = orbit?.bin ?? (repeat === null ? undefined : { ticks: repeat.window_cycle_ticks, window_cycles: repeat.scale });
    const recorded_ticks = build_run.recorded_duration.ticks;
    const complete_bins = sampled_bin === undefined ? 0 : Math.floor(recorded_ticks / sampled_bin.ticks);
    const sampled_cycles = sampled_bin !== undefined && complete_bins > 0 ? Math.floor(complete_bins * sampled_bin.window_cycles)
        : Math.floor(recorded_ticks / window_cycle_ticks);
    const row: ClockRunProof = { part: "long_run", ...(proof?.status === "proved" ? proof
        : { status: "sampled", window_cycles: run.state_repeat === undefined ? sampled_cycles : proof?.window_cycles ?? sampled_cycles,
            ...(proof?.reason !== undefined && { reason: proof.reason }) }) };
    if (row.status === "proved") {
        attachRowWitness(row, run.repeat_proof, SINGLE_COPY_SCOPE);
    }
    const fluid_ok = run.stability_check.fluid_balance === undefined || run.stability_check.holds;
    const keeps_up = !ended_early && fluid_ok && verdict.keeps_up && (target_production?.valid ?? true) && export_shortfalls.length === 0 && results_kept_up;
    recordSpanProof(row, run.repeat_proof, keeps_up, { output, expected_output_items,
        first_tick_drops: build_run.output_dropped_at_first_tick, fluid_ok, extras });
    return {
        keeps_up,
        ended_early,
        built,
        target_production,
        start_up_shortfall,
        results_taken,
        output_items_per_window_cycle: verdict.output_items_per_window_cycle,
        judged: verdict.judged,
        off_bins: verdict.off_bins.length,
        span_items: verdict.total - verdict.expected_total,
        stock,
        rateObservation: sample_bin_ticks => rateObservationOf(stock, run.state_repeat,
            ticks => run.next_repeat_stock ?? runOf(optionsOf(simulated_window_cycles, ticks)).run.machine_stock!, sample_bin_ticks,
            orbit === undefined ? undefined : verdict.first_judged_tick),
        ...(run.wake_count !== undefined && counted !== undefined && { wake_count: { count: run.wake_count, counted } }),
        proven,
        proof: row,
        limit: proven || orbit === undefined ? undefined : build_run.orbit_fill_failed ? "failed_fill" : orbit.limit,
        output_reason,
        cycle_window_cycles,
        first_judged_tick: verdict.first_judged_tick,
        // only where every clock ran on from the warm-up: a clock that started again with the recording (one of p/q ticks)
        // stands at no one tick a replay from the judged start reaches
        clock_tick_at_first_judged: build_run.clock_tick_at_start !== undefined && build_run.every_clock_runs_through === true
            ? build_run.clock_tick_at_start + verdict.first_judged_tick : undefined,
        full_output_chests: run.stability_check.full_output_chests,
        export_shortfalls: export_shortfalls.length > 0 ? export_shortfalls : undefined,
        product_rates: extras.exported.length > 0 ? product_rates().map(rate =>
            export_shortfalls.some(it => sameItem(it.item, rate.item)) ? { ...rate, short: true as const } : rate) : [],
    };
}

interface RateObservation {
    stock: StockRecording;
    from_tick: number;
    to_tick: number;
}

/** Observe a complete proven repeat, or the recorded portion of a settled sample. */
export function rateObservationOf(
    stock: StockRecording,
    state_repeat: TrialRun["state_repeat"],
    /** The run recorded for this many ticks, past the repeat that ended it */
    replayThrough: (observation_ticks: number) => StockRecording,
    sample_bin_ticks: number | null = null,
    trailing_from?: number,
): RateObservation {
    if (state_repeat !== undefined) {
        // The first repeat supplies steady history for the wake-up lists. Start the observation at its
        // closing boundary and retain a look-ahead for merged crafts.
        const { bin_ticks, from_bin, cycle_bins } = state_repeat;
        const from_tick = (from_bin + cycle_bins) * bin_ticks;
        const to_tick = from_tick + cycle_bins * bin_ticks;
        const replay = replayThrough(to_tick + 1);
        return { stock: replay, from_tick, to_tick: Math.min(to_tick, replay.ticks) };
    }
    if (trailing_from !== undefined) return { stock, from_tick: trailing_from, to_tick: stock.ticks };
    const settled = Math.floor(stock.ticks / LONG_RUN_SETTLE_SHARE);
    const from_tick = sample_bin_ticks === null ? settled : Math.ceil(settled / sample_bin_ticks) * sample_bin_ticks;
    const to_tick = sample_bin_ticks === null ? stock.ticks
        : from_tick + Math.max(0, Math.floor((stock.ticks - from_tick) / sample_bin_ticks)) * sample_bin_ticks;
    return { stock, from_tick, to_tick };
}

/**
 * What a proven run moved short of its target before its repeat starts at `orbit_tick`: the items its output inserters
 * dropped against what the window cycles before it expect. Undefined where nothing was short.
 */
function startUpShortfallOf(held: readonly (readonly number[])[], orbit_tick: number, window_cycle_ticks: number,
    expected_per_window_cycle: number, first_tick_drops: number = 0, produced: readonly (readonly number[])[] = []): StartUpShortfall | undefined {
    let dropped = orbit_tick > 0 ? first_tick_drops : 0;
    for (const series of held) {
        for (let t = 1; t < orbit_tick; t++) {
            if (series[t] < series[t - 1]) dropped += series[t - 1] - series[t];
        }
    }
    if (orbit_tick > 1) for (const counter of produced) dropped += counter[orbit_tick - 1] - counter[0];
    const orbit_start_window_cycle = Math.round(orbit_tick / window_cycle_ticks);
    const items = expected_per_window_cycle * orbit_start_window_cycle - dropped;
    return items > 0 ? { orbit_start_window_cycle, items } : undefined;
}

/** The amount of a sampled long run, over the whole repeats of its output in its judged bins (`wholeOutputRepeats`) */
function sampledAmountOf(verdict: ReturnType<typeof judgeLongRun>): TargetProduction {
    const { bins, total } = wholeOutputRepeats(verdict.judged);
    return assessTargetProduction({ total, expected_total: verdict.expected_per_bin * bins,
        output_items_per_window_cycle: total / (verdict.window_cycles_per_bin * bins) }, false);
}

/**
 * Runs a build driven only by clock windows, as its blueprint does in game, for a number of window cycles, and returns what
 * every machine and inserter held after each tick. For laying the simulator against a recording of the same clock.
 */
export function simulateClockOnly(
    config: Config,
    clock_windows: SerializableClockWindows,
    window_cycle_ticks: number,
    window_cycles: number,
    logger: Logger = default_logger,
    /**
     * How the build is when the clock starts. By default the judged start (`overrides.judged_start`): the build
     * filled as far as no clock controls it, or empty machines, buffers and hands where it says "cold", and the clock from
     * tick 0. The inserters that compete for a product are served in
     * `competing_takers_order`. `keep_output_buffers` leaves the machines the output is taken from as full as they get
     * when nothing takes it, and starts the clock at once. `start_stock` names what machines hold instead, to start in a
     * state the game was recorded in: with `warmup_window_cycles: 0` the first tick of the run is the first tick after that
     * state, and `main_clock_shift` puts the clock where it was then. `start_containers` names what containers hold then.
     */
    start: Pick<ClockTrialOptions, "cold_start" | "competing_takers_order" | "keep_output_buffers" | "warmup_window_cycles" | "start_stock" | "start_hands" | "start_containers" | "main_clock_shift"> = {},
): StockRecording {
    const windows = windowMap(clock_windows);
    const run = clockBuildRun(
        { ...config, overrides: { ...config.overrides, derive_clock_windows: false } }, windows, window_cycle_ticks, logger,
        { ...start, simulate_window_cycles: window_cycles, machine_stock: true, factorio_states: false },
    );
    return run.machine_stock!;
}

/**
 * Whether a clock survives backpressure loss (GOALS.md): the build is run on the windows alone, as its blueprint runs
 * it, once undisturbed and once for every loss it can have (each item that comes off a belt or out of a chest stops
 * arriving, each item it puts on a belt or in a chest is not taken away), and has to be back at exactly its expected
 * output after each. Every loss is run from the judged start alone: the lane phases and the orders of the inserters that
 * take one product from one machine that the clock-only check varies are not varied here. The losses stop at the first
 * the clock does not get back from; the ones left are reported as not tried.
 * See disturbance-trial.ts for how a loss is run and judged.
 *
 * The config has to be the one the clock was planned on, as for clockFromWindows: the plan gives a fuel inserter its
 * clock. `expected_output_items` is what the output inserters drop in a window cycle of the clock when it holds.
 */
export function disturbanceTrialOf(
    config: Config,
    clock_windows: SerializableClockWindows,
    window_cycle_ticks: number,
    expected_output_items: number,
    logger: Logger = default_logger,
    options: Omit<DisturbanceTrialOptions, "loss" | "window_cycle_ticks" | "expected_output_items"> = {},
    /** Called before the run of each loss, the one with nothing cut included (`index` 0), of `total` in all */
    onLoss?: (loss: DisturbanceTrial, index: number, total: number) => void,
    /** Options of one loss over `options`, where a loss is tried in a way of its own (see resultLossOptionsOf) */
    optionsFor?: (loss: DisturbanceTrial) => Partial<DisturbanceTrialOptions>,
    /** The excesses of results that come by chance the clock is tried with too, after the losses (randomExcessLossesOf) */
    excesses: readonly ExcessLoss[] = [],
    /** How the clock's runs plan, as the clock was planned (`fractionalSwingsOf`) */
    swings: FractionalSwings = {},
): DisturbanceTrialReport {
    const windows = windowMap(clock_windows);
    // the trials make far more than the clock's own run: a chest that only fills would be full in the later ones, and its
    // stock never repeats, so nothing after a loss could be proved
    config = withRoomForTheOutput(config);
    const check_config = { ...config, overrides: { ...config.overrides, derive_clock_windows: false } };
    // each loss on a run of its own, so that a clock one loss breaks is not broken for the next
    const runOf = (loss: DisturbanceTrialOptions["loss"], skipped?: readonly SkippedTrial[]): LossOutcome => runClockOnBuild(check_config, windows, window_cycle_ticks, logger, {
        ...swings,
        factorio_states: false,
        without_output_lines: true,
        disturbance_trial: { loss_limit_ticks: loss_limit?.ticks, ...options, ...optionsFor?.(loss), loss, window_cycle_ticks, expected_output_items,
            ...(skipped !== undefined && { skipped_trials: skipped }) },
    }).disturbance_trial!;
    // a loss the clock does not recover from has every trial of its plan counted (withEveryTrialCounted)
    const outcomeOf = (loss: DisturbanceTrialOptions["loss"]): LossOutcome =>
        withEveryTrialCounted(runOf(loss), skipped => runOf(loss, skipped));
    const registry = createEntityRegistryFromConfig(config);
    const losses: DisturbanceTrial[] = [...disturbanceTrialsOf(registry, config.setpoint.item), ...excesses];
    // a build whose items spoil is tried with losses shorter than its loss limit only
    const loss_limit = lossLimitOf(registry);
    const tried = (loss: DisturbanceTrial, index: number): LossOutcome => {
        onLoss?.(loss, index, losses.length + 1);
        return outcomeOf(loss);
    };
    const undisturbed = tried({ kind: "none" }, 0);
    // The losses are tried in the order disturbanceTrialsOf gives: the supplies, then the outputs, the product's first.
    // Of the losses the clocks of the samples do not get back from, the supplies are the more often, and no other order
    // saves more than a point and a half of the trials. They stop at the first the clock does not get back from: it does
    // not recover whatever the rest do, and the rest are reported as not tried.
    const outcomes: LossOutcome[] = [];
    for (const loss of losses) {
        const outcome = tried(loss, outcomes.length + 1);
        outcomes.push(outcome);
        if (!outcome.recovers) {
            break;
        }
    }
    return reportOf(window_cycle_ticks, expected_output_items, undisturbed, outcomes, loss_limit, losses.slice(outcomes.length));
}

/**
 * Where a clock gets to from the starts of CLOCK_STARTS: each is run as the long run of the clock is, from that start,
 * and judged on what follows its first third. Every start is judged on the same checks (`startsReachingTarget`): the
 * judged start on all the checks of the generator (`cold_holds`), the others on their long run, unless the judged start
 * fails a check that is not about the start, which fails every start. A clock whose window cycle is too long for
 * a long run is judged on one window cycle. `expected_output_items` is what a window cycle has to move.
 */
export function startDependenceOf(
    config: Config,
    clock_windows: SerializableClockWindows,
    window_cycle_ticks: number,
    expected_output_items: number,
    cold_holds: boolean,
    logger: Logger,
    starts: readonly ClockStart[] = CLOCK_STARTS,
    /** How the clock's runs plan, as the clock was planned (`fractionalSwingsOf`) */
    swings: FractionalSwings = {},
): StartDependence {
    const windows = windowMap(clock_windows);
    const check_config = { ...config, overrides: { ...config.overrides, derive_clock_windows: false } };
    // a clock stands at another place of a window cycle of a whole number of ticks only; a fractional one is tried unshifted
    const tried = starts.filter(start => start.clock_shift === 0 || Number.isInteger(window_cycle_ticks));
    const runs = tried.map(start => withTickPurpose("start_dependence", () => {
        // A start changes the shared counter's position, including computed by-product predicates on that counter.
        const order = { ...swings, competing_takers_order: start.competing_takers_order, decider_order: start.decider_order,
            main_clock_shift: start.clock_shift === 0 ? 0 : window_cycle_ticks - start.clock_shift % window_cycle_ticks };
        const long_run = longRunOfFreeRunningBuild(check_config, windows, window_cycle_ticks, expected_output_items, logger, FREE_RUNNING_CHECK_TICKS, order, "hands");
        const keeps_up = long_run !== null
            ? long_run.keeps_up
            : runClockOnBuild(check_config, windows, window_cycle_ticks, logger, { factorio_states: false, ...order }).stability_check.holds;
        return { long_run, keeps_up };
    }, { claim: true }));
    // the first start is the one the clock is judged on: all its checks decide, not the long run alone; a clock that
    // fails one of the checks that are not about the start fails from every start
    const reaching = startsReachingTarget(cold_holds, runs.map(it => it.keeps_up));
    const outcomes: StartOutcome[] = tried.map((start, index) => {
        const { long_run } = runs[index];
        return {
            id: start.id,
            label: start.label,
            reaches_target: reaching[index],
            output_items_per_window_cycle: long_run?.output_items_per_window_cycle ?? null,
            cycle: long_run === null ? null : cycleOf(long_run.judged),
            off_bins: long_run === null ? null : { count: long_run.off_bins, of: long_run.judged.length },
            span_items: long_run?.span_items ?? null,
            long_run_keeps_up: long_run?.keeps_up ?? null,
        };
    });
    return { verdict: startVerdictOf(outcomes), starts: outcomes, expected_output_items };
}

/**
 * The wake-ups of a clock from the starts of wake-ups-from-starts.ts, or null where its build holds no stock the clock
 * does not set (no loop of machines, no machine that makes its own ingredient: nothing is run) or a start has no long
 * run. Each start is the judged start with the clock standing at a place in its window cycle, run as the long run of the clock
 * is (`longRunOfFreeRunningBuild`, `long_run_ticks` long, as the clock's own was) and counted over whole bins of its
 * judged part, a window cycle or the repeat of a fractional one, so that two starts that settle alike give the same figure
 * whatever place they start at. The config is the one the clock was planned on, with its output swings.
 */
export function wakeUpsFromStartsOf(
    config: Config,
    clock_windows: SerializableClockWindows,
    window_cycle_ticks: number,
    expected_output_items: number,
    long_run_ticks: number,
    logger: Logger,
    /** How the clock's runs plan, as the clock was planned (`fractionalSwingsOf`) */
    swings: FractionalSwings = {},
): WakeUpsFromStarts | null {
    const check_config = { ...config, overrides: { ...config.overrides, derive_clock_windows: false } };
    if (!hasStockTheClockDoesNotSet(createEntityRegistryFromConfig(check_config))) {
        return null;
    }
    const windows = withChestDrillWindows(check_config, windowMap(clock_windows), window_cycle_ticks);
    const counted = countedInserters(check_config);
    const repeat = subtickClockForWindowCycle(window_cycle_ticks, swings.exact_window_cycle);
    const bin = Number.isInteger(window_cycle_ticks) ? window_cycle_ticks : repeat?.window_cycle_ticks ?? null;
    const quiet = quietLogger(logger);
    const per_start_counters: InserterCounters[] = [];
    const figureAt = (place: number): number | null => {
        const standing = place === 0 ? windows
            : new Map(Array.from(windows, ([key, ranges]) => [key, rotateRanges(ranges, place, window_cycle_ticks)] as const));
        const long_run = withTickPurpose("wakeups_from_starts", () =>
            longRunOfFreeRunningBuild(check_config, standing, window_cycle_ticks, expected_output_items, quiet, long_run_ticks, swings, "wake-ups"), { claim: true });
        if (long_run === null) {
            return null;
        }
        const span = long_run.rateObservation(bin);
        const ticks = span.to_tick - Math.max(1, span.from_tick);
        if (ticks <= 0) return null;
        const measured = longRunCounts(span, check_config, long_run.wake_count, counted);
        per_start_counters.push(measured.counters);
        return measured.wake_ups.wake_ups_per_minute;
    };
    const from_starts = wakeUpsFromStarts(window_cycle_ticks, figureAt);
    if (from_starts !== null) {
        const mean = meanInserterCounters(per_start_counters);
        if (mean !== null) rememberStartCounters(from_starts, mean);
    }
    return from_starts;
}

/**
 * The measured amount of a run of one span under the strict target amount: the whole counter it observed where it observed
 * one (`firstClockSpan`), else the complete repeat of more than one window cycle where its warm-up found one, else the one
 * window cycle it measured. A repeat of one window cycle, or a whole-counter span, is a repeating cycle; one window cycle is a sample.
 */
export function measuredAmountOf(check: SimulationStabilityCheck): { target_production: TargetProduction; output_basis: "long-run mean" | "one period" } {
    const span = check.observation_span;
    const repeat = span === undefined && check.repeat_output_items !== undefined && (check.repeat_window_cycles ?? 0) > 1;
    const window_cycles = span?.window_cycles ?? (repeat ? check.repeat_window_cycles! : 1);
    const total = span?.output_items ?? (repeat ? check.repeat_output_items! : check.actual_output_items);
    return {
        target_production: assessTargetProduction({ total, expected_total: check.expected_output_items * window_cycles,
            output_items_per_window_cycle: total / window_cycles }, span !== undefined || repeat || check.repeat_window_cycles === 1),
        output_basis: window_cycles > 1 ? "long-run mean" : "one period",
    };
}
