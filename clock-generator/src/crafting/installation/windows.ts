import { CIRCUIT_LATENCY_TICKS } from "../../common/rule-constants";
import { windowCycleTicks, type WindowCycle } from "../../common/subtick-window-cycle";
import type { EnableControlRange } from "../../config";
import { OpenRange } from "../../data-types";
import type { SerializableClockWindows } from "../clock/clock";

/** A clock as its windows and window cycle name it: the `windows` of a Find event, and the clock of a maker's own lane check */
export function windowKey(windows: SerializableClockWindows, cycle: WindowCycle): string {
    const period = typeof cycle !== "number" && cycle.denominator > 1 ? [cycle.numerator, cycle.denominator] : windowCycleTicks(cycle);
    return JSON.stringify([period, Object.keys(windows).sort().map(entity => [entity, windows[entity].map(({ start, end }) => [start, end])])]);
}

/** Converts serialized clock windows into `OpenRange` lists keyed by entity id. */
export function windowMap(windows: SerializableClockWindows): Map<string, OpenRange[]> {
    return new Map(Object.entries(windows).map(([id, ranges]) => [id, ranges.map(({ start, end }) => OpenRange.from(start, end))]));
}

/** Converts `OpenRange` lists keyed by entity id into serialized clock windows. */
export function windowRecords(windows: ReadonlyMap<string, readonly OpenRange[]>): SerializableClockWindows {
    return Object.fromEntries(Array.from(windows, ([id, ranges]) => [id, ranges.map(({ start_inclusive, end_inclusive }) => ({ start: start_inclusive, end: end_inclusive }))]));
}

/**
 * The windows of a clock whose window cycle is not a whole number of ticks, as its blueprint runs them when it counts the
 * window cycle rounded down to `window_cycle_ticks`: a window that opens after the last tick is gone, one that ends after it ends
 * there.
 */
export function windowsRoundedTo(clock_windows: SerializableClockWindows, window_cycle_ticks: number): SerializableClockWindows {
    const last = window_cycle_ticks - 1;
    return Object.fromEntries(Object.entries(clock_windows).map(([entity_id, ranges]) => [entity_id, ranges
        .filter(range => range.start <= last)
        .map(range => ({ start: Math.floor(range.start), end: Math.min(Math.floor(range.end), last) }))]));
}

/** Shifts decider windows forward by circuit latency into installed control ranges on the window cycle. */
export function shiftRangesForCircuitLatency(ranges: readonly OpenRange[], window_cycle_ticks: number): EnableControlRange[] {
    const shifted: EnableControlRange[] = [];
    for (const range of ranges) {
        let start = range.start_inclusive + CIRCUIT_LATENCY_TICKS;
        let end = range.end_inclusive + CIRCUIT_LATENCY_TICKS;
        if (start >= window_cycle_ticks) {
            start -= window_cycle_ticks;
            end -= window_cycle_ticks;
        }
        if (end >= window_cycle_ticks) {
            shifted.push({ start, end: Number.isInteger(window_cycle_ticks) ? window_cycle_ticks - 1 : window_cycle_ticks });
            shifted.push({ start: 0, end: end - window_cycle_ticks });
        } else {
            shifted.push({ start, end });
        }
    }
    return shifted;
}
