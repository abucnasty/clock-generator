import { ItemMap, type ItemRef } from '../data/item-ref';
import { windowCycleTicks, type WindowCycle } from '../common/subtick-window-cycle';
import assert from '../common/assert';
import { targetInsertersOf, targetItemOf, targetMachinesOf } from './sequence/cycle/target-ends';
import type { Config } from '../config';
import type { EnableControlOverrideConfig, EnableControlRange } from '../config/schema';
import { InserterClock, unplannedInserterClocks } from './sequence/unplanned-inserter-clock';
import { createEntityRegistryFromConfig } from './sequence/config-registry';
import type { OpenRange } from '../data-types';
import { Entity, EntityId, Inserter, Machine } from '../entities';
import type { Logger } from '../common/logger';
import type { StockRecording } from './machine-stock';
import type { WakeUps } from './wake-ups';
import type { InserterCounters } from './inserter-counters';
import { judgeCounterSpan, OutputReason } from './long-run';
import type { DisturbanceTrialVerdict } from './disturbance-trial';
import { rotateRanges, shiftRangesForCircuitLatency } from './clock';
import { withoutInternalTerminalSwingCount } from './output-swing-pass';
import { withOwnStabilityCheck } from './plan/run-memo';
import type { ConfirmationCut } from './confirmation-cut';
import { historiesAskedAtOnce } from './plan/run-backend';
import { wholeCounterOf } from './plan/clock-window-cycle-limit';
import type { TargetProduction } from './target-production';
import { LCM_STABILITY_TOLERANCE, trial_wiring, withTrialWiring } from './plan/unclocked-run-types';
import type { BlueprintGenerationResult, BuildRun, RunOptions, SimulationStabilityCheck, TrialConfig } from './plan/unclocked-run-types';
import { alwaysEnabledByConfig, withInserterClocks } from './plan/unclocked-run-helpers';
import { runBuild, seamOptionsOf, trialRunOf, type RepeatCertificate, type TrialRun } from './plan/unclocked-run-build';
import type { ClockRunProof, PricedProofSummary, ProofLedgerRow } from './proof-ledger';
import type { LoopStockBound } from './candidates/loop-stock-bound';
import type { StartDependence } from './start-dependence';
import { DeciderOrder, deciderBuildOrder, reversedDeciderOrder, witnessDeciderBuildOrder, witnessDeciderOrderOn } from './decider-order';
import type { FullOutputChest } from './full-output-chests';
import { ExportedItem, ExportShortfall, exportShortfallsOfRun, exportedItemsOf } from './export-delivery';
import type { ResultsTaken } from './results-taken';
import { TakerOrder, independentTakerOrdersToCheck } from './taker-order';
import { CIRCUIT_LATENCY_TICKS } from '../common/rule-constants';
import type { WakeUpsFromStarts } from './wake-ups-from-starts';
import type { ClockSharedLaneLoss } from './shared-lane-verdict';
import type { LongRunLimit } from './trial-long-run';

/**
 * Number of clock start offsets the as-built check tries. Depending on how the clock lines up with the
 * machines when it starts, a factory can settle into different steady states (seen in game: 64/32 instead of 96).
 */
export const AS_BUILT_START_PHASES = 12;


/** Start phases for the confirming check; failing phases can be a narrow band that the quick check skips */
export const FULL_CHECK_START_PHASES = 112;



/**
 * What the trial of a clock on its build found, in the terms of GOALS.md: whether it holds its expected output, whether
 * it survives backpressure loss, the rate it runs the build at (goal 1), and its wake-ups (goal 2).
 */
export interface ClockAssessment {
    product_kind?: "fluid";
    /**
     * The clock-only check (the build driven only by the exported clock windows) reaches the expected output, from
     * the modeled cold start: full input supplies, empty machines, buffers and hands, clock phase 0, and the configured
     * one-time self-ingredient seed (default 200), with sampled clock offsets and moving-lane phases.
     * Rates are assessed after model warm-up and checks.
     */
    holds: boolean;
    /**
     * Whether the clock gets back to its expected output after each loss of its build, and the losses it does not get
     * back from (see disturbance-trial.ts). Null when no loss was tried: the clock does not hold its expected output
     * to begin with, or the trials could not be run on it (then `disturbance_trial_not_tried` says why).
     */
    disturbance_trial: DisturbanceTrialVerdict | null;
    /**
     * Why the losses could not be tried on a clock that holds its expected output: the trials' error, such as a window cycle
     * that does not repeat in whole ticks. Absent when they were tried, or the clock does not hold.
     */
    disturbance_trial_not_tried?: string;
    proof_ledger?: readonly ProofLedgerRow[];
    priced_proof?: PricedProofSummary;
    /** Items per second the exported clock moved in its clock-only run, over all copies; the target when it holds */
    items_per_second: number;
    /**
     * Wake-ups a minute, summed over the inserters of one copy of the build in the long run of the clock (see
     * wake-ups.ts); null when the clock had no long run. Fewer is better: each one is a machine waking an inserter
     * that a narrower window would have left disabled. Among the clocks that meet the target rate, the one with the
     * fewest is selected. On a build with a loop of machines or a machine that makes its own ingredient, whose
     * wake-ups depend on how it starts, their mean over the starts (`wake_ups_from_starts`); the cold start's own figure
     * stays in the as-built check.
     */
    wake_ups_per_minute: number | null;
    /**
     * Signals a minute its window deciders send, beside the wake-ups (see `signalsPerMinuteOf`): one for each enable window of a
     * decider that opens. Null when the clock had no long run; absent where it was not counted. Of clocks equal on wake-ups the
     * selection puts the one with fewer first (`ClockRanking.signals_per_minute`).
     */
    signals_per_minute?: number | null;
    /**
     * The wake-ups of the clock from each start of wake-ups-from-starts.ts and their mean, which `wake_ups_per_minute`
     * is, on a build with a loop of machines or a machine that makes its own ingredient. Absent on any other build, and
     * on a clock that does not meet the target rate, whose wake-ups do not decide the selection and keep the cold
     * start's figure.
     */
    wake_ups_from_starts?: WakeUpsFromStarts;
    /**
     * Where the clock gets to from the starts of CLOCK_STARTS (see start-dependence.ts); null when the config did not ask
     * for start dependence to be checked (`overrides.check_start_dependence`), and the clock was judged from the cold
     * start alone, or when the requested start checks could not run. Actual samples are in `starts`.
     */
    start_dependence: StartDependence | null;
    /**
     * On a build whose copies share a belt lane the shared-lane model decides (shared-lane-verdict.ts): the takers of the
     * copies that lose swings on it, the worst first; or, where the check could not run, one loss that says the lanes could
     * not be checked and why (`SharedLanesNotChecked`). A clock with any is unstable. Absent where there are none: no such
     * lane, or a clock that does not hold its expected output.
     */
    shared_lane_losses?: ClockSharedLaneLoss[];
    /**
     * Two-hop bound on the windows of a clock with windows for a loop of machines (`loop_windows` of its result): the
 * margins of what the loop's sources leave for its inserters and of the stock its machines hold over the longest gap
 * between its windows (see loop-stock-bound.ts). The windows of a loop's own inserters are kept only where the second
 * leaves a craft to spare (see `trialWithLoopWindows`); the first is a report, and no clock is ranked by either. Absent on
 * any other clock.
 */
    loop_stock_bound?: LoopStockBound;
}


/**
 * The one word for a clock (GOALS.md, "Backpressure Loss"): stable when it holds its expected output and gets back to
 * it by itself after every backpressure loss of its build (and, when the start dependence was checked, reaches it from every
 * start); no recovery when it holds and does not get back from some
 * loss; unstable when it does not hold, fails the sampled-start check, or a copy loses swings on a lane the copies share
 * (`shared_lane_losses`). A clock the losses could not be tried on keeps
 * the word of what it holds, stable, and `disturbance_trial_not_tried` says why they were not: it ranks below every
 * clock tried and getting back, and above every clock tried and not (`recoveryUntried`, rank.ts).
 */
export type ClockVerdict = "stable" | "no recovery" | "unstable";


export function clockVerdictOf(assessment: ClockAssessment): ClockVerdict {
    // a clock that reaches its target from some starts only is not one to rely on: it is listed as unstable here, and
    // named start-dependent by `start_dependence`
    if (!assessment.holds || (assessment.start_dependence !== null && assessment.start_dependence.verdict !== "stable")
        || (assessment.shared_lane_losses?.length ?? 0) > 0) {
        return "unstable";
    }
    return assessment.disturbance_trial?.survives === false ? "no recovery" : "stable";
}


// The retained judgment carries its observation through as-built check copies. The assessment serializes it.
export const clock_run_proof = Symbol("clock run proof");


export function clockRunProofOf(result: SimulationStabilityCheck): ClockRunProof {
    const check = result.as_built ?? result;
    return result.as_built?.[clock_run_proof] ?? { part: "first_span", status: "sampled", window_cycles: firstSpanCycles(check) };
}


export function firstSpanCycles(check: Pick<SimulationStabilityCheck, "repeat_output_items" | "repeat_window_cycles" | "observation_span">): number {
    const cycles = check.observation_span?.window_cycles ?? (check.repeat_output_items === undefined ? 1 : check.repeat_window_cycles ?? 1);
    return Math.floor(cycles);
}


export interface AsBuiltStabilityCheck {
    [clock_run_proof]?: ClockRunProof;
    fluid_balance?: SimulationStabilityCheck["fluid_balance"];
    /** Clock windows alone reach expected output from the sampled clock/lane phases and over the long run. */
    holds: boolean;
    /** Output of the first failing stock/clock start, or of the unshifted clock when all pass. */
    actual_output_items: number;
    /**
     * What `actual_output_items` is, on a clock assessed for listing (see `settledOutputOf`) that fails its first
     * check: the mean items a window cycle over the judged part of the clock's long run, or, where its window cycle is too long
     * for a long run, the one window cycle the check measured. Absent on a check as the generator makes it.
     */
    output_basis?: "long-run mean" | "one period";
    /**
     * On a check that failed: the amount and evidence of the measurement it failed on under the strict target amount
     * (`actual_output_items` is its unrounded mean a window cycle). Absent on a check that holds.
     */
    target_production?: TargetProduction;
    /** The unshifted clock did not hold its first window cycle: `actual_output_items` is that one window cycle (see `withSettledOutput`) */
    first_check_failed?: true;
    /** Number of clock start phases simulated (stops at the first failure) */
    start_phases_checked: number;
    /**
     * The check was asked for the hundred and twelve start phases and checked the dozen: the confirmation cut
     * (confirmation-cut.ts, `GenerateClockOptions.confirmation_cut`). Absent on every other check.
     */
    confirmation_cut?: ConfirmationCut;
    /** Clock offset of the first failing start phase */
    failed_start_offset?: number;
    /** Additional ordinary moving-lane stock starts checked, one pickup at a time. */
    pickup_phase_starts_checked?: number;
    /** Lane phases of the first failing stock start, by inserter id, in 1/32-tile units. */
    failed_pickup_phases?: Record<string, readonly [number, number]>;
    /**
     * Orders of the inserters that take one product from one machine the clock was checked under, the default one
     * included (see `otherTakerOrdersOf`); absent where no machine has two such takers
     */
    taker_orders_checked?: number;
    /**
     * The order of those inserters under which the unshifted clock or its long run fell short ("ascending",
     * "rotated by 1"), after it held under the default order; `competing_takers` names the inserters
     */
    failed_taker_order?: string;
    /** The inserters that take one product from one machine, by machine and product, where the clock was checked under their orders: [["inserter:6", "inserter:7"]] */
    competing_takers?: string[][];
    /** Window cycles after which the reported run repeats, when the simulation found the repeat; see SimulationStabilityCheck */
    repeat_window_cycles?: number;
    /** Output items of the reported run over its repeat_window_cycles window cycles; set when repeat_window_cycles is more than 1 */
    repeat_output_items?: number;
    /**
     * The long run repeated a simulation state at a bin boundary (see runner/steady-state.ts), so its judged bins
     * are what the build does forever: its verdict is a proof, not a sample of 120 window cycles. Absent when the check
     * made no long run; false when the long run ran its full length without a state coming up again.
     */
    long_run_proven?: boolean;
    /** The margin and drift evidence for an exact-output short repeat. */
    repeat_certification?: RepeatCertificate;
    /** Why orbit judging used a sample. */
    long_run_limit?: LongRunLimit;
    /**
     * Tick of the long run the judged part starts at (a build that needs time to settle is judged from a later one);
     * set with `wake_ups`, where the check made a long run.
     */
    first_judged_tick?: number;
    /**
     * The tick the clocks of the game stand at, counted from the cold start through the warm-up, at `first_judged_tick`:
     * where a replay from the cold start shows the state the long run judged (`RecordTimelineRequest.settle_ticks`). Only
     * where every clock of the long run ran on through its warm-up (clocks of whole ticks:
     * `BuildRun.every_clock_runs_through`); absent otherwise, and where the check failed from another start or order.
     */
    clock_tick_at_first_judged?: number;
    /** Clock window cycles in the repeating cycle the proven long run was judged on */
    long_run_cycle_window_cycles?: number;
    /**
     * Why the check failed where no rate says it, as a code with its numbers (`OutputReason`, long-run.ts): `oscillation`
     * where the check's own long run failed with its mean output at the expected output and one or more bins off it by
     * more than its tolerance. A report: no verdict, ranking or selection reads it, and the verification signature leaves
     * it out. Absent on any other check: one that failed before its long run (its first check, a start phase), under
     * another taker order, or whose long run failed otherwise.
     */
    output_reason?: OutputReason;
    /**
     * Under the strict target amount, on a proven long run: what the build moved short of its target before the proven
     * repeat starts (`orbit_start_window_cycle`, window cycles of the long run). A loss of the start-up, not of the rate: the
     * amount is judged on the repeat alone. Absent where nothing was short before it.
     */
    start_up_shortfall?: StartUpShortfall;
    /**
     * Every clock start phase of the whole window cycle was checked, each resolved by proof: its own repeating cycle, or
     * a state met on another phase's proven orbit (see exhaustiveStartPhases). Absent when the check sampled its
     * start phases; false when some phase hit the cap unresolved and was judged on its last bin as a sample.
     */
    start_phases_proven?: boolean;
    /** Phases of the exhaustive check that hit its cap unresolved */
    unresolved_start_phases?: number;
    /**
     * How often the machines woke the inserters asleep on their wake-up lists (goal 2 of GOALS.md, see wake-ups.ts),
     * for one copy of the build over the judged part of the long run of the unshifted clock. Absent when the check
     * made no long run: the clock already failed its one-period check, or its window cycle is too long for one.
     */
    wake_ups?: WakeUps;
    /**
     * What each inserter did in the same ticks, beside the wake-ups: its wake-ups by the list that woke it, its grabs and
     * swings, the states it waited in, the edges of its clock and the crafts that joined a grab (inserter-counters.ts).
     * Nothing selects, ranks or judges a clock by them yet. Set with `wake_ups`.
     */
    counters?: InserterCounters;
    /** The chests the output goes into that nothing empties and that were full where the failing run ended */
    full_output_chests?: FullOutputChest[];
    /**
     * The export belts (belt lanes with a consumption rate) that received less than their consumers take, over the run
     * that failed the clock: its window cycle, or the judged part of its long run. The clock moves its target and is not
     * stable. Absent when none fell short.
     */
    export_shortfalls?: ExportShortfall[];
    /**
     * For a target that counts an item destroyed: over the judged part of the long run, whether every result its machines
     * placed went into their containers and their takers kept up (results-taken.ts). Absent for any other target, and
     * where the check made no long run.
     */
    results_taken?: ResultsTaken[];
}



/** Items a proven long run moved short of its target before its repeat starts (`AsBuiltStabilityCheck.start_up_shortfall`) */
export interface StartUpShortfall {
    orbit_start_window_cycle: number;
    items: number;
}


/** A trial logs nothing but errors: it is one of many runs the generator makes of a clock */
export const quietLogger = (logger: Logger): Logger => ({ log: () => { }, warn: () => { }, error: logger.error.bind(logger), debug: () => { } });


export interface ClockTrialOptions extends RunOptions {
    /** Translate all predicates on the shared main counter; independent own clocks keep their phase. */
    main_clock_shift?: number;
}


export { trial_wiring, withTrialWiring, type TrialConfig } from './plan/unclocked-run-types';

let start_phase_proof = false;

/**
 * Runs a generation with the proof of every start phase on where `enabled` (GenerateClockOptions.prove_start_phases), as
 * CLOCK_PROOF_PHASES=1 turns it on: every check inside it, whatever options its caller made again, proves its start phases.
 * A generation inside one that has it on keeps it on. The generation has to be synchronous: the switch goes off when `run` returns.
 */
export function withStartPhaseProof<T>(enabled: boolean, run: () => T): T {
    if (!enabled || start_phase_proof) return run();
    start_phase_proof = true;
    try {
        return run();
    } finally {
        start_phase_proof = false;
    }
}

/** Whether the generation that is running asked for the proof of every start phase (withStartPhaseProof) */
export function startPhaseProofOn(): boolean {
    return start_phase_proof;
}


export function withExportedWiring(config: Config, result: BlueprintGenerationResult, rounded = false): Config {
    const schedule = (rounded ? result : result.subtick ?? result).schedule;
    if (schedule === undefined) return config;
    const wired = new Set(schedule.inserter_combinators.flatMap(decider =>
        decider.inserter_ids.map(id => EntityId.forInserter(id).id)));
    return withTrialWiring(config, () => wired);
}


/**
 * Runs a build on clock windows alone, as its blueprint runs it in the game: what has windows is enabled by them, a
 * tick of the circuit network later, a fuel inserter by its fuel clock, and everything else is always enabled (see
 * `buildAsBuiltConfig`). Such a run plans nothing and checks nothing of its own; `options` say what it records and
 * how long it runs. It starts as the staged scaffold does: the machines empty and the clock from tick 0 (`cold_start`),
 * unless the options name a start of their own (`keep_output_buffers`, `start_stock`).
 */
export function runClockOnBuild(
    config: Config,
    windows: Map<string, OpenRange[]>,
    window_cycle: WindowCycle,
    logger: Logger,
    options: ClockTrialOptions = {},
    /** Fuel clocks to run the fuel inserters on; without them the run makes its own from its plan */
    fuel_clocks?: ReadonlyMap<string, InserterClock>,
): TrialRun {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    if (typeof window_cycle !== "number") options = { ...options, exact_window_cycle: window_cycle };
    return trialRunOf(clockBuildRun(config, windows, window_cycle_ticks, logger, options, fuel_clocks));
}


/**
 * The config and options a run of `runClockOnBuild` enters the run seam with: its own steps before the
 * seam (`exact_window_cycle` where the window cycle is a ratio, `clockBuildInputs`, then `runBuild`'s start rule), composed of
 * the same functions. For a hook above the seam that asks another simulator for the run (run-backend.ts `copiesLossRun`).
 */
export function clockSeamInputs(config: Config, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle, logger: Logger,
    options: ClockTrialOptions = {}, fuel_clocks?: ReadonlyMap<string, InserterClock>): [Config, RunOptions] {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    if (typeof window_cycle !== "number") options = { ...options, exact_window_cycle: window_cycle };
    const [as_built, entered] = clockBuildInputs(config, windows, window_cycle_ticks, logger, options, fuel_clocks);
    return [as_built, seamOptionsOf(as_built, entered)];
}


/** The run of `runClockOnBuild` before its projection into a trial: for what the trial leaves out */
export function clockBuildRun(
    config: Config,
    windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number,
    logger: Logger,
    options: ClockTrialOptions = {},
    fuel_clocks?: ReadonlyMap<string, InserterClock>,
): BuildRun {
    return runBuild(...clockBuildInputs(config, windows, window_cycle_ticks, logger, options, fuel_clocks));
}


export function clockBuildInputs(
    configuration: Config,
    enable_windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number,
    logger: Logger,
    options: ClockTrialOptions,
    fuel_clocks?: ReadonlyMap<string, InserterClock>,
): [Config, RunOptions] {
    const { main_clock_shift = 0, ...run_options } = options;
    const named_start = run_options.keep_output_buffers === true || run_options.start_stock !== undefined;
    // a clock of whole ticks is counted by its own window cycle, also where the plan's is not whole (a clock rounded down)
    return [buildAsBuiltConfig(configuration, enable_windows, window_cycle_ticks, fuel_clocks, run_options.decider_order, main_clock_shift),
        { logger: quietLogger(logger), cold_start: !named_start, output_belt: true, ...(Number.isInteger(window_cycle_ticks) && { window_cycle_ticks }), ...run_options }];
}


/**
 * The hands of the inserters that fill the exports, by inserter id: what `exportShortfallsOfRun` reads of a run's stock
 * (the other hands are not read, and a stock from the core makes a series at its first read)
 */
export function fillersHeldOf(exported: readonly ExportedItem[], stock: StockRecording, wrap: boolean = false): Map<string, readonly number[]> {
    const fillers = new Set(exported.flatMap(it => it.filler_ids));
    return new Map(stock.inserters.filter(it => fillers.has(it.inserter_id)).map(it =>
        [it.inserter_id, wrap ? [it.held[stock.ticks - 1], ...it.held] : it.held]));
}


/**
 * A first check of a clock: under whole-counter checks (`wholeCounterOf`) a clock of a p/q-tick
 * window cycle runs the whole counter its exported blueprint repeats (p ticks, q window cycles) and is judged on its total, its
 * clocks running on through the warm-up as in the game (`counter_runs_through`); any other clock, and one whose
 * counter one run cannot hold, runs one window cycle (`runClockOnBuild`), as before.
 */
export function firstClockSpan(
    config: Config, windows: Map<string, OpenRange[]>, window_cycle_ticks: number, logger: Logger, options: ClockTrialOptions = {},
): TrialRun {
    const repeat = wholeCounterOf(window_cycle_ticks, options.exact_window_cycle);
    if (repeat === null) return runClockOnBuild(config, windows, window_cycle_ticks, logger, options);
    const run = runClockOnBuild(config, windows, window_cycle_ticks, logger,
        { ...options, simulate_window_cycles: repeat.scale, observation_ticks: repeat.window_cycle_ticks, counter_runs_through: true, machine_stock: true, stock_detail: "hands" });
    if (run.stability_check.fluid_balance !== undefined) return run;
    const measured = run.stability_check.actual_output_items;
    const judged = judgeCounterSpan(measured, run.stability_check.expected_output_items, repeat, LCM_STABILITY_TOLERANCE);
    const registry = createEntityRegistryFromConfig(config), target = targetItemOf(config.setpoint);
    const output_ids = new Set(targetMachinesOf(target, registry)
        .flatMap(machine => targetInsertersOf(machine, target, registry).map(inserter => inserter.entity_id.id)));
    const stock = run.machine_stock!;
    const exported = exportedItemsOf(registry, output_ids);
    const shortfalls = exportShortfallsOfRun(exported, fillersHeldOf(exported, stock),
        { first_tick: 0, bin_ticks: repeat.window_cycle_ticks, ticks: stock.ticks, count: 1, proven: false });
    // This is an observed physical-counter span. Recurrence remains the independent long-run check's judgment.
    const { repeat_window_cycles: _window_cycles, repeat_output_items: _items, export_shortfalls: _shortfalls, ...measurement } = run.stability_check;
    const stability_check = { ...measurement,
        holds: judged.holds && shortfalls.length === 0,
        actual_output_items: judged.output_items_per_window_cycle,
        observation_span: judged.observation_span,
        ...(shortfalls.length > 0 && { export_shortfalls: shortfalls }),
    };
    // the copy keeps the run's history getters: an unread history is asked only when a caller reads it; where the config's
    // histories are asked at once (`historiesAskedAtOnce`), the copy reads them now, as every copy did before
    return historiesAskedAtOnce(config) ? { ...run, stability_check } : withOwnStabilityCheck(run, stability_check);
}


/**
 * The orders of the inserters that take one product from one machine that a clock is checked under besides the default
 * one (`takerOrdersToCheck`): the game serves them in one fixed order that a config does not tell (see TakerOrder), so a
 * clock holds only where it does under each (its loss trials run under the default order alone). Settled by arithmetic on the windows: only takers enabled in
 * the same tick can be served one before the other, so the orders are those of the most takers of one product enabled
 * together (an inserter on no window is enabled all the time). Empty where no two are, as for a build without competing
 * takers, which is checked as before; takers that take turns in windows apart need no other order.
 */
export function otherTakerOrdersOf(config: Config, windows: Map<string, OpenRange[]>, window_cycle_ticks: number): readonly TakerOrder[] {
    const as_built = buildAsBuiltConfig(config, windows, window_cycle_ticks);
    const registry = createEntityRegistryFromConfig(as_built);
    const ticks = Math.ceil(window_cycle_ticks);
    const enabled_at = new Map<string, Uint8Array | null>();
    as_built.inserters.forEach((inserter, index) => {
        const id = EntityId.forInserter(inserter.id ?? index + 1).id;
        const control = inserter.overrides?.enable_control;
        if (control?.mode !== "CLOCKED" || (control.window_cycle_ticks !== undefined && control.window_cycle_ticks !== window_cycle_ticks)) {
            // always enabled, or on a clock of its own modulus: it can meet the others at any tick
            enabled_at.set(id, null);
            return;
        }
        const on = new Uint8Array(ticks);
        for (const range of control.ranges) {
            for (let tick = Math.floor(range.start); tick <= Math.min(ticks - 1, Math.floor(range.end)); tick++) on[tick] = 1;
        }
        enabled_at.set(id, on);
    });
    const contested_sources = new Map<string, {size: number; contested: number}>();
    for (const group of competingTakerGroups(registry)) {
        const most = mostContested(group, enabled_at, ticks);
        if (most < 2) continue;
        const id = group.machine.entity_id.id;
        const previous = contested_sources.get(id);
        contested_sources.set(id, {size: Math.max(previous?.size ?? 0, group.inserters.length),
            contested: Math.max(previous?.contested ?? 0, most)});
    }
    // Sources choose independently: rotating every group together misses native mixed allocations.
    return independentTakerOrdersToCheck(Array.from(contested_sources, ([id, group]) => ({id, ...group}))).slice(1);
}


/** The takers of one product of one machine */
interface CompetingTakerGroup {
    machine: Machine;
    item: ItemRef;
    inserters: Inserter[];
}


/**
 * The most takers of a group enabled in one tick: 0 or 1 where they take turns. Whether the machine holds enough for every
 * hand they can start in the ticks they share does not tell whether the order matters, and is not asked: on the jellynut
 * processing sample four takers share 118 ticks in which the machine holds and makes 1,197 jelly against the 960 their
 * 60 hands can take, and with them served in one order of the four the planned clock moves 96 of 128 a window cycle.
 */
function mostContested(group: CompetingTakerGroup, enabled_at: ReadonlyMap<string, Uint8Array | null>, ticks: number): number {
    const on = group.inserters.map(it => enabled_at.get(it.entity_id.id) ?? null);
    let most = 0;
    for (let tick = 0; tick < ticks && most < on.length; tick++) {
        most = Math.max(most, on.reduce((sum, it) => sum + (it === null || it[tick] === 1 ? 1 : 0), 0));
    }
    return most;
}


/** The takers of one product of one machine, two or more of them, by machine and product */
function competingTakerGroups(registry: ReturnType<typeof createEntityRegistryFromConfig>): CompetingTakerGroup[] {
    const groups = new Map<string, ItemMap<CompetingTakerGroup>>();
    const ordered: CompetingTakerGroup[] = [];
    for (const inserter of registry.getAll().filter(Entity.isInserter)) {
        if (!EntityId.isMachine(inserter.source.entity_id)) continue;
        const machine = registry.getEntityByIdOrThrow(inserter.source.entity_id) as Machine;
        for (const item of inserter.filtered_items) {
            const key = inserter.source.entity_id.id;
            const products = groups.get(key) ?? new ItemMap<CompetingTakerGroup>();
            const group = products.get(item);
            if (group === undefined) {
                const next = { machine, item, inserters: [inserter] };
                products.set(item, next);
                ordered.push(next);
            } else group.inserters.push(inserter);
            groups.set(key, products);
        }
    }
    return ordered.filter(group => group.inserters.length > 1);
}


/** The inserters that take one product from one machine, as lists of their ids by machine and product */
export function competingTakersOf(config: Config): string[][] {
    return competingTakersOfRegistry(createEntityRegistryFromConfig(config));
}


function competingTakersOfRegistry(registry: ReturnType<typeof createEntityRegistryFromConfig>): string[][] {
    const groups = competingTakerGroups(registry).map(group => group.inserters.map(it => it.entity_id.id).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })));
    return Array.from(new Map(groups.map(ids => [ids.join(","), ids] as const)).values());
}


/**
 * Rewrites the config so every inserter and drill is controlled the way the generated blueprint
 * controls it in game: entities with a decider window get a CLOCKED window shifted by the circuit latency,
 * everything else is left unwired (ALWAYS).
 * The resolved controls carry the wiring into the run and its memo keys.
 * Internal pure composition seam; not part of the package/browser exports.
 */
export function buildAsBuiltConfig(
    { [trial_wiring]: wiring, ...config }: TrialConfig,
    decider_windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number,
    /** Fuel clocks to run the fuel inserters on; without them the run makes its own from its plan */
    fuel_clocks?: ReadonlyMap<string, InserterClock>,
    /** In what order the clock's window deciders are built: as the blueprint has them by default */
    decider_order: DeciderOrder = "built",
    /** Applied after composing non-own predicates, before circuit latency; installation order stays canonical. */
    main_clock_shift: number = 0,
): Config {
    const windows = new Map<string, EnableControlRange[]>();
    const entity_registry = createEntityRegistryFromConfig(config);
    // inserters outside the plan swing on clocks that do not come from the windows of the plan
    const inserter_clocks = unplannedInserterClocks(entity_registry, window_cycle_ticks, undefined, undefined, alwaysEnabledByConfig(config));
    const clocked = withInserterClocks(decider_windows, inserter_clocks, window_cycle_ticks);
    const wired = wiring?.resolve(clocked, inserter_clocks);
    assert(Number.isFinite(main_clock_shift), "The main clock shift must be finite");
    // a shift inside the window cycle is used as it is: adding and taking the window cycle again makes float noise on a fractional window cycle
    // (209 becomes 209.00000000000003), which drops the first tick of a rotated window
    const shift = main_clock_shift >= 0 && main_clock_shift < window_cycle_ticks ? main_clock_shift : ((main_clock_shift % window_cycle_ticks) + window_cycle_ticks) % window_cycle_ticks;
    for (const [key, ranges] of clocked) {
        const shifted = shift === 0 ? ranges : rotateRanges(ranges, shift, window_cycle_ticks);
        windows.set(key, shiftRangesForCircuitLatency(shifted, window_cycle_ticks));
    }
    // the order the blueprint builds the deciders in, which decides which of two windows that open together goes first
    const settled = new Map(Array.from(inserter_clocks, ([key, clock]) => [key, (clock.own_clock ? fuel_clocks?.get(key) : undefined) ?? clock] as const));
    const built = witnessDeciderOrderOn() ? witnessDeciderBuildOrder(clocked, entity_registry) : deciderBuildOrder(clocked, entity_registry, settled);
    const decider_build_order = decider_order === "reversed" ? reversedDeciderOrder(built) : built;

    const asBuiltControl = (entity_key: string): EnableControlOverrideConfig => {
        if (entity_key.startsWith("inserter:") && wired !== undefined && !wired.has(entity_key)) {
            return { mode: "ALWAYS" };
        }
        // a fuel inserter is on a clock of its own, which the run makes for it from the plan like the blueprint does
        if (inserter_clocks.get(entity_key)?.own_clock) {
            const fuel_clock = fuel_clocks?.get(entity_key);
            return fuel_clock === undefined ? { mode: "AUTO" } : {
                mode: "CLOCKED",
                ranges: [{ start: fuel_clock.window.start_inclusive, end: fuel_clock.window.end_inclusive }],
                window_cycle_ticks: fuel_clock.modulus,
                decider_build_order: decider_build_order.get(entity_key),
            };
        }
        const ranges = windows.get(entity_key);
        if (ranges && ranges.length > 0) {
            // moved by the latency: the clock's start leaves as many ticks dark (a fuel clock of its own, above, is moved
            // by none, so nothing of its start is dark)
            return { mode: "CLOCKED", ranges, window_cycle_ticks, decider_build_order: decider_build_order.get(entity_key),
                latency_ticks: CIRCUIT_LATENCY_TICKS };
        }
        return { mode: "ALWAYS" };
    };

    const overrides = withoutInternalTerminalSwingCount(config.overrides);
    return {
        ...config,
        ...(overrides === config.overrides ? {} : { overrides }),
        inserters: config.inserters.map((inserter, index) => ({
            ...inserter,
            overrides: {
                ...inserter.overrides,
                enable_control: asBuiltControl(EntityId.forInserter(inserter.id ?? index + 1).id),
            },
        })),
        drills: config.drills === undefined ? undefined : {
            ...config.drills,
            configs: config.drills.configs.map(drill => ({
                ...drill,
                overrides: {
                    ...drill.overrides,
                    enable_control: asBuiltControl(EntityId.forDrill(drill.id).id),
                },
            })),
        },
    };
}


/**
 * Where the window decider of each inserter and drill stands in the order a run of the clock's windows on `config` builds them
 * (`buildAsBuiltConfig`, the blueprint's order), by entity key; an entity with no decider is left out
 */
export function deciderBuildOrderOf(config: Config, windows: Map<string, OpenRange[]>, window_cycle_ticks: number): Record<string, number> {
    const built = buildAsBuiltConfig(config, windows, window_cycle_ticks);
    const placeOf = (control: EnableControlOverrideConfig | undefined) => control !== undefined && "decider_build_order" in control ? control.decider_build_order : undefined;
    const order: Record<string, number> = {};
    built.inserters.forEach((inserter, index) => {
        const place = placeOf(inserter.overrides?.enable_control);
        if (place !== undefined) order[EntityId.forInserter(inserter.id ?? index + 1).id] = place;
    });
    for (const drill of built.drills?.configs ?? []) {
        const place = placeOf(drill.overrides?.enable_control);
        if (place !== undefined) order[EntityId.forDrill(drill.id).id] = place;
    }
    return order;
}
