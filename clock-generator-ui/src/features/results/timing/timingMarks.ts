/** Half-open tick interval [start, end). */
export interface TickSpan {
    start: number;
    end: number;
}

/** Projected horizontal interval in logical pixels. */
export interface ProjectedSpan {
    x: number;
    width: number;
}

/**
 * Project one half-open tick bar onto [0, width] after clipping to `domain`,
 * keeping at least `min_width` logical pixels. Returns null when nothing lies
 * inside `domain` or the width is non-positive.
 */
export function projectSpan(
    bar: TickSpan,
    domain: TickSpan,
    span: number,
    width: number,
    min_width = 0,
): ProjectedSpan | null {
    if (width <= 0 || span <= 0) return null;
    const start = Math.max(domain.start, bar.start);
    const end = Math.min(domain.end, bar.end);
    if (end <= start) return null;
    const x = (start - domain.start) / span * width;
    const w = Math.max(Math.max(0, min_width), (end - start) / span * width);
    return w > 0 ? { x, width: w } : null;
}
