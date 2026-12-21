import type { AsBuiltStabilityCheck } from "../../assessment";
import type { StartTrace } from "./coverage";

// Keep only measured bounds with each opaque identity. No result lookup, trial retention or wire fields.
// A continuation can share its predecessor's WakeUps and still be a different judgment.
type Identity = { ticks: number; interval?: StartTrace["interval"] };
const identities = new WeakMap<AsBuiltStabilityCheck | StartTrace, Identity>();

export function inheritedInterval(check: AsBuiltStabilityCheck, ticks: number) {
    const identity = identities.get(check);
    const interval = identity?.interval;
    if (identity?.ticks !== ticks || !interval || check.wake_ups?.ticks !== interval.end_tick - interval.first_tick) return;
    return { ...interval };
}

export function bindJudgment(check: AsBuiltStabilityCheck, trace: StartTrace): void {
    const identity = { ticks: trace.long_run_ticks, interval: trace.interval && { ...trace.interval } };
    identities.set(check, identity);
    identities.set(trace, identity);
}

export function belongsToJudgment(check: AsBuiltStabilityCheck, trace: StartTrace): boolean {
    const identity = identities.get(check);
    return identity !== undefined && identities.get(trace) === identity;
}

/** Only the listing's network annotation carries identity. Trial copies start unbound. */
export function withListedCounters(check: AsBuiltStabilityCheck, counters: NonNullable<AsBuiltStabilityCheck["counters"]>): AsBuiltStabilityCheck {
    const listed = { ...check, counters };
    const identity = identities.get(check);
    if (identity) identities.set(listed, identity);
    return listed;
}
