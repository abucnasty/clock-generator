import { windowCycleTicks, type WindowCycle } from "../common/subtick-window-cycle";
import type { SerializableClockWindows } from "./clock";

/** A clock as its windows and window cycle name it: the `windows` of a Find event, and the clock of a maker's own lane check */
export function windowKey(windows: SerializableClockWindows, cycle: WindowCycle): string {
    const period = typeof cycle !== "number" && cycle.denominator > 1 ? [cycle.numerator, cycle.denominator] : windowCycleTicks(cycle);
    return JSON.stringify([period, Object.keys(windows).sort().map(entity => [entity, windows[entity].map(({ start, end }) => [start, end])])]);
}
