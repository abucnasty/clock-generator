import type { TimelineRange } from './timelineInspection';

interface OutputCycle extends TimelineRange { partial: boolean }
interface OutputCycles { cycle_ticks: number; end: number; count: number }

/** The Swing Plan's saved cycle length defines the segments. Actual craft events do not define these boundaries.
 * Keep the model constant-sized even when a fractional cycle gives a large cycle count. */
export function outputCycles(cycle_ticks: number, end: number): OutputCycles | null {
    if (!Number.isFinite(cycle_ticks) || cycle_ticks <= 0 || !Number.isFinite(end) || end <= 0) return null;
    const ratio = end / cycle_ticks;
    const near_integer = Math.abs(ratio - Math.round(ratio)) < 1e-9;
    const count = Math.max(1, near_integer ? Math.round(ratio) : Math.ceil(ratio));
    return Number.isSafeInteger(count) ? { cycle_ticks, end, count } : null;
}

export function outputCycleAt(cycles: OutputCycles | null, index: number): OutputCycle | null {
    if (!cycles || !Number.isInteger(index) || index < 0 || index >= cycles.count) return null;
    const start = index * cycles.cycle_ticks;
    const nominal_end = (index + 1) * cycles.cycle_ticks;
    return { start, end: Math.min(cycles.end, nominal_end), partial: nominal_end - cycles.end > 1e-7 };
}

export function outputCycleIndex(cycles: OutputCycles | null, tick: number): number {
    return cycles ? Math.max(0, Math.min(cycles.count - 1, Math.floor(tick / cycles.cycle_ticks + 1e-9))) : 0;
}

export function outputCycleRange(cycle: OutputCycle, end: number): TimelineRange {
    return { start: cycle.start, end: Math.min(end, cycle.end) };
}
