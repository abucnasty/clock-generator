import { OpenRange } from '../../data-types';

/** Ticks every group of windows is moved either way to see that the clock does not hold at one placement only */
export const MARGIN_SHIFT_TICKS = 1;


/** The windows moved `ticks` later in the window cycle (earlier when negative) */
export function shiftedWindows(ranges: OpenRange[], ticks: number, window_cycle_ticks: number): OpenRange[] {
    return OpenRange.reduceRanges(ranges.flatMap(range =>
        OpenRange.wrappedFromStartAndDuration(range.start_inclusive + ticks, range.end_inclusive - range.start_inclusive + 1, window_cycle_ticks)));
}
