import type { EntitySelection } from '@/utils/entitySelector';
import { Box, Button, ButtonBase, Chip, IconButton, ToggleButton, ToggleButtonGroup, Tooltip, Typography, useMediaQuery, useTheme } from '@mui/material';
import { NumberField } from '@/controls/NumberField';
import Cancel from '@mui/icons-material/Cancel';
import CheckCircle from '@mui/icons-material/CheckCircle';
import Close from '@mui/icons-material/Close';
import ExpandLess from '@mui/icons-material/ExpandLess';
import ExpandMore from '@mui/icons-material/ExpandMore';
import Pause from '@mui/icons-material/Pause';
import PlayArrow from '@mui/icons-material/PlayArrow';
import RemoveCircleOutline from '@mui/icons-material/RemoveCircleOutlineOutlined';
import SkipNext from '@mui/icons-material/SkipNext';
import SkipPrevious from '@mui/icons-material/SkipPrevious';
import { HANDS_TEXT, rateVerbs } from '@/utils/targetCounts';
import { useClockTable } from '../table/useClockTable';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useEventCallback } from '@mui/material/utils';
import { isItemRef, mod, PRISM_RANKING_MODEL, RANKING_MODEL, type ItemRef, type PrismPickUncertainty, type RankingModelId } from 'clock-generator/light';
import type { Config, SharedLaneCause } from 'clock-generator/browser';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { useGameNames } from '@/hooks/useGameNames';
import { useTimelineRecording } from './useTimelineRecording';
import { recordedTicksOf, timelineRequestFor } from '@/utils/timelineRequest';
import { makesText, recoversOf, showsWakeUps, signalsText, statusOf, SUMMARY_COPY, wakeUpsText } from '@/utils/clockSummary';
import { UNCLOCKED_RECOVERY_UNAVAILABLE } from '@/utils/rateWarning';
import { nameIdsInText } from '@/utils/gameNames';
import { strategyNameOf } from '@/utils/strategyNames';
import type { ClockTableRow } from '../table/clockTable';
import { testPipelineOf } from '@/utils/testPipeline';
import { sentenceStart } from '@/utils/entityLabel';
import { MISSED_SWINGS_COPY, textPartsOf } from '@/utils/missedSwings';
import { formatNumberText, secondsText } from '@/utils/numberText';
import { timelineStateLabel, timelineStateStyle } from './timelinePresentation';
import type { ItemChartStyle } from '@/theme/beltCharts';
import { timingPaint, UNRECORDED_PAINT } from '@/theme/timingPaint';
import { enableChanges, type EnableChange } from './enableChanges';
import { ChangeButtons, EnableProfile, NextChanges } from './EnableOverview';
import { TickScrubberRuler } from './TickScrubberRuler';
import { AppDialog } from '@/controls/AppDialog';
import { ClockDiagnostics } from '../details/ClockDiagnostics';
import { ClockStatusMark } from '../table/ClockStatusMark';
import { GameName } from '@/controls/GameName';
import { ItemIcon } from '@/controls/FactorioIcon';
import { ClockRail } from '../table/ClockRail';
import { PrismCostDetails } from './PrismCostDetails';
import { LONGER_CHECK_TONE, longerCheckDisplayOf, prismEstimateText, prismUncertaintyDisplayOf } from '../rankingModelDisplay';
import { LayoutDock } from './LayoutDock';
import { FlowReplay } from './FlowReplay';
import { LayoutReplay } from '../replay/LayoutReplay';
import { timelineRecordingKey } from '@/worker/timelineClient';
import { SelectField } from '@/controls/SelectField';
import type { BuildPicture } from '@/utils/layoutBuildPicture';
import { DEFAULT_INSPECTION, type TimelineInspection } from '@/utils/timelineInspection';
import { HOVER, MISS, OTHER, TimingChart, type Hover, type LaneChip } from './TimingChart';
import { ticks as ticksText, tiledRows, type CompareTags, type Missed } from './chartLogic';
import { diagnosticsNoteOf } from '@/utils/diagnostics';
import { stateLabelOf, stateTone } from '@/utils/checkedLanes';
import { outputSwingDetail, outputSwingText, outputSwingTile, windowCycleTicksOf } from '@/utils/swingCounts';
import { wiredWindowsOf } from '@/utils/wiredWindows';
import { enabledNumbers, enabledText, groupRows, inserterRowsOf, itemStylesOf, knownItemsOf, rangesText, rowsOf, spansText, VIEW_NAMES, type GroupBy, type TimingRow, type TimingView } from './timingRows';

const n = (value: number) => formatNumberText(value, { max_decimals: 2 });
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
/** One empty list, so memoized views see no change between ticks with nothing on */
const NONE_ON: string[] = [];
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

interface Side { clock: ClockAlternativeView; index: number; tag?: string; color?: string; recommended: boolean }

function recoveryDetail(clock: ClockAlternativeView) {
    const detail = recoversOf(clock).detail;
    return clock.ranking.no_enable_windows === true && detail === SUMMARY_COPY.recoversNotTestedDetail
        ? UNCLOCKED_RECOVERY_UNAVAILABLE : detail;
}

function factValues(clock: ClockAlternativeView, show_estimate: boolean) {
    const status = statusOf(clock);
    const recovers = recoversOf(clock);
    const W = windowCycleTicksOf(clock);
    const swings = outputSwingTile(clock);
    return {
        verdict: <><ClockStatusMark kind={status.kind} sampled={status.proof?.status === 'sampled'} /><span>{status.text}</span>{status.detail && <Box component="span" sx={{ fontWeight: 500, fontSize: 12.5, color: 'var(--studio-label)', ml: 0.25 }}>{status.detail}</Box>}</>,
        swings: swings && <>{swings.count}{' '}
            <Box component="span" sx={{ fontFamily: (theme) => theme.typography.fontFamily, fontWeight: 500, fontSize: 12, color: 'var(--studio-quiet)' }}>{swings.span}</Box>
        </>,
        rate: makesText(clock, clock.copies).value,
        period: <>{n(W)} ticks <Box component="span" sx={{ fontFamily: 'inherit', fontWeight: 500, fontSize: 12, color: 'var(--studio-quiet)' }}>{secondsText(W)}</Box></>,
        estimate: show_estimate ? prismEstimateText(clock) : null,
        wakeups: showsWakeUps(clock) ? wakeUpsText(clock).value.replace(' a minute', '/min') : null,
        signals: signalsText(clock).value.replace(' a minute', '/min'),
        recovery: <>{RECOVERS_ICON[recovers.kind]}<span>{recovers.value}</span></>,
    };
}

const FACTS: [keyof ReturnType<typeof factValues>, string][] = [
    ['rate', 'all copies'], ['period', 'Period'], ['estimate', 'Estimated cost, one copy'], ['wakeups', 'Wakeups, one copy'], ['signals', 'Signals, one copy'], ['recovery', 'Recovery'], ['swings', 'Output swings'],
];

const STATUS_PILL = {
    stable: { bg: 'color-mix(in srgb, var(--studio-success) 13%, transparent)', border: 'color-mix(in srgb, var(--studio-success) 42%, transparent)' },
    'start-dependent': { bg: 'color-mix(in srgb, var(--studio-warning) 12%, transparent)', border: 'color-mix(in srgb, var(--studio-warning) 42%, transparent)' },
    'no-recovery': { bg: 'color-mix(in srgb, var(--studio-warning) 12%, transparent)', border: 'color-mix(in srgb, var(--studio-warning) 42%, transparent)' },
    'deadlock-risk': { bg: 'color-mix(in srgb, var(--studio-warning) 12%, transparent)', border: 'color-mix(in srgb, var(--studio-warning) 42%, transparent)' },
    'no-lane-check': { bg: 'color-mix(in srgb, var(--studio-quiet) 10%, transparent)', border: 'color-mix(in srgb, var(--studio-quiet) 35%, transparent)' },
} as const;

/** The selected clock’s status and facts, with a second value when comparing. */
function ClockHeader({ a, b, ranking_model, uncertainty, longer_check_action, show_text, onShowText, onInstall, onDiagnostics, diagnostics_attention, running }: {
    a: Side; b?: Side; ranking_model: RankingModelId; uncertainty: PrismPickUncertainty | null; longer_check_action?: ReactNode;
    show_text: boolean; onShowText(): void; onDiagnostics(): void; onInstall?: () => void;
    diagnostics_attention?: boolean; running: boolean;
}) {
    const is_prism = ranking_model === PRISM_RANKING_MODEL.short_name;
    const va = factValues(a.clock, is_prism), vb = b ? factValues(b.clock, is_prism) : null;
    const facts = FACTS.filter(([key]) => va[key] !== null || (vb && vb[key] !== null));
    const name = (side: Side, slot: 'A' | 'B', values: ReturnType<typeof factValues>) => {
        const status = statusOf(side.clock);
        const longer = longerCheckDisplayOf(side.clock);
        const uncertain = is_prism ? prismUncertaintyDisplayOf(uncertainty, side.index) : null;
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
                {longer && <Box component="span" data-longer-check-status={longer.kind} title={longer.detail} sx={{
                    display: 'inline-flex', alignItems: 'center', px: 0.65, py: 0.1, borderRadius: '4px',
                    fontSize: 11.5, fontWeight: 600, lineHeight: 1.3,
                    color: LONGER_CHECK_TONE[longer.kind].color, bgcolor: LONGER_CHECK_TONE[longer.kind].bg, border: `1px solid ${LONGER_CHECK_TONE[longer.kind].border}`,
                }}>
                    {longer.header_label}
                </Box>}
            </Box>
            {status.proof && <Typography sx={{ fontSize: 12, color: status.proof.status === 'sampled' ? 'var(--studio-warning)' : 'var(--studio-label)' }}>
                {status.proof.text}
            </Typography>}
            {uncertain && <Typography data-header-uncertainty={uncertain.cause} sx={{ fontSize: 12, fontWeight: 600, color: 'var(--studio-warning)' }}>
                {uncertain.header_text}
            </Typography>}
        </Box>;
    };
    const down = useTheme().breakpoints.down('md');
    const tagOf = (side: Side) => side.tag && <Box component="span" sx={{ color: side.color, fontFamily: MONO, fontWeight: 800, fontSize: 11.5, mr: 0.25 }}>{side.tag}</Box>;
    return <Box component="header" data-clock-header="" data-facts-line="A" sx={{ ...PANEL, borderTop: '3px solid var(--studio-pulse)', overflow: 'hidden', mb: 0.65, flexShrink: 0 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, px: 1.25, py: 0.55, bgcolor: 'var(--studio-head)', borderBottom: '1px solid var(--studio-edge)', minWidth: 0, [down]: { flexDirection: 'column', alignItems: 'stretch' } }}>
            <Box sx={{ display: 'flex', alignItems: 'center', columnGap: 1.25, rowGap: 0.35, flexWrap: 'wrap', flex: 1, minWidth: 0 }}>
                {name(a, 'A', va)}
                {b && vb && <><Typography component="span" sx={{ color: 'var(--studio-muted)', fontSize: 12, fontWeight: 600 }}>vs</Typography>{name(b, 'B', vb)}</>}
            </Box>
            <Box data-clock-controls="" sx={{ display: 'flex', gap: 0.65, flexShrink: 0, alignItems: 'center', flexWrap: 'wrap' }}>
                {longer_check_action != null && <Box data-longer-check-slot="" sx={{ display: 'contents' }}>{longer_check_action}</Box>}
                <Button size="small" variant="outlined" color="inherit" onClick={onDiagnostics} aria-label="Diagnostics"
                    aria-description={diagnostics_attention ? 'Additional findings' : undefined}
                    title={diagnostics_attention ? 'Diagnostics — includes fuel or swing-backoff findings' : undefined}
                    sx={{ borderColor: 'var(--studio-control)', py: 0.15, px: 1, gap: 0.6, fontSize: 12 }}>
                    Diagnostics
                    {diagnostics_attention && <Box component="span" aria-hidden="true" data-diagnostics-indicator=""
                        sx={{ width: 7, height: 7, borderRadius: '50%', bgcolor: 'warning.main' }} />}
                </Button>
                <Button size="small" variant="outlined" color="inherit" onClick={onShowText} aria-expanded={show_text} endIcon={show_text ? <ExpandLess /> : <ExpandMore />} data-read-as-text=""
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
                const a_detail = key === 'swings' ? outputSwingDetail(a.clock) : undefined;
                const b_detail = key === 'swings' && b ? outputSwingDetail(b.clock) : undefined;
                const primary = <Box data-fact={va[key] !== null ? key : undefined} data-header-swings={a_detail ? '' : undefined}
                    tabIndex={a_detail ? 0 : undefined}>
                    <Typography component="dt" sx={LABEL}>{key === 'rate' ? `${rateVerbs(a.clock.counts).title}, ${label}` : key === 'swings' && a.clock.counts === 'destroyed' ? HANDS_TEXT.column : label}</Typography>
                    {va[key] !== null && <Typography component="dd" title={key === 'recovery' ? recoveryDetail(a.clock) : undefined}
                        sx={{ ...VALUE, m: 0, mt: 0.1 }}>{b && tagOf(a)}{va[key]}</Typography>}
                </Box>;
                const comparison = vb && b && vb[key] !== null && <Typography component="dd" data-fact-b={key}
                    tabIndex={b_detail ? 0 : undefined} title={key === 'recovery' ? recoveryDetail(b.clock) : undefined}
                    sx={{ ...VALUE, m: 0, mt: 0.1, fontSize: 13.5, color: 'var(--studio-other-value)' }}>{tagOf(b)}{vb[key]}</Typography>;
                return <Box key={key} sx={{ px: 1.15, py: 0.45, borderLeft: i ? '1px solid var(--studio-rule)' : undefined, minWidth: 0 }}>
                    {a_detail ? <Tooltip title={a_detail} describeChild>{primary}</Tooltip> : primary}
                    {comparison && (b_detail ? <Tooltip title={b_detail} describeChild>{comparison}</Tooltip> : comparison)}
                </Box>;
            })}
        </Box>
    </Box>;
}

function useWide() {
    return useMediaQuery('(min-width: 1600px)', { noSsr: true });
}

interface TimingResultsProps {
    active: boolean;
    alternatives: ClockAlternativeView[];
    selected_index: number;
    onSelect(index: number): void;
    recommended_index: number | null;
    ranking_model?: RankingModelId;
    onRankingModelChange?(model: RankingModelId): void;
    /** Optional action rendered inside the selected clock's header controls (supplied by the workspace). */
    longer_check_action?: ReactNode;
    config: Config | null;
    /** The picture of a build that is edited on its layout, as the clocks were made for it; none: the build is drawn from `config` */
    build_picture?: BuildPicture | null;
    running: boolean;
    details: ReactNode;
    diagnostics_attention?: boolean;
    search: ReactNode;
    pending: string[];
    generation_stats?: string | null;
    no_clock_reason?: string | null;
    find_previews?: import('clock-generator/browser').FindPreviewEntry[];
    onInstall?: () => void;
}

const swatch = (background: string, extra: object = {}) => <Box sx={{ width: 18, height: 10, borderRadius: '2px', background, flexShrink: 0, ...extra }} />;

function changesFor(rows: TimingRow[], clock: ClockAlternativeView, range: { start: number; end: number }, mode: 'clock' | 'plan') {
    const ids = rows.filter(row => row.kind !== 'machine').map(row => row.id);
    return enableChanges(ids, wiredWindowsOf(clock, mode), windowCycleTicksOf(clock), range, clock.inserterClocks);
}

function currentAt(changes: EnableChange[], tick: number) {
    return changes.reduce<EnableChange | undefined>((prev, change) => change.tick <= tick ? change : prev, undefined);
}

/** The selected clock’s shared timeline and build layout, with an optional comparison clock. */
export function TimingResults(props: TimingResultsProps) {
    const { active, alternatives, selected_index, config } = props;
    const { itemLabel, names } = useGameNames();
    const wide = useWide();
    // below md (phones and tablets in portrait): one column that scrolls with the page, the build under the timeline
    const theme = useTheme();
    const down = theme.breakpoints.down('md');
    const narrow = useMediaQuery(down, { noSsr: true });
    const short = useMediaQuery('(max-height: 820px)', { noSsr: true });
    const tall = useMediaQuery('(min-height: 1300px)', { noSsr: true });
    const ranking_model = props.ranking_model ?? RANKING_MODEL.short_name;
    const A = alternatives[selected_index];
    const table = useClockTable(alternatives, props.running, ranking_model);
    const [compare_id, setCompareId] = useState<string | null>(null);
    const compare_index = compare_id === null ? null : table.rows.find(row => row.key === compare_id)?.index ?? null;
    const B = compare_index !== null && compare_index !== selected_index ? alternatives[compare_index] : undefined;
    const [view, setView] = useState<TimingView>('windows');
    const [recording_mode, setRecordingMode] = useState<'clock' | 'plan'>('clock');
    const [group_by, setGroupBy] = useState<GroupBy>('route');
    const [open, setOpen] = useState<Set<string>>(new Set());
    const [hover, setHover] = useState<Hover | null>(null);
    const [tick, setTickState] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [speed, setSpeed] = useState(1);
    const [diagnostics, setDiagnostics] = useState(false);
    const [show_text, setShowText] = useState(false);
    const [build_shown, setBuildShown] = useState(false);
    const [pinned, setPinned] = useState<EntitySelection | null>(null);
    const [player_slot, setPlayerSlot] = useState<HTMLDivElement | null>(null);
    // one element holds the dock and moves between its places, so a change of the page's width keeps its zoom and fullscreen
    const [dock_host] = useState(() => Object.assign(document.createElement('div'), { style: 'height: 100%' }));
    const placeDock = useCallback((place: HTMLDivElement | null) => { place?.append(dock_host); }, [dock_host]);
    const holdPlayer = useCallback((slot: HTMLDivElement | null) => {
        setPlayerSlot(slot);
        // a build opened in fullscreen stays shown when the window gets narrower
        if (slot) setBuildShown(true);
    }, [setPlayerSlot, setBuildShown]);
    const [flow_inspection, setFlowInspection] = useState<TimelineInspection>({ ...DEFAULT_INSPECTION, view: 'flow', replayTransferScope: 'all' });
    const patchFlow = useCallback((change: Partial<TimelineInspection>) => setFlowInspection(previous => ({ ...previous, ...change })), []);
    const styles = useMemo(() => itemStylesOf(alternatives, config), [alternatives, config]);
    const known = useMemo(() => knownItemsOf(alternatives), [alternatives]);
    const rankOf = (index: number | null) => index === null ? undefined : table.rows.find(clock => clock.index === index)?.rank;

    const has_build_picture = props.build_picture != null;
    const active_view: TimingView = view === 'replay' && !has_build_picture ? 'windows' : view;
    const is_flow = active_view === 'flow';
    const is_replay = active_view === 'replay';
    const recording_choice = active_view === 'activity' || is_flow || is_replay;
    const needs_recording = recording_choice || active_view === 'transfers';
    const mode = recording_choice ? recording_mode : 'clock';
    const request_a = useMemo(() => A ? timelineRequestFor(config, A, mode) : null, [config, A, mode]);
    const request_a_key = useMemo(() => request_a ? timelineRecordingKey(request_a) : '', [request_a]);
    const { data: rec_a, error: recording_error_a, status: status_a } = useTimelineRecording(request_a);
    const request_b = useMemo(() => B ? timelineRequestFor(config, B, mode) : null, [config, B, mode]);
    const request_b_key = useMemo(() => request_b ? timelineRecordingKey(request_b) : '', [request_b]);
    const { data: rec_b, error: recording_error_b, status: status_b } = useTimelineRecording(request_b);
    const no_rec_a = !rec_a && status_a !== 'loading', no_rec_b = !rec_b && status_b !== 'loading';
    const recording_errors = needs_recording && !is_flow && !is_replay ? { a: recording_error_a, b: recording_error_b } : null;

    const WA = Math.max(1, Math.ceil(A ? windowCycleTicksOf(A) : 1));
    const WB = Math.max(1, Math.ceil(B ? windowCycleTicksOf(B) : WA));
    // a view of a recording runs to the end of the recording: in planning mode that is the end of the exact ticks
    const endOf = (clock: ClockAlternativeView, ticks: number, recording: typeof rec_a) => (is_flow || is_replay) && recording ? recording.end_tick + 1
        : needs_recording ? Math.max(1, Math.ceil(recordedTicksOf(clock, mode))) : ticks;
    const end = Math.max(A ? endOf(A, WA, rec_a) : WA, B ? endOf(B, WB, rec_b) : 0);
    // tick 0 is the baseline before tick 1 and end_tick is after the last tick, so Flow playback repeats after end_tick ticks
    const loopOf = (clock: ClockAlternativeView, ticks: number, recording: typeof rec_a) => is_flow && recording
        ? Math.max(1, recording.end_tick)
        : endOf(clock, ticks, recording);
    const loop_end = Math.max(A ? loopOf(A, WA, rec_a) : WA, B ? loopOf(B, WB, rec_b) : 0);
    const longest_tick_time = useMemo(() => secondsText(end - 1, { fixed_decimals: true }), [end]);
    // a rounded clock has the same number of parts in its shorter period
    const cycle = A?.cycleTicks && A.cycleTicks < A.simulationDurationTicks ? A.cycleTicks * (windowCycleTicksOf(A) / A.simulationDurationTicks) : WA;
    const cycle_index = active_view === 'cycles' ? Math.floor(Math.min(tick, end - 1) / cycle) : 0;
    const start = cycle_index * cycle;
    const stop = active_view === 'cycles' ? Math.min(end, start + cycle) : end;
    const domain = useMemo(() => ({ start: Math.floor(start), end: Math.ceil(stop) }), [start, stop]);

    const data_view = active_view === 'cycles' || is_flow || is_replay ? 'windows' : active_view;
    const rows_a = useMemo(() => {
        if (!A) return [];
        return tiledRows(rowsOf(data_view, config, A, styles, rec_a, itemLabel, known, no_rec_a, mode), windowCycleTicksOf(A), domain);
    }, [A, data_view, config, styles, rec_a, itemLabel, known, no_rec_a, mode, domain]);
    const rows_b = useMemo(() => {
        if (!B) return null;
        return new Map(tiledRows(rowsOf(data_view, config, B, styles, rec_b, itemLabel, known, no_rec_b, mode), windowCycleTicksOf(B), domain).map(row => [row.id, row]));
    }, [B, data_view, config, styles, rec_b, itemLabel, known, no_rec_b, mode, domain]);
    const groups = useMemo(() => groupRows(rows_a, group_by, itemLabel), [rows_a, group_by, itemLabel]);
    const missed = useMemo(() => missedOf(A), [A]);
    const missed_b = useMemo(() => missedOf(B), [B]);

    const setTick = useCallback((value: number) => setTickState(Math.max(0, Math.min(end - 1, Math.round(value)))), [end]);
    const pos = useRef(0);
    const published = useRef(0);
    const transport_ref = useRef<HTMLDivElement>(null);
    const before_stop_compare_ref = useRef<(() => void) | null>(null);
    const registerStopCompare = useCallback((handler: (() => void) | null) => {
        before_stop_compare_ref.current = handler;
    }, []);
    const stopCompare = useCallback(() => {
        before_stop_compare_ref.current?.();
        setCompareId(null);
    }, [setCompareId]);
    useEffect(() => { if (tick !== published.current) { pos.current = tick; published.current = tick; } }, [tick]);

    useEffect(() => {
        if (!playing || !active || is_replay) return;
        const origin = { time: performance.now(), tick: pos.current };
        let frame = 0;
        const step = (time: number) => {
            const elapsed = Math.max(0, time - origin.time);
            const t = origin.tick + elapsed * 60 * speed / 1000;
            pos.current = t;
            const shown = elapsed === 0 && origin.tick < end ? Math.floor(origin.tick) : Math.floor(t) % loop_end;
            if (shown !== published.current) { published.current = shown; setTickState(shown); }
            if (transport_ref.current) transport_ref.current.dataset.played = (t - origin.tick).toFixed(2);
            frame = requestAnimationFrame(step);
        };
        frame = requestAnimationFrame(step);
        return () => cancelAnimationFrame(frame);
    }, [active, playing, is_replay, speed, end, loop_end]);
    if (!is_replay && tick >= end && tick !== 0) setTickState(0);

    useEffect(() => {
        if (!active) return;
        const keys = (event: KeyboardEvent) => {
            const target = event.target as HTMLElement;
            if (event.defaultPrevented || document.querySelector('[role="dialog"]:not([data-build-dock])')) return;
            if (event.key === 'Escape' && compare_id !== null && !target.closest('.MuiPopover-root,[role="menu"]')) { stopCompare(); return; }
            if (is_replay) return;
            if (target.closest('input,textarea,[role="combobox"],[role="listbox"] input')) return;
            if (event.key === ' ' && !target.closest('button,summary,a[href],[role="option"],[role="button"],[data-prism-table-scroller],[data-prism-scroll-region]')) { event.preventDefault(); setPlaying(value => !value); }
            if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !target.closest('[role="listbox"],[role="menu"],[role="group"],[data-prism-table-scroller],[data-prism-scroll-region]')) {
                event.preventDefault();
                setPlaying(false);
                const by = (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 15 : 1);
                setTickState(value => mod(value + by, end));
            }
        };
        window.addEventListener('keydown', keys);
        return () => window.removeEventListener('keydown', keys);
    }, [active, compare_id, end, is_replay, stopCompare]);

    const changes = useMemo(() => A ? changesFor(rows_a, A, domain, mode) : [], [A, domain, rows_a, mode]);
    const changes_b = useMemo(() => B && rows_b ? changesFor([...rows_b.values()], B, domain, mode) : [], [B, domain, rows_b, mode]);
    const pin = useCallback((entity: typeof pinned) => { setPinned(entity); setHover(null); }, [setPinned, setHover]);
    // stable across renders, so the memoized rail keeps its cards while the playhead moves
    const selectClock = useEventCallback((index: number) => {
        props.onSelect(index);
        if (table.rows.find(row => row.index === index)?.key === compare_id) setCompareId(null);
    });
    const compareClock = useCallback((index: number | null) => {
        if (index === null) { stopCompare(); return; }
        setCompareId(table.rows.find(row => row.index === index)?.key ?? null);
    }, [table, stopCompare, setCompareId]);
    const toggle = useCallback((key: string) => setOpen(previous => {
        const next = new Set(previous);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
    }), [setOpen]);
    const seek = useCallback((value: number) => { setPlaying(false); setTick(value); }, [setTick, setPlaying]);
    const rank_a = rankOf(selected_index), rank_b = rankOf(compare_index);
    const tags = useMemo<CompareTags | null>(() => A && B ? { a: `#${rank_a}`, b: `#${rank_b}`, period_a: windowCycleTicksOf(A), period_b: windowCycleTicksOf(B) } : null, [A, B, rank_a, rank_b]);
    const lanes = useMemo<LaneChip[]>(() => (A?.checkedLanes?.rows ?? []).map(row => ({
        belt: row.belt_id, lane: row.lane, label: stateLabelOf(row, A.copies === 1), tone: stateTone(row.state),
    })), [A]);
    const tests = useMemo(() => A ? testPipelineOf(A, itemLabel) : [], [A, itemLabel]);
    // the pinned entity keeps its rows marked; one object per pin, so the chart rows stay memoized during playback
    const pinned_hover = useMemo<Hover | null>(() => pinned
        ? { rows: inserterRowsOf(config?.inserters, pinned), ends: [`${pinned.kind}:${pinned.id}`], from: 'build' } : null, [pinned, config]);
    const header = useMemo(() => A && <ClockHeader a={{ clock: A, index: selected_index, tag: tags?.a, color: HOVER, recommended: selected_index === props.recommended_index }}
                b={B && compare_index !== null ? { clock: B, index: compare_index, tag: tags?.b, color: OTHER, recommended: compare_index === props.recommended_index } : undefined}
                ranking_model={ranking_model} uncertainty={table.uncertainty} longer_check_action={props.longer_check_action}
                onDiagnostics={() => { setPlaying(false); setDiagnostics(true); }}
                diagnostics_attention={props.diagnostics_attention} running={props.running}
                show_text={show_text} onShowText={() => setShowText(!show_text)} onInstall={props.onInstall} />,
        [A, B, compare_index, selected_index, props.recommended_index, ranking_model, table.uncertainty, props.longer_check_action, props.onInstall, props.diagnostics_attention, props.running, tags, show_text, setPlaying, setDiagnostics, setShowText]);
    if (!A) return null;
    const current = currentAt(changes, tick);
    const drills = rows_a.some(row => row.kind === 'drill');
    const overview = { changes, current, drills, tag: tags?.a };
    const on_now = current?.on ?? NONE_ON;
    const wired_windows = wiredWindowsOf(A, mode);
    const always_on = on_now.filter(id => wired_windows[id] === undefined && !A.inserterClocks?.[id]?.own_clock);
    const on_now_b = currentAt(changes_b, tick)?.on ?? NONE_ON;
    const failing = tests.filter(box => box.state === 'failed' || box.state === 'error');
    const failing_b = B ? testPipelineOf(B, itemLabel).filter(box => box.state === 'failed' || box.state === 'error') : [];
    const oscillates = (clock: ClockAlternativeView) => statusOf(clock).kind === 'oscillates';
    // the note's first sentence, the average over a long run, reads as if an oscillating clock held its output
    const unstableNote = (clock: ClockAlternativeView) => {
        if (!oscillates(clock)) return clock.insights.find(insight => insight.id === 'unstable')?.what;
        const { detail } = statusOf(clock);
        return detail === undefined ? undefined : sentenceStart(detail);
    };
    const cause = A.checkedLanes?.cause as SharedLaneCause | undefined | null;
    const text_parts = show_text ? [
        ...(cause ? textPartsOf(cause) : []),
        ...tests.flatMap(box => [ `${box.name}: ${box.result}. ${box.detail}`, ...(box.counts ?? [])]),
        ...(recoveryDetail(A) === UNCLOCKED_RECOVERY_UNAVAILABLE ? [UNCLOCKED_RECOVERY_UNAVAILABLE] : []),
        ...A.insights.filter(insight => insight.scope === 'clock').map(insight => insight.id === 'unstable' ? diagnosticsNoteOf(insight, oscillates(A)) : insight)
            .map(insight => [`${insight.title}.`, insight.what, insight.why].filter(Boolean).join(' ')),
    ].map(text => nameIdsInText(names, text)) : [];

    const all_rows = [...rows_a, ...(rows_b ? [...rows_b.values()] : [])];
    const shown_colors = new Set(all_rows.flatMap(row => active_view === 'activity' ? [] : row.bars).map(bar => bar.styles[0]?.color));
    const shown_items = [...styles.entries()].filter(([, style]) => shown_colors.has(style.color));
    const ghost = active_view === 'activity' || active_view === 'cycles';
    const windows_view = active_view === 'windows' || active_view === 'cycles';
    const split = windows_view && all_rows.some(row => row.bars.some(bar => bar.idle));
    const unrecorded = (active_view === 'activity' || active_view === 'transfers') && all_rows.some(row => row.recorded_end !== undefined && row.recorded_end < domain.end);
    const item = (key: string, style: ItemChartStyle, label: string | ItemRef) => <Box component="li" key={key} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.45 }}>
        {swatch('none', timingPaint(style))}
        {isItemRef(label) && <ItemIcon item={label} size={13} alt="" />}
        <Typography variant="caption" sx={{ color: 'var(--studio-label)', fontSize: 11.5 }}>
            {isItemRef(label) ? <GameName id={label} with_quality_pip /> : label}
        </Typography>
    </Box>;
    const sample = shown_items[0]?.[1];
    const legend = <Box component="ul" aria-label={active_view === 'activity' ? 'State legend' : 'Item legend'} sx={{
        listStyle: 'none', m: 0, px: 1.15, py: 0.4, bgcolor: 'var(--studio-ruler)', borderBottom: '1px solid var(--studio-rule)',
        display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.25,
    }} data-legend="">
        {active_view === 'activity'
            ? [...new Set([...(rec_a?.entities ?? []), ...(rec_b?.entities ?? [])].filter(entity => entity.type === 'inserter' || entity.type === 'machine' || entity.type === 'drill').flatMap(entity => entity.signals.find(signal => signal.id === 'state')?.values.filter((value): value is string => !isItemRef(value) && typeof value === 'string') ?? []))].map(state =>
                item(state, timelineStateStyle(state), timelineStateLabel(state)))
            : <>
                {shown_items.map(([ref, style], index) => item(`item-${index}`, style, ref))}
                {windows_view && sample && <Box component="li" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.45 }} data-legend-enabled="">
                    {swatch('none', timingPaint(sample))}{split && swatch('none', timingPaint(sample, true))}
                    <Typography variant="caption" sx={{ color: 'var(--studio-quiet)', fontSize: 11.5 }}>
                        <b style={{ color: 'var(--studio-detail)' }}>Window</b>{split ? ': solid swing, striped idle' : ''} (repeats)
                    </Typography>
                </Box>}
                {active_view === 'transfers' && shown_items.length > 0 && <Box component="li" data-legend-recorded="" title="Pickup to drop of each inserter across one period">
                    <Typography variant="caption" sx={{ color: 'var(--studio-quiet)', fontSize: 11.5 }}><b style={{ color: 'var(--studio-detail)' }}>Recorded transfers</b> (1 period)</Typography>
                </Box>}
                {rows_a.some(row => row.note === 'Always on') && sample && item('always', { ...sample, pattern: 'diagonal' }, 'Always on')}
            </>}
        {unrecorded && <Box component="li" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.45 }} data-legend-unrecorded="">{swatch(UNRECORDED_PAINT, { borderLeft: '2px solid var(--studio-control)' })}<Typography variant="caption" sx={{ color: 'var(--studio-quiet)', fontSize: 11.5 }}>Not recorded</Typography></Box>}
        {B && tags && <Box component="li" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.45 }}>{swatch(ghost ? 'var(--studio-neutral)' : 'transparent', { [ghost ? 'borderTop' : 'border']: `2px dashed ${OTHER}`, boxSizing: 'border-box' })}<Typography variant="caption" sx={{ color: OTHER, fontSize: 11.5, fontWeight: 600 }}>{tags.b} {ghost ? 'ghost' : 'outline'}: {strategyNameOf(B)}</Typography></Box>}
        {(missed.size > 0 || (B && missed_b.size > 0)) && <Box component="li" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.45 }}>{swatch('var(--studio-stripe)', { outline: `2px solid ${MISS}` })}<Typography variant="caption" sx={{ color: 'var(--studio-danger)', fontSize: 11.5 }}>misses swings</Typography></Box>}
        {B && tags && ticksText(tags.period_a) !== ticksText(tags.period_b) && windows_view && <Box component="li"><Typography variant="caption" sx={{ color: 'var(--studio-muted)', fontFamily: MONO, fontSize: 11 }}>{tags.a} {ticksText(tags.period_a)}t · {tags.b} {ticksText(tags.period_b)}t</Typography></Box>}
    </Box>;

    const tall_build = (() => {
        const points = [...(config?.machines ?? []), ...(config?.inserters ?? []), ...(config?.chests ?? [])].flatMap(entity => 'position' in entity && entity.position ? [entity.position as { x: number; y: number }] : []);
        if (points.length < 2) return false;
        const span = (key: 'x' | 'y') => Math.max(...points.map(point => point[key])) - Math.min(...points.map(point => point[key]));
        return span('y') > span('x');
    })();
    const dock_beside = is_replay ? false : narrow ? false : wide || (build_shown && tall_build);
    const dock_under = is_replay ? false : narrow ? build_shown : !wide && build_shown && !tall_build;
    const dock = config && (dock_beside || dock_under) && createPortal(<LayoutDock config={config} build_picture={props.build_picture ?? null} install={A.install ?? null} on={on_now} hover={hover} onHover={setHover} pinned={pinned}
        onPin={pin} title="Build · Layout" fold_legend={!wide} onPlayerSlot={holdPlayer} />, dock_host);
    const flow_highlight = hover && hover.from === 'chart' ? hover.rows : undefined;
    const flow = (clock: ClockAlternativeView, recording: typeof rec_a, error: string | null, not_recorded: boolean, tag?: string, color?: string) => {
        const past = recording ? tick > recording.end_tick : false;
        return <Box sx={{ minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', border: tag ? `2px solid ${color}` : undefined, borderRadius: '4px', p: tag ? 0.75 : 0 }} data-flow-clock={tag ?? 'A'}>
            {tag && <Typography variant="subtitle2" sx={{ fontWeight: 700, color, mb: 0.5 }}>{tag}: {strategyNameOf(clock)}</Typography>}
            {past && recording && <Typography variant="body2" role="status" data-flow-unrecorded="" sx={{ mb: 0.5, px: 1, py: 0.25, background: UNRECORDED_PAINT, borderLeft: '2px solid var(--studio-control)' }}>
                <b>Not recorded at tick {tick}.</b> This clock’s recording ends at tick {recording.end_tick} (one period of {recordedTicksOf(clock, mode)} ticks); it shows its last recorded tick.
            </Typography>}
            {recording && config ? <FlowReplay config={config} recording={recording} tick={Math.min(recording.end_tick, tick)} inspection={flow_inspection} cycle_ticks={clock.cycleTicks * (recordedTicksOf(clock, mode) / clock.simulationDurationTicks)}
                onTick={seek} onChange={patchFlow} highlight={flow_highlight} />
                : <Typography role="status" sx={{ p: 2 }}>{error ?? (!config ? 'This recording needs the saved build.' : not_recorded ? 'Not recorded' : 'Recording this clock’s activity…')}</Typography>}
        </Box>;
    };
    const flow_groups = is_flow && groups.some(group => group.title) && <Box component="ul" aria-label="Routes, as grouped" data-flow-groups="" sx={{ listStyle: 'none', m: 0, mb: 0.5, px: 1, pt: 0.75, display: 'flex', flexWrap: 'wrap', gap: 0.65 }}>
        {groups.filter(group => group.title).map(group => {
            const ends = [...group.sources, ...group.sinks].map(end => `${end.type}:${end.id}`);
            const point = () => setHover({ rows: group.rows.map(row => row.id), ends, from: 'chart' });
            const pointed = hover?.from === 'chart' && group.rows.every(row => hover.rows.includes(row.id));
            return <Box component="li" key={group.key} sx={{ [down]: { maxWidth: '100%', minWidth: 0 } }}>
                <ButtonBase title={`${group.title} · Inserters ${rangesText(group.rows.map(row => row.number))}`} onMouseEnter={point} onFocus={point} onMouseLeave={() => setHover(null)} onBlur={() => setHover(null)} data-flow-group=""
                    sx={{ px: 0.75, py: 0.25, bgcolor: 'var(--studio-group)', border: 1, borderColor: pointed ? HOVER : 'var(--studio-control)', borderRadius: '4px', gap: 0.5, '&:focus-visible': { outline: `2px solid ${HOVER}` },
                        [down]: { maxWidth: '100%', flexWrap: 'wrap', justifyContent: 'flex-start', textAlign: 'left' } }}>
                    <Typography variant="body2" sx={{ fontWeight: 700, fontSize: 12, whiteSpace: 'nowrap', [down]: { whiteSpace: 'normal' } }}>
                        {group_by === 'item' && group.items.length ? group.items.map((item, index) => <span key={index}>
                            {index > 0 && ' + '}<GameName id={item} icon_size={15} />
                        </span>) : group.title}
                    </Typography>
                    <Typography variant="caption" sx={{ display: B ? 'none' : 'inline', color: 'var(--studio-quiet)', fontFamily: MONO, fontSize: 11, whiteSpace: 'nowrap', [down]: { whiteSpace: 'normal' } }}>{spansText(group.rows.flatMap(row => row.note ? [] : row.bars), 2) || group.rows[0]?.note?.toLowerCase()} · {group.rows.length === 1 ? 'Inserter' : 'Inserters'} {rangesText(group.rows.map(row => row.number))}</Typography>
                </ButtonBase>
            </Box>;
        })}
    </Box>;

    const player = <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.35, pl: 0.5, borderLeft: '1px solid var(--studio-edge)', [down]: { flexWrap: 'wrap' } }}>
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
        <SelectField value={speed} options={[0.25, 0.5, 1, 2, 4]} onChange={setSpeed} input_aria_label="Speed" render={value => `${value}×`}
            sx={{ width: 62, '& .MuiSelect-select': { py: 0.3, pl: 0.85, pr: '22px !important', fontSize: 12, fontFamily: MONO } }} />
        <NumberField size="small" label="Tick" value={tick} min={0} max={end - 1} whole
            onInputFocus={() => setPlaying(false)} select_on_focus
            onValueChange={value => { if (value !== null) seek(value); }}
            input_attributes={{ 'data-tick-input': '' }}
            sx={{ width: `calc(${Math.max(5, String(end - 1).length)}ch + 44px)`, flexShrink: 0, fontSize: 12.5, fontFamily: MONO,
                '& input': { py: 0.35, px: 0.75, fontSize: 12.5, fontFamily: MONO, fontWeight: 700 },
                '& label': { fontSize: 16, fontWeight: 600 }, '& .MuiInputAdornment-root button': { px: 0, minHeight: 0 },
                '& .MuiInputAdornment-root svg': { fontSize: 11 } }} />
        <Typography variant="caption" sx={{ display: 'inline-grid', fontFamily: MONO, fontVariantNumeric: 'tabular-nums',
            whiteSpace: 'nowrap', color: 'var(--studio-quiet)', fontSize: 11.5, '& > span': { gridArea: '1 / 1' } }}>
            <span>/ {loop_end} · {secondsText(tick)}</span>
            <span aria-hidden="true" style={{ visibility: 'hidden' }}>/ {loop_end} · {longest_tick_time}</span>
        </Typography>
    </Box>;

    const compare_control = B && tags ? <Chip size="small" data-compare-chip="" title={[tags.b + ': ' + strategyNameOf(B), outputSwingDetail(B)].filter(Boolean).join(' · ')}
        sx={{ borderColor: OTHER, color: OTHER, bgcolor: 'color-mix(in srgb, var(--studio-other) 12%, transparent)', fontWeight: 600, height: 26, maxWidth: wide ? 178 : 100, '& .MuiChip-label': { px: 0.85, fontSize: 11.5 } }} variant="outlined"
        label={wide ? `${tags.b}: ${strategyNameOf(B)}` : `vs ${tags.b}`}
        onDelete={stopCompare} deleteIcon={<Close aria-label="Stop comparing (Esc)" />} />
        : active && table.rows.length > 1 ? <CompareMenu rows={table.rows} selected_index={selected_index} onPick={compareClock} /> : null;

    const view_keys = (Object.keys(VIEW_NAMES) as TimingView[]).filter(key => key !== 'replay' || has_build_picture);
    const transport = <Box ref={transport_ref} data-transport="" role="toolbar" aria-label="Timeline controls" sx={{
        ...PANEL, display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.5, px: 0.85, pt: 1.25, pb: 0.55, mb: 0.65, flexShrink: 0,
    }}>
        <ToggleButtonGroup size="small" exclusive value={active_view} onChange={(_, value: TimingView | null) => { if (value) { if (value === 'replay') setPlaying(false); setView(value); } }} aria-label="Timeline view"
            sx={{ [down]: { flexWrap: 'wrap', '& .MuiToggleButtonGroup-grouped': { borderLeft: '1px solid var(--studio-control)', ml: 0 } } }}>
            {view_keys.map(key => (
                <ToggleButton key={key} value={key} sx={{ py: 0.2, px: 0.65, fontSize: wide ? 13 : 11.5, lineHeight: 1.35, whiteSpace: 'nowrap' }}>
                    {VIEW_NAMES[key]}
                </ToggleButton>
            ))}
        </ToggleButtonGroup>

        {!is_replay && player}
        {!is_replay && player_slot && createPortal(player, player_slot)}

        <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.55, ml: 'auto', flexWrap: 'wrap' }}>
            {!is_replay && <SelectField label="Group by" value={group_by} options={['route', 'item', 'none']} render={value => GROUP_LABELS[value]}
                onChange={value => { setGroupBy(value); setOpen(new Set()); }}
                sx={{ width: 124, '& .MuiSelect-select': { py: 0.3, pl: 0.85, fontSize: 11.5 }, '& label': { fontSize: 16, fontWeight: 600 } }} />}
            {compare_control}
            {!wide && !is_replay && <Button size="small" variant={build_shown ? 'contained' : 'outlined'} color={build_shown ? 'primary' : 'inherit'} onClick={() => setBuildShown(!build_shown)} aria-pressed={build_shown} data-build-toggle=""
                sx={{ py: 0.25, px: 0.9, fontSize: 11.5, fontWeight: 600, borderColor: 'var(--studio-control)' }}>
                {build_shown ? 'Hide build' : 'Show build'}
            </Button>}
        </Box>
    </Box>;

    const now_line = <Typography variant="body2" data-on-now="" sx={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 12.5 }}>
        <Box component="span" sx={{ color: 'var(--studio-quiet)' }}>On at tick <Box component="span" sx={{ fontFamily: MONO, color: HOVER, fontWeight: 700 }}>{tick}</Box>: </Box>
        <b style={{ color: 'var(--studio-title)' }}>{on_now.length ? enabledText(on_now) : 'none'}</b>
        {always_on.length > 0 && <Box component="span" sx={{ color: 'var(--studio-muted)', fontSize: 12 }}> ({enabledNumbers(always_on, drills).toLowerCase()} always on)</Box>}
        {B && tags && <Box component="span" sx={{ color: OTHER, fontWeight: 600 }}> · {tags.b}: {on_now_b.length ? enabledText(on_now_b) : 'none'}</Box>}
        {active_view === 'cycles' && <Box component="span" sx={{ color: 'var(--studio-muted)', fontSize: 12 }} data-cycle-now=""> · Part {cycle_index + 1}/{Math.floor((end - 1) / cycle) + 1} ({domain.start}–{domain.end}t)</Box>}
    </Typography>;

    const chart = <TimingChart overview={overview} inserters={config?.inserters} view={active_view} groups={groups} other={is_flow ? null : rows_b} other_mode={ghost ? 'ghost' : 'outline'} tags={tags}
        domain={domain} tick={tick} missed={missed} missed_b={missed_b} hover={hover ?? pinned_hover} onHover={setHover} open={open}
        onToggle={toggle}
        onSeek={seek}
        lanes={lanes} row_height={short ? 20 : tall ? 36 : 26} stacked={narrow} label_width={wide ? 238 : 220}
        note_width={B ? (wide ? 264 : 200) : missed.size ? (wide ? 186 : 148) : 6} legend={legend} />;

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

    const prism_cost = ranking_model === PRISM_RANKING_MODEL.short_name
        ? { selected: A, selected_index, compared: B, compared_index: compare_index, alternatives, table_rows: table.rows, uncertainty: table.uncertainty }
        : null;

    return <Box data-timing-results="" sx={{
        display: 'grid',
        gridTemplateColumns: narrow ? 'minmax(0, 1fr)' : `${wide ? 312 : 288}px minmax(0, 1fr)${dock_beside ? (wide ? ' clamp(390px, 25vw, 540px)' : ' 356px') : ''}`,
        columnGap: 1,
        height: narrow ? 'auto' : '100%',
        minHeight: 0,
        ...(narrow && { rowGap: 1 }),
        // a finger needs 24 px: every control of Results on a phone
        [down]: { '& :is(button, [role=button], [role=combobox], input:not([type=radio]):not([type=checkbox]):not([aria-hidden=true]))': { minHeight: 24, minWidth: 24 } },
    }}>
        <ClockRail search={props.search} pending={props.pending} generation_stats={props.generation_stats} no_clock_reason={props.no_clock_reason} find_previews={props.find_previews} compact={short} table={table} ranking_model={ranking_model} onRankingModelChange={props.onRankingModelChange} selected_index={selected_index} compare_index={B ? compare_index : null} recommended_index={props.recommended_index}
            onSelect={selectClock}
            onCompare={compareClock} config={config} styles={styles} itemLabel={itemLabel} known={known} />

        <Box sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, [down]: { flex: 'none' } }} component="section" aria-label="Selected clock timing">
            {header}
            {prism_cost && <PrismCostDetails {...prism_cost} />}
            {diagnostics && <AppDialog title={`Diagnostics · ${strategyNameOf(A)}`} max_width="lg" dividers close_button onClose={() => setDiagnostics(false)}>
                <ClockDiagnostics clock={A} onSelectClock={id => {
                    const index = alternatives.findIndex(clock => clock.id === id);
                    if (index !== -1) { selectClock(index); setDiagnostics(false); }
                }} />
                {prism_cost && <Box sx={{ my: 2 }}><PrismCostDetails {...prism_cost} expanded /></Box>}
                {props.details}
            </AppDialog>}
            {transport}

            <Box data-timing-canvas="" sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', bgcolor: 'var(--studio-canvas)', border: '1px solid var(--studio-edge)', borderRadius: '6px', overflow: 'hidden', [down]: { flex: 'none' } }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, px: 1.15, py: 0.4, bgcolor: 'var(--studio-band)', borderBottom: '1px solid var(--studio-rule)', minWidth: 0, [down]: { flexWrap: 'wrap', rowGap: 0.5 } }}>
                    <Box sx={{ flex: 1, minWidth: 0, [down]: { flexBasis: '100%' } }}>{!is_replay && now_line}</Box>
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
                {(recording_choice || recording_errors?.a || recording_errors?.b) && <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, px: 1.15, py: 0.3, borderBottom: '1px solid var(--studio-rule)' }}>
                    {recording_choice && <><ToggleButtonGroup value={recording_mode} exclusive size="small" aria-label="Simulation shown in the timelines"
                        onChange={(_, value: 'clock' | 'plan' | null) => { if (value) { setPlaying(false); setRecordingMode(value); } }}
                        sx={{ '& button': { py: 0, px: 0.65, fontSize: 11.5 } }}>
                        <ToggleButton value="clock">Clock</ToggleButton>
                        <ToggleButton value="plan">Plan</ToggleButton>
                    </ToggleButtonGroup>
                    <Typography variant="caption" sx={{ color: 'var(--studio-muted)', fontSize: 11.5 }}>
                        One modelled copy · {recording_mode === 'clock' ? 'blueprint clock, including circuit latency' : 'planning controls'}
                    </Typography></>}
                    {recording_errors?.a && <Typography variant="caption" role="status" color="error">{tags && `${tags.a}${recording_errors.b === recording_errors.a ? `, ${tags.b}` : ''}: `}{recording_errors.a}</Typography>}
                    {recording_errors?.b && recording_errors.b !== recording_errors.a && <Typography variant="caption" role="status" color="error">{tags && `${tags.b}: `}{recording_errors.b}</Typography>}
                </Box>}
                {failing.map(box => failLine(box, A, tags?.a, MISS))}
                {failing_b.map(box => failLine(box, B!, tags?.b, OTHER))}
                {show_text && <Box data-text-panel="" sx={{ maxHeight: '30%', overflowY: 'auto', borderBottom: '1px solid var(--studio-edge)', px: 1.25, py: 0.85, display: 'grid', gap: 0.6, bgcolor: 'var(--studio-inset)' }}>
                    {text_parts.map(text => <Typography key={text} variant="body2" sx={{ fontSize: 12.5, color: 'var(--studio-detail)' }}>{text}</Typography>)}
                </Box>}
                <Box data-timing-view="" sx={{ flex: dock_under ? '0 1 auto' : 1, maxHeight: dock_under ? '56%' : undefined, minHeight: 0, display: 'flex', flexDirection: 'column', ...(is_flow ? { overflowY: 'auto' } : {}), [down]: { flex: 'none', maxHeight: 'none' } }}>
                    {is_replay && props.build_picture ? (
                        <LayoutReplay active={active} running={props.running} picture={props.build_picture} config={config}
                            primary={{
                                recording: rec_a, status: status_a, error: recording_error_a, identity: request_a_key,
                                label: tags ? `${tags.a}: ${strategyNameOf(A)}` : `#${rank_a}: ${strategyNameOf(A)}`,
                                short_label: tags ? tags.a : `#${rank_a}`,
                            }}
                            compared={B && tags ? {
                                recording: rec_b, status: status_b, error: recording_error_b, identity: request_b_key,
                                label: `${tags.b}: ${strategyNameOf(B)}`,
                                short_label: tags.b,
                            } : null}
                            compare_control={compare_control}
                            onRegisterStopCompare={registerStopCompare}
                            tick={tick} onTick={setTick} />
                    ) : is_flow ? <>
                        <TickScrubberRuler domain={domain} tick={tick} onSeek={seek} columns={narrow ? 'minmax(0, 1fr)' : '190px minmax(0, 1fr) 6px'} label="Recording · ticks"
                            left_controls={<ChangeButtons overview={overview} tick={tick} onSeek={seek} />}
                            profile={(changes.length > 0 && <EnableProfile changes={changes} start={domain.start} end={domain.end} drills={drills} />) || undefined} />
                        {flow_groups}
                        <Box sx={{ display: 'grid', flex: 1, minHeight: 0, gridTemplateColumns: B && !narrow ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 1fr)', gap: 1, p: 1 }}>{flow(A, rec_a, recording_error_a, no_rec_a, tags?.a, HOVER)}{B && flow(B, rec_b, recording_error_b, no_rec_b, tags?.b, OTHER)}</Box>
                    </> : chart}
                </Box>
                {dock_under && <Box ref={placeDock} data-build-under="" sx={{ flex: '1 1 0', minHeight: 258, p: 0.25, borderTop: '1px solid var(--studio-edge)', [down]: { flex: 'none', minHeight: 0, height: 'min(60vh, 480px)' } }} />}
            </Box>
        </Box>

        {dock_beside && <Box sx={{ minHeight: 0, display: 'flex', flexDirection: 'column' }} component="aside" aria-label="The build">
            <Box ref={placeDock} sx={{ flex: 1, minHeight: 0 }} />
            {wide && <NextChanges changes={changes} tick={tick} onSeek={seek} tag={tags?.a} drills={drills} />}
        </Box>}
        {dock}
    </Box>;
}

function CompareMenu({ rows, selected_index, onPick }: { rows: ClockTableRow[]; selected_index: number; onPick(index: number): void }) {
    const [open_menu, setOpenMenu] = useState(false);
    const button = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (!open_menu) return;
        const keys = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopImmediatePropagation(); setOpenMenu(false); button.current?.focus(); } };
        const away = (event: PointerEvent) => { if (!(event.target as HTMLElement).closest('[data-compare-menu]')) setOpenMenu(false); };
        window.addEventListener('keydown', keys, true);
        window.addEventListener('pointerdown', away, true);
        return () => { window.removeEventListener('keydown', keys, true); window.removeEventListener('pointerdown', away, true); };
    }, [open_menu]);
    return <Box sx={{ position: 'relative' }} data-compare-menu="">
        <Button ref={button} size="small" variant="outlined" sx={{ color: OTHER, borderColor: OTHER, py: 0.25, px: 1, fontSize: 12, fontWeight: 600, '&:hover': { borderColor: OTHER, bgcolor: 'color-mix(in srgb, var(--studio-other) 10%, transparent)' } }}
            onClick={() => setOpenMenu(!open_menu)} aria-expanded={open_menu} data-compare-button="">
            Compare…
        </Button>
        {open_menu && <Box role="menu" sx={{ position: 'absolute', zIndex: 20, top: '100%', right: 0, mt: 0.5, width: 290, maxHeight: 360, overflowY: 'auto', bgcolor: 'var(--studio-panel)', border: '1px solid var(--studio-strong-edge)', borderRadius: '6px', boxShadow: '0 12px 32px color-mix(in srgb, var(--studio-shadow) 72%, transparent)' }}>
            {rows.filter(clock => clock.index !== selected_index).map(clock => <ButtonBase key={clock.key} role="menuitem" onClick={() => { onPick(clock.index); setOpenMenu(false); }}
                sx={{ display: 'flex', width: '100%', justifyContent: 'flex-start', alignItems: 'center', gap: 1, px: 1.15, py: 0.65, borderBottom: '1px solid var(--studio-rule)', '&:focus-visible': { outlineOffset: '-3px' }, '&:hover, &:focus-visible': { bgcolor: 'color-mix(in srgb, var(--studio-other) 12%, transparent)' } }}>
                <Typography variant="body2" sx={{ fontFamily: MONO, fontWeight: 700, minWidth: 20, color: 'var(--studio-quiet)' }}>#{clock.rank}</Typography>
                <Typography variant="body2" sx={{ fontSize: 12.5, textAlign: 'left', color: 'var(--studio-title)' }}>{clock.listed_name}{outputSwingText(clock.alternative) && <span style={{ color: 'var(--studio-quiet)' }}> · {outputSwingText(clock.alternative)}</span>}</Typography>
            </ButtonBase>)}
        </Box>}
    </Box>;
}
