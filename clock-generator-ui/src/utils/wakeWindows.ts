/** Inclusive ticks of one window cycle */
export interface TickSpan {
    start: number;
    end: number;
}

export interface WakeWindow {
    /** First tick of the window; for a window that wraps past the end of the window cycle, `end` is less than `start` */
    start: number;
    /** Last tick of the window, inclusive */
    end: number;
    /** Ticks in the window, both ends included */
    length: number;
    /** What is drawn: one bar, or two for a window that wraps (from `start` to the end of the window cycle, then from 0) */
    segments: TickSpan[];
    wraps: boolean;
}

/** Last tick of a window cycle: a window cycle of 600 ticks runs 0 to 599, a subtick one of 550.957 runs 0 to 550 */
export function lastTickOf(window_cycle_ticks: number): number {
    return Number.isInteger(window_cycle_ticks) ? window_cycle_ticks - 1 : Math.floor(window_cycle_ticks);
}

export function windowLengthTicks(window: Pick<WakeWindow, 'segments'>): number {
    return window.segments.reduce((sum, segment) => sum + segment.end - segment.start + 1, 0);
}

function windowOf(segments: TickSpan[]): WakeWindow {
    const first = segments[0];
    const last = segments[segments.length - 1];
    const window = { start: first.start, end: last.end, segments, wraps: segments.length > 1 };
    return { ...window, length: windowLengthTicks(window) };
}

/**
 * The windows of one entity as one window cycle of the clock holds them: sorted, clamped to the window cycle, overlapping and
 * touching windows merged (touching ones only on a whole window cycle: a fractional one has parts of a tick between them), and a window that runs past the end of the window cycle joined with its rest from tick 0.
 */
export function normalizeWindows(raw: readonly TickSpan[], window_cycle_ticks: number): WakeWindow[] {
    const last_tick = lastTickOf(window_cycle_ticks);
    const clamped = raw
        .map(window => ({ start: Math.max(0, window.start), end: Math.min(last_tick, window.end) }))
        .filter(window => window.end >= window.start)
        .sort((a, b) => a.start - b.start || a.end - b.end);
    const merged: TickSpan[] = [], gap = Number.isInteger(window_cycle_ticks) ? 1 : 0;
    for (const window of clamped) {
        const previous = merged[merged.length - 1];
        if (previous && window.start <= previous.end + gap) {
            previous.end = Math.max(previous.end, window.end);
        } else {
            merged.push({ ...window });
        }
    }
    if (merged.length >= 2 && merged[0].start === 0 && merged[merged.length - 1].end === last_tick) {
        const [head, ...rest] = merged;
        const tail = rest.pop()!;
        return [...rest.map(window => windowOf([window])), windowOf([tail, head])].sort((a, b) => a.start - b.start);
    }
    return merged.map(window => windowOf([window]));
}
