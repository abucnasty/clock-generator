import { windowCycleTicks, type SubtickWindowCycle, type WindowCycle } from '../common/subtick-window-cycle';
import type { Config } from '../config';
import type { OpenRange } from '../data-types';
import type { Logger } from '../common/logger';
import type { StockDetail, StockRecording } from './machine-stock';
import { wakeUpsAndCountersOfStock } from './inserter-counters';
import { carryFindPreview, observeFindProduction, withdrawFindCheck } from './find-production-preview';
import { canonicalKey, currentReusableShortStarts, currentRunMemo } from './plan/run-memo';
import { confirmationCutOf } from './confirmation-cut';
import { beginPrefetchedRuns, orbitJudgingOn, withMembersUnread } from './plan/run-backend';
import { wholeCounterOf } from './plan/clock-window-cycle-limit';
import { FractionalSwings, RunOptions, TrialRun, measureSampledStart, measureShortStart, seamOptionsOf, trialRunOf } from './plan/unclocked-run';
import { movingPickupPhaseStarts } from './moving-pickup-phase-starts';
import { withChestDrillWindows } from './chest-drill-windows';
import type { FullOutputChest } from './full-output-chests';
import type { ExportShortfall } from './export-delivery';
import { TakerOrder, takerOrderName } from './taker-order';
import { makerLogOn } from './maker-log';
import { runOfOneCopyForLog } from './one-copy-log';
import { withTickPurpose } from './tick-ledger';
import { AS_BUILT_START_PHASES, FULL_CHECK_START_PHASES, buildAsBuiltConfig, clockBuildInputs, clockSeamInputs, clock_run_proof, competingTakersOf, firstClockSpan, firstSpanCycles, otherTakerOrdersOf } from './trial-core';
import type { AsBuiltStabilityCheck, ClockTrialOptions } from './trial-core';
import { FREE_RUNNING_CHECK_TICKS, longRunInputsOf, longRunOfFreeRunningBuild, measuredAmountOf } from './trial-long-run';
import { exhaustiveStartPhases, overItsCycle, startShiftsOf } from './trial-start-phases';
import type { AsBuiltRun } from './trial';
import { rateInterval, sampledOffsetsOf, type StartTrace } from './search/verification/coverage';
import { bindJudgment, belongsToJudgment, inheritedInterval } from './search/verification/provenance';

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
    const fromConfirmation = kind === "check" && prior?.plan.pass.kind === "confirm";
    const confirmedBuild = kind === "confirm" || fromConfirmation ? confirmedBuildOf(config, windows, cycle) : undefined;
    const sameBuild = fromConfirmation ? confirmedBuild != null && source?.confirmedBuild === confirmedBuild : source?.config === config;
    const proposal = prior && sameBuild && source?.controls === controls ? prior.plan.proposal
        : Object.freeze({ cycle, exact_window_cycle: swings?.exact_window_cycle, pickup_phase_cycles: pickup,
            short_period: owner.short, pickups: () => movingPickupPhaseStarts(config), controls });
    const flags = { wait: activeOutputSwingPass(config)?.wait, suppress_cut: !confirmationCutActive(),
        discard_after_long_run: typeof through === "object" || typeof through === "function",
        defer_orders: typeof through === "object" || (typeof through === "string" && through.startsWith("loop-")) };
    const pass: OrdinaryPass = kind === "quick" || kind === "confirm" || kind === "planned" ? { kind, ...flags }
        : { kind: through === "long-run" ? "capture" : kind, phases, ticks, ...flags };
    const plan = ordinaryPlan(requestForCheck(owner), owner.stage, pass, proposal, prior);
    const observed = observedAsBuiltCheck(...args);
    recordStarts(plan, observed, config, controls, passed?.run, confirmedBuild);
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
