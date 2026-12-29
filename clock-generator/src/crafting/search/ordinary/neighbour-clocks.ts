// The step after the check of the selected clock: the settings next to the ones the search of Coordinated Sources ended on, each with
// its windows shortened, and the clock on twice the period that tied with the selected clock before that one was shortened. The planner
// says when it runs and which of its clocks is taken; alternatives/neighbour-clocks-task.ts makes them.
import type { SourcesEnd } from "../../candidates/sources-end";
import type { OutputSwingPass } from "../../generate/output-swing-pass";
import { mergedWindowReplacementOf, tightenSelectedTaskOf, type TightenSelectedInput } from "../../generate/tighten-selected-task";
import { costKey } from "../rank";
import type { Listing, Row, Run } from "./planner";
import { rowsOf, type CheckChange } from "./selected-check";

export const NEIGHBOUR_CLOCKS_MAKER = "neighbour-clocks";
export const NEIGHBOUR_CLOCKS_LABEL = "Try other clocks with shortened enable windows";

/** The clock a tightening was asked for, as its windows tell it from another */
export type ShortenedClock = Pick<TightenSelectedInput, "period" | "clock_windows">;

/** The clock the first tightening of a pass was asked for, as it was before it */
export interface ClockBeforeShortening {
    slot: number;
    id: string;
    ranking: Row["ranking"];
}

/** The clock on twice the period to shorten, and its place among the runs (`rowsOf`), which its shortened version takes */
export interface TiedClock {
    slot: number;
    offset: number;
    input: TightenSelectedInput;
}

/** Plain data for a worker or for this process: everything the step reads beside the build */
export interface NeighbourClocksInput {
    /** Where the search of Coordinated Sources ended; absent where only the tied clock is tried */
    end?: SourcesEnd;
    /** The wakeups of the selected clock, as a cost key: a clock of the step takes its place only with fewer */
    selected_wake_ups: number;
    /** Another strategy has the selected clock: the end itself is tried too, unless it is the clock that was shortened already */
    beside?: { shortened?: ShortenedClock };
    tied?: TiedClock;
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
    tied?: TiedClock;
}

/** The clock of a run as it is exported: with its close windows merged where they are */
export function shippedOf(run: Run): Row {
    return run.merged_windows?.[0] ?? run.alternatives[0];
}

export function neighbourClocksOf(runs: Run[], tied?: TiedClock): NeighbourClocks {
    const left = runs.map((_, index) => index).sort((a, b) => costKey(shippedOf(runs[a]).ranking) - costKey(shippedOf(runs[b]).ranking));
    return { runs, ...(tied && { tied }), left, outcomes: [] };
}

/** Where a clock of the step goes: the tied clock into its own place, which its id tells, and any other into the slot of Coordinated Sources */
export function placeOf({ runs, tied }: NeighbourClocks, index: number, composition_slot: number | undefined): CheckChange & { kind: "neighbour" } {
    if (tied !== undefined && runs[index].alternatives[0].id === tied.input.id) return { kind: "neighbour", slot: tied.slot, index, offset: tied.offset };
    if (composition_slot === undefined) throw Error("No slot for a clock of Coordinated Sources");
    return { kind: "neighbour", slot: composition_slot, index };
}

/**
 * The first clock on twice the period that is stable and had exactly as many wakeups as the selected clock before that one was
 * shortened. The shortening can take more from it. No other clock that ties is tried, since that would cost time in every build.
 * Undefined too where the selected clock is not the one a tightening was asked for. The listing is of the runs without their merged windows.
 */
export function tiedClockOf(runs: readonly (Run | null)[], { alternatives, occurrences, order }: Listing, selected: { slot: number; id: string },
    before: ClockBeforeShortening | undefined, qualifies: (row: Row) => boolean): TiedClock | undefined {
    if (before === undefined || before.slot !== selected.slot || before.id !== selected.id) return undefined;
    const wake_ups = costKey(before.ranking);
    for (const index of order) {
        const { slot, offset } = occurrences[index];
        const { doubled_input, verdict, ranking, blueprintString } = alternatives[index];
        if (doubled_input === undefined || verdict !== "stable" || costKey(ranking) !== wake_ups || !qualifies(alternatives[index])) continue;
        const merged = mergedWindowReplacementOf(runs, rowsOf(runs[slot])[offset]);
        const task = tightenSelectedTaskOf({ tightenInput: doubled_input, blueprintString }, merged?.window_merge_cost);
        if (task) return { slot, offset, input: task.input };
    }
    return undefined;
}

/**
 * What the step is given, or null where it has nothing to do: the selected clock has no wakeups, or no clock is tied and there
 * is no setting to try. There is none where no search of Coordinated Sources got to its settings, or where the selected clock is that
 * of Coordinated Sources and its windows were not shortened. The search ranked its settings by wakeups before the shortening, so only
 * a clock that the shortening changed says that another setting may end lower.
 */
export function neighbourInputOf({ alternatives, occurrences, display }: Listing, composition_slot: number | undefined, state: {
    sources_end?: SourcesEnd;
    shortened?: ShortenedClock;
    untightened?: (Run | null)[];
    output?: OutputSwingPass;
}, tied?: TiedClock): NeighbourClocksInput | null {
    const { sources_end: end, shortened, untightened, output } = state;
    if (display === null) return null;
    const selected_wake_ups = costKey(alternatives[display].ranking);
    if (selected_wake_ups <= 0) return null;
    const besides_sources = occurrences[display].slot !== composition_slot;
    const before = besides_sources ? undefined : untightened?.[composition_slot!];
    const sources = end !== undefined && (besides_sources || (before && selected_wake_ups < costKey(shippedOf(before).ranking)))
        ? { end, ...(besides_sources && { beside: { shortened } }) } : undefined;
    return sources || tied ? { ...sources, selected_wake_ups, ...(tied && { tied }), output } : null;
}
