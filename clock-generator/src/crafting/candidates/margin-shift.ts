import { groupBy } from '../../common/group-by';
import { OpenRange } from '../../data-types';

/** Ticks every group of windows is moved either way to see that the clock does not hold at one placement only */
export const MARGIN_SHIFT_TICKS = 1;


/** The windows moved `ticks` later in the window cycle (earlier when negative) */
export function shiftedWindows(ranges: OpenRange[], ticks: number, window_cycle_ticks: number): OpenRange[] {
    return OpenRange.reduceRanges(ranges.flatMap(range =>
        OpenRange.wrappedFromStartAndDuration(range.start_inclusive + ticks, range.end_inclusive - range.start_inclusive + 1, window_cycle_ticks)));
}


/** Text key for grouping identical enable windows. */
export function windowGroupKey(ranges: readonly OpenRange[]): string {
    return ranges.map(range => `${range.start_inclusive}-${range.end_inclusive}`).join(",");
}


/** Groups `ids` (all present in `windows`) by identical window text key, preserving order. */
export function equalWindowGroups(windows: ReadonlyMap<string, OpenRange[]>, ids: Iterable<string> = windows.keys()): Map<string, string[]> {
    return groupBy(ids, id => windowGroupKey(windows.get(id)!));
}


/** Yields each group moved `-MARGIN_SHIFT_TICKS` then `+MARGIN_SHIFT_TICKS` using `shift`, leaving all other windows as placed. */
export function* marginMoves(
    windows: ReadonlyMap<string, OpenRange[]>,
    groups: Iterable<readonly string[]>,
    shift: (ranges: OpenRange[], ticks: number) => OpenRange[],
): Generator<{ ids: readonly string[]; shift_ticks: number; windows: Map<string, OpenRange[]> }> {
    for (const ids of groups) {
        for (const shift_ticks of [-MARGIN_SHIFT_TICKS, MARGIN_SHIFT_TICKS]) {
            const moved = new Map(windows);
            for (const id of ids) moved.set(id, shift(windows.get(id)!, shift_ticks));
            yield { ids, shift_ticks, windows: moved };
        }
    }
}
