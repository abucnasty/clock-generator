import type { Config } from "../../config";
import { plannedMachineDrillWindows } from "../backward-scheduling/machine-drill-windows";
import type { MachineDrillFallbackFailure } from "../clock/enable-control-router";
import { withdrawFindMaker } from "../run-log/find-production-preview";
import { emitMakerLog, heldMakerLog } from "../run-log/maker-log";
import { isInternalError } from "../shared-lanes/copies-verdict";
import type { OnNotMade } from "./alternatives-run-one";
import type { AlternativeDefinition, ClockAlternative, ClockAlternativeTaskResult } from "./alternatives-types";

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
 * alternative has verdict `stable`, otherwise keeps the first result made. Logger, verification cache, lane checks,
 * staged captures, verification events and the Find scope stay live; only maker log events and `onNotMade` are held
 * for the winner (as `runWider` does). Internal errors are always rethrown.
 */
export function runWithMachineDrillFallbacks(
    definition: AlternativeDefinition,
    config: Config,
    onNotMade: OnNotMade | undefined,
    runOne: (trial: AlternativeDefinition, onNotMade: OnNotMade | undefined) => ClockAlternativeTaskResult,
): ClockAlternativeTaskResult {
    const fallbacks = definition.machine_drill_fallbacks!;
    const runAttempt = (trial: AlternativeDefinition) => {
        const not_made: Parameters<OnNotMade>[] = [];
        let value: ClockAlternativeTaskResult | undefined;
        let error: unknown;
        let threw = false;
        const { events } = heldMakerLog(() => {
            try {
                value = runOne(trial, onNotMade && ((...entry) => not_made.push(entry)));
            } catch (err) {
                if (isInternalError(err)) throw err;
                error = err;
                threw = true;
            }
        });
        const keep = () => {
            events.forEach(event => emitMakerLog(() => event));
            not_made.forEach(entry => onNotMade?.(...entry));
        };
        return { value, error, threw, keep };
    };

    const first = runAttempt(definition);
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
    let ran_retry = false;
    for (const [index, fallbackOf] of fallbacks.entries()) {
        const is_always_on = index === fallbacks.length - 1;
        const trial = fallbackOf(is_always_on ? [...failed_checks] : undefined);
        if (trial === undefined) continue;
        withdrawFindMaker(definition.id, "export changed");
        ran_retry = true;
        const next = runAttempt(trial);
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
    if (ran_retry) {
        withdrawFindMaker(definition.id, "export changed");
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
