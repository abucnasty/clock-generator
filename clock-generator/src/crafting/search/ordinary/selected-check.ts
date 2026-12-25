// What the check of the selected clock changes in the runs of a search. The planner decides, and each host follows its changes
// with the clocks it holds, so that both always list the same clocks.
import type { ClockAlternativeRun } from "../../alternatives/alternatives-types";
import { withLossesTried } from "../../explain/losses-tried";
import type { LossesTried } from "../../trial/losses-of-one-clock";
import type { LongerRunResult } from "../../trial/selected-clock-check";
import { eachRun } from "../rank";

export const CHECK_SELECTED_MAKER = "check-selected";
export const TRY_SELECTED_MAKER = "try-selected";
export const TRY_SELECTED_LABEL = "Try the losses of the selected clock";
export const CHECK_SELECTED_LABEL = "Check the selected clock over a longer run";

/** `marked`: the clock at `offset` of a slot's run (`rowsOf`) did not pass. `untightened`: the runs go back to what they were before the tightening */
export type CheckChange = { kind: "marked"; slot: number; offset: number; longer_run: LongerRunResult } | { kind: "untightened" }
    /** The clock at `offset` recovers from its losses, which were tried only as it was about to be selected */
    | { kind: "tried"; slot: number; offset: number; losses: LossesTried };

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

/** The clock of a run that the one at `offset` is with its close windows merged, by its own offset; undefined where that one is not merged */
export function unmergedOffsetOf<T>(run: ClockAlternativeRun<T>, offset: number): number | undefined {
    let at = 0;
    for (const node of eachRun([run])) {
        const merged = Object.keys(node.merged_windows ?? {});
        const place = offset - at - node.alternatives.length;
        if (place >= 0 && place < merged.length) return at + Number(merged[place]);
        at += node.alternatives.length + merged.length;
    }
    return undefined;
}

/** The runs a host holds, with those from before a tightening it took */
export interface CheckedRuns<T> {
    runs: (ClockAlternativeRun<T> | null)[];
    untightened?: (ClockAlternativeRun<T> | null)[];
}

export function followChange<T>({ runs, untightened }: CheckedRuns<T>, change: CheckChange, mark: (clock: T, longer_run: LongerRunResult) => T,
    position: (slot: number) => number = slot => slot): CheckedRuns<T> {
    if (change.kind === "untightened") {
        if (untightened === undefined) throw Error("No clock was tightened");
        return { runs: untightened };
    }
    const index = position(change.slot);
    const run = runs[index];
    if (!run) throw Error("Missing source run for a checked clock");
    const put = (made: ClockAlternativeRun<T>) => runs.map((it, i) => i === index ? made : it);
    if (change.kind === "tried") return { runs: put(markIn(run, change.offset, false, clock => withLossesTried(clock as T & Parameters<typeof withLossesTried>[0], change.losses))), untightened };
    return { runs: put(markIn(run, change.offset, change.longer_run.answer === "falls_short", clock => mark(clock, change.longer_run))), untightened };
}
