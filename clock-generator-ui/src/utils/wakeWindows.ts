/** Inclusive ticks of one window cycle */
export interface TickSpan {
    start: number;
    end: number;
}

/** A span as it is drawn. On a fractional window cycle `until` is the position it is open to, as `end` is cut to a tick of the cycle */
export interface Segment extends TickSpan {
    until?: number;
}

/** The position just after the last one in a segment */
export const untilOf = (segment: Segment) => segment.until ?? segment.end + 1;

/** The first tick at or after a position of the window cycle numbered `cycle` */
export const tickAt = (position: number, cycle: number, window_cycle_ticks: number) => Math.ceil(cycle * window_cycle_ticks + position - 1e-5) + 0;

export interface WakeWindow {
    /** First tick of the window; for a window that wraps past the end of the window cycle, `end` is less than `start` */
    start: number;
    /** Last tick of the window, inclusive */
    end: number;
    /** Ticks in the window, both ends included */
    length: number;
    /** What is drawn: one bar, or two for a window that wraps (from `start` to the end of the window cycle, then from 0) */
    segments: Segment[];
    wraps: boolean;
}

/** Last tick of a window cycle: a window cycle of 600 ticks runs 0 to 599, a subtick one of 550.957 runs 0 to 550 */
export function lastTickOf(window_cycle_ticks: number): number {
    return Number.isInteger(window_cycle_ticks) ? window_cycle_ticks - 1 : Math.floor(window_cycle_ticks);
}

export function windowLengthTicks(window: Pick<WakeWindow, 'segments'>): number {
    return window.segments.reduce((sum, segment) => sum + segment.end - segment.start + 1, 0);
}

function windowOf(segments: Segment[]): WakeWindow {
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
    const last_tick = lastTickOf(window_cycle_ticks), whole = Number.isInteger(window_cycle_ticks);
    const clamped = raw
        .filter(window => window.end >= Math.max(0, window.start) && window.start < window_cycle_ticks)
        .map((window): Segment => {
            const start = Math.max(0, window.start), end = Math.max(start, Math.min(last_tick, window.end));
            // the positions are 1/1000 tick or more apart
            return whole ? { start, end } : { start, end, until: Math.min(window.end + 1e-4, window_cycle_ticks) };
        })
        .sort((a, b) => a.start - b.start || a.end - b.end);
    const merged: Segment[] = [], gap = whole ? 1 : 0;
    for (const window of clamped) {
        const previous = merged[merged.length - 1];
        if (previous && window.start <= previous.end + gap) {
            previous.end = Math.max(previous.end, window.end);
            if (!whole) previous.until = Math.max(untilOf(previous), untilOf(window));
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

/**
 * Whether each of an entity's windows (`normalizeWindows`) opens once in every window cycle. On a fractional one of p/q ticks a tick
 * comes by at every q-th position, so a window or a gap of fewer than q positions has no tick in some cycles.
 */
export function opensOncePerCycle(windows: readonly WakeWindow[], window_cycle_ticks: number): boolean {
    if (Number.isInteger(window_cycle_ticks)) return true;
    let q = 2;
    while (q < 1000 && Math.abs(q * window_cycle_ticks - Math.round(q * window_cycle_ticks)) > q * 1e-6) q++;
    const p = Math.round(q * window_cycle_ticks);
    // the first position of a segment, and the first after it
    const spans = windows.map(({ segments }) => segments.map(segment => [Math.ceil(segment.start * q - 1e-3), Math.min(p, Math.floor(untilOf(segment) * q) + 1)]));
    return spans.every((span, i) => {
        const start = span[0][0], end = span.length > 1 ? p + span[1][1] : span[0][1];
        const next = spans[i + 1]?.[0][0] ?? p + spans[0][0][0];
        return end - start >= q && next - end >= q && (span.length === 1 || span[0][1] === p);
    });
}
