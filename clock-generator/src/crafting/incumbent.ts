import { costKey, type StableClockOnOffer } from "./search";

/**
 * The incumbent: the stable clock a search has to beat. A clock whose long run counts more wake-ups a minute than a stable
 * clock already on offer ranks below it whatever its other checks find (the tier, the distance from the setpoint and holding
 * the output come before the wake-ups, and the stable clock has the best of each). The checks after its long run are not made
 * and it is not listed. Its windows are still a part Coordinated Sources composes from.
 */
interface Incumbent {
    clock: StableClockOnOffer;
    /** Whether a check stops after the long run that shows its clock beaten; else only a maker's finished clock is compared */
    stops_checks: boolean;
}

let current: Incumbent | undefined;

export function withIncumbent<T>(clock: StableClockOnOffer | undefined, stops_checks: boolean, work: () => T): T {
    const before = current;
    current = clock === undefined ? undefined : { clock, stops_checks };
    try {
        return work();
    } finally {
        current = before;
    }
}

/** The stable clock that beats one of `wake_ups_per_minute`; undefined where none does, or on a tie */
export function beatenBy(wake_ups_per_minute: number | undefined): StableClockOnOffer | undefined {
    if (current === undefined || wake_ups_per_minute === undefined || !Number.isFinite(wake_ups_per_minute)) return undefined;
    return costKey({ wake_ups_per_minute }) > costKey(current.clock) ? current.clock : undefined;
}

/** Whether a check that holds so far on a clock an incumbent beats is to stop there */
export function checkStopsBeaten(wake_ups_per_minute: number | undefined): boolean {
    return current?.stops_checks === true && beatenBy(wake_ups_per_minute) !== undefined;
}
