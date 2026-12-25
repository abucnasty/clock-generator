// What the check of the selected clock changes in the runs of a search. The planner decides, and each host follows its changes
// with the clocks it holds, so that both always list the same clocks.
import type { ClockAlternativeRun } from "../../alternatives/alternatives-types";
import type { RatedClockLoss } from "../../trial/selected-clock-check";
import type { ClockRanking, FindQualification } from "../verification/eligibility";
import { eachRun } from "../rank";

export const CHECK_SELECTED_MAKER = "check-selected";
export const CHECK_SELECTED_LABEL = "Trying other starts";

/** `refused`: the clock at `offset` of a slot's run (`rowsOf`) fell short. `untightened`: the runs go back to what they were before the tightening */
export type CheckChange = { kind: "refused"; slot: number; offset: number; loss: RatedClockLoss } | { kind: "untightened" };

/** Every clock of a run, in the order the planner's listing counts their offsets */
export function rowsOf<T>(run: ClockAlternativeRun<T> | null): T[] {
    return [...eachRun([run])].flatMap(node => [...node.alternatives, ...Object.values(node.merged_windows ?? {})]);
}

/** A refused clock stays in the list, marked by `mark`. Refused with its close windows merged, it is listed without the merge again, which is another clock. */
function refuseIn<T>(run: ClockAlternativeRun<T>, offset: number, mark: (clock: T) => T): ClockAlternativeRun<T> {
    let at = 0;
    const visit = (node: ClockAlternativeRun<T>): ClockAlternativeRun<T> => {
        const { merged_windows, also, ...rest } = node;
        const alternatives = node.alternatives.map(clock => at++ === offset ? mark(clock) : clock);
        const merged = Object.entries(merged_windows ?? {}).filter(() => at++ !== offset);
        return { ...rest, alternatives, ...(merged.length > 0 && { merged_windows: Object.fromEntries(merged) }), ...(also && { also: also.map(visit) }) };
    };
    return visit(run);
}

/** The runs a host holds, with those from before a tightening it took */
export interface CheckedRuns<T> {
    runs: (ClockAlternativeRun<T> | null)[];
    untightened?: (ClockAlternativeRun<T> | null)[];
}

export function followChange<T>({ runs, untightened }: CheckedRuns<T>, change: CheckChange, mark: (clock: T, loss: RatedClockLoss) => T,
    position: (slot: number) => number = slot => slot): CheckedRuns<T> {
    if (change.kind === "untightened") {
        if (untightened === undefined) throw Error("No clock was tightened");
        return { runs: untightened };
    }
    const index = position(change.slot);
    const run = runs[index];
    if (!run) throw Error("Missing source run for a refused clock");
    return { runs: runs.map((it, i) => i === index ? refuseIn(run, change.offset, clock => mark(clock, change.loss)) : it), untightened };
}

/** How a refused clock ranks: by the rate it fell to, among the clocks that miss the setpoint */
export function withRefusedRank<T extends { ranking: ClockRanking; qualification?: FindQualification }>(clock: T, loss: RatedClockLoss): T {
    const ranking: ClockRanking = { ...clock.ranking, meets_target_rate: false, recovery_untried: false, holds_expected_output: false,
        rate_off_target: loss.rate_off_target };
    delete ranking.runs_fast;
    delete ranking.stable_above_target;
    return { ...clock, ranking, ...(clock.qualification && { qualification: { ...clock.qualification, qualifies: false, failed_clause: "stability" as const } }) };
}
