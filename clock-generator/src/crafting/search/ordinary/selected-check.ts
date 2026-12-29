// What the check of the selected clock changes in the runs of a search. The planner decides, and each host follows its changes
// with the clocks it holds, so that both always list the same clocks.
import type { ClockAlternativeRun } from "../../alternatives/alternatives-types";
import { replaceClockInRuns } from "../../generate/tighten-selected-task";
import type { LongerRunResult } from "../../trial/selected-clock-check";
import { eachRun } from "../rank";

export const CHECK_SELECTED_MAKER = "check-selected";
export const CHECK_SELECTED_LABEL = "Check the selected clock over a longer run";

/**
 * `marked`: the clock at `offset` of a slot's run (`rowsOf`) did not pass. `untightened`: the runs go back to what they were before the
 * tightening. `neighbour`: the clock at `index` of the step of neighbour-clocks.ts takes the slot of Coordinated Sources,
 * or with `offset` the place of the clock at that offset, whose shortened version it is: the other clocks of that slot stay.
 */
export type CheckChange = { kind: "marked"; slot: number; offset: number; longer_run: LongerRunResult } | { kind: "untightened" }
    | { kind: "neighbour"; slot: number; index: number; offset?: number };

/** Every clock of a run, in the order the planner's listing counts their offsets */
export function rowsOf<T>(run: ClockAlternativeRun<T> | null): T[] {
    return [...eachRun([run])].flatMap(node => [...node.alternatives, ...Object.values(node.merged_windows ?? {})]);
}

/** The clock stays in the list, marked by `mark`. Refused with its close windows merged, it is listed without the merge again, which is another clock. */
function markIn<T>(run: ClockAlternativeRun<T>, offset: number, refused: boolean, mark: (clock: T) => T): ClockAlternativeRun<T> {
    let at = 0;
    const visit = (node: ClockAlternativeRun<T>): ClockAlternativeRun<T> => {
        const { merged_windows, also, ...rest } = node;
        const alternatives = node.alternatives.map(clock => at++ === offset ? mark(clock) : clock);
        const merged = Object.entries(merged_windows ?? {}).flatMap(([index, clock]) =>
            at++ !== offset ? [[index, clock] as const] : refused ? [] : [[index, mark(clock)] as const]);
        return { ...rest, alternatives, ...(merged.length > 0 && { merged_windows: Object.fromEntries(merged) }), ...(also && { also: also.map(visit) }) };
    };
    return visit(run);
}

/** The runs a host holds, with those from before a tightening it took */
export interface CheckedRuns<T> {
    runs: (ClockAlternativeRun<T> | null)[];
    untightened?: (ClockAlternativeRun<T> | null)[];
    /** The clocks of the step of neighbour-clocks.ts, in the order its answer has them */
    neighbours?: readonly ClockAlternativeRun<T>[];
}

export function followChange<T>({ runs, untightened, neighbours }: CheckedRuns<T>, change: CheckChange, mark: (clock: T, longer_run: LongerRunResult) => T,
    position: (slot: number) => number = slot => slot): CheckedRuns<T> {
    if (change.kind === "untightened") {
        if (untightened === undefined) throw Error("No clock was tightened");
        return { runs: untightened, neighbours };
    }
    const index = position(change.slot);
    if (change.kind === "neighbour") {
        const taken = neighbours?.[change.index];
        if (taken === undefined) throw Error("No clock was made for a neighbour");
        if (change.offset !== undefined) {
            const before = rowsOf(runs[index])[change.offset];
            if (before === undefined) throw Error("Missing the clock that was shortened");
            return { runs: replaceClockInRuns(runs, taken, clock => clock === before) };
        }
        return { runs: runs.map((it, i) => i === index ? taken : it) };
    }
    const run = runs[index];
    if (!run) throw Error("Missing source run for a checked clock");
    return { runs: runs.map((it, i) => i === index ? markIn(run, change.offset, change.longer_run.answer === "falls_short", clock => mark(clock, change.longer_run)) : it), untightened, neighbours };
}
