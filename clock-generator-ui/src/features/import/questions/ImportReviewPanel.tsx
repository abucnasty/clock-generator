import { Box, Button, FormControlLabel, Radio, RadioGroup, Typography, useMediaQuery } from '@mui/material';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useGameNames } from '@/hooks/useGameNames';
import type { ItemRef } from 'clock-generator/light';
import type { ReviewFilter, SessionRow, Stop, StopState } from '@/utils/importSessionModel';
import { StateMark } from './ImportPairedEditor';
import { sessionValueText, STATE_TEXT } from './importPanelWords';

const FILTERS: readonly { value: ReviewFilter; label: string }[] = [
    { value: 'open', label: 'Open' }, { value: 'inferred', label: 'Inferred' }, { value: 'defaults', label: 'Defaults' }, { value: 'all', label: 'All' },
];
/**
 * Each row is this tall, so only the rows in sight are mounted; on a phone the name and Edit stand above the values. A belt's
 * two items and two supplies fit, each on a line of its own and the longest item names with a quality on two
 */
const ROW_PX = 144;
const NARROW_ROW_PX = 216;
/** The height in a window of `WIDE` or more, where each lane's item and supply share one line */
const WIDE_ROW_PX = 64;
/**
 * Measured in Chromium: both lanes with the longest item name and a quality ("Uncommon electric energy interface equipment")
 * take two lines, 50 pixels, from a window of 1015 pixels; the rest is room for a wider scroll bar and longer supplies
 */
const WIDE = '(min-width: 1060px)';
/** Rows mounted above and below those in sight */
const OVERSCAN = 6;
/** The rows mounted before the list has a height (it is not laid out yet) */
const UNMEASURED_ROWS = 24;

const PART_TEXT: Record<SessionRow['kind'], string> = {
    'drill-ore': 'Mines', 'lane-item': 'Item', 'lane-export': 'Export', 'lane-sharing': 'Sharing', 'output-end': 'End', 'lane-supply': 'Supply',
};

const matches = (row: SessionRow, filter: ReviewFilter, drafts: ReadonlySet<string>) =>
    filter === 'all' || (filter === 'open' && (row.blocking || drafts.has(row.key))) || (filter === 'inferred' && row.source === 'inferred')
    || (filter === 'defaults' && row.source === 'default');

/** A line above the subjects that says what the import takes as it stands: the scope, the cuts, the settings */
export interface ReviewSummary {
    name: string;
    text: string;
    /** Where Edit goes; none where there is nothing to change */
    stop: Stop | null;
}

/** A belt the import did not ask about: its lanes' items are the blueprint's own */
export interface FixedBelt {
    place: number;
    first: number;
    lanes: readonly { lane: 1 | 2; item: ItemRef }[];
}

type Entry = { kind: 'stop'; state: StopState } | { kind: 'fixed'; belt: FixedBelt };

/** The subjects in the order Next visits them, with each fixed belt among the belts by its place */
function entriesOf(stops: readonly StopState[], fixed: readonly FixedBelt[]): Entry[] {
    const waiting = [...fixed].sort((a, b) => a.place - b.place);
    const entries: Entry[] = [];
    let belts_seen = false;
    for (const state of stops) {
        const place = state.stop.kind === 'belt' ? state.stop.place : null;
        if (place !== null) belts_seen = true;
        // the fixed belts before this belt (a belt's own row before its other parts), or all that are left once the belts are past
        while (waiting.length > 0 && (place === null ? belts_seen : waiting[0].place <= place)) entries.push({ kind: 'fixed', belt: waiting.shift()! });
        entries.push({ kind: 'stop', state });
    }
    return [...entries, ...waiting.map(belt => ({ kind: 'fixed' as const, belt }))];
}

interface ImportReviewPanelProps {
    stops: readonly StopState[];
    rows: readonly SessionRow[];
    /** The rate fields whose kept entry keeps Import off */
    blocking_drafts: readonly string[];
    filter: ReviewFilter;
    onFilterChange: (filter: ReviewFilter) => void;
    /** Where the list was scrolled to, restored on Back to review */
    scroll: number;
    onScrollChange: (scroll: number) => void;
    /** The name of a stop, as Next and the editor say it */
    nameOf: (stop: Stop, row?: SessionRow) => string;
    onEdit: (stop: Stop) => void;
    /** Goes to the first open stop; offered while one is open */
    onResume: (() => void) | null;
    /** The scope, the cuts and the settings, above the subjects in every filter */
    summaries?: readonly ReviewSummary[];
    /** The belts not asked about, shown as Fixed under All */
    fixed?: readonly FixedBelt[];
    /** A phone: each row stacks its name and Edit above its values */
    narrow?: boolean;
}

/** A fixed lane of a belt: its item from the blueprint, marked Fixed */
function FixedLane({ first, lane, item, itemLabel }: FixedBelt['lanes'][number] & { first: number; itemLabel: (item: ItemRef) => string }) {
    return <Box component="span" data-review-key={`fixed:${first}:${lane}`} sx={{ display: 'inline-flex', gap: 0.75, alignItems: 'center' }}
        aria-label={[`Item lane ${lane}`, itemLabel(item), STATE_TEXT.fixed.text].join(', ')}>
        <Typography variant="caption" color="text.secondary">Item {lane}</Typography>
        <Typography variant="body2" component="span">{itemLabel(item)}</Typography>
        <StateMark state="fixed" />
    </Box>;
}

/** What a row of the table holds: its field, its value and how it stands */
function KeyValue({ row, itemLabel }: { row: SessionRow; itemLabel: (item: ItemRef) => string }) {
    const value = sessionValueText(row, itemLabel);
    return <Box component="span" data-review-key={row.key} data-answered={row.source === 'answered' ? '' : undefined} sx={{ display: 'inline-flex', gap: 0.75, alignItems: 'center' }}
        aria-label={[PART_TEXT[row.kind] + (row.lane === undefined ? '' : ` lane ${row.lane}`), value, STATE_TEXT[row.source].text].filter(Boolean).join(', ')}>
        <Typography variant="caption" color="text.secondary">{PART_TEXT[row.kind]}{row.lane !== undefined && ` ${row.lane}`}</Typography>
        <Typography variant="body2" component="span">{value}</Typography>
        <StateMark state={row.source} />
    </Box>;
}

/** A belt's items and supplies, each lane from a line of its own. A fixed item shows under All, and beside its supply always. */
function BeltLanes({ rows, fixed, all, itemLabel }: { rows: readonly SessionRow[]; fixed: FixedBelt | undefined; all: boolean; itemLabel: (item: ItemRef) => string }) {
    return ([1, 2] as const).map(lane => {
        const own = rows.filter(row => row.lane === lane);
        const known = all || own.some(row => row.kind === 'lane-supply') ? fixed?.lanes.find(it => it.lane === lane) : undefined;
        if (own.length === 0 && known === undefined) return null;
        return <Box key={lane} sx={{ flexBasis: '100%', display: 'flex', flexWrap: 'wrap', columnGap: 2, rowGap: 0.25 }}>
            {fixed !== undefined && known !== undefined && <FixedLane first={fixed.first} {...known} itemLabel={itemLabel} />}
            {own.map(row => <KeyValue key={row.key} row={row} itemLabel={itemLabel} />)}
        </Box>;
    });
}

/**
 * Review all: the scope, the cuts and the settings, then every subject in the order Next visits them (scope, drills, belts,
 * the rest), each row with what its keys hold and how they stand, filtered to Open, Inferred, Defaults or All; All also
 * has the belts the import did not ask about, as Fixed. Only the rows in sight are mounted, so a build with hundreds of
 * belts opens at once.
 */
export function ImportReviewPanel({ stops, rows, blocking_drafts, filter, onFilterChange, scroll, onScrollChange, nameOf, onEdit, onResume, summaries = [], fixed = [], narrow = false }: ImportReviewPanelProps) {
    const { itemLabel } = useGameNames();
    const drafts = new Set(blocking_drafts);
    const by_key = new Map(rows.map(row => [row.key, row]));
    const fixed_lanes = fixed.reduce((sum, belt) => sum + belt.lanes.length, 0);
    const count = (which: ReviewFilter) => rows.filter(row => matches(row, which, drafts)).length + (which === 'all' ? fixed_lanes : 0);
    // a fixed lane of a belt with an asked lane or a supply goes in that belt's row; any other belt has a row of its own
    const asked_places = new Set(stops.flatMap(state => state.stop.kind === 'belt' && state.stop.part === 'items' ? [state.stop.place] : []));
    const fixed_with = new Map(fixed.filter(belt => asked_places.has(belt.place)).map(belt => [belt.place, belt]));
    const own_rows = fixed.filter(belt => !asked_places.has(belt.place));
    const shown = entriesOf(stops, filter === 'all' ? own_rows : []).filter(entry => entry.kind === 'fixed'
        || entry.state.keys.some(key => { const row = by_key.get(key); return row !== undefined && matches(row, filter, drafts); }));
    const wide = useMediaQuery(WIDE);
    const row_px = narrow ? NARROW_ROW_PX : wide ? WIDE_ROW_PX : ROW_PX;
    const list = useRef<HTMLDivElement>(null);
    // the summaries scroll with the rows, above them: the rows in sight are counted from below them
    const subjects = useRef<HTMLUListElement>(null);
    const rowsTop = (scroll_top: number) => Math.max(0, scroll_top - (subjects.current?.offsetTop ?? 0));
    const [height, setHeight] = useState<number | null>(null);
    const [top, setTop] = useState(scroll);
    useLayoutEffect(() => {
        const element = list.current;
        if (element === null) return;
        element.scrollTop = scroll;
        setHeight(element.clientHeight > 0 ? element.clientHeight : null);
        setTop(rowsTop(scroll));
        // the scroll a Back to review brings back is the one the list opened with
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    // a window that changes its size with the list open: the list has another height, and at another height of the rows the
    // first row in sight stays the first one
    useEffect(() => {
        const element = list.current;
        if (element === null || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(() => { if (element.clientHeight > 0) setHeight(element.clientHeight); });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    const placed_px = useRef(row_px);
    useLayoutEffect(() => {
        const element = list.current, before = placed_px.current;
        placed_px.current = row_px;
        // above the rows (the summaries in sight) nothing moves
        if (element === null || before === row_px || top === 0) return;
        const rows_top = top / before * row_px;
        element.scrollTop = rows_top + (subjects.current?.offsetTop ?? 0);
        setTop(rows_top);
        onScrollChange(element.scrollTop);
        // only a new row height moves the list; a scroll sets `top` itself
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [row_px]);
    const in_sight = height === null ? UNMEASURED_ROWS : Math.ceil(height / row_px);
    const first = Math.max(0, Math.floor(top / row_px) - OVERSCAN);
    const last = Math.min(shown.length, first + in_sight + 2 * OVERSCAN);
    return <Box role="region" aria-label="Review all" sx={{ display: 'flex', flexDirection: 'column', gap: 1, minHeight: 0, flex: '1 1 auto' }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
            <RadioGroup row aria-label="Show" value={filter} onChange={(_, value) => onFilterChange(value as ReviewFilter)}>
                {FILTERS.map(({ value, label }) => <FormControlLabel key={value} value={value} control={<Radio size="small" />}
                    label={<>{label} <Box component="span" sx={{ fontVariantNumeric: 'tabular-nums' }}>{count(value)}</Box></>} />)}
            </RadioGroup>
            {onResume && <Button size="small" variant="outlined" onClick={onResume}>Resume at first open</Button>}
        </Box>
        <Box ref={list} data-review-list="" tabIndex={-1} onScroll={event => { const at = event.currentTarget.scrollTop; setTop(rowsTop(at)); onScrollChange(at); }}
            sx={{ overflowY: 'auto', flex: '1 1 auto', minHeight: 120, position: 'relative' }}>
            {summaries.length > 0 && <Box component="dl" aria-label="Import as it stands" sx={{ m: 0, mb: 1, display: 'grid', gridTemplateColumns: 'minmax(0, max-content) minmax(0, 1fr) auto', columnGap: 1, rowGap: 0.25, alignItems: 'center' }}>
                {summaries.map(summary => <Box key={summary.name} data-review-summary={summary.name} sx={{ display: 'contents' }}>
                    <Typography component="dt" variant="body2" sx={{ fontWeight: 500 }}>{summary.name}</Typography>
                    <Typography component="dd" variant="body2" sx={{ m: 0, minWidth: 0, overflowWrap: 'anywhere' }}>{summary.text}</Typography>
                    {summary.stop === null ? <span /> : <Button size="small" aria-label={`Edit ${summary.name}`} onClick={() => onEdit(summary.stop!)}>Edit</Button>}
                </Box>)}
            </Box>}
            {shown.length === 0 && <Typography variant="body2" color="text.secondary">Nothing here.</Typography>}
            <Box component="ul" ref={subjects} aria-label="Subjects" sx={{ listStyle: 'none', m: 0, p: 0, height: shown.length * row_px, position: 'relative' }}>
                {shown.slice(first, last).map((entry, index) => {
                    const at = { position: 'absolute', top: (first + index) * row_px, left: 0, right: 0, height: row_px, borderBottom: '1px solid', borderColor: 'divider', px: 0.5,
                        ...(narrow ? { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', alignContent: 'center', columnGap: 1 } : { display: 'flex', gap: 1, alignItems: 'center' }) } as const;
                    const values = { flex: '1 1 auto', display: 'flex', flexWrap: 'wrap', columnGap: 2, rowGap: 0.25, overflow: 'hidden', maxHeight: narrow ? row_px - 40 : row_px - 8,
                        ...(narrow && { gridColumn: '1 / -1', gridRow: 2 }) } as const;
                    const name_sx = narrow ? { fontWeight: 500 } : { minWidth: 150, fontWeight: 500 };
                    if (entry.kind === 'fixed') {
                        const name = `Belt ${entry.belt.place}`;
                        return <Box component="li" key={`fixed:${entry.belt.first}`} data-review-row={name} sx={at}>
                            <Typography variant="body2" sx={name_sx}>{name}</Typography>
                            <Box sx={values}>
                                {entry.belt.lanes.map(lane => <FixedLane key={lane.lane} first={entry.belt.first} {...lane} itemLabel={itemLabel} />)}
                            </Box>
                        </Box>;
                    }
                    const state = entry.state;
                    const keys = state.keys.flatMap(key => { const row = by_key.get(key); return row === undefined ? [] : [row]; });
                    const name = nameOf(state.stop, keys[0]);
                    return <Box component="li" key={JSON.stringify(state.stop)} data-review-row={name} sx={at}>
                        <Typography variant="body2" sx={name_sx}>{name}</Typography>
                        <Box sx={values}>
                            {state.stop.kind === 'belt' && state.stop.part === 'items'
                                ? <BeltLanes rows={keys} fixed={fixed_with.get(state.stop.place)} all={filter === 'all'} itemLabel={itemLabel} />
                                : keys.map(row => <KeyValue key={row.key} row={row} itemLabel={itemLabel} />)}
                        </Box>
                        <Button size="small" aria-label={`Edit ${name}`} onClick={() => onEdit(state.stop)} sx={narrow ? { gridColumn: 2, gridRow: 1 } : undefined}>Edit</Button>
                    </Box>;
                })}
            </Box>
        </Box>
    </Box>;
}
