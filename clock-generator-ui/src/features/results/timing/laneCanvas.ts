import type { ChartPattern } from '@/theme/beltCharts';
import type { SnappedRect } from './timingMarks';

export function traceRoundedRect(ctx: CanvasRenderingContext2D, left: number, top: number, width: number, height: number, radius: number) {
    if (radius > 0 && typeof ctx.roundRect === 'function') {
        ctx.roundRect(left, top, width, height, radius);
    } else if (typeof ctx.rect === 'function') {
        ctx.rect(left, top, width, height);
    }
}

function makePatternTile(ctx: CanvasRenderingContext2D, pattern: Exclude<ChartPattern, 'solid' | 'horizontal'>, track: string, dpr: number): CanvasPattern | null {
    if (typeof document === 'undefined' || typeof ctx.createPattern !== 'function') return null;
    const tile = document.createElement('canvas');
    if (pattern === 'diagonal') {
        const size = Math.max(1, Math.round(7 * dpr));
        tile.width = size;
        tile.height = size;
        const tctx = tile.getContext('2d');
        if (tctx) {
            tctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            tctx.fillStyle = track;
            tctx.fillRect(5, 0, 2, 7);
        }
        const created = ctx.createPattern(tile, 'repeat');
        if (created && typeof DOMMatrix !== 'undefined' && typeof created.setTransform === 'function') {
            created.setTransform(new DOMMatrix().rotate(45));
        }
        return created;
    }
    const size = Math.max(1, Math.round(7 * dpr));
    tile.width = size;
    tile.height = size;
    const tctx = tile.getContext('2d');
    if (tctx) {
        tctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        tctx.fillStyle = track;
        if (typeof tctx.arc === 'function') {
            tctx.beginPath();
            tctx.arc(3.5, 3.5, 1.2, 0, Math.PI * 2);
            tctx.fill();
        } else {
            tctx.fillRect(2.3, 2.3, 2.4, 2.4);
        }
    }
    return ctx.createPattern(tile, 'repeat');
}

export function fillBarShape(ctx: CanvasRenderingContext2D, rect: SnappedRect, radius: number) {
    if (radius > 0 && typeof ctx.roundRect === 'function' && typeof ctx.beginPath === 'function' && typeof ctx.fill === 'function') {
        ctx.beginPath();
        ctx.roundRect(rect.left, rect.top, rect.width, rect.height, radius);
        ctx.fill();
    } else {
        ctx.fillRect(rect.left, rect.top, rect.width, rect.height);
    }
}

export function drawIdleBar(ctx: CanvasRenderingContext2D, rect: SnappedRect, radius: number, color: string, idle_bg: string, dpr: number) {
    const border_px = Math.max(1, Math.round(dpr));
    if (rect.width <= 2 * border_px || rect.height <= 2 * border_px) {
        ctx.fillStyle = color;
        fillBarShape(ctx, rect, radius);
        return;
    }
    const stripe_w = Math.max(1, Math.round(dpr));
    const stripe_step = Math.max(1, Math.round(4 * dpr));
    const has_clip = typeof ctx.save === 'function' && typeof ctx.clip === 'function' && typeof ctx.beginPath === 'function';
    if (has_clip) {
        ctx.save();
        ctx.beginPath();
        traceRoundedRect(ctx, rect.left, rect.top, rect.width, rect.height, radius);
        ctx.clip();
    }
    ctx.fillStyle = idle_bg;
    ctx.fillRect(rect.left, rect.top, rect.width, rect.height);
    ctx.fillStyle = color;
    for (let sx = 0; sx < rect.width; sx += stripe_step) {
        ctx.fillRect(rect.left + sx, rect.top, stripe_w, rect.height);
    }
    if (typeof ctx.fill === 'function' && typeof ctx.beginPath === 'function') {
        const inner_r = Math.max(0, radius - border_px);
        ctx.beginPath();
        traceRoundedRect(ctx, rect.left, rect.top, rect.width, rect.height, radius);
        traceRoundedRect(ctx, rect.left + border_px, rect.top + border_px, rect.width - 2 * border_px, rect.height - 2 * border_px, inner_r);
        ctx.fill('evenodd');
    }
    if (has_clip) ctx.restore();
}

export function drawSolidBar(
    ctx: CanvasRenderingContext2D,
    rect: SnappedRect,
    radius: number,
    color: string,
    pattern: ChartPattern,
    track: string,
    dpr: number,
    patterns: Map<string, CanvasPattern | null>,
) {
    ctx.fillStyle = color;
    fillBarShape(ctx, rect, radius);
    if (pattern === 'solid') return;
    const has_clip = typeof ctx.save === 'function' && typeof ctx.clip === 'function' && typeof ctx.beginPath === 'function';
    if (has_clip) {
        ctx.save();
        ctx.beginPath();
        traceRoundedRect(ctx, rect.left, rect.top, rect.width, rect.height, radius);
        ctx.clip();
    }
    if (pattern === 'horizontal') {
        const step = Math.max(1, Math.round(5 * dpr));
        const offset = Math.max(1, Math.round(4 * dpr));
        const band = Math.max(1, Math.round(dpr));
        ctx.fillStyle = track;
        // CSS `repeating-linear-gradient(0deg, ...)` counts upward from the bottom edge of the bar.
        for (let sy = offset; sy < rect.height; sy += step) {
            ctx.fillRect(rect.left, rect.top + rect.height - sy - band, rect.width, band);
        }
    } else {
        let cached = patterns.get(pattern);
        if (cached === undefined) {
            cached = makePatternTile(ctx, pattern, track, dpr);
            patterns.set(pattern, cached);
        }
        if (cached) {
            ctx.translate?.(rect.left, rect.top);
            ctx.fillStyle = cached;
            ctx.fillRect(0, 0, rect.width, rect.height);
        }
    }
    if (has_clip) ctx.restore();
}

export function readBorderOffsets(element: HTMLDivElement) {
    // `clientLeft`/`clientTop` round to integer CSS pixels, which drifts at 1.25x where a 1px border is 0.8 CSS px.
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(element) : null;
    const parse = (value: string | undefined, fallback: number) => {
        const parsed = value ? parseFloat(value) : NaN;
        return Number.isFinite(parsed) ? parsed : fallback;
    };
    return {
        left: parse(style?.borderLeftWidth, element.clientLeft),
        top: parse(style?.borderTopWidth, element.clientTop),
        right: parse(style?.borderRightWidth, element.clientLeft),
        bottom: parse(style?.borderBottomWidth, element.clientTop),
    };
}
