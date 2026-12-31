import { Box, IconButton, Popper, Tooltip, Typography, useTheme } from '@mui/material';
import CompareArrows from '@mui/icons-material/CompareArrows';
import { formatNumberText } from '@/utils/numberText';
import { timingColor } from '@/theme/timingPaint';
import { memo, useId, useMemo, useRef, useState, type ReactNode, type KeyboardEvent } from 'react';
import { findPreviewKey, PRISM_RANKING_MODEL, RANKING_MODEL, type ItemMap, type ItemRef, type RankingModelId } from 'clock-generator/light';
import type { Config, FindPreviewEntry } from 'clock-generator/browser';
import type { ItemChartStyle } from '@/theme/beltCharts';
import { SelectField } from '@/controls/SelectField';
import { makesText, showsWakeUps } from '@/utils/clockSummary';
import { rateVerbs } from '@/utils/targetCounts';
import { strategyNameOf } from '@/utils/strategyNames';
import { outputSwingDetail, outputSwingRailText, outputSwingText, windowCycleTicksOf } from '@/utils/swingCounts';
import {
    longerCheckDisplayOf,
    prismEstimateAriaText,
    prismEstimateText,
    prismUncertaintyDisplayOf,
    RANKING_MODEL_OPTIONS,
    rankingModelLabel,
    rankingModelNote,
    type LongerCheckStatusKind,
} from '../rankingModelDisplay';
import { ClockStatusMark } from './ClockStatusMark';
import type { ClockTable, ClockTableRow } from './clockTable';
import { tiledRows } from '../timing/chartLogic';
import { rowsOf, type TimingRow } from '../timing/timingRows';

const MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
const OTHER = 'var(--studio-other)';
const HOVER = 'var(--studio-accent)';

/** A clock's own enable windows, one thin strip per inserter, over its window cycle */
function Preview({ rows, period, height, labels = false, fixed_width }: { rows: TimingRow[]; period: number; height: number; labels?: boolean; fixed_width?: number }) {
    const hatch = useId();
    const pitch = height / Math.max(1, rows.length);
    const left = labels ? 26 : 0;
    const width = fixed_width ? fixed_width - left : 300;
    return <svg viewBox={`0 0 ${width + left} ${height}`} preserveAspectRatio="none" width={fixed_width ?? '100%'} height={height} aria-hidden style={{ display: 'block', background: 'var(--studio-track)' }}>
        <defs><pattern id={hatch} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
            <rect width="2" height="6" fill="var(--studio-track)" />
        </pattern></defs>
        {rows.map((row, r) => <g key={row.id}>
            {labels && <text x={3} y={r * pitch + pitch * 0.78} fontSize={Math.min(9.5, pitch)} fill="var(--studio-muted)" fontFamily={MONO}>{row.number}</text>}
            {row.bars.map((bar, b) => {
                // a repeat can start before the window cycle or end after it
                const start = Math.max(0, bar.start), end = Math.min(Math.ceil(period), bar.end);
                const x = left + start / period * width, w = Math.max(1.5, (end - start) / period * width);
                const band = Math.max(0.7, pitch - (rows.length > 12 ? 0.35 : 0.9));
                return <g key={b}>
                    <rect x={x} y={r * pitch} width={w} height={band} fill={timingColor(bar.styles[0].color)} />
                    {row.note === 'Always on' && <rect x={x} y={r * pitch} width={w} height={band} fill={`url(#${hatch})`} />}
                </g>;
            })}
        </g>)}
    </svg>;
}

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

const LONGER_CHECK_TONE: Record<LongerCheckStatusKind, { color: string; bg: string; border: string }> = {
    passed: { color: 'var(--studio-holds)', bg: 'color-mix(in srgb, var(--studio-success) 12%, transparent)', border: 'color-mix(in srgb, var(--studio-success) 45%, transparent)' },
    unstable: { color: 'var(--studio-danger)', bg: 'color-mix(in srgb, var(--studio-miss) 12%, transparent)', border: 'color-mix(in srgb, var(--studio-miss) 48%, transparent)' },
    'no-answer': { color: 'var(--studio-warning)', bg: 'color-mix(in srgb, var(--studio-warning) 12%, transparent)', border: 'color-mix(in srgb, var(--studio-warning) 50%, transparent)' },
    unchecked: { color: 'var(--studio-secondary)', bg: 'color-mix(in srgb, var(--studio-quiet) 8%, transparent)', border: 'color-mix(in srgb, var(--studio-quiet) 38%, transparent)' },
};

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
    const down = useTheme().breakpoints.down('md');
    const model_note_id = useId();
    const is_prism = ranking_model === PRISM_RANKING_MODEL.short_name;
    const { groups, rows: all, uncertainty } = table;
    const previews = useMemo(() => new Map(all.map(({ alternative, key }) => {
        const ticks = windowCycleTicksOf(alternative);
        return [key, tiledRows(rowsOf('windows', config, alternative, styles, null, itemLabel, known), ticks, { start: 0, end: Math.ceil(ticks) })];
    })), [all, config, styles, itemLabel, known]);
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
        const rows = previews.get(key) ?? [];
        const closeSwingTooltip = () => setSwingTooltip(open => open === key ? null : open);
        return <Box key={key} data-rail-key={key} role="option" aria-selected={selected} tabIndex={selected ? 0 : -1} data-rail-clock={alternative.id}
            aria-label={[
                `Rank ${rank}: ${[listed_name, swing_detail].filter(Boolean).join(', ')}`,
                status.text,
                `${rateVerbs(alternative.counts).third} ${rate}`,
                metric_aria,
                longer?.aria_text,
                uncertain?.aria_text,
                other ? 'shown as the other clock' : null,
            ].filter(Boolean).join('; ')}
            onClick={event => { setBig(null); if (event.shiftKey && onCompare) onCompare(index === selected_index ? null : index); else onSelect(index); }}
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
                {index === recommended_index && <Typography component="span" sx={{ color: HOVER, fontSize: 12, lineHeight: 1, flexShrink: 0 }} title="Recommended">★</Typography>}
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
                <Preview rows={rows} period={windowCycleTicksOf(alternative)} height={compact ? 11 : 16} />
            </Box>
        </Box>;
    };

    const big_rows = big ? previews.get(big.clock.key) ?? [] : [];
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
                    <Preview rows={big_rows} period={windowCycleTicksOf(big.clock.alternative)} height={Math.min(200, Math.max(64, big_rows.length * 9.5))} labels fixed_width={370} />
                </Box>
            </Box>}
        </Popper>
    </Box>;
});
