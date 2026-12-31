import { useGameNames } from '@/hooks/useGameNames';
import { Box, ButtonBase, Tooltip, Typography, useTheme } from '@mui/material';
import ChevronRight from '@mui/icons-material/ChevronRight';
import ExpandMore from '@mui/icons-material/ExpandMore';
import { memo, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { timingPaint, UNRECORDED_PAINT } from '@/theme/timingPaint';
import { ChangeButtons, EnableProfile, type Overview } from './EnableOverview';
import type { Config } from 'clock-generator/browser';
import { PLAYHEAD_KEYLINE_SX, tickGridStep, useTickScrub, type TickDomain } from '@/utils/tickScrub';
import { inserterNumbered } from '@/utils/inserterMetadata';
import { InserterChipIcon } from '@/components/NoteLine';
import { TickScrubberRuler } from './TickScrubberRuler';
import { FactorioIcon, ItemIcon } from '@/controls/FactorioIcon';
import { GameName } from '@/controls/GameName';
import { barLabel, rangesText, spansText, timingKey, type End, type RowGroup, type TimingRow, type TimingView } from './timingRows';
import { compareNote, missedText, recordedSwingText, type CompareTags, type Missed } from './chartLogic';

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

function Lane({ row, domain, height, mode, missed, hovered, onSeek, label, title, step }: {
    row: TimingRow; domain: TickDomain; height: number; mode: 'fill' | 'outline' | 'ghost';
    missed?: boolean; hovered?: boolean; onSeek?(tick: number): void; label: string; title?: string; step: number;
}) {
    const span = domain.end - domain.start;
    const x = (value: number) => `${((value - domain.start) / span) * 100}%`;
    const w = (start: number, end: number) => `max(2px, ${((end - start) / span) * 100}%)`;
    const unrecorded_from = row.recorded_end !== undefined && row.recorded_end < domain.end ? Math.max(row.recorded_end, domain.start) : null;
    const inset = mode === 'fill' ? 3 : 1;
    const scrub = useTickScrub(domain, onSeek);
    const down = useTheme().breakpoints.down('md');
    const detail = [row.note ?? row.bars.map(bar => barLabel(bar, bar.own)).join('; '), title].filter(Boolean).join('; ');
    const lane = <Box role="img" aria-label={detail ? `${label}: ${detail}` : label} tabIndex={title ? 0 : undefined} {...scrub}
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
        }}>
        {mode === 'fill' && <Grid domain={domain} step={step} />}
        {unrecorded_from !== null && <Box data-unrecorded="" title={`Not recorded: the recording of this clock ends at tick ${row.recorded_end}`}
            sx={{ position: 'absolute', top: 0, bottom: 0, left: x(unrecorded_from), right: 0, background: UNRECORDED_PAINT, borderLeft: '2px solid var(--studio-control)', display: 'flex', alignItems: 'center', overflow: 'hidden', pointerEvents: 'none' }}>
            {height >= 14 && <Typography variant="caption" sx={{ px: 0.75, bgcolor: 'var(--studio-ruler)', color: 'var(--studio-quiet)', fontSize: 11, fontFamily: MONO, whiteSpace: 'nowrap', lineHeight: 1 }}>not recorded</Typography>}
        </Box>}
        {row.bars.map((bar, index) => {
            const start = Math.max(bar.start, domain.start), end = Math.min(bar.end, domain.end);
            if (end <= start) return null;
            return <Box key={index} title={barLabel(bar, bar.own)} data-bar=""
                sx={{
                    position: 'absolute', top: inset, bottom: inset, left: x(start), width: w(start, end), borderRadius: '1.5px',
                    ...(mode === 'outline' ? { border: `2px dashed ${OTHER}`, boxSizing: 'border-box', bgcolor: 'color-mix(in srgb, var(--studio-other) 8%, transparent)' }
                        : {
                            ...timingPaint(bar.styles[0], bar.idle),
                            ...(mode === 'ghost' && { borderTop: `2px dashed ${OTHER}` }),
                            ...(missed ? { outline: `2px solid ${MISS}`, outlineOffset: 1 } : {}),
                        }),
                }} data-idle={bar.idle ? '' : undefined} />;
        })}
        <Box aria-hidden sx={{
            position: 'absolute', top: -2, bottom: -2, left: 'var(--playhead)',
            zIndex: 1, ...PLAYHEAD_KEYLINE_SX,
        }} />
    </Box>;
    return title ? <Tooltip title={title} describeChild>{lane}</Tooltip> : lane;
}

function EndIcon({ end }: { end: End }) {
    const name = end.type === 'belt' ? 'turbo-transport-belt' : end.type === 'chest' ? end.chest ?? 'steel-chest' : end.type === 'drill' ? 'electric-mining-drill' : end.recipe ?? 'assembling-machine-3';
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
    const down = useTheme().breakpoints.down('md');
    const scroller = useRef<HTMLDivElement>(null);
    const [measured, setSpace] = useState(0);
    // stacked, the rows take their content height: sizing them from their own height would feed back into itself
    const space = stacked ? 0 : measured;
    useEffect(() => {
        const element = scroller.current;
        if (!element) return;
        const observer = new ResizeObserver(([entry]) => setSpace(entry.contentRect.height));
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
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

    return <Box ref={scroller} data-timing-rows="" sx={{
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
                                                label={item.rows.map(it => it.label).join(', ')} />
                                            {emptyNoteOf(row) && <Typography variant="caption" sx={{ position: 'absolute', left: 8, top: 3, color: 'var(--studio-quiet)', pointerEvents: 'none', fontFamily: MONO, fontSize: 11 }}>{emptyNoteOf(row)}</Typography>}
                                            {row.note === 'Always on' && <Typography variant="caption" sx={{ position: 'absolute', left: 8, top: 3, color: 'var(--studio-track-label)', fontWeight: 700, fontSize: 11, pointerEvents: 'none', bgcolor: '#1a1a1a', px: 0.5, borderRadius: '2px' }}>Always on</Typography>}
                                            {other_row && <Box sx={{ mt: '2px', position: 'relative' }}><Lane row={other_row} domain={domain} height={Math.round(row_height * 0.6)} mode={props.other_mode} step={step}
                                                title={other_recording || undefined}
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
