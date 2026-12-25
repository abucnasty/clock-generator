import { costKey, type StableClockOnOffer } from "../search";

/**
 * The clock to beat: a stable clock that a search already has on offer. A clock whose long run counts more wake-ups a minute
 * ranks below it whatever its other checks find, since the tier, the distance from the setpoint and holding the output come before
 * the wake-ups and the stable clock has the best of each. So the checks after that long run are not made and the clock is not
 * listed. Its windows are still a part that Coordinated Sources composes from.
 *
 * The planner names the clock to beat and keeps how few wake-ups a slot's dropped clocks have (`State.beaten`). Where the check of the
 * selected clock refuses the clock that beat them, it has them made again with nothing to beat.
 */
interface Contest {
    clock: StableClockOnOffer;
    /** The fewest wake-ups a minute of the clocks it beat */
    beaten?: number;
}

let current: Contest | undefined;

/** Runs `work` with a clock to beat, or with none; `beaten` is the fewest wake-ups a minute of the clocks that were dropped */
export function withClockToBeat<T>(clock: StableClockOnOffer | undefined, work: () => T): { value: T; beaten?: number } {
    const before = current;
    const contest: Contest | undefined = clock && { clock };
    current = contest;
    try {
        const value = work();
        return { value, ...(contest?.beaten !== undefined && { beaten: contest.beaten }) };
    } finally {
        current = before;
    }
}

/** The stable clock that beats one of `wake_ups_per_minute`; undefined where none does, on a tie, or where they were not counted */
export function beatenBy(wake_ups_per_minute: number | undefined): StableClockOnOffer | undefined {
    if (current === undefined || wake_ups_per_minute === undefined || !Number.isFinite(wake_ups_per_minute)) return undefined;
    return costKey({ wake_ups_per_minute }) > costKey(current.clock) ? current.clock : undefined;
}

/** Notes that a maker's clock was dropped */
export function noteBeaten(wake_ups_per_minute: number): void {
    if (current !== undefined) current.beaten = Math.min(current.beaten ?? Infinity, wake_ups_per_minute);
}
