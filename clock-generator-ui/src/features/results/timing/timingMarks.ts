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

/** Snapped bar rectangle in canvas device pixels. */
export interface SnappedRect {
    left: number;
    top: number;
    width: number;
    height: number;
}

/** Minimal step shape for building the enable-profile path. */
export interface ProfileStep {
    tick: number;
    on: readonly unknown[];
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

/**
 * Project and snap a lane bar to match browser CSS-pixel edge snapping on the page,
 * then scale to device pixels.
 */
export function snapLaneBar(
    bar: TickSpan,
    domain: TickSpan,
    span: number,
    width_css: number,
    height_css: number,
    inset_css: number,
    origin_x: number,
    origin_y: number,
    dpr: number,
    min_width_css = 2,
): SnappedRect | null {
    const projected = projectSpan(bar, domain, span, width_css, min_width_css);
    if (!projected || height_css <= 0 || dpr <= 0) return null;
    const origin_css_x = Math.round(origin_x);
    const origin_css_y = Math.round(origin_y);
    const left_css = Math.round(origin_x + projected.x) - origin_css_x;
    const right_css = Math.round(origin_x + projected.x + projected.width) - origin_css_x;
    const top_css = Math.round(origin_y + inset_css) - origin_css_y;
    const bottom_css = Math.round(origin_y + height_css - inset_css) - origin_css_y;
    const width = (right_css - left_css) * dpr;
    const height = (bottom_css - top_css) * dpr;
    if (width <= 0 || height <= 0) return null;
    return { left: left_css * dpr, top: top_css * dpr, width, height };
}

/**
 * Find the topmost bar (last in draw order) whose projected CSS interval covers `pointer_x`.
 * Returns null before the lane start or between bars. Allows `pointer_x` past `width_css`
 * so minimum-width bars that overhang the right edge remain hoverable.
 */
export function findBarAt<T extends TickSpan>(
    bars: readonly T[],
    domain: TickSpan,
    span: number,
    width_css: number,
    pointer_x: number,
    min_width_css = 2,
): T | null {
    if (bars.length === 0 || width_css <= 0 || span <= 0 || pointer_x < 0 || pointer_x > width_css + min_width_css) return null;
    // Scan from the end so overlapping bars return the topmost (last drawn) bar.
    for (let i = bars.length - 1; i >= 0; i--) {
        const projected = projectSpan(bars[i], domain, span, width_css, min_width_css);
        if (!projected) continue;
        if (pointer_x >= projected.x && pointer_x < projected.x + projected.width) return bars[i];
    }
    return null;
}

/**
 * Binary-search helper for sorted bars: precomputes prefix maximum end ticks so
 * hover lookup stays fast on dense lanes while respecting `min_width_css` overhangs.
 */
export function findBarAtSorted<T extends TickSpan>(
    bars: readonly T[],
    prefix_max_end: readonly number[],
    domain: TickSpan,
    span: number,
    width_css: number,
    pointer_x: number,
    min_width_css = 2,
): T | null {
    if (bars.length === 0 || prefix_max_end.length !== bars.length || width_css <= 0 || span <= 0) return null;
    if (pointer_x < 0 || pointer_x > width_css + min_width_css) return null;
    const pointer_tick = domain.start + pointer_x / width_css * span;
    const min_width_ticks = min_width_css / width_css * span;
    // Find last bar whose clipped start tick can be at or left of pointer_tick.
    let low = 0;
    let high = bars.length - 1;
    let start_hi = -1;
    while (low <= high) {
        const mid = (low + high) >> 1;
        if (Math.max(domain.start, bars[mid].start) <= pointer_tick) {
            start_hi = mid;
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }
    for (let i = start_hi; i >= 0; i--) {
        if (prefix_max_end[i] + min_width_ticks <= pointer_tick) break;
        const projected = projectSpan(bars[i], domain, span, width_css, min_width_css);
        if (!projected) continue;
        if (pointer_x >= projected.x && pointer_x < projected.x + projected.width) return bars[i];
    }
    return null;
}

/** Build one SVG path string containing every step rectangle of the enable profile. */
export function enableProfilePath(changes: readonly ProfileStep[], start: number, end: number, peak: number): string {
    const parts: string[] = [];
    for (let i = 0; i < changes.length; i++) {
        const change = changes[i];
        const w = (changes[i + 1]?.tick ?? end) - change.tick;
        const h = change.on.length;
        if (w <= 0 || h <= 0) continue;
        parts.push(`M${change.tick - start} ${peak - h}h${w}v${h}h${-w}Z`);
    }
    return parts.join('');
}
