import { wholeBounds } from "../../common/subtick-window-cycle";
import type { SerializableClockWindows } from "../clock/clock";

/**
 * The windows of a clock whose window cycle is not a whole number of ticks, as its blueprint runs them when it counts the
 * window cycle rounded down to `window_cycle_ticks`: each is rounded inward, as the blueprint does, so one with no whole tick
 * inside is gone, and so is one that opens after the last tick; one that ends after it ends there.
 */
export function windowsRoundedTo(clock_windows: SerializableClockWindows, window_cycle_ticks: number): SerializableClockWindows {
    const last = window_cycle_ticks - 1;
    return Object.fromEntries(Object.entries(clock_windows).map(([entity_id, ranges]) => [entity_id, ranges.flatMap(range => {
        const bounds = wholeBounds(range.start, range.end);
        // Math.ceil gives -0 for a start of 0; adding 0 makes it 0
        return bounds === null || bounds[0] > last ? [] : [{ start: bounds[0] + 0, end: Math.min(bounds[1], last) }];
    })]));
}
