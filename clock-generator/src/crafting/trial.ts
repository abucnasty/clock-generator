import { itemLabel } from "../data/item-ref";
import { ItemMap, type ItemRef } from "../data/item-ref";
import type { InserterTimetableRecord } from "./timetable";
import { phaseCrossings } from "./plan/phase-crossings";
import { windowCycleTicks, type SubtickWindowCycle, type WindowCycle } from "../common/subtick-window-cycle";
import type { Ratio } from "../entities/traits/ratio";
import assert from "../common/assert";
import { targetInsertersOf, targetItemOf, targetMachinesOf } from "./sequence/cycle/target-ends";
import { Config } from "../config";
import { EnableControlOverrideConfig, EnableControlRange } from "../config/schema";
import { InserterClock, unplannedInserterClocks } from "./sequence/unplanned-inserter-clock";
import { createEntityRegistryFromConfig } from "./sequence/config-registry";
import { Duration, OpenRange } from "../data-types";
import { Entity, EntityId, Inserter, Machine } from "../entities";
import { Logger, default_logger } from "../common/logger";
import { StockDetail, StockRecording } from "./machine-stock";
import { WakeUps, wakeUpsOfStock } from "./wake-ups";
import { InserterCounters, inserterEnds, wakeUpsAndCountersOfStock } from "./inserter-counters";
import { judgeCounterSpan, judgeLongRun, judgeProvenCycle, LONG_RUN_MAX_TICKS, LONG_RUN_SETTLE_SHARE, longRunWindowCycles, OutputReason, outputReasonOf, wholeOutputRepeats } from "./long-run";
import { DisturbanceTrial, DisturbanceTrialOptions, DisturbanceTrialReport, DisturbanceTrialVerdict, disturbanceTrialsOf, ExcessLoss, LATE_AFTER_WINDOW_CYCLES, LossOutcome, lossLimitOf, MAX_RECOVERY_WINDOW_CYCLES, reportOf, type SkippedTrial, verdictOf, withEveryTrialCounted, recoveryProofRows } from "./disturbance-trial";
import { SerializableClockWindows, positionStep, rotateRanges, shiftRangesForCircuitLatency, subtickClockForWindowCycle, withWindowsLengthened } from "./clock";
import { carryFindPreview, observeFindProduction, withFindProductionTrial, withdrawFindCheck } from "./find-production-preview";
import { withoutInternalTerminalSwingCount } from "./output-swing-pass";
import { canonicalKey, currentReusableShortStarts, currentRunMemo, withOwnStabilityCheck } from "./plan/run-memo";
import { ConfirmationCut, confirmationCutOf } from "./confirmation-cut";
import { beginPrefetchedRuns, historiesAskedAtOnce, orbitJudgingOn, withMembersUnread } from "./plan/run-backend";
import { wholeCounterOf } from "./plan/clock-window-cycle-limit";
import { SimulatorExecutionError } from "./plan/core-check";
import { assessTargetProduction, TargetProduction } from "./target-production";
import { TARGET_RATE_TOLERANCE } from "./rank";
import { BlueprintGenerationResult, BuildRun, FractionalSwings, LCM_STABILITY_TOLERANCE, SIMULATION_BUDGET_TICKS, RunOptions, fractionalSwingsOf, SimulationStabilityCheck, TrialRun, alwaysEnabledByConfig, checkedClock, clockOfPlan, measureSampledStart, measureShortStart, unclockedRun, provenRepeatBin, runBuild, seamOptionsOf, trialRunOf, withInserterClocks } from "./plan/unclocked-run";
import type { RepeatCertificate } from "./plan/unclocked-run";
import type { ClockRunProof, PricedProofSummary, ProofLedgerRow, RecoveryProof } from "./proof-ledger";
import { clockProofOf, proof_requests, span_proof_recipes, type ClockProof } from "./proof-ledger";
import { attachRowWitness, SINGLE_COPY_SCOPE } from "./return-witness";
export { clockProofOf, type ClockProof };
import { inLoopInserterWindows, loopInserterWindows, type OutOfLoopWindows } from "./candidates/loop-windows";
import { loopStockShortOf, type LoopStockBound } from "./candidates/loop-stock-bound";
import { CLOCK_STARTS, ClockStart, StartDependence, StartOutcome, cycleOf, startVerdictOf, startsReachingTarget } from "./start-dependence";
import { plannedWithFractionalSwings, usesEqualOutputShares } from "./sequence/cycle/output-cycle";
import { movingPickupPhaseStarts } from "./moving-pickup-phase-starts";
import { canonicalVerificationJson } from "./verification-signature";
import { DeciderOrder, deciderBuildOrder, reversedDeciderOrder, witnessDeciderBuildOrder, witnessDeciderOrderOn } from "./decider-order";
import { withChestDrillWindows } from "./chest-drill-windows";
import type { FullOutputChest } from "./full-output-chests";
import { ExportedItem, ExportShortfall, exportShortfallOfBins, exportShortfallsOfRun, exportedItemsOf } from "./export-delivery";
import { ResultsTaken, resultTakersOf, resultsTakenOf } from "./results-taken";
import { ExhaustPlan, resultLossTrialOf } from "./exhaust";
import { excessLossOf } from "./random-margins";
import { TakerOrder, takerOrderName, independentTakerOrdersToCheck } from "./taker-order";
import { verificationPlanningConfigOf, verificationTerminalCountOf } from "./round-robin-polling-primitive-policy";
import { CIRCUIT_LATENCY_TICKS } from "../common/rule-constants";
import { WakeUpsFromStarts, hasStockTheClockDoesNotSet, wakeUpsFromStarts } from "./wake-ups-from-starts";
import type { ClockSharedLaneLoss } from "./shared-lane-verdict";
import { makerLogOn, timedCheck } from "./maker-log";
import { runOfOneCopyForLog } from "./one-copy-log";
import { beginTickLoop, withTickPurpose } from "./tick-ledger";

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
     * #516's two-hop bound on the windows of a clock with windows for a loop of machines (`loop_windows` of its result): the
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
const clock_run_proof = Symbol("clock run proof");

export function clockRunProofOf(result: SimulationStabilityCheck): ClockRunProof {
    const check = result.as_built ?? result;
    return result.as_built?.[clock_run_proof] ?? { part: "first_span", status: "sampled", window_cycles: firstSpanCycles(check) };
}

function firstSpanCycles(check: Pick<SimulationStabilityCheck, "repeat_output_items" | "repeat_window_cycles" | "observation_span">): number {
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
const quietLogger = (logger: Logger): Logger => ({ log: () => { }, warn: () => { }, error: logger.error.bind(logger), debug: () => { } });

export interface ClockTrialOptions extends RunOptions {
    /** Translate all predicates on the shared main counter; independent own clocks keep their phase. */
    main_clock_shift?: number;
}

const trial_wiring = Symbol("trialWiring");
type TrialWiring = (windows: ReadonlyMap<string, OpenRange[]>, clocks: ReadonlyMap<string, InserterClock>) => ReadonlySet<string> | undefined;
type TrialConfig = Config & { [trial_wiring]?: { resolve: TrialWiring; memo_key: number } };
let next_trial_wiring_key = 0;

/** Where the candidate comes from an export or its plan, the build runs only the inserter windows it wires. */
export function withTrialWiring(config: Config, wiring: TrialWiring): TrialConfig {
    return { ...config, [trial_wiring]: { resolve: wiring, memo_key: next_trial_wiring_key++ } };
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
function clockBuildRun(
    config: Config,
    windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number,
    logger: Logger,
    options: ClockTrialOptions = {},
    fuel_clocks?: ReadonlyMap<string, InserterClock>,
): BuildRun {
    return runBuild(...clockBuildInputs(config, windows, window_cycle_ticks, logger, options, fuel_clocks));
}

function clockBuildInputs(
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
function fillersHeldOf(exported: readonly ExportedItem[], stock: StockRecording, wrap: boolean = false): Map<string, readonly number[]> {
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

type LongRunLimit = "no_repeat" | "budget_cap" | "unsupported_control" | "excessive_lcm" | "failed_fill";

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

type LongRunStart = FractionalSwings & Pick<ClockTrialOptions, "competing_takers_order" | "decider_order" | "main_clock_shift">;

let certify_repeat = false;

export function withRepeatCertificate<T>(run: () => T): T {
    const prior = certify_repeat;
    certify_repeat = true;
    try {
        return run();
    } finally {
        certify_repeat = prior;
    }
}

/** Build the same request whether the clock runs directly or through the Node batch. */
function longRunInputsOf(config: Config, windows: Map<string, OpenRange[]>, window_cycle_ticks: number, logger: Logger,
    check_ticks: number, start: LongRunStart, stock_detail: StockDetail, record_timetable: boolean = false) {
    const repeat = subtickClockForWindowCycle(window_cycle_ticks, start.exact_window_cycle);
    const window_cycles = longRunWindowCyclesOf(window_cycle_ticks, certify_repeat ? Math.max(check_ticks, FREE_RUNNING_CHECK_TICKS) : check_ticks, start.exact_window_cycle);
    const enabled = orbitJudgingOn() && !certify_repeat;
    if (!enabled && window_cycles <= 1) return null;
    const [built, clock_options] = clockBuildInputs(config, windows, window_cycle_ticks, logger, start);
    const orbit = enabled ? orbitHorizon(built, window_cycle_ticks, repeat, start.exact_window_cycle) : undefined;
    if (orbit !== undefined && orbit.bin.ticks > orbit.end) return null;
    const optionsOf = (simulate_window_cycles: number, observation_ticks?: number, detect_repeat = observation_ticks === undefined): RunOptions =>
        ({ ...clock_options, simulate_window_cycles, machine_stock: true, factorio_states: false,
            detect_repeat, ...(detect_repeat && certify_repeat && { certify_repeat: true }),
            ...(observation_ticks !== undefined && { observation_ticks }),
            stock_detail, record_histories: false, without_output_lines: true,
            // the one-copy log's timetable (`keepTimetable`): the core counts the run as the same run without it
            ...(record_timetable && { record_timetable: true, log_timetable: true }) });
    return { built, repeat, orbit, optionsOf,
        first: optionsOf(orbit === undefined ? window_cycles : orbit.end / window_cycle_ticks, orbit?.end, orbit?.seek_repeat) };
}

function recordedOutputOf(recorded: StockRecording, output_ids: ReadonlySet<string>, fluid_machines: ReadonlySet<string>) {
    return {
        held: recorded.inserters.filter(it => output_ids.has(it.inserter_id)).map(it => it.held),
        produced: recorded.machines.flatMap(machine =>
            fluid_machines.has(machine.machine_id) && machine.fluid_produced !== undefined ? [machine.fluid_produced] : []),
    };
}

interface LongRunExtraChecks {
    exported: readonly ExportedItem[];
    result_takers?: ReturnType<typeof resultTakersOf>;
    window_cycle_ticks: number;
    orbit: boolean;
}

function longRunExtraChecks(recorded: StockRecording, bins: ReturnType<typeof judgeProvenCycle>, proved: boolean,
    { exported, result_takers, window_cycle_ticks, orbit }: LongRunExtraChecks) {
    // When an orbit proof starts at tick zero, its closing boundary supplies the hand before the first drop.
    const wrap = orbit && proved && bins.first_judged_tick === 0;
    const prefix = wrap ? 1 : 0;
    const export_shortfalls = exportShortfallsOfRun(exported, fillersHeldOf(exported, recorded, wrap),
        { first_tick: bins.first_judged_tick + prefix, bin_ticks: bins.bin_ticks, ticks: recorded.ticks + prefix, count: bins.judged.length, proven: proved });
    const results_taken = result_takers === undefined ? undefined : resultsTakenOf(recorded, result_takers, bins.first_judged_tick, window_cycle_ticks);
    const results_kept_up = results_taken === undefined || results_taken.every(it => it.waiting_ticks === 0 && it.takers.every(taker => !taker.short));
    return { export_shortfalls, results_taken, results_kept_up };
}

/** Keep only the judgment inputs alive while the proof row can still be selected. */
export interface SpanProofInputs {
    output_ids: ReadonlySet<string>;
    fluid_machines: ReadonlySet<string>;
    expected_output_items: number;
    hand: number;
    first_tick_drops: number | undefined;
    fluid_ok: boolean;
    extras: LongRunExtraChecks;
}

export function spanProofPasses(inputs: SpanProofInputs, recorded: StockRecording, repeat: NonNullable<TrialRun["state_repeat"]>): boolean {
    const { held, produced } = recordedOutputOf(recorded, inputs.output_ids, inputs.fluid_machines);
    const verdict = judgeProvenCycle(held, recorded.ticks, repeat, inputs.expected_output_items, inputs.hand, inputs.first_tick_drops, produced);
    const amount = assessTargetProduction(verdict, true);
    const { export_shortfalls, results_kept_up } = longRunExtraChecks(recorded, verdict, true, inputs.extras);
    return inputs.fluid_ok && verdict.keeps_up && (amount?.valid ?? true) && export_shortfalls.length === 0 && results_kept_up;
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
function longRunOfFreeRunningBuild(
    config: Config,
    decider_windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number,
    expected_output_items: number,
    logger: Logger,
    check_ticks: number = FREE_RUNNING_CHECK_TICKS,
    /** How the run starts; the cold start of the staged scaffold with the default orders by default */
    start: LongRunStart = {},
    /** What the caller reads of the stock: the stock it gets is recorded in no more detail */
    stock_detail: StockDetail = "full",
    /** A reader put into each run's context before its first tick (the maker log's); it changes nothing in the run */
    keepTimetable?: (records: InserterTimetableRecord[]) => void,
    observe_proof = false,
): {
    keeps_up: boolean;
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
    /** The judged bins have a repeat, with the safety horizon recorded when a drift check was requested. */
    proven: boolean;
    repeat_certification: RepeatCertificate | undefined;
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
    /** For a target that counts an item destroyed: what was taken of the results its machines place, over the judged part */
    results_taken: ResultsTaken[] | undefined;
} | null {
    // every build: a machine with spare speed over its plan can drift for dozens of window cycles before it shows
    const registry = createEntityRegistryFromConfig(config);
    const inputs = longRunInputsOf(config, decider_windows, window_cycle_ticks, logger, check_ticks, start, stock_detail, keepTimetable !== undefined);
    if (inputs === null) return null;
    const { built, repeat, orbit, optionsOf, first } = inputs;
    // only its stock is read, which names the state of every inserter itself
    const runOf = (options: RunOptions) => {
        const observe = observe_proof && options.detect_repeat && !options.certify_repeat;
        const build_run = withTickPurpose("long_run", () => runBuild(built, observe ? { ...options, observe_repeat_proof: true } : options));
        if (keepTimetable && build_run.timetable) keepTimetable(build_run.timetable);
        return { build_run, run: trialRunOf(build_run) };
    };
    const window_cycles = first.simulate_window_cycles!;
    let simulated_window_cycles = window_cycles;
    let { build_run, run } = runOf(first);
    if (!run.machine_stock) {
        return null;
    }
    // what the output inserters drop, counted as the recordings of a build are: by whole window cycles of the clock that
    // is built, which for a fractional window cycle is the subtick clock and its repeat (see long-run.ts)
    // (or, for a target that counts an item destroyed, what the inserters that bring it in from outside drop)
    const target = targetItemOf(config.setpoint);
    // Count at the same boundary as the plan: after an output buffer, not where machines fill it. Machines sharing
    // a buffer share its takers too, so each taker contributes only once.
    const output_ids = new Set(targetMachinesOf(target, registry)
        .flatMap(machine => targetInsertersOf(machine, target, registry).map(inserter => inserter.entity_id.id)));
    const output_inserters = registry.getAll().filter(Entity.isInserter).filter(inserter => output_ids.has(inserter.entity_id.id));
    const fluid_machines = new Set(targetMachinesOf(target, registry)
        .filter(machine => machine.output.output_block === null).map(machine => machine.entity_id.id));
    const hand = fluid_machines.size > 0 ? 0 : Math.max(1, ...output_inserters.map(it => it.metadata.stack_size));
    const judged = (recorded: StockRecording, state_repeat: TrialRun["state_repeat"], first_tick_drops: number = 0) => {
        const { held, produced } = recordedOutputOf(recorded, output_ids, fluid_machines);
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
    if (!certify_repeat && orbit === undefined && target_production !== undefined && !target_production.valid && run.state_repeat === undefined && target_production.shortfall <= hand) {
        const longest = Math.min(Math.floor(LONG_RUN_MAX_TICKS / window_cycle_ticks), Math.floor((SIMULATION_BUDGET_TICKS - 1) / window_cycle_ticks));
        if (longest > window_cycles) {
            const longer = runOf(optionsOf(longest));
            logger.log(`Free running build short by ${target_production.shortfall} (a hand or less) over ${window_cycles} window cycles: run on for ${longest}, `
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
    // the exports are judged in the bins of the output: a belt with a consumption rate has to receive it in every bin
    const extras = {
        exported: exportedItemsOf(registry, output_ids),
        result_takers: target.counts === "destroyed" ? resultTakersOf(registry) : undefined,
        window_cycle_ticks,
        orbit: orbit !== undefined,
    };
    const { export_shortfalls, results_taken, results_kept_up } = longRunExtraChecks(stock, verdict, proven, extras);
    if (export_shortfalls.length > 0) {
        logger.log(`Free running build: ${export_shortfalls.map(it => `belt ${it.belt_id} got ${Number(it.delivered_per_second.toFixed(2))} ${itemLabel(it.item)} a second, consumers take ${it.expected_per_second}`).join("; ")}`);
    }
    const bins = verdict.bin_ticks === null ? "span(s)" : verdict.window_cycles_per_bin === 1 ? "window cycles" : `repeats of ${verdict.window_cycles_per_bin} window cycles (${verdict.bin_ticks} ticks)`;
    logger.log(`Free running build over ${verdict.judged.length} ${bins}${proven ? " (repeats forever)" : ""}: moved ${verdict.total} of ${verdict.expected_total}, ${verdict.off_bins.length} more than a hand off the expected ${verdict.expected_per_bin} (${verdict.off_bins.map(it => `${it.index}: ${it.items}`).join(", ") || "none"})`);
    if (!results_kept_up) {
        logger.log(`Free running build: results not taken out as they came: ${JSON.stringify(results_taken)}`);
    }
    const repeat_certification = verdict.total === verdict.expected_total ? run.state_repeat?.certification : undefined;
    const proof = repeat_certification === undefined ? run.repeat_proof : { status: "proved" as const, evidence: repeat_certification };
    const sampled_bin = orbit?.bin ?? (repeat === null ? undefined : { ticks: repeat.window_cycle_ticks, window_cycles: repeat.scale });
    const recorded_ticks = build_run.recorded_duration.ticks;
    const complete_bins = sampled_bin === undefined ? 0 : Math.floor(recorded_ticks / sampled_bin.ticks);
    const sampled_cycles = sampled_bin !== undefined && complete_bins > 0 ? Math.floor(complete_bins * sampled_bin.window_cycles)
        : Math.floor(recorded_ticks / window_cycle_ticks);
    const row: ClockRunProof = { part: "long_run", ...(proof?.status === "proved" ? proof
        : { status: "sampled", window_cycles: run.state_repeat === undefined ? sampled_cycles : proof?.window_cycles ?? sampled_cycles,
            ...(proof?.reason !== undefined && { reason: proof.reason }) }) };
    if (row.status === "proved") {
        attachRowWitness(row, repeat_certification !== undefined ? run.state_repeat : run.repeat_proof, SINGLE_COPY_SCOPE);
    }
    const fluid_ok = run.stability_check.fluid_balance === undefined || run.stability_check.holds;
    const keeps_up = fluid_ok && verdict.keeps_up && (target_production?.valid ?? true) && export_shortfalls.length === 0 && results_kept_up;
    const request = run.repeat_proof === undefined ? undefined : proof_requests.get(run.repeat_proof);
    if (row.status === "sampled" && request !== undefined) {
        span_proof_recipes.set(row, { request, baseline: keeps_up, inputs: { output_ids, fluid_machines, expected_output_items, hand,
            first_tick_drops: build_run.output_dropped_at_first_tick, fluid_ok, extras } });
    }
    return {
        keeps_up,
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
            ticks => runOf(optionsOf(simulated_window_cycles, ticks)).run.machine_stock!, sample_bin_ticks,
            orbit === undefined ? undefined : verdict.first_judged_tick),
        proven,
        repeat_certification,
        proof: row,
        limit: proven || orbit === undefined ? undefined : build_run.orbit_fill_failed ? "failed_fill" : orbit.limit,
        output_reason,
        cycle_window_cycles,
        first_judged_tick: verdict.first_judged_tick,
        // only where every clock ran on from the warm-up: a clock that started again with the recording (one of p/q ticks)
        // stands at no one tick a replay from the cold start reaches
        clock_tick_at_first_judged: build_run.clock_tick_at_start !== undefined && build_run.every_clock_runs_through === true
            ? build_run.clock_tick_at_start + verdict.first_judged_tick : undefined,
        full_output_chests: run.stability_check.full_output_chests,
        export_shortfalls: export_shortfalls.length > 0 ? export_shortfalls : undefined,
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
     * How the build is when the clock starts. By default as the staged scaffold starts: the machines, buffers and hands
     * empty and the clock from tick 0 (`cold_start`), the inserters that compete for a product served in
     * `competing_takers_order`. `keep_output_buffers` leaves the machines the output is taken from as full as they get
     * when nothing takes it, and starts the clock at once. `start_stock` names what machines hold instead, to start in a
     * state the game was recorded in: with `warmup_window_cycles: 0` the first tick of the run is the first tick after that
     * state, and `main_clock_shift` puts the clock where it was then. `start_containers` names what containers hold then.
     */
    start: Pick<ClockTrialOptions, "cold_start" | "competing_takers_order" | "keep_output_buffers" | "warmup_window_cycles" | "start_stock" | "start_hands" | "start_containers" | "main_clock_shift"> = {},
): StockRecording {
    const windows = new Map(Object.entries(clock_windows).map(([entity_id, ranges]) =>
        [entity_id, ranges.map(range => OpenRange.from(range.start, range.end))] as const));
    const run = clockBuildRun(
        { ...config, overrides: { ...config.overrides, derive_clock_windows: false } }, windows, window_cycle_ticks, logger,
        { ...start, simulate_window_cycles: window_cycles, machine_stock: true, factorio_states: false },
    );
    return run.machine_stock!;
}

/**
 * The clock with the windows given, built as they are, and checked as the generator checks its own: for a clock that
 * it did not make, such as one tightened by hand, or one of its own with windows changed. The windows have to be of
 * the window cycle the config is planned on (`overrides.terminal_swing_count` sets the output swings each output cycle it has).
 */
export function clockFromWindows(
    config: Config,
    clock_windows: SerializableClockWindows,
    window_cycle_ticks: number,
    logger: Logger = default_logger,
    /** Plan it with fractional swings, as the "Euclidean Swings" alternative plans its clocks */
    swings: FractionalSwings = {},
): BlueprintGenerationResult {
    const plan = unclockedRun({ ...config, overrides: { ...config.overrides, derive_clock_windows: false } }, { logger, ...swings });
    // the windows are built as they are: nothing is added to them, and the inserters of a loop without windows stay always enabled
    const clock = clockOfPlan(plan, { lane_hand_room: "never" });
    const windows = new Map(Object.entries(clock_windows).map(([entity_id, ranges]) =>
        [entity_id, ranges.map(range => OpenRange.from(range.start, range.end))] as const));
    const result = checkedClock(plan, clock, windows, { logger, verify_as_built: true, loop_windows: false });
    assert(result.simulation_duration.ticks === window_cycle_ticks,
        `The enable windows are of a clock of ${window_cycle_ticks} ticks, and the configuration is planned on one of ${result.simulation_duration.ticks}`);
    return result;
}

/**
 * Whether a clock survives backpressure loss (GOALS.md): the build is run on the windows alone, as its blueprint runs
 * it, once undisturbed and once for every loss it can have (each item that comes off a belt or out of a chest stops
 * arriving, each item it puts on a belt or in a chest is not taken away), and has to be back at exactly its expected
 * output after each. Every loss is run from the cold start alone: the lane phases and the orders of the inserters that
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
    const windows = new Map(Object.entries(clock_windows).map(([entity_id, ranges]) =>
        [entity_id, ranges.map(range => OpenRange.from(range.start, range.end))] as const));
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
 * cold start on all the checks of the generator (`cold_holds`), the others on their long run, unless the cold start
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
    const windows = new Map(Object.entries(clock_windows).map(([entity_id, ranges]) =>
        [entity_id, ranges.map(range => OpenRange.from(range.start, range.end))] as const));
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
 * run. Each start is the cold start with the clock standing at a place in its window cycle, run as the long run of the clock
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
    const windows = withChestDrillWindows(check_config, new Map(Object.entries(clock_windows).map(([entity_id, ranges]) =>
        [entity_id, ranges.map(range => OpenRange.from(range.start, range.end))] as const)), window_cycle_ticks);
    const ends = inserterEnds(check_config);
    const repeat = subtickClockForWindowCycle(window_cycle_ticks, swings.exact_window_cycle);
    const bin = Number.isInteger(window_cycle_ticks) ? window_cycle_ticks : repeat?.window_cycle_ticks ?? null;
    const quiet = quietLogger(logger);
    const figureAt = (place: number): number | null => {
        const standing = place === 0 ? windows
            : new Map(Array.from(windows, ([key, ranges]) => [key, rotateRanges(ranges, place, window_cycle_ticks)] as const));
        const long_run = withTickPurpose("wakeups_from_starts", () =>
            longRunOfFreeRunningBuild(check_config, standing, window_cycle_ticks, expected_output_items, quiet, long_run_ticks, swings, "wake-ups"), { claim: true });
        if (long_run === null) {
            return null;
        }
        const { stock, from_tick, to_tick } = long_run.rateObservation(bin);
        return to_tick > Math.max(1, from_tick)
            ? wakeUpsOfStock({ ...stock, ticks: to_tick }, ends, from_tick).wake_ups_per_minute : null;
    };
    return wakeUpsFromStarts(window_cycle_ticks, figureAt);
}

/** Crossings a phase run of the exhaustive check may take to resolve before it is judged on its last bin instead */
const PHASE_PROOF_CAP_CROSSINGS = 48;

/**
 * Internal proof key: fixed main controls remain dark for the initial circuit latency, which the physical state
 * key does not encode. Equal periodic phases before/after that blackout do not yet have equal futures.
 */
export function exhaustiveCrossingKey(physical_key: string, tick: number): string {
    return `${Math.max(0, CIRCUIT_LATENCY_TICKS - tick)}:${physical_key}`;
}

/** What checking every start phase of the window cycle found (see exhaustiveStartPhases) */
export interface ExhaustiveStartPhasesOutcome {
    /** The eternal cycle every phase settles into holds the expected output; false as soon as one does not */
    holds: boolean;
    /** Phases simulated; the whole window cycle, or fewer when one failed */
    phases_checked: number;
    /** First failing phase, as the windows are rotated for it */
    failed_start_offset?: number;
    /** Items a window cycle of the failing phase's cycle moved */
    failed_output_items?: number;
    /** Under the strict target amount: the amount and evidence of the failing phase's cycle, or of its last bin at the cap */
    failed_target_production?: TargetProduction;
    failed_output_basis?: "long-run mean" | "one period";
    /** Every checked phase was resolved by proof: its own repeating cycle, or a merge into a proven orbit */
    proven: boolean;
    /** Phases that hit the cap unresolved and were judged on their last bin as a sample */
    unresolved_phases: number;
    /** Phases resolved by meeting a state of another phase's proven orbit */
    merged_phases: number;
    /** Ticks simulated over all phases */
    ticks: number;
}

/**
 * Checks every clock start phase of the window cycle, not a sample of them: in game a blueprint's machines can meet the
 * clock at any of its `period` ticks, and each meeting is a start phase. Exhausting them is affordable because a
 * phase's run is not run to a verdict of its own: it stops at the first crossing of the clock's phase 0 whose
 * simulation state was seen on a phase already resolved, and inherits that phase's eternal cycle — most phases fall
 * into the orbit of an earlier one within a few window cycles. A phase no earlier orbit catches runs until a crossing
 * repeats a state of its own run, which proves its cycle: every bin of it (a window cycle, or the merge with own fuel
 * clocks) has to be within the stability tolerance of the expected output. States of different phases compare at
 * these crossings because every clock of the build stands at the same place there; with fuel clocks of their own
 * moduli they do not, so those builds resolve each phase by its own repeat alone. Null when the check does not
 * apply: a window cycle without a finite whole-tick counter, or a build not on fixed clocks throughout, keeps the sampled check.
 *
 * What stays sampled here: moving-lane phases (varied one pickup at a time elsewhere), and the competing-takers
 * order, which is the one the game was observed to use.
 */
export function exhaustiveStartPhases(
    config: Config,
    decider_windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number,
    logger: Logger,
    report?: (checked: number, total: number) => void,
    /** How the clock's runs plan, as the clock was planned (`fractionalSwingsOf`) */
    swings: FractionalSwings = {},
): ExhaustiveStartPhasesOutcome | null {
    // under whole-counter checks a p/q-tick window cycle's phases are those of its counter's p ticks
    const counter_ticks = wholeCounterOf(window_cycle_ticks, swings.exact_window_cycle)?.window_cycle_ticks ?? window_cycle_ticks;
    if (!Number.isInteger(counter_ticks)) {
        return null;
    }
    const as_built = buildAsBuiltConfig(config, decider_windows, window_cycle_ticks);
    const proof_bin = provenRepeatBin(as_built, window_cycle_ticks, swings.exact_window_cycle);
    if (proof_bin === null) {
        return null;
    }
    const quiet = quietLogger(logger);
    // one run with the full machinery gives the crafting cycle plan, the expected output and the output inserters,
    // which rotating the windows changes nothing of; every phase's cold build reuses them
    const base = runBuild(as_built, { ...swings, logger: quiet, cold_start: true, output_belt: true, factorio_states: false });
    if (base.stability_check.fluid_balance !== undefined) {
        return exhaustiveFluidStartPhases(config, decider_windows, window_cycle_ticks, counter_ticks, quiet, report, swings);
    }
    const stride_window_cycles = proof_bin.ticks / window_cycle_ticks;
    // the belts with a consumption rate are held to what their consumers take, in the bins the output is
    const registry = base.entity_registry, target = targetItemOf(config.setpoint);
    const output_ids = new Set(targetMachinesOf(target, registry)
        .flatMap(machine => targetInsertersOf(machine, target, registry).map(inserter => inserter.entity_id.id)));
    const exported = exportedItemsOf(registry, output_ids);
    // at a crossing of one phase's run a fuel clock of its own modulus stands elsewhere than at another's, so only
    // a build whose clocks all share the window cycle merges phases into one another's orbits
    const can_merge = stride_window_cycles === 1 && !Array.from(base.inserter_clocks.values()).some(clock => clock.own_clock);
    const expected_per_bin = base.total_expected_output * stride_window_cycles;
    const tolerance = LCM_STABILITY_TOLERANCE * stride_window_cycles;

    const orbit_of = new Map<string, number>();
    const orbit_holds: boolean[] = [];
    const outcome: ExhaustiveStartPhasesOutcome = {
        holds: true, phases_checked: 0, proven: true, unresolved_phases: 0, merged_phases: 0, ticks: 0,
    };

    for (let offset = 0; offset < counter_ticks && outcome.holds; offset++) {
        const rotated_config = offset === 0 ? as_built : buildAsBuiltConfig(config, decider_windows, window_cycle_ticks, undefined, "built", offset);
        const rows = phaseCrossings(rotated_config, swings, offset, proof_bin.ticks, PHASE_PROOF_CAP_CROSSINGS,
            output_ids, exported, can_merge ? orbit_of.keys() : []);
        let current = rows[0];
        const now = () => current.tick;
        const dropped = () => current.dropped;
        const exportedDrops = () => current.exports;
        const exports_at: number[][] = [];
        // the exports that fell short in the bins `from` on (a cumulative count at each crossing, ending with `last`)
        const exportsShort = (from: number, last: number[], proven: boolean) => exported.some((it, at) => {
            const counts = exports_at.slice(from).map(counted => counted[at]).concat(last[at]);
            const delivered = counts.slice(1).map((count, index) => count - counts[index]);
            return delivered.length > 0 && exportShortfallOfBins(it, delivered, proof_bin.ticks, proven) !== null;
        });
        // the phase's run, from the cold build's tick 0
        const ledger = beginTickLoop("phase_proof", now);

        // the rotated windows enable at tick t what the unrotated enable at t - offset, so the unrotated clock's
        // phase 0 falls on the local ticks offset, offset + bin, ...: the crossings every phase's states compare at
        const own_crossing = new Map<string, number>();
        const keys_of_run: string[] = [];
        const drops_at: number[] = [];
        let run_holds: boolean | null = null;
        let run_output: number | null = null;
        let run_target: TargetProduction | undefined;
        let run_proven = true;
        for (let crossing = 0; run_holds === null; crossing++) {
            current = rows[crossing];
            if (!current) throw new SimulatorExecutionError("The simulator stopped before a phase crossing was resolved.");
            const key = current.key;
            const earlier = own_crossing.get(key);
            if (earlier !== undefined) {
                // the run's own cycle: the bins from `earlier` repeat forever
                const cycle = drops_at.slice(earlier + 1).concat(dropped()).map((drops, index, all) =>
                    drops - (index === 0 ? drops_at[earlier] : all[index - 1]));
                // under the strict amount the cycle's total must not fall short either, and its mean is not rounded
                const total = dropped() - drops_at[earlier];
                const mean = total / (cycle.length * stride_window_cycles);
                run_target = assessTargetProduction({ total, expected_total: expected_per_bin * cycle.length,
                    output_items_per_window_cycle: mean }, true);
                run_holds = cycle.every(items => Math.abs(items - expected_per_bin) <= tolerance)
                    && run_target.valid
                    && !exportsShort(earlier, exportedDrops(), true);
                run_output = mean;
                break;
            }
            const orbit = can_merge ? orbit_of.get(key) : undefined;
            if (orbit !== undefined) {
                run_holds = orbit_holds[orbit];
                outcome.merged_phases++;
                break;
            }
            if (crossing >= PHASE_PROOF_CAP_CROSSINGS) {
                // unresolved: judged on its last bin, a sample as the shifted runs of the sampled check are
                const last_bin = dropped() - drops_at[drops_at.length - 1];
                run_target = assessTargetProduction({ total: last_bin, expected_total: expected_per_bin,
                    output_items_per_window_cycle: last_bin / stride_window_cycles }, false);
                run_holds = run_target.valid && Math.abs(last_bin - expected_per_bin) <= tolerance
                    && !exportsShort(exports_at.length - 1, exportedDrops(), false);
                run_output = last_bin / stride_window_cycles;
                run_proven = false;
                outcome.unresolved_phases++;
                break;
            }
            own_crossing.set(key, crossing);
            keys_of_run.push(key);
            drops_at.push(dropped());
            exports_at.push(exportedDrops());
        }
        // only an orbit that held is one a later phase may inherit (a failed one ends the check in any case)
        if (can_merge && run_proven && run_holds) {
            const orbit_id = orbit_holds.push(run_holds!) - 1;
            for (const key of keys_of_run) {
                orbit_of.set(key, orbit_id);
            }
        }
        outcome.ticks += now();
        ledger?.close();
        outcome.phases_checked++;
        outcome.proven &&= run_proven;
        report?.(outcome.phases_checked, counter_ticks);
        if (run_holds === false) {
            outcome.holds = false;
            outcome.failed_start_offset = offset;
            if (run_output !== null) {
                outcome.failed_output_items = run_output;
            }
            if (run_target !== undefined) {
                outcome.failed_target_production = run_target;
                outcome.failed_output_basis = run_proven || stride_window_cycles > 1 ? "long-run mean" : "one period";
            }
        }
    }
    logger.log(`Exhaustive start phases: ${outcome.phases_checked} of ${counter_ticks} checked, ${outcome.merged_phases} merged into earlier orbits, `
        + `${outcome.unresolved_phases} unresolved, ${outcome.ticks} ticks${outcome.holds ? "" : `, failed at offset ${outcome.failed_start_offset}`}`);
    return outcome;
}

/** Fluid phases use the native verdict so a repeating denial cannot be hidden by the output count. */
function exhaustiveFluidStartPhases(
    config: Config, windows: Map<string, OpenRange[]>, period: number, counter_ticks: number,
    logger: Logger, report: ((checked: number, total: number) => void) | undefined, swings: FractionalSwings,
): ExhaustiveStartPhasesOutcome {
    const result: ExhaustiveStartPhasesOutcome = {
        holds: true, phases_checked: 0, proven: true, unresolved_phases: 0, merged_phases: 0, ticks: 0,
    };
    for (let offset = 0; offset < counter_ticks; offset++) {
        const run = withMembersUnread(() => clockBuildRun(config, windows, period, logger,
            { ...swings, main_clock_shift: offset, warmup_window_cycles: 0, factorio_states: false }));
        const check = run.stability_check;
        const amount = measuredAmountOf(check);
        const settling = check.fluid_balance?.settling;
        result.ticks += run.ticks_simulated + (settling === undefined ? 0 : settling.first_repeat_tick + check.fluid_balance!.period_ticks);
        result.phases_checked++;
        report?.(result.phases_checked, counter_ticks);
        if (settling === undefined) {
            result.proven = false;
            result.unresolved_phases++;
        }
        if (!check.holds || !amount.target_production.valid) {
            result.holds = false;
            result.failed_start_offset = offset;
            result.failed_output_items = check.actual_output_items;
            result.failed_target_production = amount.target_production;
            result.failed_output_basis = amount.output_basis;
            break;
        }
    }
    return result;
}

/**
 * The stability check of a lane-phase start's run, judged over its repeating cycle where the run went on with nothing
 * cut (see `pickup_phase_cycles` of runAsBuiltCheck): a run that holds its first window cycle but does not stay at the
 * expected output does not hold, and reports the lowest window cycle of the cycle it ends in.
 */
function overItsCycle(run: TrialRun): TrialRun["stability_check"] {
    const cycle = run.disturbance_trial;
    if (!run.stability_check.holds || cycle === undefined || cycle.recovers) {
        return run.stability_check;
    }
    const ends = cycle.trials[0]?.ends_in ?? [];
    const export_shortfalls = cycle.trials[0]?.export_shortfalls;
    return {
        ...run.stability_check,
        holds: false,
        actual_output_items: ends.length > 0 ? Math.min(...ends) : run.stability_check.expected_output_items - 1,
        repeat_window_cycles: ends.length || undefined,
        repeat_output_items: ends.length > 1 ? ends.reduce((sum, items) => sum + items, 0) : undefined,
        ...(export_shortfalls !== undefined && { export_shortfalls }),
    };
}

/**
 * The shifts of the main clock (in ticks of its window cycle) the shifted starts of a clock-only check run from, besides the
 * unshifted start: `phases` - 1 of them, `step` = floor(window cycle / phases) whole ticks apart from `step` on and within
 * the window cycle, as they always have been.
 *
 * Under whole-counter checks (`counter`, a p/q-tick window cycle) a start is a position u/q (u < p) of the clock in its window cycle:
 * the p starts of the counter are the p distinct rotations of the windows, no two of them the same start, and nothing in
 * the clock's arithmetic tells which of them a build fails from (that is the cold build's doing), so they are sampled:
 * the same whole-tick positions, each at another of the q sub-tick fractions, `m * q / phases` for the m-th, spread
 * evenly over them (every fraction where q < phases). Every start's judged counter holds each of the q fractions once,
 * so the fraction differs between starts only in the order the window cycles come in after the start. A failing start that
 * is none of these can be missed, as one between the whole-tick positions could be before.
 */
export function startShiftsOf(window_cycle_ticks: number, counter: SubtickWindowCycle | null, phases: number): number[] {
    const step = Math.max(1, Math.floor(window_cycle_ticks / phases));
    const shifts: number[] = [];
    for (let m = 1, offset = step; offset < window_cycle_ticks && m < phases; m++, offset += step) {
        if (counter === null) {
            shifts.push(offset);
            continue;
        }
        const { window_cycle_ticks: p, scale: q } = counter;
        const position = offset * q + Math.floor(m * q / phases) % q;
        // one division, so the shift stays inside the window cycle as it is (see buildAsBuiltConfig)
        shifts.push((position < p ? position : offset * q) / q);
    }
    return shifts;
}

/**
 * The clock-only check of a clock: the build driven only by the decider windows, first with the clock as planned and
 * then with the whole clock shifted to other start offsets relative to the machines' initial state, and, when the
 * unshifted run holds, over a long run (`longRunOfFreeRunningBuild`), which counts the wake-ups. Stops at the first
 * start phase that fails. Moving lane phases are also varied per pickup, without enumerating joint starts across
 * different pickups. Fractional window cycles are only checked unshifted.
 *
 * With CLOCK_PROOF_PHASES=1 (or `prove_start_phases`, withStartPhaseProof) the shifted start offsets are not sampled: every phase of the window cycle is checked by
 * proof instead (see exhaustiveStartPhases), where that check applies.
 *
 * With `pickup_phase_cycles` each lane-phase start is judged over its repeating cycle, not its first window cycle: its run
 * goes on with nothing cut, as the loss report's undisturbed run does (see disturbanceTrialOf), and a start that does
 * not stay at the expected output fails. Time-Study Windows ask for it: they are read off a run from one lane phase, and
 * on the express mirrored moving over-the-hood pickup windows read that way held their first window cycle from every lane
 * phase but repeated six window cycles of 112 and one of 96 from nine of them, as the game does after a loss.
 */
type AsBuiltCheckInputs = [config: Config, decider_windows: Map<string, OpenRange[]>, window_cycle: WindowCycle, logger: Logger,
    start_phases?: number, report?: (checked: number, total: number) => void, long_run_ticks?: number,
    passed?: { run: AsBuiltRun; long_run_ticks: number }, pickup_phase_cycles?: boolean, stock_detail?: StockDetail, swings?: FractionalSwings];

// Placement and margin use the verdict alone. A sampled candidate reads the full check and stock only on success.
// Full confirmation, proof, published diagnostics and choices by output amount use the original order.
type LoopScreen = "loop-placement" | "loop-margin" | "loop-candidate";
type LongRunDiscard = (wakeups: number) => boolean;
type TighteningScreen = { screen: "tightening"; discardAfterLongRun: LongRunDiscard };
type CheckThrough = "long-run" | "starts" | LoopScreen | LongRunDiscard | TighteningScreen;

export function runAsBuiltCheck(...args: [...AsBuiltCheckInputs, through: LongRunDiscard | TighteningScreen]): AsBuiltRun | null;
export function runAsBuiltCheck(...args: [...AsBuiltCheckInputs, through?: "long-run" | "starts" | LoopScreen]): AsBuiltRun;
export function runAsBuiltCheck(
    config: Config,
    decider_windows: Map<string, OpenRange[]>,
    window_cycle: WindowCycle,
    logger: Logger,
    start_phases: number = AS_BUILT_START_PHASES,
    report?: (checked: number, total: number) => void,
    long_run_ticks: number = FREE_RUNNING_CHECK_TICKS,
    /**
     * A check that already PASSED on exactly these windows, config and window cycle: its unshifted run and pickup phase
     * starts are taken over instead of being run again, and so is its long run where it made one as long as this
     * check's. The start phases are still this check's own: their step differs with the count of phases.
     */
    passed?: { run: AsBuiltRun; long_run_ticks: number },
    pickup_phase_cycles: boolean = false,
    /**
     * What the caller reads of the long run's stock, which is recorded in no more detail than that (see `StockDetail`).
     * The windows of a loop's inserters are read from it, by default. "hands" is for a caller that reads the verdict
     * alone: the check then has no wake-ups and no stock is returned; "wake-ups" for one that reads the check's
     * wake-ups and not the stock.
     */
    stock_detail: StockDetail = "loop-windows",
    /** How the clock's runs plan, as the clock was planned (`fractionalSwingsOf`) */
    swings: FractionalSwings = {},
    /**
     * "long-run" stops after the long run, before the other taker orders and the start phases: a check that holds there is
     * finished by `completedAsBuiltCheck`, with the same result as this check run through. "starts" (the default) runs it all.
     * A named screen defers local taker orders until the sampled starts hold.
     */
    through: CheckThrough = "starts",
): AsBuiltRun | null {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    if (typeof window_cycle !== "number") swings = { ...swings, exact_window_cycle: window_cycle };
    // the drills into chests run on the windows made from their takers' in these windows, as the export gives them
    decider_windows = withChestDrillWindows(config, decider_windows, window_cycle_ticks);
    const counter = wholeCounterOf(window_cycle_ticks, swings.exact_window_cycle);
    // the count the progress is reported against: as it always was where no whole counter is checked
    const total = startPhaseTotalOf(window_cycle_ticks, counter, start_phases);
    const result = passed !== undefined ? passed.run.result
        : withTickPurpose("first_span", () => firstClockSpan(config, decider_windows, window_cycle_ticks, logger, swings));
    const check: AsBuiltStabilityCheck = {
        holds: result.stability_check.holds,
        ...(result.stability_check.fluid_balance && { fluid_balance: result.stability_check.fluid_balance }),
        actual_output_items: result.stability_check.actual_output_items,
        start_phases_checked: 1,
        ...(!result.stability_check.holds && { first_check_failed: true as const }),
        repeat_window_cycles: result.stability_check.repeat_window_cycles,
        repeat_output_items: result.stability_check.repeat_output_items,
        [clock_run_proof]: { part: "first_span", status: "sampled", window_cycles: firstSpanCycles(result.stability_check) },
    };
    // a check of fewer phases than the hundred and twelve, handed a confirmation that was cut, rests on that cut (a maker
    // that lists its clock from its own check of the dozen, as the shifted swings do)
    if (start_phases !== FULL_CHECK_START_PHASES && passed?.run.check.confirmation_cut !== undefined) check.confirmation_cut = passed.run.check.confirmation_cut;
    report?.(1, total);
    copyDefined(check, result.stability_check, check.holds ? ["export_shortfalls"] : ["full_output_chests", "export_shortfalls"]);
    // a final check (one with a long run) holds each start it measures to the strict amount; a quick trial screens
    const strict = long_run_ticks > 0;
    let stock: StockRecording | undefined;
    if (check.holds) for (const phases of movingPickupPhaseStarts(config)) {
        // the handed-over check asked from this start and it held; under the strict amount only a final check's start
        // is taken over by a final check, since a quick trial's held without the amount
        if (passed !== undefined && (!strict || passed.long_run_ticks > 0)) {
            check.pickup_phase_starts_checked = (check.pickup_phase_starts_checked ?? 0) + 1;
            continue;
        }
        const shifted = withTickPurpose("start_phase", () => firstClockSpan(config, decider_windows, window_cycle_ticks, logger,
            {...swings, moving_pickup_phases: phases, factorio_states: false, ...(pickup_phase_cycles && {disturbance_trial:
                {loss: {kind: "none"}, window_cycle_ticks, expected_output_items: result.stability_check.expected_output_items}})}));
        check.pickup_phase_starts_checked = (check.pickup_phase_starts_checked ?? 0) + 1;
        const judged = overItsCycle(shifted);
        const amount = strict ? measuredAmountOf(judged) : null;
        if (!judged.holds || amount?.target_production.valid === false) {
            recordFailure(check, judged, amount, { failed_pickup_phases: Object.fromEntries(phases) }, {
                full_output_chests: shifted.stability_check.full_output_chests,
                export_shortfalls: shifted.stability_check.export_shortfalls ?? judged.export_shortfalls,
            });
            break;
        }
    }
    if (check.holds) {
        if (passed !== undefined && passed.long_run_ticks === long_run_ticks) {
            carryFindPreview(passed.run.check, check);
            // the handed-over check made this long run and the build kept up in it
            stock = passed.run.stock;
            copyDefined(check, passed.run.check, orbitJudgingOn() ? ["long_run_proven", "long_run_limit"] : ["long_run_limit"]);
            if (stock) {
                check.wake_ups = passed.run.check.wake_ups;
                check.counters = passed.run.check.counters;
                check.long_run_proven = passed.run.check.long_run_proven;
                check.first_judged_tick = passed.run.check.first_judged_tick;
                copyDefined(check, passed.run.check, ["clock_tick_at_first_judged"]);
                check.long_run_cycle_window_cycles = passed.run.check.long_run_cycle_window_cycles;
            }
            copyDefined(check, passed.run.check, ["start_up_shortfall"]);
            copyDefined(check, passed.run.check, ["repeat_certification"]);
            check[clock_run_proof] = passed.run.check[clock_run_proof] ?? check[clock_run_proof];
        } else {
            // for the maker log only: the timetable and the ledger of the run whose wakeups are counted, read and never changed
            const for_log = makerLogOn() && stock_detail !== "hands" ? runOfOneCopyForLog(config, decider_windows, window_cycle_ticks) : undefined;
            // no long run when none is asked for (a quick trial of a search)
            const long_run = long_run_ticks > 0 ? longRunOfFreeRunningBuild(config, decider_windows, window_cycle_ticks, result.stability_check.expected_output_items, logger, long_run_ticks, swings, stock_detail,
                for_log?.keepTimetable, true) : null;
            observeFindProduction(check, config, swings.exact_window_cycle ?? window_cycle_ticks, decider_windows, long_run);
            if (strict && orbitJudgingOn()) {
                check.long_run_proven = long_run?.proven ?? false;
                if (!check.long_run_proven) check.long_run_limit = long_run?.limit ?? "budget_cap";
            }
            stock = stock_detail === "hands" ? undefined : long_run?.stock;
            if (long_run && stock) {
                const rates = long_run.rateObservation();
                const counted = wakeUpsAndCountersOfStock(rates.stock, config, rates.from_tick, rates.to_tick);
                for_log?.keep(counted.wake_ups, { ...rates.stock, ticks: rates.to_tick }, rates.from_tick);
                check.wake_ups = counted.wake_ups;
                check.counters = counted.counters;
                check.long_run_proven = long_run.proven;
                check.first_judged_tick = long_run.first_judged_tick;
                copyDefined(check, long_run, ["clock_tick_at_first_judged", "results_taken"]);
                if (long_run.cycle_window_cycles !== null) {
                    check.long_run_cycle_window_cycles = long_run.cycle_window_cycles;
                }
            }
            copyDefined(check, long_run, ["start_up_shortfall"]);
            copyDefined(check, long_run, ["repeat_certification"]);
            if (long_run !== null) check[clock_run_proof] = long_run.proof;
            if (long_run && !long_run.keeps_up) {
                check.holds = false;
                check.actual_output_items = long_run.output_items_per_window_cycle;
                if (long_run.target_production !== undefined) {
                    check.target_production = long_run.target_production;
                    check.output_basis = "long-run mean";
                }
                copyDefined(check, long_run, ["full_output_chests", "export_shortfalls", "output_reason"]);
            } else if (long_run === null && strict) {
                // a window cycle too long for a long run: the final check has the span its first check measured
                const amount = measuredAmountOf(result.stability_check);
                if (!amount.target_production.valid) failedOnAmount(check, amount);
            }
        }
    }
    if (through === "long-run" && check.holds) return { result, check, stock };
    const wakeups = check.wake_ups?.wake_ups_per_minute;
    const discard = typeof through === "function" ? through : typeof through === "object" ? through.discardAfterLongRun : undefined;
    if (discard !== undefined && passed === undefined && check.holds && stock !== undefined
        && wakeups !== undefined && Number.isFinite(wakeups) && discard(wakeups)) {
        withdrawFindCheck(check, "dropped");
        return null;
    }
    // the confirmation cut (confirmation-cut.ts), open only where GenerateClockOptions.confirmation_cut asks: a final check of
    // the hundred and twelve phases on a clock that costs more than a stable clock made before it checks the dozen
    const cut = start_phases === FULL_CHECK_START_PHASES && long_run_ticks > 0 && check.holds && stock !== undefined
        ? confirmationCutOf(wakeups, FULL_CHECK_START_PHASES, window_cycle_ticks, passed?.long_run_ticks === long_run_ticks ? "planned" : "confirm") : undefined;
    if (cut !== undefined) {
        start_phases = AS_BUILT_START_PHASES;
        check.confirmation_cut = cut;
        // a handed-over final check of the dozen that held, with this long run, stands as it is
        if (passed !== undefined && passed.long_run_ticks === long_run_ticks && passed.run.check.holds
            && passed.run.check.start_phases_checked === startPhaseTotalOf(window_cycle_ticks, counter, AS_BUILT_START_PHASES)) {
            const retained = { ...passed.run.check, confirmation_cut: cut };
            carryFindPreview(passed.run.check, retained);
            return { result, check: retained, stock };
        }
    }
    const passed_ticks = passed?.long_run_ticks;
    // The quick check and its confirmation already share the unshifted result. Use that object only as the owner;
    // each shifted measurement still matches its own current inputs.
    let sampled_start_owner: TrialRun | undefined;
    if (currentRunMemo()?.sampled_starts !== undefined) {
        if (long_run_ticks === 0 && start_phases === AS_BUILT_START_PHASES && passed === undefined) sampled_start_owner = result;
        if (long_run_ticks > 0 && start_phases === FULL_CHECK_START_PHASES && passed_ticks === 0) sampled_start_owner = result;
    }
    const screen = through !== "starts" && through !== "long-run" && typeof through !== "function";
    return afterTheLongRun(config, decider_windows, window_cycle_ticks, logger, start_phases, report, long_run_ticks,
        { result, check, stock }, passed !== undefined && passed_ticks === long_run_ticks ? passed.run.check : undefined, swings,
        sampled_start_owner, screen);
}

/** The count of the start phases a check reports its progress against (see runAsBuiltCheck) */
function startPhaseTotalOf(window_cycle_ticks: number, counter: SubtickWindowCycle | null, start_phases: number): number {
    return counter === null ? Math.min(start_phases, Math.floor((window_cycle_ticks - 1) / Math.max(1, Math.floor(window_cycle_ticks / start_phases))) + 1)
        : startShiftsOf(window_cycle_ticks, counter, start_phases).length + 1;
}

/**
 * Finishes a check that `runAsBuiltCheck` stopped after its long run (`through` "long-run") on the same config, windows,
 * window cycle and long run: the other taker orders and the start phases, as the check run through makes them. The result
 * is the one the check run through gives; `run` is left as it is.
 */
export function completedAsBuiltCheck(
    config: Config,
    decider_windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number,
    logger: Logger,
    run: AsBuiltRun,
    start_phases: number = AS_BUILT_START_PHASES,
    long_run_ticks: number = FREE_RUNNING_CHECK_TICKS,
    swings: FractionalSwings = {},
): AsBuiltRun {
    if (!run.check.holds) return run;
    // what follows sets and deletes fields of the check, never inside one
    const check = { ...run.check };
    carryFindPreview(run.check, check);
    return afterTheLongRun(config, withChestDrillWindows(config, decider_windows, window_cycle_ticks), window_cycle_ticks, logger, start_phases, undefined,
        long_run_ticks, { ...run, check }, undefined, swings);
}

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

/**
 * What a check makes after its long run (see runAsBuiltCheck): where it holds, the other taker orders, then the start phases
 * (or the proof of every phase, with CLOCK_PROOF_PHASES=1 or `prove_start_phases`), each stopping at the first that fails. `decider_windows` are the
 * check's own (with the drills into chests); `orders_passed` is a check handed over that made the other taker orders.
 */
function afterTheLongRun(
    config: Config,
    decider_windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number,
    logger: Logger,
    start_phases: number,
    report: ((checked: number, total: number) => void) | undefined,
    long_run_ticks: number,
    { result, check, stock }: AsBuiltRun,
    orders_passed: AsBuiltStabilityCheck | undefined,
    swings: FractionalSwings,
    sampled_start_owner?: TrialRun,
    screen = false,
): AsBuiltRun {
    const counter = wholeCounterOf(window_cycle_ticks, swings.exact_window_cycle);
    const start_shifts = startShiftsOf(window_cycle_ticks, counter, start_phases);
    const total = startPhaseTotalOf(window_cycle_ticks, counter, start_phases);
    const strict = long_run_ticks > 0;
    const prove_phases = startPhaseProofOn() || (typeof process !== "undefined" && process.env?.CLOCK_PROOF_PHASES === "1");
    const orders = check.holds && strict ? otherTakerOrdersOf(config, decider_windows, window_cycle_ticks) : [];
    const judge = (orders: readonly TakerOrder[]) => judgeOtherTakerOrders(config, decider_windows, window_cycle_ticks, logger, check,
        result.stability_check.expected_output_items, long_run_ticks, swings, orders);
    let local_start = -1;
    if (orders.length > 0) {
        if (orders_passed !== undefined) {
            check.taker_orders_checked = orders_passed.taker_orders_checked;
            check.competing_takers = orders_passed.competing_takers;
        } else {
            check.taker_orders_checked = 1;
            check.competing_takers = competingTakersOf(config);
            if (screen && !prove_phases) {
                local_start = orders.findIndex(order => typeof order === "object" && "source_orders" in order);
            }
            judge(local_start < 0 ? orders : orders.slice(0, local_start));
        }
    }
    if (!check.holds) {
        check.failed_start_offset = 0;
        withdrawFindCheck(check, "start failed");
        return { result, check, stock };
    }

    if (prove_phases) {
        const exhaustive = withTickPurpose("start_phase", () => exhaustiveStartPhases(config, decider_windows, window_cycle_ticks, logger, report, swings));
        if (exhaustive !== null) {
            check.start_phases_checked = exhaustive.phases_checked;
            check.start_phases_proven = exhaustive.proven;
            if (exhaustive.unresolved_phases > 0) {
                check.unresolved_start_phases = exhaustive.unresolved_phases;
            }
            if (!exhaustive.holds) {
                check.holds = false;
                withdrawFindCheck(check, "start failed");
                check.failed_start_offset = exhaustive.failed_start_offset;
                if (exhaustive.failed_output_items !== undefined) {
                    clearJudgedClock(check);
                    check.actual_output_items = exhaustive.failed_output_items;
                    if (exhaustive.failed_target_production !== undefined) {
                        // the failed phase's own measurement: no repeat of the unshifted run describes it
                        check.target_production = exhaustive.failed_target_production;
                        check.output_basis = exhaustive.failed_output_basis;
                        delete check.repeat_window_cycles;
                        delete check.repeat_output_items;
                    }
                }
            }
            return { result, check, stock };
        }
    }
    for (const offset of start_shifts) {
        // only its output count is read: the run is made with no final history and no transitions where the run backend
        // can leave them out (run-backend.ts `withMembersUnread`)
        const shifted = withTickPurpose("start_phase", () => {
            const options = { ...swings, factorio_states: false, main_clock_shift: offset };
            if (sampled_start_owner === undefined || prove_phases || !Number.isInteger(window_cycle_ticks)
                || !Reflect.ownKeys(options).every(key => key === "fractional_swings" || key === "factorio_states" || key === "main_clock_shift")) {
                const short_checks = currentReusableShortStarts()?.shifts;
                if (short_checks !== undefined && !prove_phases && counter === null && Number.isInteger(window_cycle_ticks)) {
                    const [built, asked] = clockSeamInputs(config, decider_windows, window_cycle_ticks, logger, { ...options, without_output_lines: true });
                    return withMembersUnread(() => measureShortStart(short_checks, built, asked, offset,
                        run => trialRunOf(run()).stability_check));
                }
                return withMembersUnread(() => firstClockSpan(config, decider_windows, window_cycle_ticks, logger,
                    { ...options, without_output_lines: true })).stability_check;
            }
            return withMembersUnread(() => measureSampledStart(...clockBuildInputs(config, decider_windows, window_cycle_ticks, logger, options),
                { owner: sampled_start_owner, save: !strict, enable_windows: decider_windows, offset }));
        });
        check.start_phases_checked++;
        report?.(check.start_phases_checked, total);
        const amount = strict ? measuredAmountOf(shifted) : null;
        if (!shifted.holds || amount?.target_production.valid === false) {
            withdrawFindCheck(check, "start failed");
            recordFailure(check, shifted, amount, { failed_start_offset: offset }, {
                fluid_balance: shifted.fluid_balance, full_output_chests: shifted.full_output_chests, export_shortfalls: shifted.export_shortfalls,
            });
            break;
        }
    }
    if (check.holds && local_start >= 0) {
        judge(orders.slice(local_start));
        if (!check.holds) {
            withdrawFindCheck(check, "start failed");
            // A taker-order failure reports the unshifted clock.
            check.failed_start_offset = 0;
            check.start_phases_checked = 1;
        }
    }
    return { result, check, stock };
}

/**
 * A check that failed from another start or taker order: what its unshifted long run judged names no replay of the
 * failure, so it is dropped (settled replays start at the judged clock tick, `clock_tick_at_first_judged`).
 */
function clearJudgedClock(check: AsBuiltStabilityCheck): void {
    delete check.first_judged_tick;
    delete check.clock_tick_at_first_judged;
    delete check.long_run_proven;
    delete check.long_run_limit;
    delete check.long_run_cycle_window_cycles;
    delete check.start_up_shortfall;
}

/**
 * The measured amount of a run of one span under the strict target amount: the whole counter it observed where it observed
 * one (`firstClockSpan`), else the complete repeat of more than one window cycle where its warm-up found one, else the one
 * window cycle it measured. A repeat of one window cycle, or a whole-counter span, is a repeating cycle; one window cycle is a sample.
 */
function measuredAmountOf(check: SimulationStabilityCheck): { target_production: TargetProduction; output_basis: "long-run mean" | "one period" } {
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

/** A check that failed on a measurement under the strict amount reports that measurement, and no other run's */
function failedOnAmount(check: AsBuiltStabilityCheck, measured: ReturnType<typeof measuredAmountOf>): void {
    check.holds = false;
    clearJudgedClock(check);
    check.target_production = measured.target_production;
    check.actual_output_items = measured.target_production.output_items_per_window_cycle;
    check.output_basis = measured.output_basis;
}

/** Copies each named field of `source` to the check where it is defined: an undefined one neither clears an earlier value nor is written */
function copyDefined<K extends keyof AsBuiltStabilityCheck>(
    check: AsBuiltStabilityCheck,
    source: Partial<Pick<AsBuiltStabilityCheck, K>> | null | undefined,
    keys: readonly K[],
): void {
    if (!source) return;
    for (const key of keys) {
        const value = source[key];
        if (value !== undefined) Object.assign(check, { [key]: value });
    }
}

/**
 * A check that failed from another lane phase, start or taker order: it reports that run (its output, its repeat, the
 * measurement under the strict amount where there is one), what failed (`failed`) and the run's fields where it has them,
 * and drops what its unshifted long run judged.
 */
function recordFailure(
    check: AsBuiltStabilityCheck,
    run: Pick<AsBuiltStabilityCheck, "actual_output_items" | "repeat_window_cycles" | "repeat_output_items">,
    amount: ReturnType<typeof measuredAmountOf> | null,
    failed: Pick<AsBuiltStabilityCheck, "failed_pickup_phases"> | Pick<AsBuiltStabilityCheck, "failed_start_offset"> | Pick<AsBuiltStabilityCheck, "failed_taker_order">,
    fields: Pick<AsBuiltStabilityCheck, "fluid_balance" | "full_output_chests" | "export_shortfalls">,
): void {
    check.holds = false;
    clearJudgedClock(check);
    check.actual_output_items = run.actual_output_items;
    if (amount !== null) failedOnAmount(check, amount);
    Object.assign(check, failed);
    copyDefined(check, fields, ["fluid_balance", "full_output_chests", "export_shortfalls"]);
    check.repeat_window_cycles = run.repeat_window_cycles;
    check.repeat_output_items = run.repeat_output_items;
}

/**
 * The unshifted clock and its long run under the supplied taker orders. The caller counts the default order before this
 * and may ask for the global and local orders separately. Other sampled starts still use the default order alone.
 */
function judgeOtherTakerOrders(
    config: Config,
    decider_windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number,
    logger: Logger,
    check: AsBuiltStabilityCheck,
    expected_output_items: number,
    long_run_ticks: number,
    swings: FractionalSwings,
    orders: readonly TakerOrder[],
): void {
    // the runs of an order, its long run too, are counted to the order
    const underOrder = <T>(work: () => T): T => withTickPurpose("taker_order", work, { claim: true });
    // with the core's batch call (run-backend.ts), every order's runs are made at once ahead of the loop, which takes their
    // answers in its own order and stops where it did; without it, the loop as it is
    const prefetched = beginPrefetchedRuns(() => takerOrderSeamInputs(config, decider_windows, window_cycle_ticks, logger, long_run_ticks, swings, orders));
    try {
    for (const order of orders) {
        check.taker_orders_checked = (check.taker_orders_checked ?? 0) + 1;
        // only its stability check is read (below): made with no final history and no transitions where the run backend can leave them out
        const run = underOrder(() => withMembersUnread(() => firstClockSpan(config, decider_windows, window_cycle_ticks, logger,
            { ...swings, factorio_states: false, competing_takers_order: order, without_output_lines: true })));
        let failed: { actual_output_items: number; full_output_chests?: FullOutputChest[]; export_shortfalls?: ExportShortfall[];
            repeat_window_cycles?: number; repeat_output_items?: number } | null = run.stability_check.holds ? null : run.stability_check;
        let amount: ReturnType<typeof measuredAmountOf> | null = null;
        if (failed === null && long_run_ticks > 0) {
            const long_run = underOrder(() => longRunOfFreeRunningBuild(config, decider_windows, window_cycle_ticks, expected_output_items, logger, long_run_ticks, { ...swings, competing_takers_order: order }, "hands"));
            if (long_run !== null && !long_run.keeps_up) {
                failed = { actual_output_items: long_run.output_items_per_window_cycle, full_output_chests: long_run.full_output_chests, export_shortfalls: long_run.export_shortfalls };
                if (long_run.target_production !== undefined) {
                    amount = { target_production: long_run.target_production, output_basis: "long-run mean" };
                }
            } else if (long_run === null) {
                // a window cycle too long for a long run: this order's final check has the span it measured
                const measured = measuredAmountOf(run.stability_check);
                if (!measured.target_production.valid) {
                    failed = run.stability_check;
                    amount = measured;
                }
            }
        }
        if (failed !== null) {
            logger.log(`Competing takers served ${takerOrderName(order)}: the clock moves ${failed.actual_output_items} of ${expected_output_items}`);
            recordFailure(check, failed, amount, { failed_taker_order: takerOrderName(order) },
                { full_output_chests: failed.full_output_chests, export_shortfalls: failed.export_shortfalls });
            return;
        }
    }
    } finally {
        // Batch work after a failed order still ran and counts to the taker-order purpose.
        underOrder(() => prefetched?.end());
    }
}

/**
 * The seam inputs of the runs `judgeOtherTakerOrders` makes for each order, for the batch call (run-backend.ts
 * `beginPrefetchedRuns`): its span, built as `firstClockSpan` builds it (a whole counter's options) through
 * `runClockOnBuild`, and its long run where the check makes one, built as `longRunOfFreeRunningBuild` builds its first run
 * (`longRunWindowCyclesOf`, no run for one window cycle or less; the options of its `runOf`); both through `clockBuildInputs`
 * and the start rule (`clockSeamInputs`). Not the run-on of a long run short by a hand. A run whose input this does not
 * name exactly is asked alone, as without the batch.
 */
function takerOrderSeamInputs(
    config: Config,
    decider_windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number,
    logger: Logger,
    long_run_ticks: number,
    swings: FractionalSwings,
    orders: readonly TakerOrder[],
): [Config, RunOptions, boolean][] {
    const inputs: [Config, RunOptions, boolean][] = [];
    for (const order of orders) {
        const span: ClockTrialOptions = { ...swings, factorio_states: false, competing_takers_order: order, without_output_lines: true };
        const repeat = wholeCounterOf(window_cycle_ticks, span.exact_window_cycle);
        // the span is made inside `withMembersUnread` (the loop above): so is its request
        inputs.push([...clockSeamInputs(config, decider_windows, window_cycle_ticks, logger, repeat === null ? span
            : { ...span, simulate_window_cycles: repeat.scale, observation_ticks: repeat.window_cycle_ticks, counter_runs_through: true, machine_stock: true, stock_detail: "hands" }), true]);
        if (long_run_ticks <= 0) continue;
        const long = longRunInputsOf(config, decider_windows, window_cycle_ticks, logger, long_run_ticks,
            { ...swings, competing_takers_order: order }, "hands");
        if (long !== null) inputs.push([long.built, seamOptionsOf(long.built, long.first), false]);
    }
    return inputs;
}

/** Ticks between two places tried for windows out of a loop placed one a hand (see `placedOutOfLoopWindows`) */
const OUT_OF_LOOP_PHASE_STEP_TICKS = 4;

/** Places in a row that have to pass before the windows out of a loop placed one a hand are put at the middle one */
const OUT_OF_LOOP_PHASE_RUN = 3;

/**
 * The windows out of a loop that `loopInserterWindows` places one a hand (`phase_slot`) are moved together over their
 * slot, OUT_OF_LOOP_PHASE_STEP_TICKS at a time from where they open, and the clock with them is checked at each place (the
 * clock-only check from `start_phases` start phases with its standard long run), until OUT_OF_LOOP_PHASE_RUN places in a
 * row pass: they are put at the middle one, so that a tick or a few either way still holds. Where no run is that long,
 * at the middle of the longest, the first of the longest. Where no place passes, or none of them is placed one a hand,
 * the proposal is returned as it is. On agricultural science's Time-Study clock of one output swing 9 and 10 pass with
 * their windows opening at ticks 0 to 14 and 42 to 54 of each 96 (tried 2 ticks apart; the other places fail the check, a
 * moved tick or a loss), so they open at tick 4.
 */
function placedOutOfLoopWindows(
    config: Config,
    windows: Map<string, OpenRange[]>,
    proposal: Map<string, OutOfLoopWindows>,
    window_cycle_ticks: number,
    start_phases: number,
    logger: Logger,
    pickup_phase_cycles: boolean,
    swings: FractionalSwings,
): Map<string, OutOfLoopWindows> {
    const slot = Math.max(0, ...Array.from(proposal.values(), it => it.phase_slot ?? 0));
    if (slot === 0) {
        return proposal;
    }
    const at = (phase: number) => new Map(Array.from(proposal, ([id, it]) =>
        [id, it.phase_slot === undefined ? it : { ...it, windows: OpenRange.reduceRanges(rotateRanges(it.windows, phase, window_cycle_ticks)) }] as const));
    const phases = Array.from({ length: Math.ceil(slot / OUT_OF_LOOP_PHASE_STEP_TICKS) }, (_, k) => k * OUT_OF_LOOP_PHASE_STEP_TICKS);
    const passesAt = (phase: number) => {
        const candidate = new Map(windows);
        for (const [id, it] of at(phase)) {
            candidate.set(id, it.windows);
        }
        const check = runAsBuiltCheck(config, candidate, window_cycle_ticks, logger, start_phases, undefined, FREE_RUNNING_CHECK_TICKS, undefined,
            pickup_phase_cycles, "hands", swings, "loop-placement").check;
        return check.holds && check.failed_start_offset === undefined;
    };
    // in order, until OUT_OF_LOOP_PHASE_RUN places in a row pass: the middle one is the pick
    const started = Date.now();
    const passes: boolean[] = [];
    for (const phase of phases) {
        passes.push(passesAt(phase));
        if (passes.length >= OUT_OF_LOOP_PHASE_RUN && passes.slice(-OUT_OF_LOOP_PHASE_RUN).every(it => it)) break;
    }
    // else the longest run of places that pass, around the slot, the first of the longest
    let best: { from: number; length: number } | null = null;
    for (let from = 0; from < passes.length; from++) {
        const wraps = passes.length === phases.length && passes.some(it => !it);
        if (!passes[from] || (from > 0 || wraps) && passes[(from - 1 + passes.length) % passes.length]) continue;
        let length = 0;
        while (length < passes.length && passes[(from + length) % passes.length] && (wraps || from + length < passes.length)) length++;
        if (best === null || length > best.length) best = { from, length };
    }
    const picked = best === null ? null : phases[(best.from + Math.floor(best.length / 2)) % phases.length];
    logger.log(`Loop enable windows placed one a hand: of the places every ${OUT_OF_LOOP_PHASE_STEP_TICKS} ticks of ${slot} tried (${passes.length}, `
        + `${((Date.now() - started) / 1000).toFixed(1)} s), ` + (picked === null ? "none passes" : `${phases.filter((_, k) => passes[k]).join(", ")} pass; at ${picked}`));
    return picked === null ? proposal : at(picked);
}

/**
 * The windows of the inserters of a loop are an optimisation, kept when the build passes the same check with them as it
 * did without: the long run of the check just made (`run`) gives the output of every machine and the hands of every
 * inserter, so no other run is needed to make them. First the windows of the inserters that take out of a loop
 * (`loopInserterWindows`), kept where the check passes with them; then, unless `in_loop` is false, those of the
 * inserters of the loop itself (`inLoopInserterWindows`), kept where the check passes with them, the loop's machines hold
 * at least a craft's worth over the longest gap between their feeders' windows (`loopStockShortOf`), and the check still
 * passes with each set of identical windows of the loop's inserters and of those out of it moved a tick either way
 * (`loopWindowsMargin`). Returns the check with what was kept, the windows with theirs in, their ids and item names
 * (identical windows and items share one combinator, as the nutrient inserters of the egg biochambers do), or null when
 * there are none or none passes. Whether the clock with them gets back from a loss is judged where the clock is
 * assessed (see `runAlternativeOf`).
 */
export function trialWithLoopWindows(
    config: Config,
    windows: Map<string, OpenRange[]>,
    window_cycle: WindowCycle,
    run: { check: AsBuiltStabilityCheck; stock?: StockRecording },
    start_phases: number,
    logger: Logger,
    report?: (detail: string) => void,
    /** Judge each lane-phase start over its repeating cycle (see runAsBuiltCheck) */
    pickup_phase_cycles: boolean = false,
    /** Whether the inserters of the loop itself are given windows too */
    in_loop: boolean = true,
    /** How the clock's runs plan, as the clock was planned (`fractionalSwingsOf`) */
    swings: FractionalSwings = {},
): {
    result: TrialRun;
    check: AsBuiltStabilityCheck;
    stock?: StockRecording;
    windows: Map<string, OpenRange[]>;
    loop_windows: NonNullable<BlueprintGenerationResult["loop_windows"]>;
    item_names: Map<string, ItemRef[]>;
} | null {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    if (typeof window_cycle !== "number") swings = { ...swings, exact_window_cycle: window_cycle };
    if (run.stock === undefined) {
        return null;
    }
    // a check that held is matched start phase for start phase; one that failed (tried as well, see
    // `checkedClock`) by the windows' own check holding from every start phase it runs
    const passesAsBefore = (check: AsBuiltStabilityCheck) => check.holds && check.failed_start_offset === undefined
        && (!run.check.holds || check.start_phases_checked === run.check.start_phases_checked);
    const checkOf = (candidate: Map<string, OpenRange[]>, what: string) => withFindProductionTrial(() => runAsBuiltCheck(config, candidate, window_cycle, logger, start_phases,
        (n, total) => report?.(`Checking the enable windows ${what}, clock start ${n}/${total}`), LOOP_WINDOW_CHECK_TICKS, undefined,
        pickup_phase_cycles, "wake-ups", swings, start_phases === FULL_CHECK_START_PHASES ? "starts" : "loop-candidate"));
    let kept: (AsBuiltRun & { windows: Map<string, OpenRange[]>; item_names: Map<string, ItemRef[]>; in_loop_ids: string[] }) | null = null;
    const out_of_loop = placedOutOfLoopWindows(config, windows, loopInserterWindows(config, window_cycle_ticks, run.stock, logger),
        window_cycle_ticks, Math.min(start_phases, AS_BUILT_START_PHASES), logger, pickup_phase_cycles, swings);
    if (out_of_loop.size > 0) {
        const looped_windows = new Map(windows);
        for (const [inserter_id, it] of out_of_loop) {
            looped_windows.set(inserter_id, it.windows);
        }
        const looped_run = checkOf(looped_windows, "out of the loop");
        const passes = passesAsBefore(looped_run.check);
        logger.log(`Loop enable windows: ${passes ? "kept" : "dropped, the as-built check with them does not pass as without"}`);
        if (passes) {
            kept = { ...looped_run, windows: looped_windows, in_loop_ids: [],
                item_names: new Map(Array.from(out_of_loop, ([inserter_id, it]) => [inserter_id, it.items])) };
        }
    }
    if (in_loop) {
        const base = kept?.windows ?? windows;
        const own = inLoopInserterWindows(config, window_cycle_ticks, base, new Set(kept?.item_names.keys() ?? []), run.stock, logger);
        if (own.size > 0) {
            const with_own = new Map(base);
            for (const [inserter_id, it] of own) {
                with_own.set(inserter_id, it.windows);
            }
            const own_run = checkOf(with_own, "of the loop");
            const why = !passesAsBefore(own_run.check) ? "the as-built check with them does not pass as without"
                : loopStockShortOf(config, Object.fromEntries(Array.from(with_own, ([id, ranges]) =>
                    [id, ranges.map(range => ({ start: range.start_inclusive, end: range.end_inclusive }))])), window_cycle_ticks)
                    ?? loopWindowsMargin(config, with_own, [...own.keys(), ...(kept?.item_names.keys() ?? [])], window_cycle_ticks, logger, pickup_phase_cycles, swings, report);
            logger.log(`Loop enable windows of the loop's own inserters: ${why === null ? "kept" : `dropped, ${why}`}`);
            if (why === null) {
                kept = { ...own_run, windows: with_own, in_loop_ids: Array.from(own.keys()),
                    item_names: new Map([...(kept?.item_names ?? []), ...Array.from(own, ([inserter_id, it]) => [inserter_id, it.items] as const)]) };
            }
        }
    }
    if (kept === null) {
        return null;
    }
    const inserter_ids = Array.from(kept.item_names.keys());
    return {
        result: kept.result,
        check: kept.check,
        stock: kept.stock,
        windows: kept.windows,
        loop_windows: {
            inserter_ids,
            window_count_without_loop_windows: inserter_ids.reduce((sum, id) => sum + (windows.get(id)?.length ?? 0), 0),
            ...(kept.in_loop_ids.length > 0 && { in_loop_ids: kept.in_loop_ids }),
        },
        item_names: kept.item_names,
    };
}

/**
 * The one-tick margin of the windows of a loop (`inserter_ids`, those of the loop's own inserters and of those out of
 * it): each set of identical windows among them is moved a tick earlier and a tick later, the others where they are,
 * and the build has to hold with it in the as-built check from AS_BUILT_START_PHASES start phases and its standard long
 * run. A window that is on all the window cycle is not moved. Null where every move holds; else the first that does not.
 */
export function loopWindowsMargin(
    config: TrialConfig,
    windows: Map<string, OpenRange[]>,
    inserter_ids: readonly string[],
    window_cycle_ticks: number,
    logger: Logger,
    pickup_phase_cycles: boolean = false,
    /** How the clock's runs plan, as the clock was planned (`fractionalSwingsOf`) */
    swings: FractionalSwings = {},
    /** Given a line before each move is checked: its number, of at most two a set of identical windows */
    report?: (detail: string) => void,
): string | null {
    // The wiring policy can resolve differently for each move, so key by its identity across the whole margin check.
    const memo = currentRunMemo();
    const key = memo === undefined ? null : canonicalKey([config, config[trial_wiring]?.memo_key, swings, window_cycle_ticks, pickup_phase_cycles, inserter_ids,
        Array.from(windows, ([id, ranges]) => [id, ranges.map(range => [range.start_inclusive, range.end_inclusive])])]);
    return memo === undefined || key === null ? marginOfLoopWindows(config, windows, inserter_ids, window_cycle_ticks, logger, pickup_phase_cycles, swings, report)
        : memo.judgement(key, () => marginOfLoopWindows(config, windows, inserter_ids, window_cycle_ticks, logger, pickup_phase_cycles, swings, report));
}

function marginOfLoopWindows(
    config: Config,
    windows: Map<string, OpenRange[]>,
    inserter_ids: readonly string[],
    window_cycle_ticks: number,
    logger: Logger,
    pickup_phase_cycles: boolean,
    swings: FractionalSwings,
    report?: (detail: string) => void,
): string | null {
    const span = Number.isInteger(window_cycle_ticks) ? window_cycle_ticks : Math.ceil(window_cycle_ticks);
    const groups = new Map<string, string[]>();
    for (const id of inserter_ids) {
        const ranges = windows.get(id);
        if (ranges === undefined || ranges.reduce((sum, range) => sum + range.end_inclusive - range.start_inclusive + 1, 0) >= Math.floor(window_cycle_ticks)) {
            continue;
        }
        const key = ranges.map(range => `${range.start_inclusive}-${range.end_inclusive}`).join(",");
        groups.set(key, [...(groups.get(key) ?? []), id]);
    }
    // the first move that does not hold ends the margin: the moves made are at most two a set of identical windows
    const most_moves = 2 * groups.size;
    let move = 0;
    for (const ids of groups.values()) {
        for (const ticks of [-1, 1]) {
            report?.(`Checking the loop's enable windows moved a tick, margin move ${++move} of at most ${most_moves}`);
            const moved = new Map(windows);
            for (const id of ids) {
                moved.set(id, OpenRange.reduceRanges(windows.get(id)!.flatMap(range => {
                    const first = ((range.start_inclusive + ticks) % span + span) % span;
                    const last = first + range.end_inclusive - range.start_inclusive;
                    return last < span ? [OpenRange.from(first, last)] : [OpenRange.from(first, span - 1), OpenRange.from(0, last - span)];
                })));
            }
            const check = runAsBuiltCheck(config, moved, window_cycle_ticks, logger, AS_BUILT_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS,
                undefined, pickup_phase_cycles, "hands", swings, "loop-margin").check;
            if (!check.holds || check.failed_start_offset !== undefined) {
                return `the enable windows of ${ids.join(", ")} do not hold moved ${ticks > 0 ? "+" : ""}${ticks} tick`;
            }
        }
    }
    return null;
}

/** What runAsBuiltCheck yields */
export interface AsBuiltRun {
    result: TrialRun;
    check: AsBuiltStabilityCheck;
    /** The long run of the check, when it made one */
    stock?: StockRecording;
}

export interface LaneHandRoomDecision {
    helps: boolean;
    /**
     * The check that decided for the room, with the exact windows it ran on: a caller checking the same windows
     * reuses it instead of running the identical check again (see checkedClock). Null when no check ran, or when
     * the room is left out.
     */
    verified: { windows: Map<string, OpenRange[]>; run: AsBuiltRun } | null;
}

/**
 * The room for one more hand (laneHandRoomTicks) lets a hand that starts late fill inside its window, but in a short
 * window cycle it can also leave time for a hand the plan does not have when the machine is not at its insertion
 * limit. `helps` is false only when the clock-only check passes without the room but not with it, or lands further
 * from the expected output with it; on a p/q-tick window cycle also whenever it passes without the room. The config is checked with `derive_clock_windows` off, which only
 * `generateClockForConfig` reads: the run is the same as on the config as given.
 */
export function laneHandRoomTrial(
    config: Config,
    windows: Map<string, OpenRange[]>,
    room: Map<string, number>,
    window_cycle_ticks: number,
    expected_output: number,
    logger: Logger,
    /** How the clock's runs plan, as the clock was planned (`fractionalSwingsOf`) */
    swings: FractionalSwings = {},
): LaneHandRoomDecision {
    // a fractional window cycle with no subtick clock gets no room (withWindowsLengthened): nothing to decide
    if (Array.from(room.values()).every(ticks => ticks === 0) || positionStep(swings.exact_window_cycle ?? window_cycle_ticks) === null) {
        return { helps: true, verified: null };
    }
    const base_config: Config = { ...config, overrides: { ...config.overrides, derive_clock_windows: false } };
    const with_room_windows = withWindowsLengthened(windows, room, swings.exact_window_cycle ?? window_cycle_ticks);
    const check = (checked: Map<string, OpenRange[]>) => withFindProductionTrial(() => runAsBuiltCheck(base_config, checked, window_cycle_ticks, logger, AS_BUILT_START_PHASES, undefined,
        FREE_RUNNING_CHECK_TICKS, undefined, false, "loop-windows", swings));
    // on a p/q-tick window cycle the room is added only where the clock does not hold without it: its windows were held
    // without it until the room could be added there, and each tick of it costs wakeups
    if (!Number.isInteger(window_cycle_ticks) && check(windows).check.holds) {
        return { helps: false, verified: null };
    }
    const with_room = check(with_room_windows);
    if (with_room.check.holds) {
        return { helps: true, verified: { windows: with_room_windows, run: with_room } };
    }
    const without_room = check(windows).check;
    logger.log(`Room for one hand: clock-only actual with=${with_room.check.actual_output_items} without=${without_room.actual_output_items} expected=${expected_output}`);
    if (without_room.holds) {
        return { helps: false, verified: null };
    }
    const helps = Math.abs(with_room.check.actual_output_items - expected_output) <= Math.abs(without_room.actual_output_items - expected_output);
    return { helps, verified: helps ? { windows: with_room_windows, run: with_room } : null };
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

/**
 * Tries a clock from every start of CLOCK_STARTS (see `startDependenceOf`). Null when the runs cannot be made on it,
 * which is logged. The config is the one the clock was planned on.
 */
export function startDependenceVerdictOf(
    planned_on: Config,
    result: BlueprintGenerationResult,
    cold_holds: boolean,
    logger: Logger,
    report?: (detail: string) => void,
    errors: "report" | "throw" = "report",
): StartDependence | null {
    const config = withExportedWiring(verificationPlanningConfigOf(planned_on, result), result);
    const quiet: Logger = { log: () => { }, warn: () => { }, error: logger.error.bind(logger), debug: () => { } };
    try {
        report?.("Trying other starts");
        return startDependenceOf(config, result.clock_windows, result.simulation_duration.ticks, result.stability_check.expected_output_items, cold_holds, quiet,
            CLOCK_STARTS, fractionalSwingsOf(result.output_cycle_plan, result.simulation_duration.exact_ticks));
    } catch (error) {
        if (errors === "throw") throw error;
        logger.log(`Start dependence could not be tried: ${error instanceof Error ? error.message : error}`);
        return null;
    }
}

/** What the backpressure loss trials of a clock found, or why they could not be run on it */
export type DisturbanceTrialAssessment = Pick<ClockAssessment, "disturbance_trial" | "disturbance_trial_not_tried"> & {
    recovery_proof_rows?: readonly RecoveryProof[];
};

export function assessDisturbanceReport(report: DisturbanceTrialReport, observed = report, witness = false): DisturbanceTrialAssessment {
    return {
        disturbance_trial: verdictOf(report),
        recovery_proof_rows: [observed.undisturbed, ...observed.losses].flatMap(outcome => recoveryProofRows(outcome, undefined, witness)),
    };
}

/**
 * Tries a clock that holds its expected output for backpressure loss. When the trials cannot be run on it, which is
 * logged, the verdict is null and `disturbance_trial_not_tried` is the reason (see `clockVerdictOf`).
 */
export function disturbanceTrialVerdictOf(
    planned_on: Config,
    result: BlueprintGenerationResult,
    logger: Logger,
    report?: (detail: string) => void,
    errors: "report" | "throw" = "report",
): DisturbanceTrialAssessment {
    // a clock is tried once in a generation, whichever alternative asks: the trials take seconds, and the one that picks the
    // windows of a clock and the one that assesses it are of the same clock
    const memo = currentRunMemo();
    let key: string | undefined;
    try {
        key = memo === undefined ? undefined : disturbanceTrialKey(planned_on, result);
    } catch (error) {
        if (errors === "throw") throw error;
        // a clock whose key cannot be made is tried as before, and fails in the trial if it cannot be tried
    }
    // A previously unavailable legacy trial is not a completed strict assessment.
    const assess = () => timedCheck("loss_trials_one_copy", () => withTickPurpose("trial_one_copy", () => triedDisturbanceTrial(planned_on, result, logger, report, errors), { claim: true }));
    const assessed = memo === undefined || key === undefined ? assess() : memo.disturbanceTrial(key, assess);
    return errors === "throw" && assessed.disturbance_trial === null ? assess() : assessed;
}

function triedDisturbanceTrial(
    planned_on: Config,
    result: BlueprintGenerationResult,
    logger: Logger,
    report?: (detail: string) => void,
    errors: "report" | "throw" = "report",
): DisturbanceTrialAssessment {
    // the config the clock was planned on has its output swings each output cycle
    const config = withExportedWiring(verificationPlanningConfigOf(planned_on, result), result);
    const quiet: Logger = { log: () => { }, warn: () => { }, error: logger.error.bind(logger), debug: () => { } };
    // a build with results that come by chance is tried with the backlog of them its margins say it takes up, too
    const excess = result.random_margins === undefined ? null : excessLossOf(result.random_margins.crafting);
    try {
        return assessDisturbanceReport(disturbanceTrialOf(config, result.clock_windows, result.simulation_duration.ticks,
            result.stability_check.expected_output_items, quiet, { observe_repeat_proof: true }, (_loss, index, total) => report?.(`Trying loss trial ${index + 1}/${total}`),
            result.exhaust === undefined ? undefined : resultLossOptionsOf(result.exhaust.plans), excess === null ? [] : [excess],
            fractionalSwingsOf(result.output_cycle_plan, result.simulation_duration.exact_ticks)));
    } catch (error) {
        if (errors === "throw") throw error;
        const reason = error instanceof Error ? error.message : String(error);
        logger.log(`Loss trials could not be made: ${reason}`);
        return { disturbance_trial: null, disturbance_trial_not_tried: reason };
    }
}

/**
 * How the losses of a clock of windows for results that come by small chances are tried: a result's output is not taken
 * away for a few window cycles, not until the build stops, and the trial runs on for twice the window cycles the window's margin
 * drains what that left (resultLossTrialOf), where the build has to be back at its output and the backlog gone. The
 * recovery from the worst backlog is the arithmetic's (`drain_window_cycles` of each window, within the window cycles a trial gives).
 * Every other loss as for any clock.
 */
function resultLossOptionsOf(plans: readonly ExhaustPlan[]): (loss: DisturbanceTrial) => Partial<DisturbanceTrialOptions> {
    return loss => {
        const trial = loss.kind === "output" ? resultLossTrialOf(plans, loss.item, MAX_RECOVERY_WINDOW_CYCLES - LATE_AFTER_WINDOW_CYCLES) : null;
        return trial === null ? {} : {
            fixed_loss_ticks: trial.loss_ticks, max_recovery_window_cycles: trial.recovery_window_cycles,
            watched_backlog: { container_id: trial.container_id, items: trial.items, limit: trial.backlog_limit },
        };
    };
}

/**
 * The windows of a clock whose window cycle is not a whole number of ticks, as its blueprint runs them when it counts the
 * window cycle rounded down to `window_cycle_ticks`: a window that opens after the last tick is gone, one that ends after it ends
 * there.
 */
export function windowsRoundedTo(clock_windows: SerializableClockWindows, window_cycle_ticks: number): SerializableClockWindows {
    const last = window_cycle_ticks - 1;
    return Object.fromEntries(Object.entries(clock_windows).map(([entity_id, ranges]) => [entity_id, ranges
        .filter(range => range.start <= last)
        .map(range => ({ start: Math.floor(range.start), end: Math.min(Math.floor(range.end), last) }))]));
}

/** What a clock rounded down to whole ticks was found to do on its own window cycle (see `roundedClockTrial`) */
export interface RoundedClockTrial {
    /** The clock as it runs: its windows rounded, its clock-only check (`stability_check.as_built`) of its own window cycle */
    result: BlueprintGenerationResult;
    holds: boolean;
    loss: DisturbanceTrialAssessment;
    start_dependence: StartDependence | null;
}

/**
 * Tries the clock of a window cycle that is not whole as its blueprint runs it, rounded down to `window_cycle_ticks`: on its own
 * window cycle the clock-only check (its start phases, moving lane phases and long run), and, when it holds, the
 * backpressure loss trials and, when the config asks, the other starts, as for a clock of whole ticks. The output it is
 * to move a window cycle is the plan's, in fewer ticks. The config is the one the clock was planned on.
 */
export function roundedClockTrial(
    planned_on: Config,
    result: BlueprintGenerationResult,
    window_cycle_ticks: number,
    logger: Logger,
    report?: (detail: string) => void,
): RoundedClockTrial {
    assert(Number.isInteger(window_cycle_ticks), `A rounded clock has a whole number of ticks, not ${window_cycle_ticks}`);
    const clock_windows = windowsRoundedTo(result.clock_windows, window_cycle_ticks);
    const planning = withExportedWiring(verificationPlanningConfigOf(planned_on, result), result, true);
    const config = { ...planning, overrides: { ...planning.overrides, derive_clock_windows: false } };
    const windows = new Map(Object.entries(clock_windows).map(([entity_id, ranges]) =>
        [entity_id, ranges.map(range => OpenRange.from(range.start, range.end))] as const));
    const as_built = runAsBuiltCheck(config, windows, window_cycle_ticks, quietLogger(logger), AS_BUILT_START_PHASES,
        (n, total) => report?.(`Checking the clock rounded to ${window_cycle_ticks} ticks, clock start ${n}/${total}`), FREE_RUNNING_CHECK_TICKS,
        undefined, false, "loop-windows", fractionalSwingsOf(result.output_cycle_plan));
    const rounded: BlueprintGenerationResult = {
        ...result,
        clock_windows,
        simulation_duration: Duration.ofTicks(window_cycle_ticks),
        stability_check: { ...result.stability_check, holds: as_built.check.holds, as_built: as_built.check },
    };
    const holds = as_built.check.holds;
    logger.log(`Clock rounded to ${window_cycle_ticks} ticks: as-built=${as_built.check.actual_output_items}/${result.stability_check.expected_output_items} holds=${holds}`);
    const loss = holds ? disturbanceTrialVerdictOf(planned_on, rounded, logger, report) : { disturbance_trial: null };
    const start_dependence = planned_on.overrides?.check_start_dependence === true
        ? startDependenceVerdictOf(planned_on, rounded, holds, logger, report) : null;
    // the result keeps the window cycle the plan has: the rounded clock is the same export, counting it rounded down
    return { result: { ...rounded, simulation_duration: result.simulation_duration }, holds, loss, start_dependence };
}

/**
 * What a clock that failed its first check moves a window cycle, for listing it. The first check measures one window cycle after
 * a warm-up, and a build that does not repeat with its clock moves different amounts in the window cycles that follow (the
 * circuit export build: 480 to 608 items, 608 in the window cycle measured, 546 on average, which is what the game makes), so
 * a clock that fails it is listed by the mean items a window cycle over the judged part of its long run, as one that fails
 * later is (`longRunOfFreeRunningBuild`). The check itself, and the clocks the generator picks by it, are not changed.
 * A window cycle too long for a long run keeps the one window cycle the check measured, and says so.
 */
export function withSettledOutput(
    planned_on: Config,
    result: BlueprintGenerationResult,
    window_cycle: WindowCycle,
    logger: Logger,
): BlueprintGenerationResult {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    const { as_built } = result.stability_check;
    if (as_built === undefined || as_built.first_check_failed !== true || as_built.fluid_balance !== undefined) {
        return result;
    }
    const one_window_cycle = { ...as_built, output_basis: "one period" as const };
    const reported = (check: AsBuiltStabilityCheck): BlueprintGenerationResult =>
        ({ ...result, stability_check: { ...result.stability_check, as_built: check } });
    try {
        const planning = withExportedWiring(verificationPlanningConfigOf(planned_on, result), result);
        const config = { ...planning, overrides: { ...planning.overrides, derive_clock_windows: false } };
        const swings = fractionalSwingsOf(result.output_cycle_plan, typeof window_cycle === "number" ? undefined : window_cycle);
        const windows = withChestDrillWindows(config, new Map(Object.entries(result.clock_windows).map(([entity_id, ranges]) =>
            [entity_id, ranges.map(range => OpenRange.from(range.start, range.end))] as const)), window_cycle_ticks);
        const long_run = longRunOfFreeRunningBuild(config, windows, window_cycle_ticks, result.stability_check.expected_output_items, quietLogger(logger), FREE_RUNNING_CHECK_TICKS, swings, "hands", undefined, true);
        return reported(long_run === null ? one_window_cycle
            : { ...as_built, actual_output_items: long_run.output_items_per_window_cycle, output_basis: "long-run mean", [clock_run_proof]: long_run.proof });
    } catch (error) {
        logger.log(`The long run of a clock that fails its first check could not be made, so it is listed by the one window cycle measured: ${error instanceof Error ? error.message : String(error)}`);
        return reported(one_window_cycle);
    }
}

/**
 * The config a clock is verified on: the one it was planned on with its output swings each output cycle and without the derivation
 * of windows, built as the clock is (`buildAsBuiltConfig`). All physical config, including supply, geometry, seeds, entity
 * order and overrides, stays in it. With it, whether its runs plan with fractional swings where that changes them.
 */
function verificationConfigOf(config: Config, result: BlueprintGenerationResult): { config: Config; fractional_swings: boolean } {
    config = withExportedWiring(verificationPlanningConfigOf(config, result), result);
    const windows = new Map(Object.entries(result.clock_windows).map(([id, ranges]) =>
        [id, ranges.map(range => OpenRange.from(range.start, range.end))] as const));
    const verification_config = buildAsBuiltConfig({ ...config, overrides: { ...config.overrides,
        derive_clock_windows: false, terminal_swing_count: verificationTerminalCountOf(result) } }, windows, result.simulation_duration.ticks);
    const fractional_swings = fractionalSwingsChangeChecksOn(verification_config, result) && plannedWithFractionalSwings(result.output_cycle_plan);
    return { config: verification_config, fractional_swings };
}

/**
 * Whether planning a clock's runs with fractional swings can change them: at a forced whole swing count, fractional mode
 * changes only the AUTO swing distribution, which clocked and always controls do not use, so it can where the
 * count is not whole or an own-clock fuel inserter still needs AUTO. `verification_config` is the clock built as built.
 */
function fractionalSwingsChangeChecksOn(verification_config: Config, result: BlueprintGenerationResult): boolean {
    const fully_controlled = verification_config.inserters.every(inserter => inserter.overrides?.enable_control?.mode !== "AUTO")
        && (verification_config.drills?.configs.every(drill => drill.overrides?.enable_control?.mode !== "AUTO") ?? true);
    return !(fully_controlled && Number.isInteger(verificationTerminalCountOf(result)));
}

/** Whether planning the checks of a clock with fractional swings can change them (`fractionalSwingsChangeChecksOn`) */
export function fractionalSwingsChangeChecksOf(planned_on: Config, result: BlueprintGenerationResult): boolean {
    return fractionalSwingsChangeChecksOn(verificationConfigOf(planned_on, result).config, result);
}

/**
 * Identity of a candidate's verification, not its planning strategy or export object order.
 * Recovery forces the actual output swing count and turns off window derivation. All physical config, including
 * supply, geometry, seeds, entity order and overrides, stays in the key, along with the observed clock-only check.
 */
export function clockVerificationSignature(config: Config, result: BlueprintGenerationResult): string {
    const verification = verificationConfigOf(config, result);
    return canonicalVerificationJson({ config: verification.config, fractional_swings: verification.fractional_swings, window_cycle_ticks: result.simulation_duration.ticks, windows: result.clock_windows,
        ...(usesEqualOutputShares(result.output_cycle_plan) && { equal_output_shares: true }),
        belt_kind: result.belt?.kind ?? null,
        expected_output: result.stability_check.expected_output_items,
        base_cycle_ticks: result.output_cycle_plan.total_duration.ticks,
        transfer_plan: result.serializable_transfer_plan,
        inserter_clocks: result.unplanned_inserter_clocks,
        check: withoutOutputReason(result.stability_check.as_built) ?? result.stability_check });
}

/** A check without its output reason: the reason is read off the same long run as the rest of the check, and adds nothing to tell two clocks apart */
function withoutOutputReason(check: AsBuiltStabilityCheck | undefined): AsBuiltStabilityCheck | undefined {
    if (check?.output_reason === undefined) return check;
    const rest = { ...check };
    delete rest.output_reason;
    return rest;
}

/**
 * What the trials of a loss on one copy are a function of: which trials they are (those of one copy, apart from those on the copies:
 * `copiesTrialKey`), the config the clock is verified on, its windows and window cycle, and the items it is expected to move a window
 * cycle. The trials run on nothing else, so two clocks with this key have the same verdict. The config is the one built as the
 * blueprint builds the clock (`buildAsBuiltConfig`), so it holds the order its window deciders are built in. The cycles
 * of the clock (the planner's period, `planningPeriodOf`) are left out where they set nothing: they set the window cycle of a run that is not given one, which
 * a whole window cycle is, and the clocks of the inserters outside the plan, which a build without any has none of.
 */
export function disturbanceTrialKey(planned_on: Config, result: BlueprintGenerationResult): string {
    const window_cycle_ticks = result.simulation_duration.ticks;
    const { config: verification_config, fractional_swings } = verificationConfigOf(planned_on, result);
    const cycles_set_nothing = Number.isInteger(window_cycle_ticks)
        && unplannedInserterClocks(createEntityRegistryFromConfig(verification_config), window_cycle_ticks, new Map(), new Map(), alwaysEnabledByConfig(verification_config)).size === 0;
    const config = cycles_set_nothing ? { ...verification_config, overrides: { ...verification_config.overrides, lcm: undefined } } : verification_config;
    // the excess trial is of the margins: two clocks of the same windows are tried alike only with the same one
    const excess = result.random_margins === undefined ? null : excessLossOf(result.random_margins.crafting);
    return canonicalVerificationJson({ trial: "one_copy", config, fractional_swings, window_cycle_ticks, windows: result.clock_windows, expected_output: result.stability_check.expected_output_items,
        ...(usesEqualOutputShares(result.output_cycle_plan) && { equal_output_shares: true }),
        ...(excess !== null && { excess }) });
}
