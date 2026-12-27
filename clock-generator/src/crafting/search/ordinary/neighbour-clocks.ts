// The step after the check of the selected clock: the settings next to the ones the search of Coordinated Sources ended on, each with
// its windows shortened. The planner says when it runs and which of its clocks is taken; alternatives/neighbour-clocks-task.ts makes them.
import type { SourcesEnd } from "../../candidates/sources-end";
import type { OutputSwingPass } from "../../generate/output-swing-pass";
import type { TightenSelectedInput } from "../../generate/tighten-selected-task";
import { costKey } from "../rank";
import type { Listing, Row, Run } from "./planner";

export const NEIGHBOUR_CLOCKS_MAKER = "neighbour-clocks";
export const NEIGHBOUR_CLOCKS_LABEL = "Try other settings with shortened enable windows";

/** The clock a tightening was asked for, as its windows tell it from another */
export type ShortenedClock = Pick<TightenSelectedInput, "period" | "clock_windows">;

/** Plain data for a worker or for this process: everything the step reads beside the build */
export interface NeighbourClocksInput {
    end: SourcesEnd;
    /** The wakeups of the selected clock, as a cost key: a clock of the step takes its place only with fewer */
    selected_wake_ups: number;
    /** Another strategy has the selected clock: the end itself is tried too, unless it is the clock that was shortened already */
    beside?: { shortened?: ShortenedClock };
    output?: OutputSwingPass;
}

/**
 * What became of a clock of the step: `taken` in place of the selected clock; else why not. `ranked_after` is a stable clock with fewer
 * wakeups that the ranking alone keeps back, by the key `reason`.
 */
export interface NeighbourOutcome {
    index: number;
    wake_ups: number | null;
    outcome: "taken" | "not_stable" | "not_fewer" | "ranked_after" | "falls_short" | "unanswered";
    reason?: string;
}

/** The clocks of the step while the planner decides about them */
export interface NeighbourClocks {
    /** As the host gave them, which holds the same clocks in the same places */
    runs: Run[];
    /** Those not decided yet, the fewest wakeups first */
    left: number[];
    outcomes: NeighbourOutcome[];
}

/** The clock of a run as it is exported: with its close windows merged where they are */
export function shippedOf(run: Run): Row {
    return run.merged_windows?.[0] ?? run.alternatives[0];
}

export function neighbourClocksOf(runs: Run[]): NeighbourClocks {
    return { runs, left: runs.map((_, index) => index).sort((a, b) => costKey(shippedOf(runs[a]).ranking) - costKey(shippedOf(runs[b]).ranking)), outcomes: [] };
}

/**
 * What the step is given, or null where it has nothing to do: the selected clock has no wakeups, no search of Coordinated Sources
 * got to its settings, or the selected clock is that of Coordinated Sources and its windows were not shortened. The search ranked its
 * settings by wakeups before the shortening, so only a clock that the shortening changed says that another setting may end lower.
 */
export function neighbourInputOf({ alternatives, occurrences, display }: Listing, composition_slot: number | undefined, state: {
    sources_end?: SourcesEnd;
    shortened?: ShortenedClock;
    untightened?: (Run | null)[];
    output?: OutputSwingPass;
}): NeighbourClocksInput | null {
    const { sources_end: end, shortened, untightened, output } = state;
    if (display === null || end === undefined) return null;
    const selected_wake_ups = costKey(alternatives[display].ranking);
    if (selected_wake_ups <= 0) return null;
    if (occurrences[display].slot !== composition_slot) return { end, selected_wake_ups, beside: { shortened }, output };
    const before = untightened?.[composition_slot];
    return before && selected_wake_ups < costKey(shippedOf(before).ranking) ? { end, selected_wake_ups, output } : null;
}
