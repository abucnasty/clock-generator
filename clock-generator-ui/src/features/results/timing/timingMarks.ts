/** Half-open tick interval [start, end). */
export interface TickSpan {
    start: number;
    end: number;
}

/** Projected horizontal interval in logical pixels. */
export interface ProjectedSpan {
    x: number;
    width: number;
    right: number;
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

/** Precomputed CSS-pixel hit-test index built from the exact boxes painted on a lane. */
export interface LaneHitIndex<T extends TickSpan> {
    items: { bar: T; x: number; right: number }[];
    prefix_max_right: number[];
    sorted: boolean;
    max_overhang: number;
}

/**
 * Project a tick coordinate to logical CSS pixels with one multiplication then one division.
 * Shared by bar painting, snapping, hover lookup, and the enable strip so a window's end
 * and the next window's start evaluate identically.
 */
export function projectTick(tick: number, start: number, span: number, width: number): number {
    return ((tick - start) * width) / span;
}

/**
 * Project one half-open tick bar onto [0, width] after clipping to `domain`,
 * keeping at least `min_width` logical pixels. Derives `right` directly from `end`
 * (never `x + width`) so touching windows share the exact same boundary value.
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
    const x = projectTick(start, domain.start, span, width);
    const right = Math.max(x + Math.max(0, min_width), projectTick(end, domain.start, span, width));
    const w = right - x;
    return w > 0 ? { x, width: w, right } : null;
}

/**
 * Project and snap a lane bar to match browser device-pixel edge snapping on the page
 * (as Chromium lays out under real display scaling, e.g. 1.25x or 2x).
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
    const origin_dev_x = Math.round(origin_x * dpr);
    const origin_dev_y = Math.round(origin_y * dpr);
    const left = Math.round((origin_x + projected.x) * dpr) - origin_dev_x;
    const right = Math.round((origin_x + projected.right) * dpr) - origin_dev_x;
    const top = Math.round((origin_y + inset_css) * dpr) - origin_dev_y;
    const bottom = Math.round((origin_y + height_css - inset_css) * dpr) - origin_dev_y;
    const width = right - left;
    const height = bottom - top;
    if (width <= 0 || height <= 0) return null;
    return { left, top, width, height };
}

/**
 * Build a CSS-pixel hit-test index from the exact `projectSpan` boxes painted for a lane.
 * Uses no pixel-to-tick conversions, so hover boundaries match painted bar boundaries exactly.
 */
export function createLaneHitIndex<T extends TickSpan>(
    bars: readonly T[],
    domain: TickSpan,
    span: number,
    width_css: number,
    min_width_css = 2,
): LaneHitIndex<T> {
    const items: { bar: T; x: number; right: number }[] = [];
    const prefix_max_right: number[] = [];
    if (bars.length === 0 || width_css <= 0 || span <= 0) {
        return { items, prefix_max_right, sorted: true, max_overhang: 0 };
    }
    let sorted = true;
    let prev_x = -Infinity;
    let max_right = -Infinity;
    let max_overhang = 0;
    for (let i = 0; i < bars.length; i++) {
        const projected = projectSpan(bars[i], domain, span, width_css, min_width_css);
        if (!projected) continue;
        const right = projected.right;
        if (projected.x < prev_x) sorted = false;
        prev_x = projected.x;
        if (right > max_right) max_right = right;
        const overhang = right - width_css;
        if (overhang > max_overhang) max_overhang = overhang;
        items.push({ bar: bars[i], x: projected.x, right });
        prefix_max_right.push(max_right);
    }
    return { items, prefix_max_right, sorted, max_overhang };
}

/**
 * Find the topmost bar (last in draw order) whose projected CSS-pixel box covers `pointer_x`.
 * Compares directly against the projected boxes in CSS pixels so exact starts never drift.
 */
export function findBarAt<T extends TickSpan>(
    index: LaneHitIndex<T>,
    pointer_x: number,
    width_css: number,
    min_width_css = 2,
): T | null {
    const { items, prefix_max_right, sorted } = index;
    if (items.length === 0 || width_css <= 0 || pointer_x < 0 || pointer_x > width_css + min_width_css) return null;
    if (!sorted) {
        for (let i = items.length - 1; i >= 0; i--) {
            const item = items[i];
            if (pointer_x >= item.x && pointer_x < item.right) return item.bar;
        }
        return null;
    }
    // Binary search for the last item whose projected left edge is <= pointer_x.
    let low = 0;
    let high = items.length - 1;
    let start_hi = -1;
    while (low <= high) {
        const mid = (low + high) >> 1;
        if (items[mid].x <= pointer_x) {
            start_hi = mid;
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }
    for (let i = start_hi; i >= 0; i--) {
        if (prefix_max_right[i] <= pointer_x) break;
        if (pointer_x < items[i].right) return items[i].bar;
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
