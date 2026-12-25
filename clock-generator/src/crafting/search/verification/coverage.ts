import type { SubtickWindowCycle } from "../../../common/subtick-window-cycle";
import { startShiftsOf, type ExhaustiveStartPhasesOutcome } from "../../trial/trial-start-phases";
import type { AsBuiltStabilityCheck } from "../../assessment";

/** The ordinary sampled schedule, including phase zero. Exhaustive proof can supersede it. */
export function sampledOffsetsOf(period: number, counter: SubtickWindowCycle | null, phases: number) {
    return [0, ...startShiftsOf(period, counter, phases)];
}

/** The counter skips tick zero. An empty observation ends at the clipped stock boundary. */
export function rateInterval(from: number, to: number, ticks: number) {
    const end_tick = Math.max(0, Math.min(to, ticks));
    return { first_tick: Math.min(end_tick, Math.max(1, from)), end_tick };
}

/** Attempt-local logical observations. Reused judgments do not establish physical work. */
export interface StartTrace {
    requested_offsets: number[];
    requested_phases: number;
    long_run_ticks: number;
    pickup_phase_cycles: boolean;
    counter: SubtickWindowCycle | null;
    period: number;
    reused_first_span: boolean;
    reused_long_run: boolean;
    pickups: { phases: AsBuiltStabilityCheck["failed_pickup_phases"]; reused: boolean }[];
    /** Logical judgments including reused phase zero. Shift memos may avoid physical calls.
     * Retained checks do not replay the earlier shifted offsets. See the source trace for those. */
    judged_offsets: number[];
    mode: "initial" | "sampled" | "exhaustive" | "retained" | "discarded" | "long_run_only";
    exhaustive_requested?: boolean;
    exhaustive?: ExhaustiveStartPhasesOutcome;
    effective_phases?: number;
    interval?: { first_tick: number; end_tick: number };
}
