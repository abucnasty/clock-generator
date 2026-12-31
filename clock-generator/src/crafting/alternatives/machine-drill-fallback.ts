import type { Logger } from "../../common/logger";
import type { Config } from "../../config";
import { clockVerdictOf, type ClockVerdict } from "../assessment";
import { plannedMachineDrillWindows } from "../backward-scheduling/machine-drill-windows";
import type { MachineDrillFallbackFailure } from "../clock/enable-control-router";
import { withInternalTerminalSwingCount } from "../generate/output-swing-pass";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { inFindMaker, withdrawFindCheck } from "../run-log/find-production-preview";
import { isInternalError, verdictWithCopies, type CopiesChecks, type VerdictWithCopies } from "../shared-lanes/copies-verdict";
import type { StartDependence } from "../trial/start-dependence";
import { disturbanceTrialVerdictOf, startDependenceVerdictOf, type DisturbanceTrialAssessment } from "../trial/trial";
import { withExportedWiring } from "../trial/trial-core";
import { withCopiesTrial } from "./alternatives-definitions";
import type { AlternativeDefinition } from "./alternatives-types";
import { holds } from "./alternatives-types";
import type { CodedError } from "../run-log/maker-log";

function machineDrillFailuresOf(
    held: boolean,
    loss: DisturbanceTrialAssessment,
    start_dependence: StartDependence | null,
    copies: VerdictWithCopies | null,
): MachineDrillFallbackFailure[] {
    const failed: MachineDrillFallbackFailure[] = [];
    if (!held) failed.push("holds");
    if (loss.disturbance_trial?.survives === false) failed.push("recovery");
    if (start_dependence !== null && start_dependence.verdict !== "stable") failed.push("start-dependence");
    if ((copies?.lane_check.losses.length ?? 0) > 0) failed.push("shared-lanes");
    if (copies?.copies_trial?.survives === false) failed.push("copies-recovery");
    return failed;
}

interface MachineDrillOutcome {
    result: BlueprintGenerationResult;
    used: AlternativeDefinition;
    held: boolean;
    loss: DisturbanceTrialAssessment;
    start_dependence?: StartDependence | null;
    verdict_with_copies?: VerdictWithCopies | null;
}

/** Recovers from a thrown initial attempt using the machine-drill fallbacks (rethrowing internal errors) */
export function recoverMachineDrillThrow(
    definition: AlternativeDefinition,
    config: Config,
    logger: Logger,
    refusedClockOf: (config: Config, result: BlueprintGenerationResult) => { error: CodedError } | null,
): { result: BlueprintGenerationResult; used: AlternativeDefinition; next_index: number } | null {
    const fallbacks = definition.machine_drill_fallbacks ?? [];
    for (const [index, fallbackOf] of fallbacks.entries()) {
        const is_always_on = index === fallbacks.length - 1;
        try {
            const fallback = inFindMaker(definition.id, () => fallbackOf(is_always_on ? ["error"] : undefined));
            if (fallback === undefined) continue;
            const made = inFindMaker(definition.id, () => fallback.run());
            const unlisted = refusedClockOf(config, made);
            if (unlisted !== null) throw unlisted.error;
            logger.log(`Clock "${definition.label}": building with drill enable windows failed; trying fallback ${index === 0 ? "a tick longer" : "always enabled"}`);
            return { result: made, used: fallback, next_index: index + 1 };
        } catch (fallback_error) {
            if (isInternalError(fallback_error)) throw fallback_error;
            logger.log(`Clock "${definition.label}" with its machine-drill enable windows ${index === 0 ? "a tick longer" : "always enabled"} could not be generated: ${fallback_error instanceof Error ? fallback_error.message : String(fallback_error)}`);
        }
    }
    return null;
}

/**
 * Judges a clock with planned machine-drill windows by the full `clockVerdictOf` verdict (including start dependence and
 * shared-lane copies). When it is not stable (or evaluating it throws a non-internal error), tries windows a tick longer
 * and then leaves the drills always enabled without a decider. Keeps the first result if no fallback is stable.
 */
export function applyMachineDrillFallbacks(
    definition: AlternativeDefinition,
    current: MachineDrillOutcome,
    config: Config,
    logger: Logger,
    report: ((detail: string) => void) | undefined,
    witness_copy_checks: CopiesChecks,
    refusedClockOf: (config: Config, result: BlueprintGenerationResult) => { error: CodedError } | null,
    next_index: number,
    thrown_failure: boolean,
): MachineDrillOutcome {
    const fallbacks = definition.machine_drill_fallbacks ?? [];
    if (fallbacks.length === 0 || (!thrown_failure && !plannedMachineDrillWindows(config, current.result))) {
        return current;
    }
    const evaluate = (def: AlternativeDefinition, made: BlueprintGenerationResult, fb_held: boolean, fb_loss: DisturbanceTrialAssessment): {
        sd: StartDependence | null;
        vc: VerdictWithCopies | null;
        failed: MachineDrillFallbackFailure[];
        verdict: ClockVerdict;
    } => {
        const on = def.planned_on ?? config;
        const sd = config.overrides?.check_start_dependence === true
            ? startDependenceVerdictOf(on, made, fb_held, logger, report) : null;
        const vc = !fb_held ? null : verdictWithCopies({
            config: withExportedWiring(withInternalTerminalSwingCount(on, made.used_terminal_swing_count), made, false),
            windows: made.clock_windows,
            window_cycle_ticks: made.simulation_duration.exact_ticks ?? made.simulation_duration.ticks,
            expected_output_items: made.stability_check.expected_output_items,
        }, () => fb_loss.disturbance_trial?.survives === true, config.overrides?.disturbance_trials_on_copies !== false, definition.label, logger,
        made.output_witness?.feed_gates ? witness_copy_checks : undefined);
        const failed = machineDrillFailuresOf(fb_held, fb_loss, sd, vc);
        const verdict = clockVerdictOf({
            holds: fb_held,
            disturbance_trial: withCopiesTrial(fb_loss.disturbance_trial, vc?.copies_trial ?? null),
            proof_ledger: [],
            items_per_second: 0,
            wake_ups_per_minute: null,
            signals_per_minute: null,
            start_dependence: sd,
            ...(vc?.lane_check.losses.length ? { shared_lane_losses: [...vc.lane_check.losses] } : {}),
        });
        return { sd, vc, failed, verdict };
    };

    const failed_checks = new Set<MachineDrillFallbackFailure>(thrown_failure ? ["error"] : []);
    let first_stable = false;
    let first_sd: StartDependence | null | undefined;
    let first_vc: VerdictWithCopies | null | undefined;
    try {
        const first_eval = evaluate(current.used, current.result, current.held, current.loss);
        first_sd = first_eval.sd;
        first_vc = first_eval.vc;
        first_stable = first_eval.verdict === "stable";
        first_eval.failed.forEach(it => failed_checks.add(it));
    } catch (error) {
        if (isInternalError(error)) throw error;
        failed_checks.add("error");
        logger.log(`Clock "${definition.label}": verifying with machine-drill enable windows failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (first_stable) {
        return { ...current, start_dependence: first_sd, verdict_with_copies: first_vc };
    }
    for (let index = next_index; index < fallbacks.length; index++) {
        const is_always_on = index === fallbacks.length - 1;
        try {
            const fallback = inFindMaker(definition.id, () => fallbacks[index](is_always_on ? [...failed_checks] : undefined));
            if (fallback === undefined) continue;
            const made = inFindMaker(definition.id, () => fallback.run());
            const unlisted = refusedClockOf(config, made);
            if (unlisted !== null) throw unlisted.error;
            const fb_held = holds(made);
            const fb_loss = fb_held ? disturbanceTrialVerdictOf(fallback.planned_on ?? config, made, logger, report) : { disturbance_trial: null };
            const fb_eval = evaluate(fallback, made, fb_held, fb_loss);
            logger.log(`Clock "${definition.label}": machine-drill enable windows did not give a stable clock; ${is_always_on ? "always enabled" : "a tick longer"}: verdict=${fb_eval.verdict}`);
            if (fb_eval.verdict === "stable") {
                if (current.result.stability_check.as_built !== undefined) withdrawFindCheck(current.result.stability_check.as_built, "export changed");
                return { result: made, used: fallback, held: fb_held, loss: fb_loss, start_dependence: fb_eval.sd, verdict_with_copies: fb_eval.vc };
            }
            fb_eval.failed.forEach(it => failed_checks.add(it));
        } catch (error) {
            if (isInternalError(error)) throw error;
            failed_checks.add("error");
            logger.log(`Clock "${definition.label}" with its machine-drill enable windows ${is_always_on ? "always enabled" : "a tick longer"} could not be generated: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    return { ...current, start_dependence: first_sd, verdict_with_copies: first_vc };
}
