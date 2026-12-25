import type { OutputSwingPass } from "../generate/output-swing-pass";
import type { GenerateClockOptions } from "../plan/unclocked-run-types";
import { costKey, type StableClockOnOffer } from "../search";
import { stagedCaptureOn } from "./staged-capture";

/**
 * The clock to beat: a stable clock that a search already has on offer. A clock whose long run counts more wake-ups a minute
 * ranks below it whatever its other checks find, since the tier, the distance from the setpoint and holding the output come before
 * the wake-ups and the stable clock has the best of each. Once such a clock has passed its shortened confirmation
 * (confirmation-cut.ts) and recovers on one copy, it is dropped: the checks with copies, the merge of close windows and the variants
 * are not made, and it is not listed. Its windows are still a part that Coordinated Sources composes from. A clock that fails one of
 * the two is not dropped: its maker then makes another, which can have fewer wake-ups than the clock to beat.
 *
 * Only the searches have a clock to beat (`clockToBeat`). The planner keeps how few wake-ups a slot's dropped clocks have (`State.beaten`). Where the check of the
 * selected clock refuses the clock that beat them, it has them made again with nothing to beat.
 */
interface Contest {
    clock: StableClockOnOffer;
    /** The fewest wake-ups a minute of the clocks it beat */
    beaten?: number;
}

let current: Contest | undefined;

/**
 * The clock a search has to beat: `on_offer`, the one its confirmations are cut against. That is the stable clock on offer when
 * the searches start, never one that another search made: the page's workers make them side by side, and so Node and the page
 * list the same clocks. None with `check_every_clock`, in a pass at an output wait, or where a staged generation keeps every clock.
 */
export function clockToBeat(on_offer: StableClockOnOffer | undefined, options: Pick<GenerateClockOptions, "check_every_clock">,
    output_pass: OutputSwingPass | undefined): StableClockOnOffer | undefined {
    return options.check_every_clock === true || output_pass !== undefined || stagedCaptureOn() ? undefined : on_offer;
}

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

/** Whether a clock of the work that is running was dropped */
export function clockWasBeaten(): boolean {
    return current?.beaten !== undefined;
}

/** Notes that a maker's clock was dropped */
export function noteBeaten(wake_ups_per_minute: number): void {
    if (current !== undefined) current.beaten = Math.min(current.beaten ?? Infinity, wake_ups_per_minute);
}
