import type { EntitySelection } from '@/utils/entitySelector';
import { compareItems, isItemRef, ItemMap, ItemSet, sameItem, recipeRef, type ItemRef, type RecipeRef, entityLabel } from 'clock-generator/light';
/** Timing rows from programmed enable windows and the selected simulation recording. */
import type { Config, TimelineRecording } from 'clock-generator/browser';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { windowCycleTicksOf } from '@/utils/swingCounts';
import { wiredWindowsOf } from '@/utils/wiredWindows';
import { normalizeWindows, opensOncePerCycle, untilOf } from '@/utils/wakeWindows';
import { sentenceStart } from '@/utils/entityLabel';
import { chestConfigItems, chestTypeIcon } from '@/utils/configForm/formData';
import { itemChartStyles, type ItemChartStyle } from '@/theme/beltCharts';
import { timelineStateLabel, timelineStateStyle } from './timelinePresentation';

/** The timing rows of an entity on the build: the inserter itself, or every inserter that takes from or drops into it */
export function inserterRowsOf(inserters: Config['inserters'] | undefined, entity: EntitySelection): string[] {
    if (entity.kind === 'inserter') return [`inserter:${entity.id}`];
    return (inserters ?? []).flatMap((inserter, index) => [inserter.source, inserter.sink].some(end => end.type === entity.kind && end.id === entity.id)
        ? [`inserter:${inserter.id ?? index + 1}`] : []);
}

export type TimingView = 'windows' | 'activity' | 'cycles' | 'transfers' | 'flow' | 'replay';
export type GroupBy = 'route' | 'item' | 'none';

export const VIEW_NAMES: Record<TimingView, string> = {
    windows: 'Enable windows', activity: 'Activity', cycles: 'Period parts', transfers: 'Item transfers', flow: 'Flow replay', replay: 'Layout replay',
};

/** Ticks [start, end): one drawn mark */
export interface Bar {
    start: number;
    end: number;
    /** One style: an item's colour, the neutral "enabled" colour, or a recorded state */
    styles: ItemChartStyle[];
    /** What the bar is, before its ticks: "On", "16 Copper plate", "Working" */
    text: string;
    /** The recorded state of an activity bar */
    state?: string;
    /** The window this bar draws a segment of (a window that wraps past the end of the cycle draws two) */
    window?: number;
    /** A repeat of a programmed bar: its ticks in its own window cycle */
    own?: { start: number; end: number };
    /** Part of an enable window where the recording has no swing: drawn paler in its item's colour */
    idle?: boolean;
}

/** "On, ticks 4–25", and for a repeat of a programmed bar the ticks it has in its own window cycle */
export function barLabel(bar: Bar, own?: { start: number; end: number }): string {
    const ticks = `ticks ${bar.start}–${bar.end - 1}`;
    return own && own.start !== bar.start ? `${bar.text}, ${ticks} (ticks ${own.start}–${own.end - 1} of its period, repeated)` : `${bar.text}, ${ticks}`;
}

export interface End { type: string; id: number; key: string; recipe?: RecipeRef; chest?: string }

export type RowKind = 'inserter' | 'drill' | 'machine';

export interface TimingRow {
    /** "inserter:5", "drill:2", "machine:3" */
    id: string;
    kind: RowKind;
    number: number;
    label: string;
    items: ItemRef[];
    /** A machine's recipe */
    recipe?: RecipeRef;
    source?: End;
    sink?: End;
    bars: Bar[];
    /** Programmed bars repeat every window cycle; recorded bars (swings, activity) stand once */
    repeats: boolean;
    /** The ticks after which the bars repeat, where the inserter has a clock of its own; else the window cycle's */
    own_cycle?: number;
    /** Recorded rows: the recording covers ticks [0, recordedEnd) */
    recorded_end?: number;
    /** Said in place of bars: "Always on", "No windows" */
    note?: string;
    /** Why the inserter is always on, below its lane */
    reason?: string;
    /** The row's programmed enable windows, for grouping and the compare notes */
    windows_key: string;
    window_count: number;
    /** Some window does not open once in every window cycle, so the count is not one of openings */
    uncounted?: boolean;
    /** Recorded swings (hand loads delivered) in the recorded window cycle */
    swing_count: number;
}

/** The build's ends, as a group names them: a belt or chest itself, a machine by its recipe */
function endOf(config: Config | null | undefined, end: { type: string; id: number } | undefined): End | undefined {
    if (!end) return undefined;
    if (end.type === 'machine' || end.type === 'furnace') {
        const recipe = config?.machines?.find(machine => machine.id === end.id)?.recipe;
        return { type: 'machine', id: end.id, key: recipe ? `machine:${recipe.name}:${recipe.quality}` : `machine:${end.id}`, recipe };
    }
    const chest = end.type === 'chest' ? config?.chests?.find(it => it.id === end.id) : undefined;
    return { type: end.type, id: end.id, key: `${end.type}:${end.id}`, ...(chest && { chest: 'prototype' in chest && chest.prototype || chestTypeIcon(chest.type) }) };
}

const idOf = (id: string | undefined) => id ? { type: id.split(':')[0], id: Number(id.split(':')[1]) } : undefined;

/** The ends a drill is grouped by: drills are like entities, so the key is the kind */
const drillEnd = (id: number): End => ({ type: 'drill', id, key: 'drill' });

type RouteRow = Pick<TimingRow, 'id' | 'kind' | 'number' | 'label' | 'items' | 'source' | 'sink'>;

function moverRowIds(config: Config | null | undefined, clock: ClockAlternativeView): Set<string> {
    return new Set<string>([
        ...clock.stateTransitionHistory.entities.filter(entity => entity.entity_type === 'inserter' || entity.entity_type === 'drill').map(entity => entity.entity_id),
        ...Object.keys(clock.clockWindows).filter(id => id.startsWith('inserter:') || id.startsWith('drill:')),
        ...(config?.inserters ?? []).map((inserter, index) => `inserter:${inserter.id ?? index + 1}`),
        ...(config?.drills?.configs ?? []).map(drill => `drill:${drill.id}`),
    ]);
}

/** Number of inserter and drill rows a clock preview draws. */
export function moverRowCount(config: Config | null | undefined, clock: ClockAlternativeView): number {
    return moverRowIds(config, clock).size;
}

/** Inserters and drills of the build in number order (inserters first), with their items and ends */
function baseRows(config: Config | null | undefined, clock: ClockAlternativeView, recording: TimelineRecording | null, known?: Map<string, ItemRef[]>): RouteRow[] {
    const entities = new Map(clock.stateTransitionHistory.entities.map(entity => [entity.entity_id, entity]));
    const ids = moverRowIds(config, clock);
    const transferred = new Map(clock.transferHistory?.entities.map(entity => [
        entity.entity_id, [...new ItemSet(entity.transfers.map(transfer => transfer.item_name))],
    ]));
    const recorded = new Map((recording?.entities ?? []).map(entity => [entity.id, entity]));
    const itemsOf = (id: string, fallback: ItemRef[]) => {
        const items = recorded.get(id)?.items ?? entities.get(id)?.items ?? known?.get(id);
        return items?.length ? [...items] : fallback;
    };
    const rows: RouteRow[] = [];
    for (const id of ids) {
        const kind = id.split(':')[0] as RowKind;
        const number = Number(id.split(':')[1]);
        const entity = entities.get(id);
        if (kind === 'drill') {
            const drill = config?.drills?.configs?.find(it => it.id === number);
            rows.push({
                id, kind, number, label: entityLabel('drill', number),
                items: itemsOf(id, drill ? [drill.mined_item_name] : []),
                source: drillEnd(number),
                sink: endOf(config, drill?.target ?? idOf(entity?.sink?.entity_id)),
            });
            continue;
        }
        const inserter = config?.inserters?.find((it, index) => (it.id ?? index + 1) === number);
        const chest = inserter?.source.type === 'chest' ? config?.chests?.find(it => it.id === inserter.source.id) : undefined;
        const fallback = inserter?.filter_mode === 'blacklist' ? transferred.get(id) ?? []
            : inserter?.filters?.length ? inserter.filters : chest && config ? chestConfigItems(chest, config) : [];
        rows.push({
            id, kind, number, label: entityLabel('inserter', number),
            items: itemsOf(id, fallback),
            source: endOf(config, inserter?.source ?? idOf(entity?.source?.entity_id)),
            sink: endOf(config, inserter?.sink ?? idOf(entity?.sink?.entity_id)),
        });
    }
    return rows.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'inserter' ? -1 : 1) || a.number - b.number);
}

/** One colour per item for every view and every clock: from the clocks' histories, then the build's belts and filters */
export function itemStylesOf(clocks: ClockAlternativeView[], config?: Config | null): ItemMap<ItemChartStyle> {
    return itemChartStyles([
        ...clocks.flatMap(clock => clock.stateTransitionHistory.entities.flatMap(entity => entity.items)),
        ...(config?.belts ?? []).flatMap(belt => belt.lanes.map(lane => lane.ingredient)),
        ...clocks.flatMap(clock => clock.transferHistory?.entities.flatMap(entity => entity.transfers.map(transfer => transfer.item_name)) ?? []),
        ...(config?.inserters ?? []).flatMap(inserter => inserter.filter_mode === 'blacklist' ? [] : inserter.filters ?? []),
        ...(config?.drills?.configs ?? []).map(drill => drill.mined_item_name),
    ].filter(isItemRef));
}

/** What each inserter and drill carries, from any clock's history (the build is the same for every clock) */
export function knownItemsOf(clocks: ClockAlternativeView[]): Map<string, ItemRef[]> {
    const out = new Map<string, ItemRef[]>();
    for (const clock of clocks) for (const entity of clock.stateTransitionHistory.entities) if (entity.items.length && !out.has(entity.entity_id)) out.set(entity.entity_id, [...entity.items]);
    return out;
}

/** Said of a drill: the recording has its state and its stock, not its drops */
export const DROPS_NOT_RECORDED = 'Drops not recorded';

const GREY: ItemChartStyle = { color: 'var(--studio-neutral)', pattern: 'diagonal' };

/** One hand load of an inserter in the recording: its pickups, then its drops */
interface Load { start: number; end: number; item?: ItemRef; picked: number; dropped: number; dropping: boolean }

/**
 * The hand loads of an inserter, from the recording's pickup and drop events: a load starts at a pickup that
 * follows a drop and ends at its last drop. A load whose pickups fell before the recording (drops only) starts at its
 * first drop; one still held at the end (pickups only) ends at its last pickup.
 */
function loadsByEntity(recording: TimelineRecording | null) {
    const by_entity = new Map<string, Load[]>();
    for (const event of recording?.events ?? []) {
        if (event.kind !== 'pickup' && event.kind !== 'drop') continue;
        const loads = by_entity.get(event.entity_id) ?? [];
        if (!loads.length) by_entity.set(event.entity_id, loads);
        let current = loads.at(-1);
        if (!current || (event.kind === 'pickup' && current.dropping)) {
            current = { start: event.tick, end: event.tick + 1, picked: 0, dropped: 0, dropping: false };
            loads.push(current);
        }
        if (event.kind === 'pickup') current.picked += event.amount; else current.dropped += event.amount;
        current.item ??= event.item;
        current.end = event.tick + 1;
        current.dropping = event.kind === 'drop';
    }
    return by_entity;
}

/** The recorded swings of an inserter, each in its item's colour */
function swingBars(loads: Load[], styles: ItemMap<ItemChartStyle>, itemLabel: (item: ItemRef) => string): Bar[] {
    return loads.map(load => {
        const what = load.item ? itemLabel(load.item) : 'items';
        const text = load.dropped && load.picked ? `${load.dropped} ${what} swung`
            : load.dropped ? `${load.dropped} ${what} dropped (picked up before the recording)` : `${load.picked} ${what} picked up, still held at the end`;
        return { start: load.start, end: load.end, styles: [(load.item && styles.get(load.item)) || GREY], text };
    });
}

/**
 * The rows of one clock in one view. Swings and activity need the clock's recording. Enable windows take the colour of
 * the item the inserter carries; with the recording, a window splits along the time axis by the item of its swings,
 * solid where a swing is, paler where the inserter is on without one. `not_recorded`: no recording will come. `mode`: the
 * run the rows stand for, the blueprint's or the plan's.
 */
export function rowsOf(view: TimingView, config: Config | null | undefined, clock: ClockAlternativeView, styles: ItemMap<ItemChartStyle>,
    recording: TimelineRecording | null, itemLabel: (item: ItemRef) => string, known?: Map<string, ItemRef[]>, not_recorded = false,
    mode: 'clock' | 'plan' = 'clock'): TimingRow[] {
    const W = windowCycleTicksOf(clock);
    const no_recording = not_recorded ? 'Not recorded' : 'Recording…';
    const by_entity = loadsByEntity(recording);
    const wired_windows = wiredWindowsOf(clock, mode);
    const rows = baseRows(config, clock, recording, known).map((route): TimingRow => {
        const loads = by_entity.get(route.id) ?? [];
        const control = clock.inserterClocks?.[route.id], own_clock = control?.own_clock ? control : undefined;
        const raw = own_clock ? own_clock.windows ?? [own_clock.window] : wired_windows[route.id];
        const windows = raw === undefined ? null : normalizeWindows(raw, own_clock?.modulus ?? W);
        const row: TimingRow = {
            ...route, bars: [], repeats: true, ...(own_clock && { own_cycle: own_clock.modulus }),
            windows_key: windows === null ? 'always' : (own_clock ? `${own_clock.modulus}:` : '') + JSON.stringify(windows.map(window => window.segments.map(segment => [segment.start, segment.end]))),
            window_count: windows?.length ?? 0, uncounted: windows !== null && !opensOncePerCycle(windows, own_clock?.modulus ?? W), swing_count: loads.filter(load => load.dropped > 0).length,
        };
        if (view === 'transfers') {
            if (!recording) return { ...row, repeats: false, note: no_recording };
            const bars = swingBars(loads, styles, itemLabel);
            return { ...row, bars, repeats: false, recorded_end: recording.end_tick, note: bars.length ? undefined : route.kind === 'drill' ? DROPS_NOT_RECORDED : 'No swings' };
        }
        if (view === 'activity') return activityRow(row, recording, W, no_recording);
        const own = (row.items[0] && styles.get(row.items[0])) || GREY;
        if (windows === null) return { ...row, bars: [{ start: 0, end: W, styles: [{ ...own, pattern: 'diagonal' }], text: 'Always on' }], note: 'Always on',
            ...(clock.clockWindows[route.id] !== undefined && { reason: 'Not on the clock, so not wired.' }) };
        if (windows.length === 0) return { ...row, note: 'Never on' };
        const swings = swingBars(loads, styles, itemLabel);
        const bars = windows.flatMap((window, index) => window.segments.flatMap(segment => {
            const start = segment.start, end = untilOf(segment), text = `On (window ${window.start}–${window.end})`;
            // a clock of its own repeats apart from the window cycle, so no window of it stands for the swings of one recording
            // the drops of a drill are not recorded, so no part of its window is known to be idle
            if (!recording || own_clock || route.kind === 'drill') return [{ start, end, styles: [own], text, window: index }];
            // the swings inside this segment (a swing past the end of the cycle comes round to its start)
            const inside = swings.flatMap(swing => [0, -W, W].flatMap(shift => {
                const from = Math.max(start, swing.start + shift), to = Math.min(end, swing.end + shift);
                return to > from ? [{ ...swing, start: from, end: to }] : [];
            })).sort((a, b) => a.start - b.start);
            const out: Bar[] = [];
            let at = start;
            for (const [i, swing] of inside.entries()) {
                if (swing.start > at) out.push({ start: at, end: swing.start, styles: inside[i].styles, text: `${text}, no swing`, window: index, idle: true });
                out.push({ ...swing, start: Math.max(at, swing.start), text: `${text}: ${swing.text}`, window: index });
                at = Math.max(at, swing.end);
            }
            if (at < end) out.push({ start: at, end, styles: inside.length ? inside[inside.length - 1].styles : [own], text: `${text}, no swing`, window: index, idle: true });
            return out.filter(bar => bar.end > bar.start);
        }));
        return { ...row, bars };
    });
    if (view !== 'activity') return rows;
    // the machines the inserters feed and empty: their recorded states, next to their inserters
    const machines = (recording?.entities ?? []).filter(entity => entity.type === 'machine').map((entity): TimingRow => {
        const number = Number(entity.id.split(':')[1]);
        return activityRow({ id: entity.id, kind: 'machine', number, label: entityLabel('machine', number), items: [], recipe: entity.recipe ? recipeRef(entity.recipe) : undefined,
            bars: [], repeats: false, windows_key: 'machine', window_count: 0, swing_count: 0 }, recording, W, no_recording);
    });
    return [...rows, ...machines.sort((a, b) => a.number - b.number)];
}

function activityRow(row: TimingRow, recording: TimelineRecording | null, w: number, no_recording: string): TimingRow {
    const entity = recording?.entities.find(it => it.id === row.id);
    const state = entity?.signals.find(signal => signal.id === 'state');
    if (!state) return { ...row, repeats: false, bars: [], recorded_end: recording ? 0 : undefined, note: recording ? 'Not recorded' : no_recording };
    const end = recording?.end_tick ?? w;
    const bars: Bar[] = [];
    for (let i = 0; i < state.ticks.length; i++) {
        const start = state.ticks[i], stop = Math.min(state.ticks[i + 1] ?? end, end);
        const value = state.values[i];
        if (stop <= start || isItemRef(value) || typeof value !== 'string') continue;
        bars.push({ start, end: stop, styles: [timelineStateStyle(value)], text: timelineStateLabel(value), state: value.toLowerCase() });
    }
    return { ...row, bars, repeats: false, recorded_end: end };
}

/** Number ranges: "1–2, 4" */
export function rangesText(numbers: number[]): string {
    const sorted = [...new Set(numbers)].sort((a, b) => a - b);
    const parts: string[] = [];
    for (let i = 0; i < sorted.length; i++) {
        let j = i;
        while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
        parts.push(j === i ? `${sorted[i]}` : j === i + 1 ? `${sorted[i]}, ${sorted[j]}` : `${sorted[i]}–${sorted[j]}`);
        i = j;
    }
    return parts.join(', ');
}

/** Enabled entities by kind: "Inserters 1–3, drill 1" */
export function enabledText(ids: string[]): string {
    const numbers = (kind: RowKind) => ids.filter(id => id.startsWith(`${kind}:`)).map(id => Number(id.split(':')[1]));
    const inserters = numbers('inserter'), drills = numbers('drill');
    const text = [inserters.length && `inserters ${rangesText(inserters)}`, drills.length && `${drills.length === 1 ? 'drill' : 'drills'} ${rangesText(drills)}`]
        .filter(Boolean).join(', ');
    return sentenceStart(text);
}

/** Enabled entities where their kind is known from the place: the numbers alone, unless the clock has drills too */
export const enabledNumbers = (ids: string[], drills: boolean) => drills ? enabledText(ids) : rangesText(ids.map(id => Number(id.split(':')[1])));

const TYPE_NAME: Record<string, [string, string]> = {
    belt: ['Belt', 'Belts'], machine: ['Machine', 'Machines'], chest: ['Chest', 'Chests'], drill: ['Drill', 'Drills'],
};

function endsText(ends: End[]): string {
    if (ends.length === 0) return '—';
    const [one, many] = TYPE_NAME[ends[0].type] ?? [ends[0].type, `${ends[0].type}s`];
    const ids = [...new Set(ends.map(end => end.id))];
    return `${ids.length > 1 ? many : one} ${rangesText(ids)}`;
}

export interface RowGroup {
    key: string;
    /** "Belt 1 → Machines 1–2", or the items */
    title: string;
    sources: End[];
    sinks: End[];
    items: ItemRef[];
    rows: TimingRow[];
}

/** The kind of an end, for "like entities": any belt, any chest, a machine of one recipe, any drill */
const kindOf = (ends: End[]) => [...new Set(ends.map(end => end.type === 'machine' ? end.key : end.type))].sort().join('+');
const windowsOfGroup = (group: RowGroup) => [...new Set(group.rows.map(row => row.windows_key))].sort().join('|');

function isAlwaysOnSupply(group: RowGroup): boolean {
    return group.sources.length > 0 && group.rows.every(row => row.kind === 'machine'
        || (row.kind === 'inserter' && row.source?.chest === 'infinity-chest' && row.windows_key === 'always'));
}

/**
 * Rows grouped by where they take from and drop to, by item, or one group. By source → sink, groups whose sources are the
 * same kind of entity, whose sinks are the same kind and whose enable windows are the same merge: "Belts 1, 2 → Machines 1–4".
 * Machine rows (Activity) join the group of the first inserter that feeds them, else of the first that empties them.
 */
export function groupRows(rows: TimingRow[], by: GroupBy, itemLabel: (item: ItemRef) => string): RowGroup[] {
    const movers = rows.filter(row => row.kind !== 'machine');
    const machines = rows.filter(row => row.kind === 'machine');
    let groups: RowGroup[];
    if (by === 'none') groups = [{ key: 'all', title: '', sources: [], sinks: [], items: [], rows: [...movers] }];
    else {
        const all_items = [...new ItemSet(movers.flatMap(row => row.items))].sort(compareItems);
        const item_indices = new ItemMap(all_items.map((item, index) => [item, index]));
        const by_key = new Map<string, RowGroup>();
        for (const row of movers) {
            const key = by === 'route' ? `${row.source?.key ?? '?'}>${row.sink?.key ?? '?'}` : [...new ItemSet(row.items)].sort(compareItems).map(item => item_indices.get(item)).join('+') || '?';
            const group = by_key.get(key) ?? { key, title: '', sources: [], sinks: [], items: [], rows: [] };
            group.rows.push(row);
            if (row.source) group.sources.push(row.source);
            if (row.sink) group.sinks.push(row.sink);
            for (const item of row.items) if (!group.items.some(entry => sameItem(entry, item))) group.items.push(item);
            by_key.set(key, group);
        }
        groups = [...by_key.values()].sort((a, b) => a.rows[0].number - b.rows[0].number);
        if (by === 'route') {
            const merged: RowGroup[] = [];
            for (const group of groups) {
                const like = merged.find(it => kindOf(it.sources) === kindOf(group.sources) && kindOf(it.sinks) === kindOf(group.sinks) && windowsOfGroup(it) === windowsOfGroup(group));
                if (!like) { merged.push({ ...group, rows: [...group.rows], sources: [...group.sources], sinks: [...group.sinks], items: [...group.items] }); continue; }
                like.key = `${like.key}&${group.key}`;
                like.rows = [...like.rows, ...group.rows].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'inserter' ? -1 : 1) || a.number - b.number);
                like.sources.push(...group.sources);
                like.sinks.push(...group.sinks);
                for (const item of group.items) if (!like.items.some(entry => sameItem(entry, item))) like.items.push(item);
            }
            groups = merged;
        }
        groups = groups.map(group => ({
            ...group,
            title: by === 'route' ? `${endsText(group.sources)} → ${endsText(group.sinks)}` : group.items.map(itemLabel).join(' + ') || 'No item',
        }));
    }
    if (machines.length) {
        const rest: TimingRow[] = [];
        for (const machine of machines) {
            const home = groups.find(group => group.rows.some(row => row.kind !== 'machine' && row.sink?.type === 'machine' && row.sink.id === machine.number))
                ?? groups.find(group => group.rows.some(row => row.kind !== 'machine' && row.source?.type === 'machine' && row.source.id === machine.number));
            if (home) home.rows.push(machine); else rest.push(machine);
        }
        if (rest.length) groups.push({ key: 'machines', title: by === 'none' ? '' : 'Other machines', sources: [], sinks: [], items: [], rows: rest });
    }
    // Reorder after attaching Activity rows so each machine stays with its original route.
    if (by === 'route') groups.sort((a, b) => Number(isAlwaysOnSupply(a)) - Number(isAlwaysOnSupply(b)));
    return groups;
}

/** Spans of bars that touch or overlap, for a group header: "ticks 4–25 · 180–201"; ticks between are left out */
const IDLE_STATES = new Set(['disabled_by_control_behavior', 'disabled']);
export function spansText(bars: Bar[], limit = 3): string {
    const sorted = [...bars].filter(bar => !bar.state || !IDLE_STATES.has(bar.state)).sort((a, b) => a.start - b.start);
    const merged: { start: number; end: number }[] = [];
    for (const bar of sorted) {
        const last = merged[merged.length - 1];
        // half-open [start, end): bars merge only where one starts at or before the other ends
        if (last && bar.start <= last.end) last.end = Math.max(last.end, bar.end);
        else merged.push({ start: bar.start, end: bar.end });
    }
    if (merged.length === 0) return '';
    const shown = merged.slice(0, limit).map(span => span.end - span.start === 1 ? `${span.start}` : `${span.start}–${span.end - 1}`);
    return `ticks ${shown.join(' · ')}${merged.length > limit ? ` · +${merged.length - limit}` : ''}`;
}

export const timingKey = (row: TimingRow | undefined) => row
    ? JSON.stringify([row.note ?? '', row.reason ?? '', row.bars.map(bar => [bar.start, bar.end, bar.idle ? 1 : 0, bar.styles.map(style => style.color).join()])])
    : '-';
