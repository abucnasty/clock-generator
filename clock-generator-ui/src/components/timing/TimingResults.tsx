import { Box, Button, ButtonBase, Chip, IconButton, ToggleButton, ToggleButtonGroup, Tooltip, Typography, useMediaQuery, useTheme } from '@mui/material';
import { NumberField } from '../NumberField';
import { Cancel, CheckCircle, Close, ExpandLess, ExpandMore, Pause, PlayArrow, RemoveCircleOutline, SkipNext, SkipPrevious } from '@mui/icons-material';
import { HANDS_TEXT } from '../../utils/targetCounts';
import { useHeldOrder } from '../../hooks/useHeldOrder';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isItemRef, type ItemRef } from 'clock-generator/light';
import type { Config, SharedLaneCause } from 'clock-generator/browser';
import type { ClockAlternativeView } from '../../worker/types';
import { useGameNames } from '../../hooks/useGameNames';
import { useTimelineRecording } from '../../hooks/useTimelineRecording';
import { timelineRequestFor } from '../../utils/timelineRequest';
import { makesText, recoversOf, showsWakeUps, signalsText, statusOf, SUMMARY_COPY, wakeUpsText } from '../../utils/clockSummary';
import { UNCLOCKED_RECOVERY_UNAVAILABLE } from '../../utils/rateWarning';
import { nameIdsInText } from '../../utils/gameNames';
import { strategyNameOf } from '../../utils/strategyNames';
import { partitionClockRows } from '../../utils/recommendedClock';
import { testPipelineOf } from '../../utils/testPipeline';
import { MISSED_SWINGS_COPY, textPartsOf } from '../../utils/missedSwings';
import { formatNumberText, secondsText } from '../../utils/numberText';
import { timelineStateLabel, timelineStateStyle } from '../../utils/timelinePresentation';
import type { ItemChartStyle } from '../../theme/beltCharts';
import { timingPaint, UNRECORDED_PAINT } from '../../theme/timingPaint';
import { enableChanges, type EnableChange } from './enableChanges';
import { ChangeButtons, EnableProfile, NextChanges } from './EnableOverview';
import { TickScrubberRuler } from '../TickScrubberRuler';
import { AppDialog } from '../AppDialog';
import { ClockDiagnostics } from '../ClockDiagnostics';
import { ClockStatusMark } from '../ClockStatusMark';
import { GameName } from '../GameName';
import { ItemIcon } from '../ItemIcon';
import { ClockRail } from './ClockRail';
import { LayoutDock } from './LayoutDock';
import { FlowReplay } from '../FlowReplay';
import { SelectField } from '../SelectField';
import type { EntityClickType } from '../ConfigFlowDiagram';
import { DEFAULT_INSPECTION, type TimelineInspection } from '../../utils/timelineInspection';
import { HOVER, MISS, OTHER, TimingChart, type Hover, type LaneChip } from './TimingChart';
import { tiled, type CompareTags, type Missed } from './chartLogic';
import { stateLabelOf, stateTone } from '../../utils/checkedLanes';
import { outputSwingDetail, outputSwingText, shortSwingCount, windowCycleTicksOf } from '../../utils/swingCounts';
import { groupRows, itemStylesOf, knownItemsOf, onAt, rangesText, rowsOf, spansText, VIEW_NAMES, type GroupBy, type TimingRow, type TimingView } from './timingRows';

const n = (value: number) => formatNumberText(value, { maxDecimals: 2 });
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
const GROUP_LABELS: Record<GroupBy, string> = { route: 'Source → sink', item: 'Item', none: 'None' };

/** The missed swings the engine names, by inserter number, each copy kept, with its own sentences */
function missedOf(clock: ClockAlternativeView | undefined): Map<number, Missed> {
    const out = new Map<number, Missed>();
    const cause = clock?.checkedLanes?.cause as SharedLaneCause | undefined | null;
    if (!cause) return out;
    const why = cause.kind === 'join'
        ? MISSED_SWINGS_COPY.joinCaption((cause.headline?.data?.copies ?? []).map(copy => copy.copy), cause.swings?.kind === 'join' ? cause.swings.side_belt : true)
        : cause.cause?.text;
    const text = [cause.headline?.text, why].filter(Boolean).map(part => part!.replace(/\.$/, '')).join('. ') + '.';
    for (const taker of cause.where?.data?.takers ?? []) {
        if (taker.inserter_id <= 0) continue;
        const entry = out.get(taker.inserter_id) ?? { copies: [], text };
        entry.copies.push({ missed: taker.missed, swings: taker.swings, copy: taker.copy });
        out.set(taker.inserter_id, entry);
    }
    return out;
}

const RECOVERS_ICON = {
    yes: <CheckCircle fontSize="inherit" aria-hidden sx={{ color: 'secondary.light' }} />,
    no: <Cancel fontSize="inherit" aria-hidden sx={{ color: 'warning.main' }} />,
    'not-tested': <RemoveCircleOutline fontSize="inherit" aria-hidden sx={{ color: 'text.secondary' }} />,
} as const;

const PANEL = { bgcolor: 'var(--studio-panel)', border: '1px solid var(--studio-frame)', borderRadius: '6px' } as const;
const LABEL = { color: 'var(--studio-secondary)', fontSize: 11, fontWeight: 700, letterSpacing: '0.03em', textTransform: 'uppercase', lineHeight: 1.2, whiteSpace: 'nowrap' } as const;
const VALUE = { fontFamily: MONO, fontWeight: 700, fontSize: 'clamp(14px, 0.9vw, 19px)', lineHeight: 1.3, color: 'var(--studio-overlay)', display: 'inline-flex', alignItems: 'center', gap: 0.5, whiteSpace: 'nowrap' } as const;

interface Side { clock: ClockAlternativeView; tag?: string; color?: string; recommended: boolean }

function recoveryDetail(clock: ClockAlternativeView) {
    const detail = recoversOf(clock).detail;
    return clock.ranking.no_enable_windows === true && detail === SUMMARY_COPY.recoversNotTestedDetail
        ? UNCLOCKED_RECOVERY_UNAVAILABLE : detail;
}

function factValues(clock: ClockAlternativeView) {
    const status = statusOf(clock);
    const recovers = recoversOf(clock);
    const W = windowCycleTicksOf(clock);
    const swings = shortSwingCount(clock.terminalSwingCount, { kind: 'output cycle', ticks: clock.cycleTicks });
    return {
        verdict: <><ClockStatusMark kind={status.kind} sampled={status.proof?.status === 'sampled'} /><span>{status.text}</span>{status.detail && <Box component="span" sx={{ fontWeight: 500, fontSize: 12.5, color: 'var(--studio-label)', ml: 0.25 }}>{status.detail}</Box>}</>,
        swings: clock.assessment.product_kind === 'fluid' ? null : <>{swings.count}{' '}
            <Box component="span" sx={{ fontFamily: (theme) => theme.typography.fontFamily, fontWeight: 500, fontSize: 12, color: 'var(--studio-quiet)' }}>{swings.span}</Box>
        </>,
        rate: makesText(clock, clock.copies).value,
        period: <>{n(W)} ticks <Box component="span" sx={{ fontFamily: 'inherit', fontWeight: 500, fontSize: 12, color: 'var(--studio-quiet)' }}>{secondsText(W)}</Box></>,
        wakeups: showsWakeUps(clock) ? wakeUpsText(clock).value.replace(' a minute', '/min') : null,
        signals: signalsText(clock).value.replace(' a minute', '/min'),
        recovery: <>{RECOVERS_ICON[recovers.kind]}<span>{recovers.value}</span></>,
    };
}

const FACTS: [keyof ReturnType<typeof factValues>, string][] = [
    ['rate', 'Makes, all copies'], ['period', 'Window cycle'], ['wakeups', 'Wakeups, one copy'], ['signals', 'Signals, one copy'], ['recovery', 'Recovery'], ['swings', 'Output swings'],
];

const STATUS_PILL = {
    stable: { bg: 'color-mix(in srgb, var(--studio-success) 13%, transparent)', border: 'color-mix(in srgb, var(--studio-success) 42%, transparent)' },
    'start-dependent': { bg: 'color-mix(in srgb, var(--studio-warning) 12%, transparent)', border: 'color-mix(in srgb, var(--studio-warning) 42%, transparent)' },
    'no-recovery': { bg: 'color-mix(in srgb, var(--studio-warning) 12%, transparent)', border: 'color-mix(in srgb, var(--studio-warning) 42%, transparent)' },
    'no-lane-check': { bg: 'color-mix(in srgb, var(--studio-quiet) 10%, transparent)', border: 'color-mix(in srgb, var(--studio-quiet) 35%, transparent)' },
} as const;

/** The selected clock’s status and facts, with a second value when comparing. */
function ClockHeader({ a, b, showText, onShowText, onInstall, onDiagnostics, diagnosticsAttention, running }: {
    a: Side; b?: Side; showText: boolean; onShowText(): void; onDiagnostics(): void; onInstall?: () => void;
    diagnosticsAttention?: boolean; running: boolean;
}) {
    const va = factValues(a.clock), vb = b ? factValues(b.clock) : null;
    const facts = FACTS.filter(([key]) => va[key] !== null || (vb && vb[key] !== null));
    const name = (side: Side, slot: 'A' | 'B', values: ReturnType<typeof factValues>) => {
        const status = statusOf(side.clock);
        const pill = STATUS_PILL[status.kind as keyof typeof STATUS_PILL] ?? { bg: 'color-mix(in srgb, var(--studio-miss) 13%, transparent)', border: 'color-mix(in srgb, var(--studio-miss) 45%, transparent)' };
        return <Box sx={{ minWidth: 0 }}>
            <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, minWidth: 0, flexWrap: 'wrap' }} data-clock-heading={slot}>
                {side.tag && <Box component="span" sx={{ px: 0.65, py: 0.1, borderRadius: '3px', bgcolor: side.color, color: 'var(--studio-on-accent)', fontFamily: MONO, fontWeight: 800, fontSize: 12, lineHeight: 1.2 }}>{side.tag}</Box>}
                <Typography component={slot === 'A' ? 'h2' : 'span'} sx={{ fontWeight: 700, fontSize: slot === 'A' ? 'clamp(18px, 1.12vw, 24px)' : 16, lineHeight: 1.2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: 'var(--studio-overlay)' }} data-clock-name="">{strategyNameOf(side.clock)}</Typography>
                <Box component="span" data-fact={slot === 'A' ? 'verdict' : undefined} data-fact-b={slot === 'B' ? 'verdict' : undefined}
                    sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.45, px: 0.75, py: 0.15, borderRadius: '4px', bgcolor: pill.bg, border: `1px solid ${pill.border}`, fontWeight: 700, fontSize: 13.5, lineHeight: 1.2, color: 'var(--studio-overlay)', '& svg': { fontSize: 16 } }}>
                    {values.verdict}
                </Box>
                {side.recommended && <Chip size="small" label={running ? '★ Recommended while generating' : '★ Recommended'} variant="outlined" sx={{ color: HOVER, borderColor: 'color-mix(in srgb, var(--studio-accent) 55%, transparent)', bgcolor: 'color-mix(in srgb, var(--studio-accent) 10%, transparent)', height: 22, fontWeight: 700, fontSize: 11.5 }} />}
            </Box>
            {status.proof && <Typography sx={{ fontSize: 12, color: status.proof.status === 'sampled' ? 'var(--studio-warning)' : 'var(--studio-label)' }}>
                {status.proof.text}
            </Typography>}
        </Box>;
    };
    const down = useTheme().breakpoints.down('md');
    const tagOf = (side: Side) => side.tag && <Box component="span" sx={{ color: side.color, fontFamily: MONO, fontWeight: 800, fontSize: 11.5, mr: 0.25 }}>{side.tag}</Box>;
    return <Box component="header" data-clock-header="" data-facts-line="A" sx={{ ...PANEL, borderTop: '3px solid var(--studio-pulse)', overflow: 'hidden', mb: 0.65 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, px: 1.25, py: 0.55, bgcolor: 'var(--studio-head)', borderBottom: '1px solid var(--studio-edge)', minWidth: 0, [down]: { flexDirection: 'column', alignItems: 'stretch' } }}>
            <Box sx={{ display: 'flex', alignItems: 'center', columnGap: 1.25, rowGap: 0.35, flexWrap: 'wrap', flex: 1, minWidth: 0 }}>
                {name(a, 'A', va)}
                {b && vb && <><Typography component="span" sx={{ color: 'var(--studio-muted)', fontSize: 12, fontWeight: 600 }}>vs</Typography>{name(b, 'B', vb)}</>}
            </Box>
            <Box sx={{ display: 'flex', gap: 0.65, flexShrink: 0, [down]: { flexWrap: 'wrap' } }}>
                <Button size="small" variant="outlined" color="inherit" onClick={onDiagnostics} aria-label="Diagnostics"
                    aria-description={diagnosticsAttention ? 'Additional findings' : undefined}
                    title={diagnosticsAttention ? 'Diagnostics — includes fuel or swing-backoff findings' : undefined}
                    sx={{ borderColor: 'var(--studio-control)', py: 0.15, px: 1, gap: 0.6, fontSize: 12 }}>
                    Diagnostics
                    {diagnosticsAttention && <Box component="span" aria-hidden="true" data-diagnostics-indicator=""
                        sx={{ width: 7, height: 7, borderRadius: '50%', bgcolor: 'warning.main' }} />}
                </Button>
                <Button size="small" variant="outlined" color="inherit" onClick={onShowText} aria-expanded={showText} endIcon={showText ? <ExpandLess /> : <ExpandMore />} data-read-as-text=""
                    sx={{ borderColor: 'var(--studio-control)', color: 'var(--studio-text)', py: 0.15, px: 1, fontSize: 12, fontWeight: 600, '&:hover': { borderColor: 'var(--studio-title)', bgcolor: 'color-mix(in srgb, var(--studio-overlay) 6%, transparent)' } }}>
                    Read this as text
                </Button>
                {onInstall && <Button size="small" variant="outlined" color="inherit" onClick={onInstall}
                    sx={{ borderColor: 'var(--studio-control)', color: 'var(--studio-text)', py: 0.15, px: 1, fontSize: 12, fontWeight: 600, '&:hover': { borderColor: 'var(--studio-title)', bgcolor: 'color-mix(in srgb, var(--studio-overlay) 6%, transparent)' } }}>
                    Install guide
                </Button>}
            </Box>
        </Box>
        <Box component="dl" sx={{
            m: 0, display: 'grid', gridTemplateColumns: `repeat(${facts.length}, minmax(max-content, 1fr))`, minWidth: 0, overflowX: 'auto',
            [down]: {
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', overflowX: 'visible',
                '& dd': { whiteSpace: 'normal', flexWrap: 'wrap' },
                '& > :nth-of-type(2n+1)': { borderLeft: 0 },
                '& > :nth-of-type(n+3)': { borderTop: '1px solid var(--studio-rule)' },
            },
        }}>
            {facts.map(([key, label], i) => {
                const aDetail = key === 'swings' ? outputSwingDetail(a.clock) : undefined;
                const bDetail = key === 'swings' && b ? outputSwingDetail(b.clock) : undefined;
                const primary = <Box data-fact={va[key] !== null ? key : undefined} data-header-swings={aDetail ? '' : undefined}
                    tabIndex={aDetail ? 0 : undefined}>
                    <Typography component="dt" sx={LABEL}>{key === 'swings' && a.clock.counts === 'destroyed' ? HANDS_TEXT.column : label}</Typography>
                    {va[key] !== null && <Typography component="dd" title={key === 'recovery' ? recoveryDetail(a.clock) : undefined}
                        sx={{ ...VALUE, m: 0, mt: 0.1 }}>{b && tagOf(a)}{va[key]}</Typography>}
                </Box>;
                const comparison = vb && b && vb[key] !== null && <Typography component="dd" data-fact-b={key}
                    tabIndex={bDetail ? 0 : undefined} title={key === 'recovery' ? recoveryDetail(b.clock) : undefined}
                    sx={{ ...VALUE, m: 0, mt: 0.1, fontSize: 13.5, color: 'var(--studio-other-value)' }}>{tagOf(b)}{vb[key]}</Typography>;
                return <Box key={key} sx={{ px: 1.15, py: 0.45, borderLeft: i ? '1px solid var(--studio-rule)' : undefined, minWidth: 0 }}>
                    {aDetail ? <Tooltip title={aDetail} describeChild>{primary}</Tooltip> : primary}
                    {comparison && (bDetail ? <Tooltip title={bDetail} describeChild>{comparison}</Tooltip> : comparison)}
                </Box>;
            })}
        </Box>
    </Box>;
}

function useWide() {
    return useMediaQuery('(min-width: 1600px)', { noSsr: true });
}

interface TimingResultsProps {
    alternatives: ClockAlternativeView[];
    selectedIndex: number;
    onSelect(index: number): void;
    recommendedIndex: number | null;
    config: Config | null;
    running: boolean;
    details: ReactNode;
    diagnosticsAttention?: boolean;
    search: ReactNode;
    pending: string[];
    generationStats?: string | null;
    findPreviews?: import('clock-generator/browser').FindPreviewEntry[];
    onInstall?: () => void;
}

const swatch = (background: string, extra: object = {}) => <Box sx={{ width: 18, height: 10, borderRadius: '2px', background, flexShrink: 0, ...extra }} />;

/** The selected clock’s shared timeline and build layout, with an optional comparison clock. */
export function TimingResults(props: TimingResultsProps) {
    const { alternatives, selectedIndex, config } = props;
    const { itemLabel, names } = useGameNames();
    const wide = useWide();
    // below md (phones and tablets in portrait): one column that scrolls with the page, the build under the timeline
    const theme = useTheme();
    const down = theme.breakpoints.down('md');
    const narrow = useMediaQuery(down, { noSsr: true });
    const short = useMediaQuery('(max-height: 820px)', { noSsr: true });
    const tall = useMediaQuery('(min-height: 1300px)', { noSsr: true });
    const A = alternatives[selectedIndex];
    const [compareId, setCompareId] = useState<string | null>(null);
    const compareIndex = compareId === null ? null : alternatives.findIndex(clock => clock.id === compareId);
    const B = compareIndex !== null && compareIndex >= 0 && compareIndex !== selectedIndex ? alternatives[compareIndex] : undefined;
    const [view, setView] = useState<TimingView>('windows');
    const [recordingMode, setRecordingMode] = useState<'clock' | 'plan'>('clock');
    const [groupBy, setGroupBy] = useState<GroupBy>('route');
    const [open, setOpen] = useState<Set<string>>(new Set());
    const [hover, setHover] = useState<Hover | null>(null);
    const [tick, setTickState] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [speed, setSpeed] = useState(1);
    const [diagnostics, setDiagnostics] = useState(false);
    const [showText, setShowText] = useState(false);
    const [buildShown, setBuildShown] = useState(false);
    const [pinned, setPinned] = useState<{ kind: EntityClickType; id: number } | null>(null);
    const [flowInspection, setFlowInspection] = useState<TimelineInspection>({ ...DEFAULT_INSPECTION, view: 'flow', replayTransferScope: 'all' });
    const patchFlow = useCallback((change: Partial<TimelineInspection>) => setFlowInspection(previous => ({ ...previous, ...change })), []);
    const styles = useMemo(() => itemStylesOf(alternatives, config), [alternatives, config]);
    const known = useMemo(() => knownItemsOf(alternatives), [alternatives]);
    const held = useHeldOrder(alternatives, props.running);
    const ranked = useMemo(() => partitionClockRows(alternatives, { held, isStable: clock => statusOf(clock).kind === 'stable' }), [alternatives, held]);
    const rankOf = (index: number | null) => [...ranked.stable, ...ranked.unstable].find(clock => clock.index === index)?.rank;

    const isFlow = view === 'flow';
    const recordingChoice = view === 'activity' || isFlow;
    const mode = recordingChoice ? recordingMode : 'clock';
    const requestA = useMemo(() => A ? timelineRequestFor(config, A, mode) : null, [config, A, mode]);
    const { data: recA, error: recordingErrorA } = useTimelineRecording(requestA);
    const requestB = useMemo(() => B ? timelineRequestFor(config, B, mode) : null, [config, B, mode]);
    const { data: recB, error: recordingErrorB } = useTimelineRecording(requestB);

    const WA = Math.max(1, Math.ceil(A?.simulationDurationTicks ?? 1));
    const WB = Math.max(1, Math.ceil(B?.simulationDurationTicks ?? WA));
    const end = isFlow
        ? Math.max(recA ? recA.end_tick + 1 : WA, B ? (recB ? recB.end_tick + 1 : WB) : 0)
        : B ? Math.max(WA, WB) : WA;
    const longestTickTime = useMemo(() => secondsText(end - 1, { fixedDecimals: true }), [end]);
    const cycle = A?.cycleTicks && A.cycleTicks < A.simulationDurationTicks ? A.cycleTicks : WA;
    const cycleIndex = view === 'cycles' ? Math.floor(Math.min(tick, end - 1) / cycle) : 0;
    const start = cycleIndex * cycle;
    const stop = view === 'cycles' ? Math.min(end, start + cycle) : end;
    const domain = useMemo(() => ({ start: Math.floor(start), end: Math.ceil(stop) }), [start, stop]);

    const dataView = view === 'cycles' || view === 'flow' ? 'windows' : view;
    const rowsA = useMemo(() => {
        if (!A) return [];
        return rowsOf(dataView, config, A, styles, recA, itemLabel, known).map(row => row.repeats ? { ...row, bars: tiled(row.bars, WA, domain) } : row);
    }, [A, dataView, config, styles, recA, itemLabel, known, WA, domain]);
    const rowsB = useMemo(() => {
        if (!B) return null;
        return new Map(rowsOf(dataView, config, B, styles, recB, itemLabel, known).map(row => [row.id, (row.repeats ? { ...row, bars: tiled(row.bars, WB, domain) } : row) as TimingRow]));
    }, [B, dataView, config, styles, recB, itemLabel, known, WB, domain]);
    const groups = useMemo(() => groupRows(rowsA, groupBy, itemLabel), [rowsA, groupBy, itemLabel]);
    const missed = useMemo(() => missedOf(A), [A]);
    const missedB = useMemo(() => missedOf(B), [B]);

    const setTick = useCallback((value: number) => setTickState(Math.max(0, Math.min(end - 1, Math.round(value)))), [end]);
    const pos = useRef(0);
    const published = useRef(0);
    const transportRef = useRef<HTMLDivElement>(null);
    useEffect(() => { if (tick !== published.current) { pos.current = tick; published.current = tick; } }, [tick]);
    useEffect(() => {
        if (!playing) return;
        const origin = { time: performance.now(), tick: pos.current };
        let frame = 0;
        const step = (time: number) => {
            const t = origin.tick + Math.max(0, time - origin.time) * 60 * speed / 1000;
            pos.current = t;
            const shown = Math.floor(t) % end;
            if (shown !== published.current) { published.current = shown; setTickState(shown); }
            if (transportRef.current) transportRef.current.dataset.played = (t - origin.tick).toFixed(2);
            frame = requestAnimationFrame(step);
        };
        frame = requestAnimationFrame(step);
        return () => cancelAnimationFrame(frame);
    }, [playing, speed, end]);
    if (tick >= end && tick !== 0) setTickState(0);

    useEffect(() => {
        const keys = (event: KeyboardEvent) => {
            const target = event.target as HTMLElement;
            if (event.defaultPrevented || document.querySelector('[role="dialog"]')) return;
            if (event.key === 'Escape' && compareId !== null && !target.closest('.MuiPopover-root,[role="menu"]')) { setCompareId(null); return; }
            if (target.closest('input,textarea,[role="combobox"],[role="listbox"] input')) return;
            if (event.key === ' ' && !target.closest('button,summary,a[href],[role="option"],[role="button"]')) { event.preventDefault(); setPlaying(value => !value); }
            if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !target.closest('[role="listbox"],[role="menu"],[role="group"]')) {
                event.preventDefault();
                setPlaying(false);
                const by = (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 15 : 1);
                setTickState(value => ((value + by) % end + end) % end);
            }
        };
        window.addEventListener('keydown', keys);
        return () => window.removeEventListener('keydown', keys);
    }, [compareId, end]);

    const changes = useMemo(() => A ? enableChanges(rowsA.filter(row => row.kind === 'inserter').map(row => row.number),
        A.clockWindows, A.simulationDurationTicks, domain) : [], [A, domain, rowsA]);
    const pin = useCallback((entity: typeof pinned) => { setPinned(entity); setHover(null); }, [setPinned, setHover]);
    const selectClock = useCallback((index: number) => {
        props.onSelect(index);
        if (alternatives[index]?.id === compareId) setCompareId(null);
    }, [props, alternatives, compareId]);
    const compareClock = useCallback((index: number | null) => setCompareId(index === null ? null : alternatives[index]?.id ?? null), [alternatives]);
    const toggle = useCallback((key: string) => setOpen(previous => {
        const next = new Set(previous);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
    }), [setOpen]);
    const seek = useCallback((value: number) => { setPlaying(false); setTick(value); }, [setTick, setPlaying]);
    const rankA = rankOf(selectedIndex), rankB = rankOf(compareIndex);
    const tags = useMemo<CompareTags | null>(() => B ? { a: `#${rankA}`, b: `#${rankB}`, periodA: WA, periodB: WB } : null, [B, rankA, rankB, WA, WB]);
    const lanes = useMemo<LaneChip[]>(() => (A?.checkedLanes?.rows ?? []).map(row => ({
        belt: row.belt_id, lane: row.lane, label: stateLabelOf(row, A.copies === 1), tone: stateTone(row.state),
    })), [A]);
    const tests = useMemo(() => A ? testPipelineOf(A, itemLabel) : [], [A, itemLabel]);
    const header = useMemo(() => A && <ClockHeader a={{ clock: A, tag: tags?.a, color: HOVER, recommended: selectedIndex === props.recommendedIndex }}
                b={B ? { clock: B, tag: tags?.b, color: OTHER, recommended: compareIndex === props.recommendedIndex } : undefined}
                onDiagnostics={() => { setPlaying(false); setDiagnostics(true); }}
                diagnosticsAttention={props.diagnosticsAttention} running={props.running}
                showText={showText} onShowText={() => setShowText(!showText)} onInstall={props.onInstall} />,
        [A, B, compareIndex, selectedIndex, props.recommendedIndex, props.onInstall, props.diagnosticsAttention, props.running, tags, showText, setPlaying, setDiagnostics, setShowText]);
    if (!A) return null;
    const current = changes.reduce<EnableChange | undefined>((prev, change) => change.tick <= tick ? change : prev, undefined);
    const overview = { changes, current, tag: tags?.a };
    const onNow = current?.on ?? [];
    const pinnedHover: Hover | null = pinned ? { rows: pinned.kind === 'inserter' ? [`inserter:${pinned.id}`] : (config?.inserters ?? []).flatMap((inserter, index) => [inserter.source, inserter.sink].some(end => end.type === pinned.kind && end.id === pinned.id) ? [`inserter:${inserter.id ?? index + 1}`] : []), ends: [`${pinned.kind}:${pinned.id}`], from: 'build' } : null;
    const alwaysOn = onNow.filter(number => A.clockWindows[`inserter:${number}`] === undefined);
    const onNowB = B ? onAt(config, B, tick) : [];
    const failing = tests.filter(box => box.state === 'failed' || box.state === 'error');
    const failingB = B ? testPipelineOf(B, itemLabel).filter(box => box.state === 'failed' || box.state === 'error') : [];
    const unstableNote = (clock: ClockAlternativeView) => clock.insights.find(insight => insight.id === 'unstable')?.what;
    const cause = A.checkedLanes?.cause as SharedLaneCause | undefined | null;
    const textParts = showText ? [
        ...(cause ? textPartsOf(cause) : []),
        ...tests.flatMap(box => [ `${box.name}: ${box.result}. ${box.detail}`, ...(box.counts ?? [])]),
        ...(recoveryDetail(A) === UNCLOCKED_RECOVERY_UNAVAILABLE ? [UNCLOCKED_RECOVERY_UNAVAILABLE] : []),
        ...A.insights.filter(insight => insight.scope === 'clock').map(insight => `${insight.title}. ${insight.what}${insight.why ? ` ${insight.why}` : ''}`),
    ].map(text => nameIdsInText(names, text)) : [];

    const allRows = [...rowsA, ...(rowsB ? [...rowsB.values()] : [])];
    const shownColors = new Set(allRows.flatMap(row => view === 'activity' ? [] : row.bars).map(bar => bar.styles[0]?.color));
    const shownItems = [...styles.entries()].filter(([, style]) => shownColors.has(style.color));
    const ghost = view === 'activity' || view === 'cycles';
    const windowsView = view === 'windows' || view === 'cycles';
    const split = windowsView && allRows.some(row => row.bars.some(bar => bar.idle));
    const unrecorded = (view === 'activity' || view === 'transfers') && allRows.some(row => row.recordedEnd !== undefined && row.recordedEnd < domain.end);
    const item = (key: string, style: ItemChartStyle, label: string | ItemRef) => <Box component="li" key={key} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.45 }}>
        {swatch('none', timingPaint(style))}
        {isItemRef(label) && <ItemIcon item={label} size={13} alt="" />}
        <Typography variant="caption" sx={{ color: 'var(--studio-label)', fontSize: 11.5 }}>
            {isItemRef(label) ? <GameName id={label} withQualityPip /> : label}
        </Typography>
    </Box>;
    const sample = shownItems[0]?.[1];
    const legend = <Box component="ul" aria-label={view === 'activity' ? 'State legend' : 'Item legend'} sx={{
        listStyle: 'none', m: 0, px: 1.15, py: 0.4, bgcolor: 'var(--studio-ruler)', borderBottom: '1px solid var(--studio-rule)',
        display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.25,
    }} data-legend="">
        {view === 'activity'
            ? [...new Set([...(recA?.entities ?? []), ...(recB?.entities ?? [])].filter(entity => entity.type === 'inserter' || entity.type === 'machine' || entity.type === 'drill').flatMap(entity => entity.signals.find(signal => signal.id === 'state')?.values.filter((value): value is string => !isItemRef(value) && typeof value === 'string') ?? []))].map(state =>
                item(state, timelineStateStyle(state), timelineStateLabel(state)))
            : <>
                {shownItems.map(([ref, style], index) => item(`item-${index}`, style, ref))}
                {windowsView && sample && <Box component="li" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.45 }} data-legend-enabled="">
                    {swatch('none', timingPaint(sample))}{split && swatch('none', timingPaint(sample, true))}
                    <Typography variant="caption" sx={{ color: 'var(--studio-quiet)', fontSize: 11.5 }}>
                        <b style={{ color: 'var(--studio-detail)' }}>Window</b>{split ? ': solid swing, striped idle' : ''} (repeats)
                    </Typography>
                </Box>}
                {view === 'transfers' && shownItems.length > 0 && <Box component="li" data-legend-recorded="" title="Pickup to drop across one window cycle">
                    <Typography variant="caption" sx={{ color: 'var(--studio-quiet)', fontSize: 11.5 }}><b style={{ color: 'var(--studio-detail)' }}>Recorded swings</b> (1 window cycle)</Typography>
                </Box>}
                {rowsA.some(row => row.note === 'Always on') && sample && item('always', { ...sample, pattern: 'diagonal' }, 'Always on')}
            </>}
        {unrecorded && <Box component="li" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.45 }} data-legend-unrecorded="">{swatch(UNRECORDED_PAINT, { borderLeft: '2px solid var(--studio-control)' })}<Typography variant="caption" sx={{ color: 'var(--studio-quiet)', fontSize: 11.5 }}>Not recorded</Typography></Box>}
        {B && tags && <Box component="li" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.45 }}>{swatch(ghost ? 'var(--studio-neutral)' : 'transparent', { [ghost ? 'borderTop' : 'border']: `2px dashed ${OTHER}`, boxSizing: 'border-box' })}<Typography variant="caption" sx={{ color: OTHER, fontSize: 11.5, fontWeight: 600 }}>{tags.b} {ghost ? 'ghost' : 'outline'}: {strategyNameOf(B)}</Typography></Box>}
        {(missed.size > 0 || (B && missedB.size > 0)) && <Box component="li" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.45 }}>{swatch('var(--studio-stripe)', { outline: `2px solid ${MISS}` })}<Typography variant="caption" sx={{ color: 'var(--studio-danger)', fontSize: 11.5 }}>misses swings</Typography></Box>}
        {B && tags && WA !== WB && windowsView && <Box component="li"><Typography variant="caption" sx={{ color: 'var(--studio-muted)', fontFamily: MONO, fontSize: 11 }}>{tags.a} {WA}t · {tags.b} {WB}t</Typography></Box>}
    </Box>;

    const tallBuild = (() => {
        const points = [...(config?.machines ?? []), ...(config?.inserters ?? []), ...(config?.chests ?? [])].flatMap(entity => 'position' in entity && entity.position ? [entity.position as { x: number; y: number }] : []);
        if (points.length < 2) return false;
        const span = (key: 'x' | 'y') => Math.max(...points.map(point => point[key])) - Math.min(...points.map(point => point[key]));
        return span('y') > span('x');
    })();
    const dockBeside = narrow ? false : wide || (buildShown && tallBuild);
    const dockUnder = narrow ? buildShown : !wide && buildShown && !tallBuild;
    const dock = () => config && <LayoutDock config={config} install={A.install ?? null} on={onNow} hover={hover} onHover={setHover} pinned={pinned}
        onPin={pin} title="Build · Layout" foldLegend={!wide} />;
    const flowHighlight = hover && hover.from === 'chart' ? hover.rows : undefined;
    const flow = (clock: ClockAlternativeView, recording: typeof recA, error: string | null, tag?: string, color?: string) => {
        const past = recording ? tick > recording.end_tick : false;
        return <Box sx={{ minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', border: tag ? `2px solid ${color}` : undefined, borderRadius: '4px', p: tag ? 0.75 : 0 }} data-flow-clock={tag ?? 'A'}>
            {tag && <Typography variant="subtitle2" sx={{ fontWeight: 700, color, mb: 0.5 }}>{tag}: {strategyNameOf(clock)}</Typography>}
            {past && recording && <Typography variant="body2" role="status" data-flow-unrecorded="" sx={{ mb: 0.5, px: 1, py: 0.25, background: UNRECORDED_PAINT, borderLeft: '2px solid var(--studio-control)' }}>
                <b>Not recorded at tick {tick}.</b> This clock’s recording ends at tick {recording.end_tick} (one window cycle of {clock.simulationDurationTicks} ticks); it shows its last recorded tick.
            </Typography>}
            {recording && config ? <FlowReplay config={config} recording={recording} tick={Math.min(recording.end_tick, tick)} inspection={flowInspection} cycleTicks={clock.cycleTicks}
                onTick={seek} onChange={patchFlow} onInspectActivity={() => setView('activity')} sharedTransport highlight={flowHighlight}
                graphHeight="auto" />
                : <Typography role="status" sx={{ p: 2 }}>{error ?? (config ? 'Recording this clock’s activity…' : 'This recording needs the saved build.')}</Typography>}
        </Box>;
    };
    const flowGroups = isFlow && groups.some(group => group.title) && <Box component="ul" aria-label="Routes, as grouped" data-flow-groups="" sx={{ listStyle: 'none', m: 0, mb: 0.5, px: 1, pt: 0.75, display: 'flex', flexWrap: 'wrap', gap: 0.65 }}>
        {groups.filter(group => group.title).map(group => {
            const ends = [...group.sources, ...group.sinks].map(end => `${end.type}:${end.id}`);
            const point = () => setHover({ rows: group.rows.map(row => row.id), ends, from: 'chart' });
            const pointed = hover?.from === 'chart' && group.rows.every(row => hover.rows.includes(row.id));
            return <Box component="li" key={group.key} sx={{ [down]: { maxWidth: '100%', minWidth: 0 } }}>
                <ButtonBase title={`${group.title} · Inserters ${rangesText(group.rows.map(row => row.number))}`} onMouseEnter={point} onFocus={point} onMouseLeave={() => setHover(null)} onBlur={() => setHover(null)} data-flow-group=""
                    sx={{ px: 0.75, py: 0.25, bgcolor: 'var(--studio-group)', border: 1, borderColor: pointed ? HOVER : 'var(--studio-control)', borderRadius: '4px', gap: 0.5, '&:focus-visible': { outline: `2px solid ${HOVER}` },
                        [down]: { maxWidth: '100%', flexWrap: 'wrap', justifyContent: 'flex-start', textAlign: 'left' } }}>
                    <Typography variant="body2" sx={{ fontWeight: 700, fontSize: 12, whiteSpace: 'nowrap', [down]: { whiteSpace: 'normal' } }}>
                        {groupBy === 'item' && group.items.length ? group.items.map((item, index) => <span key={index}>
                            {index > 0 && ' + '}<GameName id={item} iconSize={15} />
                        </span>) : group.title}
                    </Typography>
                    <Typography variant="caption" sx={{ display: B ? 'none' : 'inline', color: 'var(--studio-quiet)', fontFamily: MONO, fontSize: 11, whiteSpace: 'nowrap', [down]: { whiteSpace: 'normal' } }}>{spansText(group.rows.flatMap(row => row.note ? [] : row.bars), 2) || group.rows[0]?.note?.toLowerCase()} · {group.rows.length === 1 ? 'Inserter' : 'Inserters'} {rangesText(group.rows.map(row => row.number))}</Typography>
                </ButtonBase>
            </Box>;
        })}
    </Box>;

    const transport = <Box ref={transportRef} data-transport="" role="toolbar" aria-label="Timeline controls" sx={{
        ...PANEL, display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.5, px: 0.85, pt: 1.25, pb: 0.55, mb: 0.65,
    }}>
        <ToggleButtonGroup size="small" exclusive value={view} onChange={(_, value: TimingView | null) => value && setView(value)} aria-label="Timeline view"
            sx={{ [down]: { flexWrap: 'wrap', '& .MuiToggleButtonGroup-grouped': { borderLeft: '1px solid var(--studio-control)', ml: 0 } } }}>
            {(Object.keys(VIEW_NAMES) as TimingView[]).map(key => (
                <ToggleButton key={key} value={key} sx={{ py: 0.2, px: 0.65, fontSize: wide ? 13 : 11.5, lineHeight: 1.35, whiteSpace: 'nowrap' }}>
                    {VIEW_NAMES[key]}
                </ToggleButton>
            ))}
        </ToggleButtonGroup>

        <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.35, pl: 0.5, borderLeft: '1px solid var(--studio-edge)', [down]: { flexWrap: 'wrap' } }}>
            <Tooltip title="Step back one tick (←)" disableInteractive>
                <IconButton size="small" aria-label="Step back one tick" onClick={() => { setPlaying(false); setTick(tick - 1 < 0 ? end - 1 : tick - 1); }} sx={{ p: 0.35, color: 'var(--studio-label)' }}>
                    <SkipPrevious sx={{ fontSize: 18 }} />
                </IconButton>
            </Tooltip>
            <Button size="small" variant="contained" color="success" startIcon={playing ? <Pause sx={{ fontSize: 16 }} /> : <PlayArrow sx={{ fontSize: 16 }} />} onClick={() => setPlaying(!playing)}
                sx={{ minWidth: 74, py: 0.25, px: 1, fontWeight: 700, fontSize: 12 }} data-play="">
                {playing ? 'Pause' : 'Play'}
            </Button>
            <Tooltip title="Step forward one tick (→)" disableInteractive>
                <IconButton size="small" aria-label="Step forward one tick" onClick={() => { setPlaying(false); setTick((tick + 1) % end); }} sx={{ p: 0.35, color: 'var(--studio-label)' }}>
                    <SkipNext sx={{ fontSize: 18 }} />
                </IconButton>
            </Tooltip>
            <SelectField value={speed} options={[0.25, 0.5, 1, 2, 4]} onChange={setSpeed} inputAriaLabel="Speed" render={value => `${value}×`}
                sx={{ width: 62, '& .MuiSelect-select': { py: 0.3, pl: 0.85, pr: '22px !important', fontSize: 12, fontFamily: MONO } }} />
            <NumberField size="small" label="Tick" value={tick} min={0} max={end - 1} whole
                onInputFocus={() => setPlaying(false)} selectOnFocus
                onValueChange={value => { if (value !== null) seek(value); }}
                inputAttributes={{ 'data-tick-input': '' }}
                sx={{ width: `calc(${Math.max(5, String(end - 1).length)}ch + 44px)`, flexShrink: 0, fontSize: 12.5, fontFamily: MONO,
                    '& input': { py: 0.35, px: 0.75, fontSize: 12.5, fontFamily: MONO, fontWeight: 700 },
                    '& label': { fontSize: 16, fontWeight: 600 }, '& .MuiInputAdornment-root button': { px: 0, minHeight: 0 },
                    '& .MuiInputAdornment-root svg': { fontSize: 11 } }} />
            <Typography variant="caption" sx={{ display: 'inline-grid', fontFamily: MONO, fontVariantNumeric: 'tabular-nums',
                whiteSpace: 'nowrap', color: 'var(--studio-quiet)', fontSize: 11.5, '& > span': { gridArea: '1 / 1' } }}>
                <span>/ {end} · {secondsText(tick)}</span>
                <span aria-hidden="true" style={{ visibility: 'hidden' }}>/ {end} · {longestTickTime}</span>
            </Typography>
        </Box>

        <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.55, ml: 'auto', flexWrap: 'wrap' }}>
            <SelectField label="Group by" value={groupBy} options={['route', 'item', 'none']} render={value => GROUP_LABELS[value]}
                onChange={value => { setGroupBy(value); setOpen(new Set()); }}
                sx={{ width: 124, '& .MuiSelect-select': { py: 0.3, pl: 0.85, fontSize: 11.5 }, '& label': { fontSize: 16, fontWeight: 600 } }} />
            {B && tags ? <Chip size="small" data-compare-chip="" title={[tags.b + ': ' + strategyNameOf(B), outputSwingDetail(B)].filter(Boolean).join(' · ')}
                sx={{ borderColor: OTHER, color: OTHER, bgcolor: 'color-mix(in srgb, var(--studio-other) 12%, transparent)', fontWeight: 600, height: 26, maxWidth: wide ? 178 : 100, '& .MuiChip-label': { px: 0.85, fontSize: 11.5 } }} variant="outlined"
                label={wide ? `${tags.b}: ${strategyNameOf(B)}` : `vs ${tags.b}`}
                onDelete={() => setCompareId(null)} deleteIcon={<Close aria-label="Stop comparing (Esc)" />} />
                : <CompareMenu ranked={[...ranked.stable, ...ranked.unstable]} selectedIndex={selectedIndex} onPick={index => setCompareId(alternatives[index]?.id ?? null)} />}
            {!wide && <Button size="small" variant={buildShown ? 'contained' : 'outlined'} color={buildShown ? 'primary' : 'inherit'} onClick={() => setBuildShown(!buildShown)} aria-pressed={buildShown} data-build-toggle=""
                sx={{ py: 0.25, px: 0.9, fontSize: 11.5, fontWeight: 600, borderColor: 'var(--studio-control)' }}>
                {buildShown ? 'Hide build' : 'Show build'}
            </Button>}
        </Box>
    </Box>;

    const nowLine = <Typography variant="body2" data-on-now="" sx={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 12.5 }}>
        <Box component="span" sx={{ color: 'var(--studio-quiet)' }}>On at tick <Box component="span" sx={{ fontFamily: MONO, color: HOVER, fontWeight: 700 }}>{tick}</Box>: </Box>
        <b style={{ color: 'var(--studio-title)' }}>{onNow.length ? `Inserters ${rangesText(onNow)}` : 'none'}</b>
        {alwaysOn.length > 0 && <Box component="span" sx={{ color: 'var(--studio-muted)', fontSize: 12 }}> ({rangesText(alwaysOn)} always on)</Box>}
        {B && tags && <Box component="span" sx={{ color: OTHER, fontWeight: 600 }}> · {tags.b}: {onNowB.length ? `Inserters ${rangesText(onNowB)}` : 'none'}</Box>}
        {view === 'cycles' && <Box component="span" sx={{ color: 'var(--studio-muted)', fontSize: 12 }} data-cycle-now=""> · Cycle {cycleIndex + 1}/{Math.floor((end - 1) / cycle) + 1} ({domain.start}–{domain.end}t)</Box>}
    </Typography>;

    const chart = <TimingChart overview={overview} inserters={config?.inserters} view={view} groups={groups} other={view === 'flow' ? null : rowsB} otherMode={ghost ? 'ghost' : 'outline'} tags={tags}
        domain={domain} tick={tick} missed={missed} missedB={missedB} hover={hover ?? (pinned ? pinnedHover : null)} onHover={setHover} open={open}
        onToggle={toggle}
        onSeek={seek}
        lanes={lanes} rowHeight={short ? 20 : tall ? 36 : 26} stacked={narrow} labelWidth={wide ? 238 : 220}
        noteWidth={B ? (wide ? 264 : 200) : missed.size ? (wide ? 186 : 148) : 6} legend={legend} />;

    const failLine = (box: (typeof tests)[number], clock: ClockAlternativeView, tag: string | undefined, color: string) => <Box key={`${tag}-${box.test}`} data-failing-test={box.test} data-clock={tag ? (color === OTHER ? 'B' : 'A') : 'A'}
        sx={{
            display: 'flex', alignItems: 'baseline', gap: 0.75,
            borderBottom: '1px solid var(--studio-rule)',
            borderLeft: `3px solid ${color}`,
            px: 1.15, py: 0.35,
            bgcolor: color === OTHER ? 'color-mix(in srgb, var(--studio-other) 10%, transparent)' : 'color-mix(in srgb, var(--studio-miss) 11%, transparent)',
        }}>
        <Cancel fontSize="small" sx={{ color: MISS, alignSelf: 'center', fontSize: 16 }} aria-hidden />
        <Typography variant="body2" sx={{ fontSize: 12.5, color: 'var(--studio-title)' }}>
            {tag && <Box component="b" sx={{ color, mr: 0.5, fontFamily: MONO }}>{tag}:</Box>}
            <b>{box.name}: {box.result}.</b> {box.test === 'one-copy' && unstableNote(clock) ? unstableNote(clock)
                : box.test === 'all-copies' ? clock.checkedLanes?.cause?.headline.text ?? box.detail : box.detail}
        </Typography>
    </Box>;

    return <Box data-timing-results="" sx={{
        display: 'grid',
        gridTemplateColumns: narrow ? 'minmax(0, 1fr)' : `${wide ? 312 : 288}px minmax(0, 1fr)${dockBeside ? (wide ? ' clamp(390px, 25vw, 540px)' : ' 356px') : ''}`,
        columnGap: 1,
        height: narrow ? 'auto' : '100%',
        minHeight: 0,
        ...(narrow && { rowGap: 1 }),
        // a finger needs 24 px: every control of Results on a phone
        [down]: { '& :is(button, [role=button], [role=combobox], input:not([type=radio]):not([type=checkbox]):not([aria-hidden=true]))': { minHeight: 24, minWidth: 24 } },
    }}>
        <ClockRail search={props.search} pending={props.pending} generationStats={props.generationStats} findPreviews={props.findPreviews} compact={short} ranked={ranked} selectedIndex={selectedIndex} compareIndex={B ? compareIndex : null} recommendedIndex={props.recommendedIndex}
            onSelect={selectClock}
            onCompare={compareClock} config={config} styles={styles} itemLabel={itemLabel} known={known} />

        <Box sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, [down]: { flex: 'none' } }} component="section" aria-label="Selected clock timing">
            {header}
            {diagnostics && <AppDialog title={`Diagnostics · ${strategyNameOf(A)}`} maxWidth="lg" dividers closeButton onClose={() => setDiagnostics(false)}>
                <ClockDiagnostics clock={A} onSelectClock={id => {
                    const index = alternatives.findIndex(clock => clock.id === id);
                    if (index !== -1) { selectClock(index); setDiagnostics(false); }
                }} />
                {props.details}
            </AppDialog>}
            {transport}

            <Box data-timing-canvas="" sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', bgcolor: 'var(--studio-canvas)', border: '1px solid var(--studio-edge)', borderRadius: '6px', overflow: 'hidden', [down]: { flex: 'none' } }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, px: 1.15, py: 0.4, bgcolor: 'var(--studio-band)', borderBottom: '1px solid var(--studio-rule)', minWidth: 0, [down]: { flexWrap: 'wrap', rowGap: 0.5 } }}>
                    <Box sx={{ flex: 1, minWidth: 0, [down]: { flexBasis: '100%' } }}>{nowLine}</Box>
                    <Box component="ul" aria-label="Tests of this clock" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', gap: 0.75, flexShrink: 0, [down]: { flexWrap: 'wrap', flexShrink: 1 } }}>
                        {tests.map(box => {
                            const passed = box.state === 'passed';
                            const failed = box.state === 'failed' || box.state === 'error';
                            return <Box component="li" key={box.test} data-test-chip={box.state} title={`${box.name}: ${box.result}. ${box.detail}`} sx={{
                                display: 'inline-flex', alignItems: 'center', gap: 0.35, px: 0.65, py: 0.1, borderRadius: '4px',
                                bgcolor: passed ? 'color-mix(in srgb, var(--studio-success) 10%, transparent)' : failed ? 'color-mix(in srgb, var(--studio-miss) 14%, transparent)' : 'color-mix(in srgb, var(--studio-quiet) 8%, transparent)',
                                border: `1px solid ${passed ? 'color-mix(in srgb, var(--studio-success) 35%, transparent)' : failed ? 'color-mix(in srgb, var(--studio-miss) 45%, transparent)' : 'color-mix(in srgb, var(--studio-quiet) 28%, transparent)'}`,
                                '& svg': { fontSize: 14.5 },
                            }}>
                                {passed ? <CheckCircle sx={{ color: 'secondary.light' }} aria-hidden /> : failed ? <Cancel sx={{ color: MISS }} aria-hidden /> : <RemoveCircleOutline sx={{ color: 'text.secondary' }} aria-hidden />}
                                <Typography variant="caption" sx={{ whiteSpace: 'nowrap', fontSize: 11.5, fontWeight: 600, color: 'var(--studio-text)' }}>{box.name}</Typography>
                            </Box>;
                        })}
                    </Box>
                </Box>
                {recordingChoice && <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, px: 1.15, py: 0.3, borderBottom: '1px solid var(--studio-rule)' }}>
                    <ToggleButtonGroup value={recordingMode} exclusive size="small" aria-label="Simulation shown in the timelines"
                        onChange={(_, value: 'clock' | 'plan' | null) => { if (value) { setPlaying(false); setRecordingMode(value); } }}
                        sx={{ '& button': { py: 0, px: 0.65, fontSize: 11.5 } }}>
                        <ToggleButton value="clock">Clock</ToggleButton>
                        <ToggleButton value="plan">Plan</ToggleButton>
                    </ToggleButtonGroup>
                    <Typography variant="caption" sx={{ color: 'var(--studio-muted)', fontSize: 11.5 }}>
                        One modelled copy · {recordingMode === 'clock' ? 'blueprint clock, including circuit latency' : 'planning controls'}
                    </Typography>
                    {!isFlow && (recordingErrorA || recordingErrorB) && <Typography variant="caption" role="status" color="error">
                        {recordingErrorA ?? recordingErrorB}
                    </Typography>}
                </Box>}
                {failing.map(box => failLine(box, A, tags?.a, MISS))}
                {failingB.map(box => failLine(box, B!, tags?.b, OTHER))}
                {showText && <Box data-text-panel="" sx={{ maxHeight: '30%', overflowY: 'auto', borderBottom: '1px solid var(--studio-edge)', px: 1.25, py: 0.85, display: 'grid', gap: 0.6, bgcolor: 'var(--studio-inset)' }}>
                    {textParts.map(text => <Typography key={text} variant="body2" sx={{ fontSize: 12.5, color: 'var(--studio-detail)' }}>{text}</Typography>)}
                </Box>}
                <Box data-timing-view="" sx={{ flex: dockUnder ? '0 1 auto' : 1, maxHeight: dockUnder ? '56%' : undefined, minHeight: 0, display: 'flex', flexDirection: 'column', ...(isFlow ? { overflowY: 'auto' } : {}), [down]: { flex: 'none', maxHeight: 'none' } }}>
                    {isFlow ? <>
                        <TickScrubberRuler domain={domain} tick={tick} onSeek={seek} columns={narrow ? 'minmax(0, 1fr)' : '190px minmax(0, 1fr) 6px'} label="Recording · ticks"
                            leftControls={<ChangeButtons overview={overview} tick={tick} onSeek={seek} />}
                            profile={(changes.length > 0 && <EnableProfile changes={changes} start={domain.start} end={domain.end} />) || undefined} />
                        {flowGroups}
                        <Box sx={{ display: 'grid', flex: 1, minHeight: 0, gridTemplateColumns: B && !narrow ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 1fr)', gap: 1, p: 1 }}>{flow(A, recA, recordingErrorA, tags?.a, HOVER)}{B && flow(B, recB, recordingErrorB, tags?.b, OTHER)}</Box>
                    </> : chart}
                </Box>
                {dockUnder && <Box data-build-under="" sx={{ flex: '1 1 0', minHeight: 258, p: 0.25, borderTop: '1px solid var(--studio-edge)', [down]: { flex: 'none', minHeight: 0, height: 'min(60vh, 480px)' } }}>{dock()}</Box>}
            </Box>
        </Box>

        {dockBeside && <Box sx={{ minHeight: 0, display: 'flex', flexDirection: 'column' }} component="aside" aria-label="The build">
            <Box sx={{ flex: 1, minHeight: 0 }}>{dock()}</Box>
            {wide && <NextChanges changes={changes} tick={tick} onSeek={seek} tag={tags?.a} />}
        </Box>}
    </Box>;
}

function CompareMenu({ ranked, selectedIndex, onPick }: { ranked: { alternative: ClockAlternativeView; index: number; rank: number }[]; selectedIndex: number; onPick(index: number): void }) {
    const [openMenu, setOpenMenu] = useState(false);
    const button = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (!openMenu) return;
        const keys = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopImmediatePropagation(); setOpenMenu(false); button.current?.focus(); } };
        const away = (event: PointerEvent) => { if (!(event.target as HTMLElement).closest('[data-compare-menu]')) setOpenMenu(false); };
        window.addEventListener('keydown', keys, true);
        window.addEventListener('pointerdown', away, true);
        return () => { window.removeEventListener('keydown', keys, true); window.removeEventListener('pointerdown', away, true); };
    }, [openMenu]);
    return <Box sx={{ position: 'relative' }} data-compare-menu="">
        <Button ref={button} size="small" variant="outlined" sx={{ color: OTHER, borderColor: OTHER, py: 0.25, px: 1, fontSize: 12, fontWeight: 600, '&:hover': { borderColor: OTHER, bgcolor: 'color-mix(in srgb, var(--studio-other) 10%, transparent)' } }}
            onClick={() => setOpenMenu(!openMenu)} aria-expanded={openMenu} data-compare-button="">
            Compare…
        </Button>
        {openMenu && <Box role="menu" sx={{ position: 'absolute', zIndex: 20, top: '100%', right: 0, mt: 0.5, width: 290, maxHeight: 360, overflowY: 'auto', bgcolor: 'var(--studio-panel)', border: '1px solid var(--studio-strong-edge)', borderRadius: '6px', boxShadow: '0 12px 32px color-mix(in srgb, var(--studio-shadow) 72%, transparent)' }}>
            {ranked.filter(clock => clock.index !== selectedIndex).map(clock => <ButtonBase key={clock.alternative.id} role="menuitem" onClick={() => { onPick(clock.index); setOpenMenu(false); }}
                sx={{ display: 'flex', width: '100%', justifyContent: 'flex-start', alignItems: 'center', gap: 1, px: 1.15, py: 0.65, borderBottom: '1px solid var(--studio-rule)', '&:focus-visible': { outlineOffset: '-3px' }, '&:hover, &:focus-visible': { bgcolor: 'color-mix(in srgb, var(--studio-other) 12%, transparent)' } }}>
                <Typography variant="body2" sx={{ fontFamily: MONO, fontWeight: 700, minWidth: 20, color: 'var(--studio-quiet)' }}>#{clock.rank}</Typography>
                <Typography variant="body2" sx={{ fontSize: 12.5, color: 'var(--studio-title)' }}>{strategyNameOf(clock.alternative)}{outputSwingText(clock.alternative) && <span style={{ color: 'var(--studio-quiet)' }}> · {outputSwingText(clock.alternative)}</span>}</Typography>
            </ButtonBase>)}
        </Box>}
    </Box>;
}
