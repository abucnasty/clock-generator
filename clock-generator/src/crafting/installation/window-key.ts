import { windowCycleTicks, type WindowCycle } from "../../common/subtick-window-cycle";
import { OpenRange } from "../../data-types";
import type { SerializableClockWindows } from "../clock";

/** A clock as its windows and window cycle name it: the `windows` of a Find event, and the clock of a maker's own lane check */
export function windowKey(windows: SerializableClockWindows, cycle: WindowCycle): string {
    const period = typeof cycle !== "number" && cycle.denominator > 1 ? [cycle.numerator, cycle.denominator] : windowCycleTicks(cycle);
    return JSON.stringify([period, Object.keys(windows).sort().map(entity => [entity, windows[entity].map(({ start, end }) => [start, end])])]);
}

/** Converts serialized clock windows into `OpenRange` lists keyed by entity id. */
export function windowMap(windows: SerializableClockWindows): Map<string, OpenRange[]> {
    return new Map(Object.entries(windows).map(([id, ranges]) => [id, ranges.map(({ start, end }) => OpenRange.from(start, end))]));
}
