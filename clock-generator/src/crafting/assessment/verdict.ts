import type { LoopStockBound } from "../candidates/loop-stock-bound";
import type { ConfirmationCut } from "../trial/confirmation-cut";
import type { CopyAfterLoss, DisturbanceTrialVerdict, LossOutcome, TrialCountAtRate } from "../trial/disturbance-trial";
import type { CopiesTrialVerdict } from "../shared-lanes/shared-lane-trial";
import type { ExportShortfall } from "../trial/export-delivery";
import type { FullOutputChest } from "../trial/full-output-chests";
import type { InserterCounters } from "../wake-ups/inserter-counters";
import type { SimulationStabilityCheck } from "../plan/unclocked-run-types";
import type { ResultsTaken } from "../explain/results-taken";
import type { StartDependence } from "../trial/start-dependence";
import type { LongRunLimit } from "../trial/trial-long-run";
import type { WakeUps } from "../wake-ups/wake-ups-types";
import type { WakeUpsFromStarts } from "../wake-ups/wake-ups-from-starts";
import type { OutputReason } from "./long-run";
import type { ClockRunProof, PricedProofSummary, ProofLedgerRow } from "./proof-ledger";
import type { ClockSharedLaneLoss } from "./shared-lanes";
import type { TargetProduction } from "./target-production";
import type { LongerRunResult } from "../trial/selected-clock-check";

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
    /**
     * The losses of this clock were not tried, because the search selected another clock before it: whether it recovers is not
     * known. `ClockAlternative.untried_losses` is what a later trial of them reads. Never set with a `disturbance_trial`.
     */
    recovery_not_checked?: true;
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
    /**
     * What the check of the selected clock over a longer run found (selected-clock-check.ts), where the clock did not pass it: the
     * loss it was refused for, which `holds` and `items_per_second` are of, or that a run gave no answer. Absent on a clock that
     * passed, and on one that was not checked, since only the clock about to be selected is.
     */
    longer_run?: LongerRunResult;
}

/**
 * The one word for a clock (GOALS.md, "Backpressure Loss"): stable when it holds its expected output and gets back to
 * it by itself after every backpressure loss of its build (and, when the start dependence was checked, reaches it from every
 * start); no recovery when it holds and does not get back from some
 * loss; unstable when it does not hold, fails the sampled-start check, or a copy loses swings on a lane the copies share
 * (`shared_lane_losses`). A clock the losses could not be tried on keeps
 * the word of what it holds, stable, and `disturbance_trial_not_tried` says why they were not: it ranks below every
 * clock tried and getting back, and above every clock tried and not (`recoveryUntried`, rank.ts). So does a clock whose losses a
 * search left out, since it did not select it: `recovery_not_checked` says so, and the word does not say that it recovers.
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
     * `BuildRun.every_clock_runs_through`); absent otherwise, and where the check failed from another start.
     */
    clock_tick_at_first_judged?: number;
    /** Clock window cycles in the repeating cycle the proven long run was judged on */
    long_run_cycle_window_cycles?: number;
    /**
     * Why the check failed where no rate says it, as a code with its numbers (`OutputReason`, long-run.ts): `oscillation`
     * where the check's own long run failed with its mean output at the expected output and one or more bins off it by
     * more than its tolerance. A report: no verdict, ranking or selection reads it, and the verification signature leaves
     * it out. Absent on any other check: one that failed before its long run (its first check, a start phase),
     * or whose long run failed otherwise.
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

/** A witness promises whole hands in every judged counter bin: a full copy's `expected`, a partial copy its own target. */
export function exactWitnessTrial(trial: TrialCountAtRate & { proven: boolean }, copies: readonly (TrialCountAtRate & Pick<CopyAfterLoss, "part">)[] | undefined,
    expected: number): boolean {
    const judged = copies ?? [trial];
    return trial.recovers && judged.length > 0 && judged.every(copy => {
        const counter = copy.ends_in_on_the_clock ?? (judged.length === 1 ? trial.ends_in_on_the_clock : undefined);
        if (judged.length > 1 && counter === undefined) return false;
        const tail = counter ?? copy.ends_in;
        const bins = trial.proven ? tail : tail.slice(-8);
        const target = ("part" in copy ? copy.part?.expected_per_bin : undefined) ?? expected;
        return copy.recovers && bins.length >= (trial.proven ? 1 : 8) && bins.every(items => items === target);
    });
}

/**
 * Coverage of a recovery verdict: complete, incomplete ("partial"), not run ("not_tried"), or failed.
 * Untried and incomplete evidence stay distinct from a failed recovery.
 */
export type RecoveryCoverage = "complete" | "partial" | "failed" | "not_tried";

export function aggregateRecoveryCoverage(
    assessment: Pick<ClockAssessment, "disturbance_trial" | "disturbance_trial_not_tried">,
): RecoveryCoverage {
    const verdict = assessment.disturbance_trial;
    if (verdict === null) return "not_tried";
    if (!verdict.survives) return "failed";
    if (assessment.disturbance_trial_not_tried !== undefined || verdict.not_tried !== undefined) return "partial";
    return "complete";
}

export function copiesRecoveryCoverage(copies: CopiesTrialVerdict | null | undefined): RecoveryCoverage {
    if (copies == null || copies.not_tried !== undefined) return "not_tried";
    if (!copies.survives) return "failed";
    if ((copies.copies_not_judged?.length ?? 0) > 0) return "partial";
    return "complete";
}

/** A recovery trial passes only when it recovers, every copy is judged, and any exact-witness requirement holds. */
export function recoveryTrialPasses(
    trial: TrialCountAtRate & { proven: boolean },
    copies: readonly (TrialCountAtRate & Pick<CopyAfterLoss, "part">)[] | undefined,
    copies_not_judged: readonly number[] | undefined,
    expected: number,
    witness: boolean,
): boolean {
    return trial.recovers && !copies_not_judged?.length && (!witness || exactWitnessTrial(trial, copies, expected));
}

/**
 * The recovery judge only tries sampled counter bins after the restore-aligned count fails.
 * Read the final trial verdict, which includes checks such as export delivery.
 */
export function recoveredOnSampledCounter(outcome: Pick<LossOutcome, "loss" | "recovers" | "trials">): boolean {
    return outcome.loss.kind !== "none" && outcome.recovers && outcome.trials.some(trial =>
        trial.recovers && !trial.proven && (trial.ends_in_on_the_clock !== undefined
            || trial.copies?.some(copy => copy.recovers && copy.ends_in_on_the_clock !== undefined)));
}

// Keep this with the verdict object so memoized assessments can use it without exporting it with the clock.
const verdicts_needing_sampled_recovery = new WeakSet<object>();

export function withSampledCounterRecovery<T extends { survives: boolean }>(verdict: T, needed: boolean): T {
    if (verdict.survives && needed) verdicts_needing_sampled_recovery.add(verdict);
    return verdict;
}

export function needsSampledCounterRecovery(verdict: object | null | undefined): boolean {
    return verdict != null && verdicts_needing_sampled_recovery.has(verdict);
}

/**
 * The verdict of the disturbance trials of a clock with those on the copies that share a lane: a new verdict, the one of the
 * trials of one copy unchanged (a memo keeps it). A loss after which a copy is not back makes it one the clock does not get
 * back from.
 */
export function withCopiesTrial(verdict: DisturbanceTrialVerdict | null, copies: CopiesTrialVerdict | null): DisturbanceTrialVerdict | null {
    if (verdict === null || copies === null) return verdict;
    // the window cycles to be back stay those of one copy, which the ranking reads; the copies' are in `on_copies`
    if (copies.survives) return withSampledCounterRecovery({ ...verdict, on_copies: copies },
        needsSampledCounterRecovery(verdict) || needsSampledCounterRecovery(copies));
    return { ...verdict, survives: false, broken_by: [...verdict.broken_by, `${copies.broken_by} on the copies that share a lane`], recovered_after_window_cycles: null, on_copies: copies };
}
