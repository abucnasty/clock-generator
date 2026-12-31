// The clock that Coordinated Sources displaced, shortened as well. The planner says when, and decides about it as about the
// neighbours of neighbour-clocks.ts. The shortening is that of the selected clock.
import { mergedWindowReplacementOf, tightenSelectedTaskOf, type TightenSelectedInput } from "../../generate/tighten-selected-task";
import { costKey } from "../rank";
import type { Listing, Row, Run } from "./planner";
import { rowsOf } from "./selected-check";

export const DISPLACED_CLOCK_MAKER = "displaced-clock";
export const DISPLACED_CLOCK_LABEL = "Tighten enable windows of the best clock before Coordinated Sources";

/** A clock as the runs hold it: `offset` counts the clocks of its slot's run (`rowsOf`) */
export interface ClockPlace {
    slot: number;
    offset: number;
}

/**
 * What to shorten: `best`, the clock ranked first in the runs `before` Coordinated Sources. Null where it is not stable or gives no
 * shortening, where the selected clock has no wakeups, and where a step after Coordinated Sources has the selected clock.
 */
export function displacedClockOf(before: readonly (Run | null)[], best: Row | undefined, { alternatives, occurrences, display }: Listing,
    composition_slot: number, output_swing_wait: number | undefined): { place: ClockPlace; input: TightenSelectedInput } | null {
    if (display === null || best?.verdict !== "stable" || occurrences[display].slot > composition_slot) return null;
    const fewer_wake_ups_than = costKey(alternatives[display].ranking);
    if (fewer_wake_ups_than <= 0) return null;
    const task = tightenSelectedTaskOf(best, mergedWindowReplacementOf(before, best)?.window_merge_cost);
    if (!task) return null;
    const slot = before.findIndex(run => rowsOf(run).includes(best));
    return { place: { slot, offset: rowsOf(before[slot]).indexOf(best) }, input: { ...task.input, output_swing_wait, fewer_wake_ups_than } };
}
