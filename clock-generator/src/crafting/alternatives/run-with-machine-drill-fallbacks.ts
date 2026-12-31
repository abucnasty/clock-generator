import type { Logger } from "../../common/logger";
import type { Config } from "../../config";
import { plannedMachineDrillWindows } from "../backward-scheduling/machine-drill-windows";
import type { MachineDrillFallbackFailure } from "../clock/enable-control-router";
import { withoutFindPreview } from "../run-log/find-production-preview";
import { emitMakerLog, heldMakerLog } from "../run-log/maker-log";
import { heldVerification } from "../search/verification/record";
import { isInternalError } from "../shared-lanes/copies-verdict";
import { heldLaneChecks } from "../shared-lanes/lane-check-observer";
import type { VerificationAssessment } from "./alternatives-definitions";
import type { OnNotMade } from "./alternatives-run-one";
import type { AlternativeDefinition, ClockAlternative, ClockAlternativeTaskResult } from "./alternatives-types";
import { heldStagedCaptures } from "./staged-capture";

function failuresOfAlternative(alt: ClockAlternative): MachineDrillFallbackFailure[] {
    const { assessment } = alt;
    const failed: MachineDrillFallbackFailure[] = [];
    if (!assessment.holds) failed.push("holds");
    if (assessment.disturbance_trial?.survives === false) failed.push("recovery");
    if (assessment.start_dependence !== null && assessment.start_dependence.verdict !== "stable") failed.push("start-dependence");
    if ((assessment.shared_lane_losses?.length ?? 0) > 0) failed.push("shared-lanes");
    if (assessment.disturbance_trial?.on_copies?.survives === false) failed.push("copies-recovery");
    return failed;
}

/**
 * Runs a Backward Scheduling clock with planned machine-drill windows through the complete alternative path:
 * windows as planned, one tick longer, then always enabled without a decider. Takes the first attempt whose finished
 * alternative has verdict `stable`, otherwise keeps the first result made. Discards observer, cache, log and
 * `onNotMade` side effects of rejected attempts. Internal errors are always rethrown.
 */
export function runWithMachineDrillFallbacks(
    definition: AlternativeDefinition,
    config: Config,
    logger: Logger,
    verification_cache: Map<string, VerificationAssessment> | undefined,
    onNotMade: OnNotMade | undefined,
    runOne: (
        trial: AlternativeDefinition,
        logger: Logger,
        cache: Map<string, VerificationAssessment> | undefined,
        onNotMade: OnNotMade | undefined,
    ) => ClockAlternativeTaskResult,
): ClockAlternativeTaskResult {
    const fallbacks = definition.machine_drill_fallbacks!;
    const runAttempt = (trial: AlternativeDefinition, is_retry: boolean) => {
        const not_made: Parameters<OnNotMade>[] = [];
        const logs: Array<["log" | "warn" | "error" | "debug", string]> = [];
        const buffered_logger: Logger = {
            log: message => logs.push(["log", message]),
            warn: message => logs.push(["warn", message]),
            error: message => logs.push(["error", message]),
            debug: message => logs.push(["debug", message]),
        };
        const cache = verification_cache === undefined ? undefined : new Map(verification_cache);
        let value: ClockAlternativeTaskResult | undefined;
        let error: unknown;
        let threw = false;
        const exec = () => {
            try {
                value = runOne(trial, buffered_logger, cache, onNotMade && ((...entry) => not_made.push(entry)));
            } catch (err) {
                if (isInternalError(err)) throw err;
                error = err;
                threw = true;
            }
        };
        let flushLanes = () => {};
        let flushCaptures = () => {};
        let flushVerification = () => {};
        const { events } = heldMakerLog(() => {
            const lanes = heldLaneChecks(() => {
                const captures = heldStagedCaptures(() => {
                    const verification = heldVerification(() => (is_retry ? withoutFindPreview(exec) : exec()));
                    flushVerification = verification.flush;
                });
                flushCaptures = captures.flush;
            });
            flushLanes = lanes.flush;
        });
        const keep = () => {
            if (cache !== undefined && verification_cache !== undefined) {
                for (const [key, entry] of cache) {
                    if (!verification_cache.has(key)) verification_cache.set(key, entry);
                }
            }
            logs.forEach(([level, message]) => logger[level](message));
            events.forEach(event => emitMakerLog(() => event));
            flushLanes();
            flushCaptures();
            flushVerification();
            not_made.forEach(entry => onNotMade?.(...entry));
        };
        return { value, error, threw, keep };
    };

    const first = runAttempt(definition, false);
    const first_alt = first.value?.run?.alternatives[0];
    if (!first.threw && (first_alt?.verdict === "stable"
        || first.value?.run?.merged_away !== undefined
        || (first_alt !== undefined && !plannedMachineDrillWindows(config, first_alt.result)))) {
        first.keep();
        return first.value!;
    }
    const failed_checks = new Set<MachineDrillFallbackFailure>(
        first.threw || first_alt === undefined ? ["error"] : failuresOfAlternative(first_alt),
    );
    let first_made = !first.threw && first.value?.run != null ? first : undefined;
    for (const [index, fallbackOf] of fallbacks.entries()) {
        const is_always_on = index === fallbacks.length - 1;
        const trial = fallbackOf(is_always_on ? [...failed_checks] : undefined);
        if (trial === undefined) continue;
        const next = runAttempt(trial, true);
        const alt = next.value?.run?.alternatives[0];
        if (!next.threw && alt?.verdict === "stable") {
            next.keep();
            return next.value!;
        }
        if (next.threw || alt === undefined) {
            failed_checks.add("error");
        } else {
            failuresOfAlternative(alt).forEach(it => failed_checks.add(it));
        }
        if (first_made === undefined && !next.threw && next.value?.run != null) {
            first_made = next;
        }
    }
    if (first_made !== undefined) {
        first_made.keep();
        return first_made.value!;
    }
    if (first.threw) {
        throw first.error;
    }
    first.keep();
    return first.value!;
}
