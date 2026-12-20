import type { ItemRef } from '../data/item-ref';
import { windowCycleTicks, type SubtickWindowCycle, type WindowCycle } from '../common/subtick-window-cycle';
import type { Config } from '../config';
import { OpenRange } from '../data-types';
import type { Logger } from '../common/logger';
import type { StockDetail, StockRecording } from './machine-stock';
import { wakeUpsAndCountersOfStock } from './inserter-counters';
import { carryFindPreview, observeFindProduction, withdrawFindCheck, withFindProductionTrial } from './find-production-preview';
import { canonicalKey, currentReusableShortStarts, currentRunMemo } from './plan/run-memo';
import { confirmationCutOf } from './confirmation-cut';
import { beginPrefetchedRuns, orbitJudgingOn, withMembersUnread } from './plan/run-backend';
import { wholeCounterOf } from './plan/clock-window-cycle-limit';
import type { BlueprintGenerationResult, FractionalSwings, RunOptions } from './plan/unclocked-run-types';
import { measureSampledStart, measureShortStart, seamOptionsOf, trialRunOf, type TrialRun } from './plan/unclocked-run-build';
import { positionStep, rotateRanges, withWindowsLengthened } from './clock';
import { inLoopInserterWindows, loopInserterWindows, type OutOfLoopWindows } from './candidates/loop-windows';
import { loopStockShortOf } from './candidates/loop-stock-bound';
import { movingPickupPhaseStarts } from './moving-pickup-phase-starts';
import { withChestDrillWindows } from './chest-drill-windows';
import type { FullOutputChest } from './full-output-chests';
import type { ExportShortfall } from './export-delivery';
import { TakerOrder, takerOrderName } from './taker-order';
import { makerLogOn } from './maker-log';
import { runOfOneCopyForLog } from './one-copy-log';
import { withTickPurpose } from './tick-ledger';
import { AS_BUILT_START_PHASES, FULL_CHECK_START_PHASES, buildAsBuiltConfig, clockBuildInputs, clockSeamInputs, clock_run_proof, competingTakersOf, firstClockSpan, firstSpanCycles, otherTakerOrdersOf, startPhaseProofOn, trial_wiring, withStartPhaseProof } from './trial-core';
import type { AsBuiltStabilityCheck, ClockTrialOptions, TrialConfig } from './trial-core';
import { FREE_RUNNING_CHECK_TICKS, LOOP_WINDOW_CHECK_TICKS, longRunInputsOf, longRunOfFreeRunningBuild, measuredAmountOf } from './trial-long-run';
import { exhaustiveStartPhases, overItsCycle, startShiftsOf } from './trial-start-phases';
import { rateInterval, sampledOffsetsOf, type StartTrace } from './search/verification/coverage';
import { bindJudgment, belongsToJudgment, inheritedInterval } from './search/verification/provenance';

export { startPhaseProofOn, withStartPhaseProof };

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




export function runAsBuiltCheck(...args: [...AsBuiltCheckInputs, through?: CheckThrough]): AsBuiltRun | null {
    return executeAsBuiltCheck(undefined, ...args);
}

/** Internal opt-in entry for the verifier. Use instead of, never after, the ordinary call. */
type Observation<T = AsBuiltRun | null> = { run: T; trace: StartTrace };
export function observedAsBuiltCheck(...args: [...AsBuiltCheckInputs, through?: "long-run" | "starts" | LoopScreen]): Observation<AsBuiltRun>;
export function observedAsBuiltCheck(...args: [...AsBuiltCheckInputs, through?: CheckThrough]): Observation;
export function observedAsBuiltCheck(...args: [...AsBuiltCheckInputs, through?: CheckThrough]): Observation {
    const [, , cycle, , requested = AS_BUILT_START_PHASES, , ticks = FREE_RUNNING_CHECK_TICKS,
        passed, pickup = false, , swings] = args;
    const period = windowCycleTicks(cycle);
    const counter = wholeCounterOf(period, typeof cycle === "number" ? swings?.exact_window_cycle : cycle);
    const trace: StartTrace = {
        period, counter, requested_phases: requested, requested_offsets: sampledOffsetsOf(period, counter, requested),
        long_run_ticks: ticks, pickup_phase_cycles: pickup, pickups: [],
        reused_first_span: passed !== undefined, reused_long_run: false, judged_offsets: [], mode: "initial",
    };
    const run = executeAsBuiltCheck(trace, ...args);
    if (run) bindJudgment(run.check, trace);
    return { run, trace };
}

function executeAsBuiltCheck(
    trace: StartTrace | undefined,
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
    trace?.judged_offsets.push(0);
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
        trace?.pickups.push({
            phases: Object.fromEntries(Array.from(phases, ([id, pair]) => [id, [pair[0], pair[1]] as const] as const)),
            reused: passed !== undefined && (!strict || passed.long_run_ticks > 0),
        });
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
            if (trace) {
                trace.reused_long_run = true;
                // Only the exact passed judgment can supply the bounds, including an early retained return.
                const interval = passed.run.stock && inheritedInterval(passed.run.check, long_run_ticks);
                if (interval) trace.interval = interval;
            }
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
                if (trace) trace.interval = rateInterval(rates.from_tick, rates.to_tick, rates.stock.ticks);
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
    if (through === "long-run" && check.holds) {
        if (trace) trace.mode = "long_run_only";
        return { result, check, stock };
    }
    const wakeups = check.wake_ups?.wake_ups_per_minute;
    const discard = typeof through === "function" ? through : typeof through === "object" ? through.discardAfterLongRun : undefined;
    if (discard !== undefined && passed === undefined && check.holds && stock !== undefined
        && wakeups !== undefined && Number.isFinite(wakeups) && discard(wakeups)) {
        if (trace) trace.mode = "discarded";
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
            if (trace) {
                trace.mode = "retained";
                trace.effective_phases = start_phases;
            }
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
        sampled_start_owner, screen, trace);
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
    config: Config, decider_windows: Map<string, OpenRange[]>, window_cycle_ticks: number, logger: Logger,
    run: AsBuiltRun, start_phases = AS_BUILT_START_PHASES, long_run_ticks = FREE_RUNNING_CHECK_TICKS, swings: FractionalSwings = {},
): AsBuiltRun {
    const owner = recording();
    if (owner) {
        const source = sourceOf(run, true);
        const controls = controlSnapshot(decider_windows, window_cycle_ticks, swings);
        const prior = source?.observation;
        if (source?.config === config && source.controls === controls && prior && prior.trace.long_run_ticks === long_run_ticks
            && (!run.check.holds || prior.trace.mode === "long_run_only")) {
            const plan = ordinaryPlan(requestForCheck(owner), owner.stage,
                { kind: "continue", phases: start_phases, ticks: long_run_ticks, wait: activeOutputSwingPass(config)?.wait },
                prior.plan.proposal, prior);
            const result = observedCompletedAsBuiltCheck(prior, config, decider_windows, window_cycle_ticks,
                logger, run, start_phases, long_run_ticks, swings);
            if (result.run !== run) recordStarts(plan, result, config, controls, run);
            return result.run;
        }
        owner.emit({ kind: "gap", reason: "unbound continuation" });
    }
    return finishCheck(undefined, config, decider_windows, window_cycle_ticks, logger, run, start_phases, long_run_ticks, swings);
}

/** Continue only the exact long-run result captured by this attempt. Do not attach an earlier trace by ID. */
export function observedCompletedAsBuiltCheck(
    observation: ReturnType<typeof observedAsBuiltCheck>, ...args: Parameters<typeof completedAsBuiltCheck>
) {
    const [, , period, , prior, phases = AS_BUILT_START_PHASES, ticks = FREE_RUNNING_CHECK_TICKS, swings] = args;
    if (observation.run !== prior || !belongsToJudgment(prior.check, observation.trace)) {
        throw new Error("Completion requires the original observed judgment");
    }
    // completedAsBuiltCheck returns the same failed run before inspecting completion inputs.
    if (!prior.check.holds) return { run: prior, trace: observation.trace };
    if (observation.trace.mode !== "long_run_only"
        || observation.trace.period !== period || observation.trace.long_run_ticks !== ticks) {
        throw new Error("Expected the observed long run for this completion");
    }
    const counter = wholeCounterOf(period, swings?.exact_window_cycle);
    const source = observation.trace;
    if (source.counter?.window_cycle_ticks !== counter?.window_cycle_ticks || source.counter?.scale !== counter?.scale) {
        throw new Error("Completion changed the observed counter");
    }
    const trace: StartTrace = {
        period, long_run_ticks: ticks, pickup_phase_cycles: source.pickup_phase_cycles,
        mode: "initial", counter, requested_phases: phases,
        pickups: source.pickups.map(p => ({ reused: true, phases: p.phases && Object.fromEntries(
            Object.entries(p.phases).map(([id, pair]) => [id, [pair[0], pair[1]] as const] as const)) })),
        ...(source.interval && { interval: { ...source.interval } }),
        requested_offsets: sampledOffsetsOf(period, counter, phases), judged_offsets: [0],
        reused_first_span: true, reused_long_run: true,
    };
    const run = finishCheck(trace, ...args);
    bindJudgment(run.check, trace);
    return { run, trace };
}

function finishCheck(
    trace: StartTrace | undefined,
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
        long_run_ticks, { ...run, check }, undefined, swings, undefined, false, trace);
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
    trace?: StartTrace,
): AsBuiltRun {
    const counter = wholeCounterOf(window_cycle_ticks, swings.exact_window_cycle);
    const start_shifts = startShiftsOf(window_cycle_ticks, counter, start_phases);
    const total = startPhaseTotalOf(window_cycle_ticks, counter, start_phases);
    const strict = long_run_ticks > 0;
    const prove_phases = proofEnabled();
    if (trace) {
        trace.effective_phases = start_phases;
        trace.exhaustive_requested = prove_phases;
    }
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
            if (trace) {
                trace.mode = "exhaustive";
                trace.exhaustive = exhaustive;
                // Both exhaustive loops visit successive physical ticks starting at zero.
                trace.judged_offsets = Array.from({ length: exhaustive.phases_checked }, (_, offset) => offset);
            }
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
    if (trace) trace.mode = "sampled";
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
        trace?.judged_offsets.push(offset);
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

import { recordStarts, recording, sourceOf } from "./search/verification/record";
import { ordinaryPlan, type OrdinaryPass } from "./search/verification/ordinary-plan";
import { activeOutputSwingPass } from "./output-swing-pass";
import { confirmationCutActive } from "./confirmation-cut";
import { witnessDeciderOrderOn } from "./decider-order";

function controlSnapshot(windows: AsBuiltCheckInputs[1], cycle: WindowCycle, swings: FractionalSwings = {}, pickup = false) {
    // executeAsBuiltCheck installs the supplied exact cycle over any swing override.
    const exact = typeof cycle === "number" ? swings.exact_window_cycle : cycle;
    return JSON.stringify([[...windows], windowCycleTicks(cycle), exact, swings.fractional_swings,
        swings.equal_output_shares, pickup, witnessDeciderOrderOn()]);
}

// Search disables window derivation. The plan can also install a wiring resolver.
// Compare the actual ordered controls it produces, never the wrapper or resolver identity.
function confirmedBuildOf(config: Config, windows: AsBuiltCheckInputs[1], cycle: WindowCycle) {
    const ticks = windowCycleTicks(cycle);
    const { overrides: settings, ...built } = buildAsBuiltConfig(config, withChestDrillWindows(config, windows, ticks), ticks);
    const { derive_clock_windows: _derive, ...overrides } = settings ?? {};
    // The search may add overrides where none existed. Preserve order within every field.
    return canonicalKey([built, overrides]);
}

type Kind = OrdinaryPass["kind"];
export function verifiedCheck(kind: Kind, ...args: [...AsBuiltCheckInputs, through?: "long-run" | "starts" | LoopScreen]): AsBuiltRun;
export function verifiedCheck(kind: Kind, ...args: [...AsBuiltCheckInputs, through?: CheckThrough]): AsBuiltRun | null;
export function verifiedCheck(kind: Kind, ...args: [...AsBuiltCheckInputs, through?: CheckThrough]): AsBuiltRun | null {
    const owner = recording();
    if (!owner) {
        const run = runAsBuiltCheck as (...input: typeof args) => AsBuiltRun | null;
        return run(...args);
    }
    const [config, windows, cycle, , phases = AS_BUILT_START_PHASES, , ticks = FREE_RUNNING_CHECK_TICKS,
        passed, pickup = false, , swings, through] = args;
    const controls = controlSnapshot(windows, cycle, swings, pickup);
    const source = passed && sourceOf(passed.run);
    const prior = source && source.observation.trace.long_run_ticks === passed?.long_run_ticks ? source.observation : undefined;
    const from_confirmation = kind === "check" && prior?.plan.pass.kind === "confirm";
    const confirmed_build = kind === "confirm" || from_confirmation ? confirmedBuildOf(config, windows, cycle) : undefined;
    const same_build = from_confirmation ? confirmed_build != null && source?.confirmed_build === confirmed_build : source?.config === config;
    const proposal = prior && same_build && source?.controls === controls ? prior.plan.proposal
        : Object.freeze({ cycle, exact_window_cycle: swings?.exact_window_cycle, pickup_phase_cycles: pickup,
            short_period: owner.short, pickups: () => movingPickupPhaseStarts(config), controls });
    const flags = { wait: activeOutputSwingPass(config)?.wait, suppress_cut: !confirmationCutActive(),
        discard_after_long_run: typeof through === "object" || typeof through === "function",
        defer_orders: typeof through === "object" || (typeof through === "string" && through.startsWith("loop-")) };
    const pass: OrdinaryPass = kind === "quick" || kind === "confirm" || kind === "planned" ? { kind, ...flags }
        : { kind: through === "long-run" ? "capture" : kind, phases, ticks, ...flags };
    const plan = ordinaryPlan(requestForCheck(owner), owner.stage, pass, proposal, prior);
    const observed = observedAsBuiltCheck(...args);
    recordStarts(plan, observed, config, controls, passed?.run, confirmed_build);
    return observed.run;
}

function proofEnabled() {
    return startPhaseProofOn() || (typeof process !== "undefined" && process.env?.CLOCK_PROOF_PHASES === "1");
}

function requestForCheck(owner: NonNullable<ReturnType<typeof recording>>) {
    const prove_start_phases = proofEnabled();
    if (owner.request?.prove_start_phases !== prove_start_phases) {
        owner.request = Object.freeze({ ...owner.settings, prove_start_phases });
    }
    return owner.request;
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
        const check = verifiedCheck("screen", config, candidate, window_cycle_ticks, logger, start_phases, undefined, FREE_RUNNING_CHECK_TICKS, undefined,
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
    const checkOf = (candidate: Map<string, OpenRange[]>, what: string) => withFindProductionTrial(() => verifiedCheck("loop", config, candidate, window_cycle, logger, start_phases,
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
            const check = verifiedCheck("screen", config, moved, window_cycle_ticks, logger, AS_BUILT_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS,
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
    const check = (checked: Map<string, OpenRange[]>) => withFindProductionTrial(() => verifiedCheck("check", base_config, checked, window_cycle_ticks, logger, AS_BUILT_START_PHASES, undefined,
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
