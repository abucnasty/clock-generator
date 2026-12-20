import { verifiedCheck } from "./trial-as-built";
import { recording, recordLosses } from "./search/verification/record";
import { windowCycleTicks, type WindowCycle } from '../common/subtick-window-cycle';
import assert from '../common/assert';
import type { Config } from '../config';
import { unplannedInserterClocks } from './sequence/unplanned-inserter-clock';
import { createEntityRegistryFromConfig } from './sequence/config-registry';
import { Duration, OpenRange } from '../data-types';
import type { Logger } from '../common/logger';
import { DisturbanceTrial, DisturbanceTrialOptions, DisturbanceTrialReport, LATE_AFTER_WINDOW_CYCLES, MAX_RECOVERY_WINDOW_CYCLES, verdictOf, recoveryProofRows } from './disturbance-trial';
import type { SerializableClockWindows } from './clock';
import { currentRunMemo } from './plan/run-memo';
import { fractionalSwingsOf, type BlueprintGenerationResult, type FractionalSwings } from './plan/unclocked-run-types';
import type { TrialRun } from './plan/unclocked-run-build';
import { alwaysEnabledByConfig } from './plan/unclocked-run-helpers';
import type { RecoveryProof } from './proof-ledger';
import { clockProofOf, type ClockProof } from './proof-ledger';
import { CLOCK_STARTS, StartDependence } from './start-dependence';
import { plannedWithFractionalSwings, usesEqualOutputShares } from './sequence/cycle/output-cycle';
import { canonicalVerificationJson } from './verification-signature';
import { withChestDrillWindows } from './chest-drill-windows';
import { ExhaustPlan, resultLossTrialOf } from './exhaust';
import { excessLossOf } from './random-margins';
import { verificationPlanningConfigOf, verificationTerminalCountOf } from './round-robin-polling-primitive-policy';
import { CIRCUIT_LATENCY_TICKS } from '../common/rule-constants';
import { timedCheck } from './maker-log';
import { withTickPurpose } from './tick-ledger';
import { AS_BUILT_START_PHASES, buildAsBuiltConfig, clock_run_proof, quietLogger, withExportedWiring } from './trial-core';
import type { AsBuiltStabilityCheck, ClockAssessment } from './trial-core';
import { FREE_RUNNING_CHECK_TICKS, disturbanceTrialOf, longRunOfFreeRunningBuild, startDependenceOf } from './trial-long-run';


export { completedAsBuiltCheck, laneHandRoomTrial, loopWindowsMargin, runAsBuiltCheck, startPhaseProofOn, trialWithLoopWindows, withStartPhaseProof, type AsBuiltRun, type LaneHandRoomDecision } from './trial-as-built';

export { clockFromWindows } from './plan/unclocked-run';

export { exhaustiveStartPhases, startShiftsOf } from './trial-start-phases';

export type { ExhaustiveStartPhasesOutcome } from './trial-start-phases';


export { FREE_RUNNING_CHECK_TICKS, LOOP_WINDOW_CHECK_TICKS, disturbanceTrialOf, isWakeLessLongRunPeriod, longRunWindowCyclesOf, rateObservationOf, simulateClockOnly, spanProofPasses, startDependenceOf, wakeUpsFromStartsOf, withRepeatCertificate } from './trial-long-run';


export type { LongRunLimit, SpanProofInputs } from './trial-long-run';



export { AS_BUILT_START_PHASES, FULL_CHECK_START_PHASES, buildAsBuiltConfig, clockRunProofOf, clockSeamInputs, clockVerdictOf, competingTakersOf, deciderBuildOrderOf, firstClockSpan, otherTakerOrdersOf, runClockOnBuild, withExportedWiring, withTrialWiring } from './trial-core';



export type { AsBuiltStabilityCheck, ClockAssessment, ClockTrialOptions, ClockVerdict, StartUpShortfall } from './trial-core';




export { clockProofOf, type ClockProof };





/**
 * Internal proof key: fixed main controls remain dark for the initial circuit latency, which the physical state
 * key does not encode. Equal periodic phases before/after that blackout do not yet have equal futures.
 */
export function exhaustiveCrossingKey(physical_key: string, tick: number): string {
    return `${Math.max(0, CIRCUIT_LATENCY_TICKS - tick)}:${physical_key}`;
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
    if (recording()) {
        const observed = observedDisturbanceTrial(planned_on, result, logger, report, errors);
        recordLosses(observed.reports, observed.reused);
        return observed.assessment;
    }
    return assessLosses(planned_on, result, logger, report, errors);
}

/** Keep the report only for this request. A memo hit supplies a verdict but no new execution. */
export function observedDisturbanceTrial(...args: Parameters<typeof disturbanceTrialVerdictOf>) {
    const [config, result, logger, report, errors] = args;
    const reports: DisturbanceTrialReport[] = [];
    let reused = true;
    const assessment = assessLosses(config, result, logger, report, errors, reports, () => { reused = false; });
    // A failed attempt can have no completed report. Only skipping the callback means reuse.
    return { assessment, reports, reused };
}

function assessLosses(
    planned_on: Config, result: BlueprintGenerationResult, logger: Logger,
    report?: (detail: string) => void, errors: "report" | "throw" = "report",
    reports?: DisturbanceTrialReport[], onAttempt?: () => void,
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
    const assess = () => {
        onAttempt?.();
        return timedCheck("loss_trials_one_copy", () => withTickPurpose("trial_one_copy",
            () => triedDisturbanceTrial(planned_on, result, logger, report, errors, reports), { claim: true }));
    };
    const assessed = memo === undefined || key === undefined ? assess() : memo.disturbanceTrial(key, assess);
    return errors === "throw" && assessed.disturbance_trial === null ? assess() : assessed;
}





function triedDisturbanceTrial(
    planned_on: Config,
    result: BlueprintGenerationResult,
    logger: Logger,
    report?: (detail: string) => void,
    errors: "report" | "throw" = "report",
    reports?: DisturbanceTrialReport[],
): DisturbanceTrialAssessment {
    // the config the clock was planned on has its output swings each output cycle
    const config = withExportedWiring(verificationPlanningConfigOf(planned_on, result), result);
    const quiet: Logger = { log: () => { }, warn: () => { }, error: logger.error.bind(logger), debug: () => { } };
    // a build with results that come by chance is tried with the backlog of them its margins say it takes up, too
    const excess = result.random_margins === undefined ? null : excessLossOf(result.random_margins.crafting);
    try {
        const observed = disturbanceTrialOf(config, result.clock_windows, result.simulation_duration.ticks,
            result.stability_check.expected_output_items, quiet, { observe_repeat_proof: true }, (_loss, index, total) => report?.(`Trying loss trial ${index + 1}/${total}`),
            result.exhaust === undefined ? undefined : resultLossOptionsOf(result.exhaust.plans), excess === null ? [] : [excess],
            fractionalSwingsOf(result.output_cycle_plan, result.simulation_duration.exact_ticks));
        reports?.push(observed);
        return assessDisturbanceReport(observed);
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
    const as_built = verifiedCheck("check", config, windows, window_cycle_ticks, quietLogger(logger), AS_BUILT_START_PHASES,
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
