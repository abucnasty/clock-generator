import { Box, IconButton, Popper, Tooltip, Typography, useTheme } from '@mui/material';
import CompareArrows from '@mui/icons-material/CompareArrows';
import { formatNumberText } from '@/utils/numberText';
import { resolveTimingColor, timingColor } from '@/theme/timingPaint';
import { themeTokens } from '@/theme/runtimeTokens';
import { memo, useEffect, useId, useRef, useState, type ReactNode, type KeyboardEvent } from 'react';
import { findPreviewKey, PRISM_RANKING_MODEL, RANKING_MODEL, type ItemMap, type ItemRef, type RankingModelId } from 'clock-generator/light';
import type { Config, FindPreviewEntry } from 'clock-generator/browser';
import type { ItemChartStyle } from '@/theme/beltCharts';
import { SelectField } from '@/controls/SelectField';
import { makesText, showsWakeUps } from '@/utils/clockSummary';
import { rateVerbs } from '@/utils/targetCounts';
import { strategyNameOf } from '@/utils/strategyNames';
import { outputSwingDetail, outputSwingRailText, outputSwingText, windowCycleTicksOf } from '@/utils/swingCounts';
import {
    LONGER_CHECK_TONE,
    longerCheckDisplayOf,
    prismEstimateAriaText,
    prismEstimateText,
    prismUncertaintyDisplayOf,
    RANKING_MODEL_OPTIONS,
    rankingModelLabel,
    rankingModelNote,
} from '../rankingModelDisplay';
import { ClockStatusMark } from './ClockStatusMark';
import type { ClockTable, ClockTableRow } from './clockTable';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { tiledRows } from '../timing/chartLogic';
import { marksOf } from '../timing/timingMarks';
import { moverRowCount, rowsOf } from '../timing/timingRows';

const MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
const OTHER = 'var(--studio-other)';
const HOVER = 'var(--studio-accent)';
const LABEL_MARGIN = 26;
const FALLBACK_WIDTH = 300;
const MIN_MARK_WIDTH = 1.5;

function useDevicePixelRatio(): number {
    const [dpr, setDpr] = useState(() => (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1));
    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
        let media: MediaQueryList | null = null;
        const update = () => {
            const next = window.devicePixelRatio || 1;
            setDpr(next);
            watch(next);
        };
        const watch = (ratio: number) => {
            try {
                media?.removeEventListener('change', update);
                media = window.matchMedia(`(resolution: ${ratio}dppx)`);
                media.addEventListener('change', update);
            } catch {
                media = null;
            }
        };
        watch(window.devicePixelRatio || 1);
        return () => {
            try { media?.removeEventListener('change', update); } catch { /* ignore */ }
        };
    }, []);
    return dpr;
}

function rowBandOf(row_index: number, row_count: number, height: number, scale: number): { y: number; height: number } {
    const count = Math.max(1, row_count);
    const height_px = Math.max(1, Math.round(height * scale));
    const slot_top = Math.round(row_index * height_px / count);
    const slot_end = Math.round((row_index + 1) * height_px / count);
    const top_px = Math.min(height_px - 1, slot_top);
    const slot_px = Math.max(1, Math.min(height_px, slot_end) - top_px);
    const gap_css = row_count > 12 ? 0.35 : 0.9;
    // Only leave a vertical gap when it is close to a whole device pixel so dense bands stay opaque.
    const gap_px = Math.min(slot_px - 1, Math.floor(gap_css * scale + 0.25));
    const band_px = Math.max(1, slot_px - gap_px);
    return { y: top_px / scale, height: band_px / scale };
}

function makeHatchPattern(ctx: CanvasRenderingContext2D, track: string, scale: number): CanvasPattern | null {
    if (typeof document === 'undefined') return null;
    const tile = document.createElement('canvas');
    tile.width = Math.max(1, Math.round(6 * scale));
    tile.height = Math.max(1, Math.round(6 * scale));
    const hctx = tile.getContext('2d');
    if (hctx) {
        hctx.setTransform(scale, 0, 0, scale, 0, 0);
        hctx.fillStyle = track;
        hctx.fillRect(0, 0, 2, 6);
    }
    const pattern = ctx.createPattern(tile, 'repeat');
    if (pattern && typeof DOMMatrix !== 'undefined' && typeof pattern.setTransform === 'function') {
        pattern.setTransform(new DOMMatrix().rotate(35).scale(1 / scale));
    }
    return pattern;
}

interface PreviewProps {
    alternative: ClockAlternativeView;
    config: Config | null;
    styles: ItemMap<ItemChartStyle>;
    itemLabel(item: ItemRef): string;
    known?: Map<string, ItemRef[]>;
    height: number;
    labels?: boolean;
    fixed_width?: number;
    dpr: number;
    tokens: Readonly<Record<string, string>>;
}

/** A clock's own enable windows, one thin strip per inserter, drawn to a single canvas without retaining rows */
const Preview = memo(function Preview({
    alternative,
    config,
    styles,
    itemLabel,
    known,
    height,
    labels = false,
    fixed_width,
    dpr,
    tokens,
}: PreviewProps) {
    const canvas_ref = useRef<HTMLCanvasElement>(null);
    const [measured_width, setMeasuredWidth] = useState(0);

    useEffect(() => {
        if (fixed_width !== undefined) return;
        const canvas = canvas_ref.current;
        if (!canvas || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(([entry]) => {
            const next = entry.contentRect.width;
            setMeasuredWidth(prev => Math.abs(prev - next) < 0.5 ? prev : next);
        });
        observer.observe(canvas);
        return () => observer.disconnect();
    }, [fixed_width]);

    useEffect(() => {
        const canvas = canvas_ref.current;
        const ctx = canvas?.getContext('2d') ?? null;
        if (!canvas || !ctx) return;

        const period = windowCycleTicksOf(alternative);
        const left = labels ? LABEL_MARGIN : 0;
        const total_width = fixed_width ?? (measured_width > 0 ? measured_width : FALLBACK_WIDTH);
        const plot_width = Math.max(0, total_width - left);
        const scale = dpr > 0 ? dpr : 1;

        canvas.width = Math.max(1, Math.round(total_width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        ctx.setTransform(scale, 0, 0, scale, 0, 0);

        const track = resolveTimingColor('var(--studio-track)', canvas, tokens);
        ctx.fillStyle = track;
        ctx.fillRect(0, 0, total_width, height);

        const domain = { start: 0, end: Math.ceil(period) };
        const rows = tiledRows(rowsOf('windows', config, alternative, styles, null, itemLabel, known), period, domain);
        const pitch = height / Math.max(1, rows.length);
        const muted = labels ? resolveTimingColor('var(--studio-muted)', canvas, tokens) : '';
        const resolved = new Map<string, string>();
        let hatch: CanvasPattern | null = null;

        if (labels) {
            ctx.font = `${Math.min(9.5, pitch)}px ${MONO}`;
            ctx.textBaseline = 'alphabetic';
            ctx.textAlign = 'left';
        }

        for (let r = 0; r < rows.length; r++) {
            const row = rows[r];
            const band = rowBandOf(r, rows.length, height, scale);
            if (labels) {
                ctx.fillStyle = muted;
                ctx.fillText(String(row.number), 3, r * pitch + pitch * 0.78);
            }
            const marks = marksOf({
                bars: row.bars,
                domain,
                span: period,
                width: plot_width,
                device_pixel_ratio: scale,
                min_width: fixed_width !== undefined ? MIN_MARK_WIDTH : MIN_MARK_WIDTH * (total_width / FALLBACK_WIDTH),
                paintOf: bar => timingColor(bar.styles[0].color),
            });
            for (const mark of marks) {
                let fill = resolved.get(mark.paint);
                if (fill === undefined) {
                    fill = resolveTimingColor(mark.paint, canvas, tokens);
                    resolved.set(mark.paint, fill);
                }
                ctx.fillStyle = fill;
                ctx.fillRect(left + mark.x, band.y, mark.width, band.height);
                if (row.note === 'Always on') {
                    hatch ??= makeHatchPattern(ctx, track, scale);
                    if (hatch) {
                        ctx.fillStyle = hatch;
                        ctx.fillRect(left + mark.x, band.y, mark.width, band.height);
                    }
                }
            }
        }
    }, [alternative, config, styles, itemLabel, known, height, labels, fixed_width, measured_width, dpr, tokens]);

    return <canvas ref={canvas_ref} aria-hidden="true" width={fixed_width ?? FALLBACK_WIDTH} height={height}
        style={{ display: 'block', width: fixed_width ?? '100%', height, background: 'var(--studio-track)' }} />;
});

const perMinute = (value: number | null | undefined) => value === null || value === undefined ? '—' : `${Math.round(value)}`;

/** The big preview stands right of the rail, anchored cleanly at the chart rows so header & controls stay clear */
function anchorFor(card: HTMLElement) {
    return {
        getBoundingClientRect: () => {
            const box = card.getBoundingClientRect();
            const rows = document.querySelector('[data-timing-rows]')?.getBoundingClientRect();
            const top = Math.max(box.top, rows ? rows.top + 4 : 0);
            return new DOMRect(box.right, top, 0, box.height);
        },
    };
}

export const ClockRail = memo(function ClockRail({ search, pending, generation_stats, no_clock_reason, find_previews, compact = false, table, ranking_model = RANKING_MODEL.short_name, onRankingModelChange, selected_index, compare_index, recommended_index, onSelect, onCompare, config, styles, itemLabel, known }: {
    table: ClockTable;
    ranking_model?: RankingModelId;
    onRankingModelChange?(model: RankingModelId): void;
    search: ReactNode;
    pending: string[];
    generation_stats?: string | null;
    /** Why the strategy that runs last has no clock on the list */
    no_clock_reason?: string | null;
    find_previews?: FindPreviewEntry[];
    compact?: boolean;
    selected_index: number;
    compare_index: number | null;
    recommended_index: number | null;
    onSelect(index: number): void;
    onCompare?(index: number | null): void;
    config: Config | null;
    styles: ItemMap<ItemChartStyle>;
    itemLabel(item: ItemRef): string;
    known?: Map<string, ItemRef[]>;
}) {
    const theme = useTheme();
    const down = theme.breakpoints.down('md');
    const tokens = themeTokens(theme).studio;
    const dpr = useDevicePixelRatio();
    const model_note_id = useId();
    const is_prism = ranking_model === PRISM_RANKING_MODEL.short_name;
    const { groups, rows: all, uncertainty } = table;
    const [big, setBig] = useState<{ anchor: ReturnType<typeof anchorFor>; clock: ClockTableRow } | null>(null);
    const [swing_tooltip, setSwingTooltip] = useState<string | null>(null);
    const list_ref = useRef<HTMLDivElement>(null);
    const onKeys = (event: KeyboardEvent) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        setBig(null);
        const at = all.findIndex(clock => clock.index === selected_index);
        const next = all[Math.max(0, Math.min(all.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))];
        if (!next || next.index === selected_index) return;
        onSelect(next.index);
        const { key } = next;
        requestAnimationFrame(() => {
            const cards = list_ref.current?.querySelectorAll<HTMLElement>('[data-rail-key]');
            if (cards) Array.from(cards).find(card => card.dataset.railKey === key)?.focus();
        });
    };

    const card = (clock: ClockTableRow) => {
        const { alternative, index, rank, key, status, distinction, listed_name } = clock;
        const selected = index === selected_index;
        const other = index === compare_index;
        const rate = makesText(alternative, alternative.copies).value.replace(/^Makes /, '');
        const swings = outputSwingRailText(alternative);
        const swing_detail = outputSwingDetail(alternative);
        const show_wakeups = showsWakeUps(alternative);
        const wakeups = perMinute(alternative.assessment.wake_ups_per_minute);
        const signals = perMinute(alternative.assessment.signals_per_minute);
        const estimate = is_prism ? prismEstimateText(alternative) : null;
        const longer = longerCheckDisplayOf(alternative);
        const uncertain = is_prism ? prismUncertaintyDisplayOf(uncertainty, index) : null;
        const metric_aria = is_prism
            ? prismEstimateAriaText(alternative)
            : `${show_wakeups ? `${wakeups} wakeups and ` : ''}${signals} signals a minute`;
        const is_recommended = index === recommended_index;
        const tab_stop = selected || (selected_index < 0 && all[0]?.key === key);
        const closeSwingTooltip = () => setSwingTooltip(open => open === key ? null : open);
        return <Box key={key} data-rail-key={key} role="option" aria-selected={selected} tabIndex={tab_stop ? 0 : -1} data-rail-clock={alternative.id}
            aria-label={[
                `Rank ${rank}: ${[listed_name, swing_detail].filter(Boolean).join(', ')}`,
                is_recommended ? 'Recommended' : null,
                status.text,
                `${rateVerbs(alternative.counts).third} ${rate}`,
                metric_aria,
                longer?.aria_text,
                uncertain?.aria_text,
                other ? 'shown as the other clock' : null,
            ].filter(Boolean).join('; ')}
            onClick={event => { setBig(null); if (event.shiftKey && onCompare) onCompare(index === selected_index ? null : index); else onSelect(index); }}
            onKeyDown={event => {
                if ((event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget) {
                    event.preventDefault();
                    setBig(null);
                    if (event.shiftKey && onCompare) onCompare(index === selected_index ? null : index);
                    else onSelect(index);
                }
            }}
            onPointerMove={event => {
                // Keyboard scrolling can move a card under the mouse without moving the pointer.
                if (event.pointerType === 'mouse' && big?.clock !== clock) setBig({ anchor: anchorFor(event.currentTarget), clock });
            }}
            onPointerLeave={() => setBig(null)}
            onFocus={event => {
                if (swing_detail && event.target === event.currentTarget && event.currentTarget.matches(':focus-visible')) setSwingTooltip(key);
            }}
            onBlur={() => { setBig(null); closeSwingTooltip(); }}
            sx={{
                position: 'relative',
                px: 1,
                py: compact ? 0.25 : 0.7,
                borderBottom: '1px solid var(--studio-rule)',
                cursor: 'pointer',
                userSelect: 'none',
                borderLeft: `3px solid ${selected ? HOVER : other ? OTHER : 'transparent'}`,
                bgcolor: selected ? 'color-mix(in srgb, var(--studio-accent) 11%, transparent)' : other ? 'color-mix(in srgb, var(--studio-other) 10%, transparent)' : 'transparent',
                transition: 'background-color 120ms ease, border-color 120ms ease',
                '&:hover': { bgcolor: selected ? 'color-mix(in srgb, var(--studio-accent) 16%, transparent)' : other ? 'color-mix(in srgb, var(--studio-other) 16%, transparent)' : 'color-mix(in srgb, var(--studio-overlay) 4%, transparent)' },
                '&:focus-visible': { outline: `2px solid ${HOVER}`, outlineOffset: -2 },
            }}>
            {/* Rank pill, strategy name, star and inline compare */}
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.65, minWidth: 0 }}>
                <Box component="span" sx={{
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                    minWidth: 19, height: 17, px: 0.4, borderRadius: '3px', flexShrink: 0,
                    fontFamily: MONO, fontWeight: 700, fontSize: 11, lineHeight: 1,
                    bgcolor: selected ? HOVER : other ? OTHER : 'var(--studio-badge)',
                    color: selected || other ? 'var(--studio-on-accent)' : 'var(--studio-label)',
                }}>{rank}</Box>
                <Typography component="span" sx={{ fontWeight: selected ? 700 : 600, fontSize: compact ? 13 : 15, lineHeight: 1.2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: selected ? 'var(--studio-overlay)' : 'var(--studio-text)' }} data-rail-name="">
                    {strategyNameOf(alternative)}
                </Typography>
                {is_recommended && <Typography component="span" aria-hidden="true" sx={{ color: HOVER, fontSize: 12, lineHeight: 1, flexShrink: 0 }} title="Recommended">★</Typography>}
                {swings ? <Tooltip title={swing_detail} describeChild open={swing_tooltip === key}
                    onOpen={() => setSwingTooltip(key)} onClose={closeSwingTooltip}>
                    <Typography component="span" sx={{ ml: 'auto', fontSize: 11, fontFamily: MONO, color: 'var(--studio-quiet)', whiteSpace: 'nowrap', flexShrink: 0 }} data-rail-swings="">
                        {swings.count}<Box component="span" sx={{ fontFamily: (theme) => theme.typography.fontFamily }}>{swings.span}</Box>
                    </Typography>
                </Tooltip> : <Box sx={{ ml: 'auto' }} />}
                {!selected && onCompare && <Tooltip title={other ? 'Stop comparing (Esc)' : 'Compare with the selected clock (or Shift-click)'} placement="left" disableInteractive>
                    <IconButton size="small" aria-label={other ? `Stop comparing ${listed_name}` : `Compare ${listed_name} with the selected clock`} data-rail-compare=""
                        onClick={event => { event.stopPropagation(); setBig(null); onCompare(other ? null : index); }}
                        sx={{
                            p: 0.2, ml: 0.1, flexShrink: 0, borderRadius: '3px',
                            color: other ? OTHER : 'var(--studio-muted)',
                            bgcolor: other ? 'color-mix(in srgb, var(--studio-other) 16%, transparent)' : 'transparent',
                            '&:hover': { color: 'var(--studio-value)', bgcolor: 'color-mix(in srgb, var(--studio-other) 22%, transparent)' },
                        }}>
                        <CompareArrows sx={{ fontSize: 15 }} />
                    </IconButton>
                </Tooltip>}
            </Box>

            {/* What sets it apart from the other clocks of its name, aligned with the name */}
            {distinction !== null && <Typography component="div" title={distinction} data-rail-distinction=""
                sx={{ pl: '24px', mt: compact ? 0 : 0.15, fontSize: compact ? 11 : 12, lineHeight: 1.2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: 'var(--studio-label)' }}>
                {distinction}
            </Typography>}

            {/* Status and rate on left, wakeups and signals on right */}
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 0.5, mt: compact ? 0.2 : 0.35, minWidth: 0 }} data-rail-facts="">
                <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.4, minWidth: 0, '& svg': { fontSize: 13.5 } }}>
                    <ClockStatusMark kind={status.kind} sampled={status.proof?.status === 'sampled'} />
                    <Typography component="span" sx={{ fontWeight: 600, fontSize: 11, lineHeight: 1.2, whiteSpace: 'nowrap', color: 'var(--studio-text)' }} data-rail-status="">{status.text}</Typography>
                    <Typography component="span" sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 11.5, lineHeight: 1.2, whiteSpace: 'nowrap', color: 'var(--studio-label)' }} data-rail-rate="">{rate}</Typography>
                </Box>
                {is_prism ? (
                    <Typography component="span" sx={{ fontFamily: MONO, fontSize: compact ? 11 : 12, fontWeight: 600, letterSpacing: '-0.02em', color: alternative.prism_estimate == null ? 'var(--studio-quiet)' : 'var(--studio-label)', whiteSpace: 'nowrap', lineHeight: 1.2, flexShrink: 0 }} title={alternative.prism_estimate == null ? 'Missing counts for Prism estimate' : 'Estimated game time per tick (one copy)'} data-rail-estimate={alternative.prism_estimate == null ? 'missing' : 'present'}>
                        {estimate}
                    </Typography>
                ) : (
                    <Typography component="span" sx={{ fontFamily: MONO, fontSize: compact ? 11 : 12, letterSpacing: '-0.025em', color: 'var(--studio-quiet)', whiteSpace: 'nowrap', lineHeight: 1.2, flexShrink: 0 }} title={show_wakeups ? 'Wakeups and signals per minute (one copy)' : 'Signals per minute (one copy)'} data-rail-counts="">
                        {show_wakeups && <><span data-rail-wakeups="">{wakeups}</span> wk · </>}{signals} sig/m
                    </Typography>
                )}
            </Box>

            {(longer || uncertain) && <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.4, mt: compact ? 0.25 : 0.4 }}>
                {longer && <Box component="span" data-rail-longer-check={longer.kind} title={longer.detail} sx={{
                    display: 'inline-flex', alignItems: 'center', px: 0.55, py: 0.05, borderRadius: '3px',
                    fontSize: 10.5, fontWeight: 600, lineHeight: 1.35,
                    color: LONGER_CHECK_TONE[longer.kind].color, bgcolor: LONGER_CHECK_TONE[longer.kind].bg, border: `1px solid ${LONGER_CHECK_TONE[longer.kind].border}`,
                }}>
                    {longer.rail_label}
                </Box>}
                {uncertain && <Box component="span" data-rail-uncertainty={uncertain.cause} title={uncertain.header_text} sx={{
                    display: 'inline-flex', alignItems: 'center', px: 0.55, py: 0.05, borderRadius: '3px',
                    fontSize: 10.5, fontWeight: 600, lineHeight: 1.35,
                    color: 'var(--studio-warning)', bgcolor: 'color-mix(in srgb, var(--studio-warning) 12%, transparent)', border: '1px solid color-mix(in srgb, var(--studio-warning) 50%, transparent)',
                }}>
                    {uncertain.rail_label}
                </Box>}
            </Box>}

            {/* Full-width timing waveform preview */}
            <Box sx={{ mt: compact ? 0.3 : 0.45, border: '1px solid var(--studio-rule)', borderRadius: '3px', overflow: 'hidden' }}>
                <Preview alternative={alternative} config={config} styles={styles} itemLabel={itemLabel} known={known}
                    height={compact ? 11 : 16} dpr={dpr} tokens={tokens} />
            </Box>
        </Box>;
    };

    const big_height = big ? Math.min(200, Math.max(64, moverRowCount(config, big.clock.alternative) * 9.5)) : 64;
    const total = all.length;

    // below md the list stands above the selected clock, at most 45% of the screen tall, and scrolls inside
    return <Box sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%', bgcolor: 'var(--studio-rail)', border: '1px solid var(--studio-edge)', borderRadius: '6px', overflow: 'hidden', [down]: { maxHeight: '45vh' } }}>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', px: 1.25, py: 0.6, bgcolor: 'var(--studio-bar)', borderBottom: '1px solid var(--studio-edge)' }}>
            <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75 }}>
                <Typography variant="subtitle2" component="h2" sx={{ fontWeight: 700, color: 'var(--studio-title)', letterSpacing: '0.01em' }}>Clocks</Typography>
                <Box component="span" sx={{ px: 0.6, py: 0.05, borderRadius: '3px', bgcolor: 'var(--studio-rule)', color: 'var(--studio-secondary)', fontFamily: MONO, fontSize: 11, fontWeight: 700 }}>{total}</Box>
            </Box>
            <Typography variant="caption" sx={{ color: 'var(--studio-muted)', fontSize: 11, display: 'none', '@media (pointer: fine)': { display: 'inline' } }}>↑↓ browse · Shift-click compare</Typography>
        </Box>
        {onRankingModelChange && <Box sx={{ px: 1.25, py: 0.75, bgcolor: 'var(--studio-bar)', borderBottom: '1px solid var(--studio-edge)' }} data-ranking-model-bar="">
            <SelectField
                fullWidth
                label="Ranking model"
                value={ranking_model}
                options={RANKING_MODEL_OPTIONS}
                render={rankingModelLabel}
                onChange={onRankingModelChange}
                described_by={model_note_id}
                sx={{
                    '& .MuiSelect-select': { py: 0.45, fontSize: 12.5, fontWeight: 600 },
                    '& label': { fontSize: 13.5, fontWeight: 600 },
                }}
            />
            <Typography id={model_note_id} variant="caption" component="p" data-ranking-model-note=""
                sx={{ m: 0, mt: 0.45, fontSize: 11.5, lineHeight: 1.35, color: 'var(--studio-secondary)' }}>
                {rankingModelNote(ranking_model)}
            </Typography>
        </Box>}
        <Box sx={{ overflowY: 'auto', minHeight: 0, flex: 1 }}>
            {find_previews?.map(preview => <Box key={findPreviewKey(preview.id)} role="status" data-find-preview={preview.reason === undefined ? 'pending' : 'withdrawn'}
                sx={{ px: 1.25, py: 0.75, borderBottom: '1px solid var(--studio-rule)', color: 'var(--studio-text)' }}>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                    {preview.reason === undefined ? 'On rate from one start · other starts and recovery pending' : `Preview withdrawn · ${preview.reason}`}
                </Typography>
                <Typography variant="caption" sx={{ color: 'var(--studio-muted)' }}>
                    {formatNumberText(preview.items_per_second)} per second{preview.copies !== 1 ? ' on one copy' : ''}
                    {preview.copies > 1 && preview.reason === undefined ? ' · other copies pending' : ''}
                </Typography>
            </Box>)}
            <Box ref={list_ref} role="listbox" aria-label="Clocks" onKeyDown={onKeys} data-clock-rail="">
                {groups.map(({ label, clocks }) => <Box key={label} role="group" aria-label={label}>
                    <Box aria-hidden sx={{
                        px: 1.25, py: 0.45, bgcolor: 'var(--studio-head)', color: 'var(--studio-title)', fontSize: 11, fontWeight: 700,
                        lineHeight: 1.3, letterSpacing: '0.05em', textTransform: 'uppercase', borderBottom: '1px solid var(--studio-rule)',
                    }}>{label}</Box>
                    {clocks.map(card)}
                </Box>)}
                {pending.map((name, index) => <Box key={`${index}:${name}`} sx={{ p: 1, fontSize: 13 }}>{name} · Computing…</Box>)}
            </Box>
            {no_clock_reason && <Typography variant="caption" component="p" data-no-clock-reason=""
                sx={{ m: 0, px: 1.25, pt: 0.75, color: 'var(--studio-label)' }}>
                {no_clock_reason}
            </Typography>}
            {generation_stats && <Typography variant="caption" component="p" data-generation-stats=""
                sx={{ m: 0, px: 1.25, py: 0.75, color: 'var(--studio-label)', fontVariantNumeric: 'tabular-nums' }}>
                Generation · {generation_stats}
            </Typography>}
        </Box>
        {search && <Box component="details" sx={{ borderTop: '1px solid var(--studio-frame)', maxHeight: '42%', overflowY: 'auto', flexShrink: 0 }}>
            <Box component="summary" sx={{ py: 0.75, px: 1.25, fontWeight: 700, fontSize: 13, color: 'var(--studio-pulse)', cursor: 'pointer' }}>Deeper search</Box>
            {search}
        </Box>}
        <Popper open={big !== null} anchorEl={big?.anchor} placement="right-start" sx={{ zIndex: 1300, pointerEvents: 'none', [down]: { display: 'none' } }} modifiers={[{ name: 'offset', options: { offset: [0, 10] } }]}>
            {big && <Box sx={{ width: 392, p: 1.25, bgcolor: 'var(--studio-rail)', border: '1px solid var(--studio-strong-edge)', borderTop: `2px solid ${big.clock.index === compare_index ? OTHER : HOVER}`, borderRadius: '6px', boxShadow: '0 14px 36px color-mix(in srgb, var(--studio-shadow) 72%, transparent)' }} data-rail-preview="">
                <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1 }}>
                    <Typography variant="body2" sx={{ fontWeight: 700, color: 'var(--studio-title)' }}>#{big.clock.rank} · {big.clock.listed_name}</Typography>
                    <Typography variant="caption" sx={{ fontFamily: MONO, color: 'var(--studio-quiet)', whiteSpace: 'nowrap', flexShrink: 0 }}>
                        {[outputSwingText(big.clock.alternative), `${formatNumberText(windowCycleTicksOf(big.clock.alternative))} ticks`].filter(Boolean).join(' · ')}
                    </Typography>
                </Box>
                <Typography variant="caption" sx={{ color: 'var(--studio-quiet)', display: 'block', mt: 0.25, mb: 0.75 }}>
                    Enable windows over one period · one row per inserter
                </Typography>
                <Box sx={{ border: '1px solid var(--studio-rule)', borderRadius: '4px', overflow: 'hidden' }}>
                    <Preview alternative={big.clock.alternative} config={config} styles={styles} itemLabel={itemLabel} known={known}
                        height={big_height} labels fixed_width={370} dpr={dpr} tokens={tokens} />
                </Box>
            </Box>}
        </Popper>
    </Box>;
});
