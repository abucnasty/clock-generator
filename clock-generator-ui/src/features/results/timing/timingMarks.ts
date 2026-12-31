/** Half-open tick interval [start, end). */
export interface TickSpan {
    start: number;
    end: number;
}

/** Merged mark in CSS pixels along a timing strip, card preview, or chart lane. */
export interface DrawnMark {
    x: number;
    width: number;
    paint: string;
}

export interface MarksInput<T extends TickSpan> {
    bars: readonly T[];
    /** Half-open tick range [start, end) to clip bars to. */
    domain: TickSpan;
    /** Tick span mapped across `width`; defaults to `domain.end - domain.start`. */
    span?: number;
    /** Logical plotting width in CSS pixels. */
    width: number;
    /** Physical pixels per CSS pixel; defaults to 1. */
    device_pixel_ratio?: number;
    /** Minimum visible width of a single mark in CSS pixels; defaults to 0. */
    min_width?: number;
    /** Paint identity used to merge touching or same-pixel neighbours. */
    paintOf(bar: T): string;
}

interface RawMark {
    x: number;
    x1: number;
}

/**
 * Project bars into CSS-pixel marks and merge neighbours of the same paint that
 * overlap, touch, or share a device pixel. Output count per paint is bounded by
 * the width in device pixels rather than the number of input bars.
 */
export function marksOf<T extends TickSpan>({
    bars,
    domain,
    span = domain.end - domain.start,
    width,
    device_pixel_ratio = 1,
    min_width = 0,
    paintOf,
}: MarksInput<T>): DrawnMark[] {
    if (bars.length === 0 || width <= 0 || span <= 0) return [];
    const scale = Number.isFinite(device_pixel_ratio) && device_pixel_ratio > 0 ? device_pixel_ratio : 1;
    const min_w = Math.max(0, min_width);
    const by_paint = new Map<string, { marks: RawMark[]; sorted: boolean }>();

    for (let i = 0; i < bars.length; i++) {
        const bar = bars[i];
        const start = Math.max(domain.start, bar.start);
        const end = Math.min(domain.end, bar.end);
        if (end <= start) continue;
        const x = (start - domain.start) / span * width;
        const w = Math.max(min_w, (end - start) / span * width);
        if (w <= 0) continue;
        const x1 = x + w;
        const paint = paintOf(bar);
        let bucket = by_paint.get(paint);
        if (!bucket) {
            bucket = { marks: [{ x, x1 }], sorted: true };
            by_paint.set(paint, bucket);
            continue;
        }
        const prev = bucket.marks[bucket.marks.length - 1];
        if (x < prev.x) bucket.sorted = false;
        bucket.marks.push({ x, x1 });
    }

    const out: DrawnMark[] = [];
    for (const [paint, bucket] of by_paint) {
        const { marks } = bucket;
        if (!bucket.sorted) marks.sort((a, b) => a.x - b.x || a.x1 - b.x1);
        let cur_x = marks[0].x;
        let cur_x1 = marks[0].x1;
        for (let i = 1; i < marks.length; i++) {
            const next = marks[i];
            if (next.x <= cur_x1 || Math.floor(next.x * scale) < Math.ceil(cur_x1 * scale)) {
                if (next.x1 > cur_x1) cur_x1 = next.x1;
            } else {
                out.push({ x: cur_x, width: cur_x1 - cur_x, paint });
                cur_x = next.x;
                cur_x1 = next.x1;
            }
        }
        out.push({ x: cur_x, width: cur_x1 - cur_x, paint });
    }
    return out;
}
