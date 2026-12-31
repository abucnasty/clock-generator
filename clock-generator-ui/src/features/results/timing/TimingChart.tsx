import { useGameNames } from '@/hooks/useGameNames';
import { Box, ButtonBase, Tooltip, Typography, useTheme } from '@mui/material';
import ChevronRight from '@mui/icons-material/ChevronRight';
import ExpandMore from '@mui/icons-material/ExpandMore';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { mixTimingColors, resolveTimingColor, timingColor, timingColorWithAlpha, UNRECORDED_PAINT } from '@/theme/timingPaint';
import { themeTokens } from '@/theme/runtimeTokens';
import { useDevicePixelRatio } from '@/hooks/useDevicePixelRatio';
import type { ChartPattern } from '@/theme/beltCharts';
import { ChangeButtons, EnableProfile, type Overview } from './EnableOverview';
import type { Config } from 'clock-generator/browser';
import { PLAYHEAD_KEYLINE_SX, tickGridStep, useTickScrub, type TickDomain } from '@/utils/tickScrub';
import { inserterNumbered } from '@/utils/inserterMetadata';
import { InserterChipIcon } from '@/components/NoteLine';
import { TickScrubberRuler } from './TickScrubberRuler';
import { FactorioIcon, ItemIcon } from '@/controls/FactorioIcon';
import { GameName } from '@/controls/GameName';
import { createLaneHitIndex, findBarAt, snapLaneBar, type SnappedRect } from './timingMarks';
import { barLabel, rangesText, spansText, timingKey, type End, type RowGroup, type TimingRow, type TimingView } from './timingRows';
import { compareNote, missedText, recordedSwingText, type CompareTags, type Missed } from './chartLogic';

// Covers a 2px minimum-width bar overhang plus a 1px offset and 2px missed-swing outline.
const LANE_BLEED_CSS = 5;

export const OTHER = 'var(--studio-other)';
export const HOVER = 'var(--studio-accent)';
export const MISS = 'var(--studio-miss)';
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

export interface Hover { rows: string[]; ends: string[]; from: 'chart' | 'build' }

/** Grid lines every `step` ticks: drawn on the lane, under its bars */
function Grid({ domain, step }: { domain: TickDomain; step: number }) {
    const marks: number[] = [];
    for (let t = Math.ceil(domain.start / step) * step; t <= domain.end; t += step) marks.push(t);
    const span = domain.end - domain.start;
    return <>{marks.map(mark => <Box key={mark} aria-hidden data-grid-line="" sx={{ position: 'absolute', top: 0, bottom: 0, left: `${((mark - domain.start) / span) * 100}%`, borderLeft: '1px solid var(--studio-grid)', pointerEvents: 'none' }} />)}</>;
}

/** Why a lane is empty, written on it; the paint of an unrecorded lane says that itself, and "Always on" has a mark of its own */
const emptyNoteOf = (row: TimingRow) => row.note === 'Always on' || (row.note === 'Not recorded' && row.recorded_end !== undefined) ? undefined : row.note;

function traceRoundedRect(ctx: CanvasRenderingContext2D, left: number, top: number, width: number, height: number, radius: number) {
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
    const created = ctx.createPattern(tile, 'repeat');
    return created;
}

function fillBarShape(ctx: CanvasRenderingContext2D, rect: SnappedRect, radius: number) {
    if (radius > 0 && typeof ctx.roundRect === 'function' && typeof ctx.beginPath === 'function' && typeof ctx.fill === 'function') {
        ctx.beginPath();
        ctx.roundRect(rect.left, rect.top, rect.width, rect.height, radius);
        ctx.fill();
    } else {
        ctx.fillRect(rect.left, rect.top, rect.width, rect.height);
    }
}

function drawIdleBar(ctx: CanvasRenderingContext2D, rect: SnappedRect, radius: number, color: string, idle_bg: string, dpr: number) {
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

function drawSolidBar(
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

function Lane({ row, domain, height, mode, missed, hovered, onSeek, label, title, step, scroll_root, layout_key, dpr, tokens }: {
    row: TimingRow; domain: TickDomain; height: number; mode: 'fill' | 'outline' | 'ghost';
    missed?: boolean; hovered?: boolean; onSeek?(tick: number): void; label: string; title?: string; step: number;
    scroll_root: HTMLDivElement | null; layout_key: number; dpr: number; tokens: Readonly<Record<string, string>>;
}) {
    const span = domain.end - domain.start;
    const x = (value: number) => `${((value - domain.start) / span) * 100}%`;
    const unrecorded_from = row.recorded_end !== undefined && row.recorded_end < domain.end ? Math.max(row.recorded_end, domain.start) : null;
    const inset = mode === 'fill' ? 3 : 1;
    // CSS `box-sizing: border-box` keeps a 2px dashed outline at least 4px wide/tall.
    const min_width_css = mode === 'outline' ? 4 : 2;
    const scrub = useTickScrub(domain, onSeek);
    const down = useTheme().breakpoints.down('md');
    const lane_ref = useRef<HTMLDivElement | null>(null);
    const canvas_ref = useRef<HTMLCanvasElement | null>(null);
    const device_box_ref = useRef<{ width: number; height: number } | null>(null);
    const [lane_el, setLaneEl] = useState<HTMLDivElement | null>(null);
    const [canvas_el, setCanvasEl] = useState<HTMLCanvasElement | null>(null);
    const bindLane = useCallback((node: HTMLDivElement | null) => {
        if (node !== lane_ref.current) device_box_ref.current = null;
        lane_ref.current = node;
        setLaneEl(node);
    }, []);
    const bindCanvas = useCallback((node: HTMLCanvasElement | null) => { canvas_ref.current = node; setCanvasEl(node); }, []);
    const [in_view, setInView] = useState(() => typeof IntersectionObserver === 'undefined');
    const [resize_count, setResizeCount] = useState(0);
    const [restore_count, setRestoreCount] = useState(0);
    const [pointer_x, setPointerX] = useState<number | null>(null);
    const [lane_width, setLaneWidth] = useState(0);

    const readInnerWidth = useCallback((element: HTMLDivElement) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 ? Math.max(0, rect.width - element.clientLeft * 2) : element.clientWidth;
    }, []);

    useEffect(() => {
        if (!lane_el || typeof IntersectionObserver === 'undefined') return;
        const observer = new IntersectionObserver(
            entries => {
                const entry = entries[entries.length - 1];
                if (entry) setInView(entry.isIntersecting);
            },
            { root: scroll_root, rootMargin: '100% 0px' },
        );
        observer.observe(lane_el);
        return () => observer.disconnect();
    }, [lane_el, scroll_root]);

    useEffect(() => {
        if (!lane_el || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(entries => {
            const entry = entries[entries.length - 1];
            const dev = entry?.devicePixelContentBoxSize?.[0];
            if (dev && dev.inlineSize > 0 && dev.blockSize > 0) {
                device_box_ref.current = { width: dev.inlineSize, height: dev.blockSize };
            } else {
                device_box_ref.current = null;
            }
            setLaneWidth(readInnerWidth(lane_el));
            setResizeCount(count => count + 1);
        });
        try {
            observer.observe(lane_el, { box: 'device-pixel-content-box' });
        } catch {
            observer.observe(lane_el);
        }
        return () => observer.disconnect();
    }, [lane_el, readInnerWidth]);

    useEffect(() => {
        const onWindowResize = () => {
            if (lane_ref.current) setLaneWidth(readInnerWidth(lane_ref.current));
            setResizeCount(count => count + 1);
        };
        window.addEventListener('resize', onWindowResize);
        return () => window.removeEventListener('resize', onWindowResize);
    }, [readInnerWidth]);

    useEffect(() => {
        if (!canvas_el) return;
        const onRestored = () => { setRestoreCount(count => count + 1); };
        canvas_el.addEventListener('contextrestored', onRestored);
        return () => {
            canvas_el.removeEventListener('contextrestored', onRestored);
        };
    }, [canvas_el]);

    useEffect(() => {
        const canvas = canvas_ref.current;
        const element = lane_ref.current;
        if (!canvas || !element) return;
        if (!in_view) {
            if (canvas.width !== 0) canvas.width = 0;
            if (canvas.height !== 0) canvas.height = 0;
            return;
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const rect = element.getBoundingClientRect();
        const border_x = element.clientLeft;
        const border_y = element.clientTop;
        const origin_x = rect.left + border_x;
        const origin_y = rect.top + border_y;
        // Prefer exact fractional border-box minus borders over integer clientWidth/clientHeight.
        const inner_w = rect.width > 0 ? Math.max(0, rect.width - border_x * 2) : element.clientWidth;
        const inner_h = rect.height > 0 ? Math.max(0, rect.height - border_y * 2) : element.clientHeight;
        const scale = dpr > 0 ? dpr : 1;

        if (inner_w <= 0 || inner_h <= 0 || span <= 0) {
            canvas.width = 0;
            canvas.height = 0;
            return;
        }

        const bleed = Math.ceil(LANE_BLEED_CSS * scale);
        const device_box = device_box_ref.current;
        const origin_dev_x = Math.round(origin_x * scale);
        const origin_dev_y = Math.round(origin_y * scale);
        const inner_canvas_w = device_box && device_box.width > 0
            ? device_box.width
            : Math.max(1, Math.round((origin_x + inner_w) * scale) - origin_dev_x);
        const inner_canvas_h = device_box && device_box.height > 0
            ? device_box.height
            : Math.max(1, Math.round((origin_y + inner_h) * scale) - origin_dev_y);
        const canvas_w = inner_canvas_w + bleed * 2;
        const canvas_h = inner_canvas_h + bleed * 2;
        canvas.width = canvas_w;
        canvas.height = canvas_h;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        if (typeof ctx.clearRect === 'function') ctx.clearRect(0, 0, canvas_w, canvas_h);

        const track = resolveTimingColor('var(--studio-track)', element, tokens);
        const other_color = resolveTimingColor('var(--studio-other)', element, tokens);
        const miss_color = resolveTimingColor('var(--studio-miss)', element, tokens);
        const other_fill = timingColorWithAlpha(other_color, 0.08);
        const resolved = new Map<string, string>();
        const idle_bgs = new Map<string, string>();
        const patterns = new Map<string, CanvasPattern | null>();
        const resolveColor = (raw: string) => {
            const css_var = timingColor(raw);
            let value = resolved.get(css_var);
            if (value === undefined) {
                value = resolveTimingColor(css_var, element, tokens);
                resolved.set(css_var, value);
            }
            return value;
        };

        for (let i = 0; i < row.bars.length; i++) {
            const bar = row.bars[i];
            const raw_snapped = snapLaneBar(bar, domain, span, inner_w, inner_h, inset, origin_x, origin_y, scale, min_width_css);
            if (!raw_snapped) continue;
            const snapped: SnappedRect = {
                left: raw_snapped.left + bleed,
                top: raw_snapped.top + bleed,
                width: raw_snapped.width,
                height: raw_snapped.height,
            };
            const radius = Math.min(1.5 * scale, snapped.width / 2, snapped.height / 2);

            if (mode === 'outline') {
                const outline_h = Math.max(4 * scale, snapped.height);
                const outline_rect: SnappedRect = { ...snapped, height: outline_h };
                const outline_r = Math.min(1.5 * scale, outline_rect.width / 2, outline_rect.height / 2);
                ctx.fillStyle = other_fill;
                fillBarShape(ctx, outline_rect, outline_r);
                if (typeof ctx.stroke === 'function' && typeof ctx.beginPath === 'function') {
                    ctx.save?.();
                    ctx.setLineDash?.([4 * scale, 3 * scale]);
                    ctx.strokeStyle = other_color;
                    ctx.lineWidth = 2 * scale;
                    const half = scale;
                    const l = outline_rect.left;
                    const t = outline_rect.top;
                    const r = l + outline_rect.width;
                    const b = t + outline_rect.height;
                    const strokeEdge = (x1: number, y1: number, x2: number, y2: number) => {
                        ctx.beginPath();
                        ctx.moveTo?.(x1, y1);
                        ctx.lineTo?.(x2, y2);
                        ctx.stroke();
                    };
                    // Stroke each side independently so dashes align symmetrically on narrow bars.
                    strokeEdge(l, t + half, r, t + half);
                    strokeEdge(l, b - half, r, b - half);
                    strokeEdge(l + half, t, l + half, b);
                    strokeEdge(r - half, t, r - half, b);
                    ctx.restore?.();
                }
                continue;
            }

            const style = bar.styles[0];
            const color = resolveColor(style.color);
            if (bar.idle) {
                let idle_bg = idle_bgs.get(color);
                if (idle_bg === undefined) {
                    idle_bg = mixTimingColors(color, track, 0.2);
                    idle_bgs.set(color, idle_bg);
                }
                drawIdleBar(ctx, snapped, radius, color, idle_bg, scale);
            } else {
                drawSolidBar(ctx, snapped, radius, color, style.pattern, track, scale, patterns);
            }

            if (mode === 'ghost' && typeof ctx.stroke === 'function' && typeof ctx.beginPath === 'function') {
                ctx.save?.();
                ctx.setLineDash?.([4 * scale, 3 * scale]);
                ctx.strokeStyle = other_color;
                ctx.lineWidth = 2 * scale;
                ctx.beginPath();
                ctx.moveTo?.(snapped.left, snapped.top + scale);
                ctx.lineTo?.(snapped.left + snapped.width, snapped.top + scale);
                ctx.stroke();
                ctx.restore?.();
            }

            if (missed && typeof ctx.fill === 'function' && typeof ctx.beginPath === 'function') {
                const offset = scale;
                const thick = 2 * scale;
                const outer_l = snapped.left - offset - thick;
                const outer_t = snapped.top - offset - thick;
                const outer_w = snapped.width + (offset + thick) * 2;
                const outer_h = snapped.height + (offset + thick) * 2;
                const inner_l = snapped.left - offset;
                const inner_t = snapped.top - offset;
                const inner_w_m = snapped.width + offset * 2;
                const inner_h_m = snapped.height + offset * 2;
                ctx.fillStyle = miss_color;
                ctx.beginPath();
                traceRoundedRect(ctx, outer_l, outer_t, outer_w, outer_h, radius + offset + thick);
                traceRoundedRect(ctx, inner_l, inner_t, inner_w_m, inner_h_m, radius + offset);
                ctx.fill('evenodd');
            }
        }
    }, [canvas_el, lane_el, row, domain, span, height, mode, inset, min_width_css, missed, in_view, dpr, tokens, resize_count, restore_count, layout_key]);

    const hit_index = useMemo(
        () => createLaneHitIndex(row.bars, domain, span, lane_width, min_width_css),
        [row.bars, domain, span, lane_width, min_width_css],
    );

    const right_hit_css = hit_index.max_overhang > 0
        ? Math.min(LANE_BLEED_CSS, Math.ceil(hit_index.max_overhang))
        : 0;

    const hovered_title = useMemo(() => {
        if (pointer_x === null || lane_width <= 0) return undefined;
        const bar = findBarAt(hit_index, pointer_x, lane_width, min_width_css);
        return bar ? barLabel(bar, bar.own) : undefined;
    }, [pointer_x, lane_width, hit_index, min_width_css]);

    const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
        scrub?.onPointerMove(event);
        if (!lane_el) return;
        const rect = lane_el.getBoundingClientRect();
        const width_css = rect.width > 0 ? Math.max(0, rect.width - lane_el.clientLeft * 2) : lane_el.clientWidth;
        const next_x = event.clientX - (rect.left + lane_el.clientLeft);
        if (width_css !== lane_width) setLaneWidth(width_css);
        if (next_x !== pointer_x) setPointerX(next_x);
    };

    const detail = useMemo(
        () => [row.note ?? row.bars.map(bar => barLabel(bar, bar.own)).join('; '), title].filter(Boolean).join('; '),
        [row.note, row.bars, title],
    );
    const bleed_scale = dpr > 0 ? dpr : 1;
    const bleed_css = Math.ceil(LANE_BLEED_CSS * bleed_scale) / bleed_scale;
    const lane = <Box ref={bindLane} role="img" aria-label={detail ? `${label}: ${detail}` : label} tabIndex={title ? 0 : undefined}
        style={right_hit_css > 0 ? ({ '--lane-right-hit': `${right_hit_css}px` } as CSSProperties) : undefined}
        {...scrub} onPointerMove={onPointerMove} onPointerLeave={() => setPointerX(null)}
        sx={{
            position: 'relative',
            height,
            bgcolor: mode === 'fill' ? 'var(--studio-track)' : 'transparent',
            border: mode === 'fill' ? '1px solid var(--studio-track-edge)' : undefined,
            borderRadius: mode === 'fill' ? '3px' : undefined,
            cursor: onSeek ? 'crosshair' : undefined,
            touchAction: onSeek ? 'none' : undefined,
            // on a phone the lanes take the whole width: a vertical swipe scrolls the page, a sideways drag scrubs
            ...(onSeek && { [down]: { touchAction: 'pan-y' } }),
            outline: hovered ? `1.5px solid ${HOVER}` : undefined,
            outlineOffset: -1,
            '&:focus-visible': { outline: `2px solid ${HOVER}`, outlineOffset: 1 },
            '&::after': {
                content: '""',
                position: 'absolute',
                top: 0,
                bottom: 0,
                left: '100%',
                width: 'var(--lane-right-hit, 0px)',
            },
        }}>
        {mode === 'fill' && <Grid domain={domain} step={step} />}
        {unrecorded_from !== null && <Box data-unrecorded="" title={`Not recorded: the recording of this clock ends at tick ${row.recorded_end}`}
            sx={{ position: 'absolute', top: 0, bottom: 0, left: x(unrecorded_from), right: 0, background: UNRECORDED_PAINT, borderLeft: '2px solid var(--studio-control)', display: 'flex', alignItems: 'center', overflow: 'hidden', pointerEvents: 'none' }}>
            {height >= 14 && <Typography variant="caption" sx={{ px: 0.75, bgcolor: 'var(--studio-ruler)', color: 'var(--studio-quiet)', fontSize: 11, fontFamily: MONO, whiteSpace: 'nowrap', lineHeight: 1 }}>not recorded</Typography>}
        </Box>}
        <canvas ref={bindCanvas} aria-hidden="true" data-lane-canvas=""
            style={{
                position: 'absolute',
                left: -bleed_css,
                top: -bleed_css,
                width: `calc(100% + ${bleed_css * 2}px)`,
                height: `calc(100% + ${bleed_css * 2}px)`,
                display: 'block',
                pointerEvents: 'none',
            }} />
        <Box aria-hidden data-bar-title="" title={hovered_title}
            sx={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 'calc(0px - var(--lane-right-hit, 0px))' }} />
        <Box aria-hidden sx={{
            position: 'absolute', top: -2, bottom: -2, left: 'var(--playhead)',
            zIndex: 1, ...PLAYHEAD_KEYLINE_SX,
        }} />
    </Box>;
    return title ? <Tooltip title={title} describeChild>{lane}</Tooltip> : lane;
}

function EndIcon({ end }: { end: End }) {
    const name = end.type === 'belt' ? 'turbo-transport-belt' : end.type === 'chest' ? 'steel-chest' : end.type === 'drill' ? 'electric-mining-drill' : end.recipe ?? 'assembling-machine-3';
    return <FactorioIcon name={name} recipe={end.recipe !== undefined} with_quality size={15} alt="" />;
}

export interface LaneChip { belt: number; lane: number; label: string; tone: 'holds' | 'loss' | 'caution' | 'quiet' }
const TONE = {
    holds: { fg: 'var(--studio-holds)', border: 'color-mix(in srgb, var(--studio-success) 45%, transparent)', bg: 'color-mix(in srgb, var(--studio-success) 9%, transparent)' },
    loss: { fg: 'var(--studio-danger)', border: 'color-mix(in srgb, var(--studio-miss) 55%, transparent)', bg: 'color-mix(in srgb, var(--studio-miss) 13%, transparent)' },
    caution: { fg: 'var(--studio-warning)', border: 'color-mix(in srgb, var(--studio-warning) 45%, transparent)', bg: 'color-mix(in srgb, var(--studio-warning) 9%, transparent)' },
    quiet: { fg: 'var(--studio-quiet)', border: 'color-mix(in srgb, var(--studio-quiet) 35%, transparent)', bg: 'color-mix(in srgb, var(--studio-quiet) 6%, transparent)' },
} as const;

interface ChartProps {
    overview: Overview;
    inserters?: Config['inserters'];
    view: TimingView;
    /** The states of the shared lanes, shown on the group headers of their belts */
    lanes?: LaneChip[];
    groups: RowGroup[];
    /** The other clock's rows by id, programmed rows already repeated over the domain */
    other: Map<string, TimingRow> | null;
    other_mode: 'outline' | 'ghost';
    tags: CompareTags | null;
    domain: TickDomain;
    tick: number;
    missed: Map<number, Missed>;
    /** The other clock's missed swings, by inserter */
    missed_b: Map<number, Missed>;
    hover: Hover | null;
    onHover(hover: Hover | null): void;
    open: Set<string>;
    onToggle(key: string): void;
    onSeek(tick: number): void;
    row_height: number;
    /** One column (below md): the row label above its lane, the notes below it */
    stacked?: boolean;
    label_width: number;
    note_width: number;
    legend: ReactNode;
}

/** One unit of the chart: a row, or rows with the same timing folded into one */
interface Unit { key: string; rows: TimingRow[] }

function unitsOf(group: RowGroup, other: Map<string, TimingRow> | null, missed: Map<number, Missed>, missed_b: Map<number, Missed>): Unit[] {
    const units: Unit[] = [];
    const by_key = new Map<string, Unit>();
    for (const row of group.rows) {
        const misses = row.kind === 'inserter' && (missed.has(row.number) || (other !== null && missed_b.has(row.number)));
        const key = misses ? `miss:${row.id}` : `${row.kind}|${timingKey(row)}|${timingKey(other?.get(row.id))}`;
        const unit = by_key.get(key);
        if (unit) unit.rows.push(row);
        else { const created = { key: `${group.key}/${row.id}`, rows: [row] }; by_key.set(key, created); units.push(created); }
    }
    return units;
}

/** One empty list, so the memoized rows see no change between ticks with nothing on */
const NONE_ON: string[] = [];

const KIND_NAME: Record<string, [string, string]> = { inserter: ['Inserter', 'Inserters'], drill: ['Drill', 'Drills'], machine: ['Machine', 'Machines'] };

export function TimingChart({ tick, legend, overview, ...rows }: ChartProps) {
    const { domain, label_width, note_width, stacked } = rows;
    const columns = stacked ? 'minmax(0, 1fr)' : `${label_width}px minmax(0, 1fr) ${note_width}px`;
    const fraction = Math.max(0, Math.min(1, (tick - domain.start) / (domain.end - domain.start)));
    return <Box data-timing-chart="" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}
        style={{ '--playhead': `${fraction * 100}%` } as CSSProperties}>
        {legend}
        <TickScrubberRuler columns={columns} domain={domain} tick={tick} onSeek={rows.onSeek}
            left_controls={<ChangeButtons overview={overview} tick={tick} onSeek={rows.onSeek} />}
            profile={(overview.changes.length > 0 && <EnableProfile changes={overview.changes} start={domain.start} end={domain.end} drills={overview.drills} />) || undefined} />
        <ChartRows {...rows} enabled={overview.current?.on ?? NONE_ON} />
    </Box>;
}

// Between changes only the ruler and CSS playhead move. Keep the lanes and badges mounted.
const ChartRows = memo(function ChartRows(props: Omit<ChartProps, 'tick' | 'legend' | 'overview'> & { enabled: string[] }) {
    const { groups, other, domain, missed, missed_b, hover, onHover, open, onToggle, label_width, note_width, tags, stacked } = props;
    const theme = useTheme();
    const down = theme.breakpoints.down('md');
    const tokens = themeTokens(theme).studio;
    const dpr = useDevicePixelRatio();
    const [scroll_root, setScrollRoot] = useState<HTMLDivElement | null>(null);
    const [measured, setSpace] = useState(0);
    // stacked, the rows take their content height: sizing them from their own height would feed back into itself
    const space = stacked ? 0 : measured;
    useEffect(() => {
        if (!scroll_root) return;
        const observer = new ResizeObserver(([entry]) => setSpace(entry.contentRect.height));
        observer.observe(scroll_root);
        return () => observer.disconnect();
    }, [scroll_root]);
    const show_b = other !== null;
    const lane_home = new Map<string, string>();
    for (const chip of props.lanes ?? []) {
        const home = groups.find(group => group.sources.some(end => end.type === 'belt' && end.id === chip.belt))
            ?? groups.find(group => group.sinks.some(end => end.type === 'belt' && end.id === chip.belt));
        if (home) lane_home.set(`${chip.belt}:${chip.lane}`, home.key);
    }
    const lines = groups.reduce((sum, group) => sum + unitsOf(group, other, missed, missed_b).reduce((count, unit) => count + (unit.rows.length > 1 && open.has(unit.key) ? unit.rows.length + 1 : 1), 0), 0);
    const { plainItemLabel } = useGameNames();
    const heads = groups.filter(group => group.title).length;
    const reasons = groups.reduce((sum, group) => sum + group.rows.filter(row => row.kind === 'inserter' && missed.has(row.number)).length + (show_b ? group.rows.filter(row => row.kind === 'inserter' && missed_b.has(row.number)).length : 0), 0);
    const per = 1 + (show_b ? 0.62 : 0);
    const fit = space > 0 && lines > 0 ? Math.floor((space - heads * 30 - reasons * 64 - lines * (show_b ? 8 : 6)) / (lines * per)) : props.row_height;
    const row_height = Math.min(44, Math.max(props.row_height, fit));
    // After the lanes reach 44px, grow the route headers and separate adjacent groups.
    const spare = Math.max(0, space - heads * 32 - reasons * 64 - lines * (row_height * per + (show_b ? 8 : 6)));
    const extra = heads ? Math.min(20, Math.floor(spare / (heads * 2))) : 0;
    const remaining = Math.max(0, spare - heads * extra * 2);
    const padding = lines ? Math.min(space >= 1000 ? 44 : 32, Math.floor(remaining / (2 * lines))) : 0;
    const group_gap = heads ? Math.min(44, 5 + extra + Math.floor((remaining - lines * padding * 2) / heads)) : 5;
    const columns = stacked ? 'minmax(0, 1fr)' : `${label_width}px minmax(0, 1fr) ${note_width}px`;
    const span = domain.end - domain.start;
    const step = tickGridStep(span);
    const hovered = (row: TimingRow) => hover?.rows.includes(row.id) ?? false;

    return <Box ref={setScrollRoot} data-timing-rows="" sx={{
            overflowY: 'auto', minHeight: 0, flex: 1, px: 1, pb: 0.75, containerType: 'inline-size',
            '@container (max-width: 740px)': {
                '& [data-group-head]': { gap: 0.4 },
                '& [data-group-span]': { fontFamily: 'inherit', fontSize: 11.5 },
                '& [data-group-count], & [data-tick-unit]': { display: 'none' },
                '& [data-lane-chip]': { px: 0.35, gap: 0.25 },
            },
            ...(padding >= 8 && {
                '& [data-row]': { bgcolor: 'var(--studio-ruler)' },
                '& [data-fold]': { minHeight: 38 },
                '& [data-row] .MuiTypography-body2': { fontSize: 14 },
            }),
        }}>
            {groups.map(group => {
                const units = unitsOf(group, other, missed, missed_b);
                const ends = [...group.sources, ...group.sinks].map(end => `${end.type}:${end.id}`);
                const groupHover = () => onHover({ rows: group.rows.map(row => row.id), ends, from: 'chart' });
                const movers = group.rows.filter(row => row.kind !== 'machine');
                const enabled = movers.some(row => props.enabled.includes(row.id));
                const group_pointed = Boolean(hover && group.rows.every(row => hover.rows.includes(row.id)) && hover.ends.length);
                const span_label = spansText(movers.flatMap(row => row.note ? [] : row.bars)) || (movers.length && movers.every(row => row.note === 'Always on') ? 'always on' : movers[0]?.note?.toLowerCase() ?? 'no bars');

                return <Box key={group.key} component="section" aria-label={group.title || 'Inserters'} data-group={group.key} sx={{ mt: group.title ? `${group_gap}px` : 0.65 }}>
                    {group.title && <Box onMouseEnter={groupHover} onMouseLeave={() => onHover(null)} onFocus={groupHover} onBlur={() => onHover(null)} tabIndex={0}
                        data-group-head="" sx={{
                            display: 'flex', alignItems: 'center', gap: 0.7, minHeight: 24 + extra, px: 0.75, py: 0.25, mb: 0.35,
                            bgcolor: group_pointed ? 'color-mix(in srgb, var(--studio-accent) 10%, transparent)' : 'var(--studio-group)',
                            border: '1px solid',
                            borderColor: group_pointed ? 'color-mix(in srgb, var(--studio-accent) 45%, transparent)' : 'var(--studio-rule)',
                            borderLeft: `3px solid ${group_pointed ? HOVER : enabled ? 'var(--studio-pulse)' : 'var(--studio-strong-edge)'}`,
                            borderRadius: '4px',
                            '&:focus-visible': { outline: `2px solid ${HOVER}` },
                            [down]: { flexWrap: 'wrap', rowGap: 0.35 },
                        }}>
                        <Box component="span" sx={{ visibility: enabled ? 'visible' : 'hidden', color: 'var(--studio-pulse)', fontSize: 11, fontWeight: 800 }}>ON</Box>
                        {group.title.includes(' → ') ? <>
                            {group.sources[0] && <EndIcon end={group.sources[0]} />}
                            <Typography variant="body2" sx={{ fontWeight: 700, fontSize: extra >= 10 ? 15 : 13, color: 'var(--studio-title)', whiteSpace: 'nowrap' }}>{group.title.split(' → ')[0]}</Typography>
                            <Typography variant="body2" sx={{ color: 'var(--studio-accent)', fontWeight: 700, fontSize: 12 }}>→</Typography>
                            {group.sinks[0] && <EndIcon end={group.sinks[0]} />}
                            <Typography variant="body2" sx={{ fontWeight: 700, fontSize: extra >= 10 ? 15 : 13, color: 'var(--studio-title)', whiteSpace: 'nowrap' }}>{group.title.split(' → ')[1]}</Typography>
                        </> : <>
                            {group.items.slice(0, 3).map((item, index) => <ItemIcon key={index} item={item} size={15} titled />)}
                            <Typography variant="body2" sx={{ fontWeight: 700, fontSize: extra >= 10 ? 15 : 13, color: 'var(--studio-title)', whiteSpace: 'nowrap' }}>{group.items.length ? group.items.map((item, index) => <span key={index}>{index > 0 && ' + '}
                                {index < 3 ? plainItemLabel(item) : <GameName id={item} icon_size={item.quality === 'normal' ? undefined : 15} />}
                            </span>) : group.title}</Typography>
                        </>}
                        <Typography variant="caption" sx={{ fontFamily: MONO, fontSize: extra >= 10 ? 13 : 11.5, color: 'var(--studio-quiet)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flexShrink: 1, minWidth: 40 }} title={span_label} data-group-span="">
                            · {span_label.startsWith('ticks ') ? <><span data-tick-unit="">ticks </span>{span_label.slice(6)}</> : span_label}<span data-group-count=""> · {movers.length} {movers.length === 1 ? movers[0]?.kind ?? 'inserter' : `${movers[0]?.kind ?? 'inserter'}s`}</span>
                        </Typography>
                        <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, ml: 'auto', flexShrink: 0, [down]: { flexWrap: 'wrap', flexShrink: 1, minWidth: 0 } }}>
                            {(props.lanes ?? []).filter(chip => lane_home.get(`${chip.belt}:${chip.lane}`) === group.key).map(chip => {
                                const t = TONE[chip.tone];
                                return <Box component="span" key={`${chip.belt}-${chip.lane}`} data-lane-chip="" title={`Shared lane check: Belt ${chip.belt}, lane ${chip.lane}`}
                                    sx={{
                                        display: 'inline-flex', alignItems: 'center', gap: 0.4, px: 0.6, py: '1px',
                                        bgcolor: t.bg, border: `1px solid ${t.border}`, borderRadius: '3px',
                                        whiteSpace: 'nowrap', fontSize: 11, lineHeight: 1.4, color: 'var(--studio-detail)',
                                    }}>
                                    <span style={{ fontFamily: MONO, fontWeight: 600 }}>B{chip.belt} L{chip.lane}</span>
                                    <b style={{ color: t.fg }}>{chip.tone === 'holds' ? '✓' : chip.tone === 'loss' ? '✕' : '–'} {chip.label}</b>
                                </Box>;
                            })}
                        </Box>
                    </Box>}
                    {units.map(unit => {
                        const is_open = open.has(unit.key);
                        const shown = unit.rows.length > 1 && is_open ? unit.rows.map(row => ({ key: `${unit.key}/${row.id}`, rows: [row], child: true })) : [{ ...unit, child: false }];
                        return <Box key={unit.key} data-unit={unit.rows.length > 1 ? 'fold' : 'row'}>
                            {unit.rows.length > 1 && is_open && <FoldHead unit={unit} open onToggle={() => onToggle(unit.key)} columns={columns} />}
                            {shown.map(item => {
                                const row = item.rows[0];
                                const miss = row.kind === 'inserter' ? missed.get(row.number) : undefined;
                                const miss_b = show_b && row.kind === 'inserter' ? missed_b.get(row.number) : undefined;
                                const other_row = other?.get(row.id);
                                const ids = item.rows.map(it => it.id);
                                const enter = () => onHover({ rows: ids, ends: row.kind === 'machine' ? [row.id] : [], from: 'chart' });
                                const is_hovered = item.rows.some(hovered);
                                const transfers = props.view === 'transfers';
                                const recording = transfers ? recordedSwingText(row) : '';
                                const other_recording = transfers && other_row ? recordedSwingText(other_row) : '';
                                const note = other_row && tags ? compareNote(props.view, row, other_row, tags) : '';
                                const detail = transfers && other_row && tags ? compareNote(props.view, row, other_row, tags, true) : note;
                                return <Box key={item.key} data-row={ids.join(' ')}>
                                    <Box onMouseEnter={enter} onMouseLeave={() => onHover(null)}
                                        sx={{
                                            display: 'grid', gridTemplateColumns: columns, columnGap: 1, alignItems: 'center', py: `${2 + padding}px`, borderRadius: '3px',
                                            bgcolor: is_hovered ? 'color-mix(in srgb, var(--studio-accent) 9%, transparent)' : undefined,
                                        }}>
                                        {item.rows.length > 1
                                            ? <FoldButton rows={item.rows} open={false} onToggle={() => onToggle(unit.key)} />
                                            : <RowLabel row={row} indent={item.child} inserters={props.inserters} />}
                                        <Box sx={{ position: 'relative' }}>
                                            <Lane row={row} domain={domain} height={row_height} mode="fill" missed={Boolean(miss)} hovered={is_hovered} step={step}
                                                onSeek={props.onSeek} title={recording || undefined}
                                                scroll_root={stacked ? null : scroll_root} layout_key={open.size} dpr={dpr} tokens={tokens}
                                                label={item.rows.map(it => it.label).join(', ')} />
                                            {emptyNoteOf(row) && <Typography variant="caption" sx={{ position: 'absolute', left: 8, top: 3, color: 'var(--studio-quiet)', pointerEvents: 'none', fontFamily: MONO, fontSize: 11 }}>{emptyNoteOf(row)}</Typography>}
                                            {row.note === 'Always on' && <Typography variant="caption" sx={{ position: 'absolute', left: 8, top: 3, color: 'var(--studio-track-label)', fontWeight: 700, fontSize: 11, pointerEvents: 'none', bgcolor: '#1a1a1a', px: 0.5, borderRadius: '2px' }}>Always on</Typography>}
                                            {other_row && <Box sx={{ mt: '2px', position: 'relative' }}><Lane row={other_row} domain={domain} height={Math.round(row_height * 0.6)} mode={props.other_mode} step={step}
                                                title={other_recording || undefined}
                                                scroll_root={stacked ? null : scroll_root} layout_key={open.size} dpr={dpr} tokens={tokens}
                                                label={`${tags?.b ?? 'Other clock'}, ${row.label}`} />
                                                {emptyNoteOf(other_row) && <Typography variant="caption" sx={{ position: 'absolute', left: 8, top: 0, bottom: 0, display: 'flex', alignItems: 'center', color: 'var(--studio-other-text)', pointerEvents: 'none', fontFamily: MONO, fontSize: 10, lineHeight: 1 }}>{emptyNoteOf(other_row)}</Typography>}
                                            </Box>}
                                        </Box>
                                        <Box sx={{ minWidth: 0, pl: (miss || miss_b || note) ? 0.5 : 0, borderLeft: note ? '1px solid var(--studio-rule)' : undefined }}>
                                            {miss && <Typography variant="caption" sx={{ color: MISS, fontWeight: 700, display: 'block', lineHeight: 1.25, fontSize: 11.5 }} data-missed-mark="">{tags ? `${tags.a} ` : ''}{missedText(miss)}</Typography>}
                                            {miss_b && <Typography variant="caption" sx={{ color: OTHER, fontWeight: 700, display: 'block', lineHeight: 1.25, fontSize: 11.5 }} data-missed-mark-b="">{tags?.b} {missedText(miss_b)}</Typography>}
                                            {note && <Typography variant="caption" title={detail} sx={{ color: 'var(--studio-other-text)', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden', lineHeight: 1.25, fontSize: 11.5 }} data-diff="">{note}</Typography>}
                                        </Box>
                                    </Box>
                                    {(row.reason || other_row?.reason) && <AlwaysOnReason text={(row.reason ?? other_row?.reason)!} columns={columns} stacked={stacked}
                                        tag={tags ? [row.reason && tags.a, other_row?.reason && tags.b].filter(Boolean).join(', ') : undefined} />}
                                    {miss && <Reason text={miss.text} color={MISS} tag={tags?.a} columns={columns} stacked={stacked} />}
                                    {miss_b && <Reason text={miss_b.text} color={OTHER} tag={tags?.b} columns={columns} stacked={stacked} />}
                                </Box>;
                            })}
                        </Box>;
                    })}
                </Box>;
            })}
        </Box>;
});

/** Why the clock leaves the inserter on, one quiet line below its lane; `tag` names the clocks it is true for where two are compared */
function AlwaysOnReason({ text, tag, columns, stacked }: { text: string; tag?: string; columns: string; stacked?: boolean }) {
    return <Box sx={{ display: 'grid', gridTemplateColumns: columns, columnGap: 1 }}>
        <span />
        <Typography variant="body2" data-always-on-reason="" sx={{ gridColumn: stacked ? '1 / -1' : '2 / 4', color: 'var(--studio-quiet)', fontSize: 12.5, lineHeight: 1.4 }}>
            {tag && `${tag}: `}{text}
        </Typography>
    </Box>;
}

function Reason({ text, color, tag, columns, stacked }: { text: string; color: string; tag?: string; columns: string; stacked?: boolean }) {
    const is_miss = color === MISS;
    return <Box sx={{ display: 'grid', gridTemplateColumns: columns, columnGap: 1 }}>
        <span />
        <Typography variant="body2" sx={{
            gridColumn: stacked ? '1 / -1' : '2 / 4', color: 'var(--studio-title)', fontSize: 12.5, lineHeight: 1.4,
            border: `1px solid ${is_miss ? 'color-mix(in srgb, var(--studio-miss) 35%, transparent)' : 'color-mix(in srgb, var(--studio-other) 35%, transparent)'}`,
            borderLeft: `3px solid ${color}`,
            borderRadius: '0 4px 4px 0',
            px: 1, py: 0.4, my: 0.35,
            bgcolor: is_miss ? 'color-mix(in srgb, var(--studio-miss) 11%, transparent)' : 'color-mix(in srgb, var(--studio-other) 10%, transparent)',
        }} data-missed-reason={tag ?? ''}>
            {tag && <Box component="b" sx={{ color, mr: 0.5, fontFamily: MONO }}>{tag}:</Box>}{text}
        </Typography>
    </Box>;
}

function RowLabel({ row, indent, inserters }: { row: TimingRow; indent?: boolean; inserters?: Config['inserters'] }) {
    const icon = row.kind === 'machine' ? row.recipe ?? 'assembling-machine-3' : 'electric-mining-drill';
    return <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0, pl: indent ? 2.25 : 0.5 }}>
        {row.kind === 'inserter' ? <InserterChipIcon size={15} value={inserterNumbered(inserters, row.number)} />
            : <FactorioIcon name={icon} recipe={row.kind === 'machine' && row.recipe !== undefined} with_quality size={15} alt="" />}
        <Typography variant="body2" sx={{ whiteSpace: 'nowrap', fontSize: 12.5, fontWeight: 600, color: row.kind === 'machine' ? 'var(--studio-quiet)' : 'var(--studio-text)' }}>{row.label}</Typography>
        {row.items.slice(0, 3).map((item, index) => <ItemIcon key={index} item={item} size={15} titled />)}
    </Box>;
}

function FoldButton({ rows, open, onToggle }: { rows: TimingRow[]; open: boolean; onToggle(): void }) {
    const [, many] = KIND_NAME[rows[0].kind] ?? ['', 'Rows'];
    return <ButtonBase onClick={onToggle} aria-expanded={open} data-fold=""
        sx={{
            justifyContent: 'flex-start', gap: 0.4, px: 0.6, py: 0.25, borderRadius: '4px', minWidth: 0, textAlign: 'left',
            bgcolor: 'var(--studio-band)', border: '1px solid var(--studio-control)', color: 'var(--studio-text)',
            '&:hover': { bgcolor: 'var(--studio-hover)', borderColor: 'var(--studio-detail)' },
            '&:focus-visible': { outline: `2px solid ${HOVER}` },
        }}>
        {open ? <ExpandMore sx={{ fontSize: 16, color: 'var(--studio-quiet)' }} /> : <ChevronRight sx={{ fontSize: 16, color: 'var(--studio-quiet)' }} />}
        <Typography variant="body2" sx={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 12, fontWeight: 600 }} title={`${many} ${rangesText(rows.map(row => row.number))}: ${rows.length} with the same timing`}>
            {many} {rangesText(rows.map(row => row.number))} <Box component="span" sx={{ color: 'var(--studio-muted)', fontWeight: 500, fontFamily: MONO, fontSize: 11 }}>×{rows.length} same timing</Box>
        </Typography>
    </ButtonBase>;
}

function FoldHead({ unit, open, onToggle, columns }: { unit: Unit; open: boolean; onToggle(): void; columns: string }) {
    return <Box sx={{ display: 'grid', gridTemplateColumns: columns, columnGap: 1, py: '2px' }}>
        <FoldButton rows={unit.rows} open={open} onToggle={onToggle} />
        <Typography variant="caption" sx={{ alignSelf: 'center', color: 'var(--studio-muted)', fontSize: 11.5 }}>Opened: one row each, same timing</Typography>
        <span />
    </Box>;
}
