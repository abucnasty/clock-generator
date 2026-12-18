/**
 * The wake windows of a clock, row by row, as the Wake windows view draws them: pure functions over the data a clock
 * alternative carries. Every number here comes from the engine; the view counts no wake-ups of its own, so a changed
 * engine definition of a wake-up flows through unchanged. The words are in `wakeWindowCopy.ts`.
 */
import type { ItemRef } from 'clock-generator/light';
import type { AlwaysOnReason } from 'clock-generator/browser';
import type { ClockAlternativeView } from '../worker/types';
import { entityLabel, type LabelKind } from './entityLabel';
import { rowRouteText } from './wakeWindowCopy';
import type { EntityOption } from './inserterOptions';

/** Inclusive ticks of one window cycle */
export interface TickSpan {
    start: number;
    end: number;
}

export interface WakeWindow {
    /** First tick of the window; for a window that wraps past the end of the window cycle, `end` is less than `start` */
    start: number;
    /** Last tick of the window, inclusive */
    end: number;
    /** Ticks in the window, both ends included */
    length: number;
    /** What is drawn: one bar, or two for a window that wraps (from `start` to the end of the window cycle, then from 0) */
    segments: TickSpan[];
    wraps: boolean;
}

export type WakeWindowRowMode = 'windows' | 'always-on' | 'own-clock' | 'never';

/** A fuel inserter on a clock of its own: on `windowTicks` ticks every `everyTicks` */
export interface OwnClock {
    window_ticks: number;
    every_ticks: number;
    per_minute: number;
    item: ItemRef;
}

/** One end of a route as the wiring reference names it: "Belt 1", "Machine 2" and the id of the recipe a machine makes */
export interface RowEnd {
    label: string;
    recipe?: string;
}

export interface WakeWindowRow {
    /** The engine's entity id, "inserter:3" */
    id: string;
    kind: 'inserter' | 'drill';
    number: number;
    /** "Inserter 3" */
    label: string;
    /** The items it moves; empty when the run does not say. The screen shows them as icons. */
    items: ItemRef[];
    /** Between what, "Belt 1 to Machine 2"; a drill's "into Machine 1"; empty when the run does not say */
    route: string;
    /** The ends of the route, by name and recipe; absent when the run does not say (a drill has no source end) */
    from?: RowEnd;
    to?: RowEnd;
    source?: EntityOption;
    sink?: EntityOption;
    windows: WakeWindow[];
    mode: WakeWindowRowMode;
    /** Why the clock leaves it always on, when the engine says; only on a row in 'always-on' mode */
    always_on_reason?: AlwaysOnReason;
    /**
     * The drill or inserter that the reason names, by its items ("the inserter that takes iron ore", the engine's names);
     * absent where the reason names none, or the names were not carried
     */
    always_on_named?: string;
    own_clock?: OwnClock;
    /** Ticks of the window cycle it is on: the windows' lengths, the whole window cycle when always on */
    on_ticks: number;
    /** Share of the window cycle it is on, 0 to 1 */
    on_share: number;
    /** The engine's count for this inserter, a minute, one copy; null for a drill and when the clock has none */
    wake_ups_per_minute: number | null;
}

export type WakeWindowSource = Pick<
    ClockAlternativeView,
    'clockWindows' | 'stateTransitionHistory' | 'asBuilt' | 'fuelView' | 'simulationDurationTicks' | 'alwaysOnReasons'
> & Partial<Pick<ClockAlternativeView, 'assumptions'>>;

/** The drill or inserter that a drill's always-on reason names, by its items, from the names the engine carried */
function alwaysOnNamedOf(reason: AlwaysOnReason | undefined, entity_names: Readonly<Record<string, string>> | undefined): string | undefined {
    if (reason?.kind !== 'chest-drill') return undefined;
    const why = reason.why;
    const id = why.kind === 'other-drill' ? `drill:${why.drill_number}` : why.kind === 'filler' || why.kind === 'taker-without-window' ? `inserter:${why.inserter_number}` : undefined;
    return id === undefined ? undefined : entity_names?.[id];
}

/** Last tick of a window cycle: a window cycle of 600 ticks runs 0 to 599, a subtick one of 550.957 runs 0 to 550 */
export function lastTickOf(window_cycle_ticks: number): number {
    return Number.isInteger(window_cycle_ticks) ? window_cycle_ticks - 1 : Math.floor(window_cycle_ticks);
}

export function windowLengthTicks(window: Pick<WakeWindow, 'segments'>): number {
    return window.segments.reduce((sum, segment) => sum + segment.end - segment.start + 1, 0);
}

function windowOf(segments: TickSpan[]): WakeWindow {
    const first = segments[0];
    const last = segments[segments.length - 1];
    const window = { start: first.start, end: last.end, segments, wraps: segments.length > 1 };
    return { ...window, length: windowLengthTicks(window) };
}

/**
 * The windows of one entity as one window cycle of the clock holds them: sorted, clamped to the window cycle, overlapping and
 * touching windows merged, and a window that runs past the end of the window cycle joined with its rest from tick 0.
 */
export function normalizeWindows(raw: readonly TickSpan[], window_cycle_ticks: number): WakeWindow[] {
    const last_tick = lastTickOf(window_cycle_ticks);
    const clamped = raw
        .map(window => ({ start: Math.max(0, window.start), end: Math.min(last_tick, window.end) }))
        .filter(window => window.end >= window.start)
        .sort((a, b) => a.start - b.start || a.end - b.end);
    const merged: TickSpan[] = [];
    for (const window of clamped) {
        const previous = merged[merged.length - 1];
        if (previous && window.start <= previous.end + 1) {
            previous.end = Math.max(previous.end, window.end);
        } else {
            merged.push({ ...window });
        }
    }
    if (merged.length >= 2 && merged[0].start === 0 && merged[merged.length - 1].end === last_tick) {
        const [head, ...rest] = merged;
        const tail = rest.pop()!;
        return [...rest.map(window => windowOf([window])), windowOf([tail, head])].sort((a, b) => a.start - b.start);
    }
    return merged.map(window => windowOf([window]));
}

/** Share of the window cycle the windows cover, 0 to 1; a wrapped window counts once */
export function coverage(windows: readonly WakeWindow[], window_cycle_ticks: number): number {
    if (window_cycle_ticks <= 0) {
        return 0;
    }
    const ticks = windows.reduce((sum, window) => sum + window.length, 0);
    return Math.min(1, ticks / window_cycle_ticks);
}

const ID_PATTERN = /^(inserter|drill):(\d+)$/;
const LABEL_KINDS: Record<string, LabelKind> = {
    machine: 'machine',
    furnace: 'machine',
    inserter: 'inserter',
    belt: 'belt',
    drill: 'drill',
};

/** "Belt 1" from "belt:1", the name every view gives an entity; the engine's label when the id is not one of those */
function endLabel(end: { entity_id: string; label: string } | undefined): string | null {
    if (!end) {
        return null;
    }
    const match = /^([a-z]+):(\d+)$/.exec(end.entity_id);
    const kind = match ? LABEL_KINDS[match[1]] : undefined;
    return match && kind ? entityLabel(kind, Number(match[2])) : end.label;
}

/** The end as the wiring reference names it: its name from its id, and for a sink the recipe the engine's label carries, "Machine 2 (iron-gear-wheel)" */
function rowEnd(end: { entity_id: string; label: string } | undefined, with_recipe: boolean): RowEnd | undefined {
    const label = endLabel(end);
    if (label === null) {
        return undefined;
    }
    const recipe = with_recipe ? /^Machine \d+ \((.+)\)$/.exec(end?.label ?? '')?.[1] : undefined;
    return { label, ...(recipe !== undefined ? { recipe } : {}) };
}

/** One row per inserter, then per drill, in number order, of everything the clock switches or leaves on */
export function buildWakeWindowRows(alternative: WakeWindowSource, options: readonly EntityOption[] = []): WakeWindowRow[] {
    const endpoints = new Map(options.map(option => [`${option.type}:${option.id}`, option]));
    const endpoint = (id?: string) => id ? endpoints.get(id.replace(/^furnace:/, 'machine:')) : undefined;
    const window_cycle_ticks = alternative.simulationDurationTicks;
    const entities = new Map(
        alternative.stateTransitionHistory.entities
            .filter(entity => entity.entity_type === 'inserter' || entity.entity_type === 'drill')
            .map(entity => [entity.entity_id, entity]),
    );
    const wake_ups = alternative.asBuilt?.wake_ups;
    const wake_ups_by_id = new Map(wake_ups?.inserters.map(inserter => [inserter.inserter_id, inserter.wake_ups_per_minute]) ?? []);
    const own_clocks = new Map(alternative.fuelView?.plan.inserters.map(inserter => [inserter.inserter_id, inserter]) ?? []);
    const ids = new Set([...entities.keys(), ...Object.keys(alternative.clockWindows), ...wake_ups_by_id.keys(), ...own_clocks.keys()]);

    const rows: WakeWindowRow[] = [];
    for (const id of ids) {
        const match = ID_PATTERN.exec(id);
        if (!match) {
            continue;
        }
        const kind = match[1] as 'inserter' | 'drill';
        const number = Number(match[2]);
        const entity = entities.get(id);
        const raw = alternative.clockWindows[id];
        const own_clock_plan = own_clocks.get(id);
        const windows = raw === undefined ? [] : normalizeWindows(raw, window_cycle_ticks);

        let mode: WakeWindowRowMode;
        if (raw !== undefined) {
            mode = windows.length > 0 ? 'windows' : 'never';
        } else if (own_clock_plan) {
            mode = 'own-clock';
        } else {
            mode = 'always-on';
        }
        const own_clock = mode === 'own-clock' && own_clock_plan ? {
            window_ticks: own_clock_plan.window.end - own_clock_plan.window.start + 1,
            every_ticks: own_clock_plan.modulus,
            per_minute: own_clock_plan.enables_per_minute,
            item: own_clock_plan.fuel_item,
        } : undefined;

        let on_ticks = 0;
        let on_share = 0;
        if (mode === 'windows') {
            on_ticks = windows.reduce((sum, window) => sum + window.length, 0);
            on_share = coverage(windows, window_cycle_ticks);
        } else if (mode === 'always-on') {
            on_ticks = window_cycle_ticks;
            on_share = 1;
        } else if (own_clock && own_clock.every_ticks > 0) {
            on_share = Math.min(1, own_clock.window_ticks / own_clock.every_ticks);
            on_ticks = on_share * window_cycle_ticks;
        }

        const from = entity && kind === 'inserter' ? rowEnd(entity.source, false) : undefined;
        const to = entity ? rowEnd(entity.sink, true) : undefined;
        const route = entity ? rowRouteText(kind === 'inserter' ? endLabel(entity.source) : null, endLabel(entity.sink)) : '';

        rows.push({
            id,
            kind,
            number,
            label: entityLabel(kind, number),
            items: entity ? [...entity.items] : [],
            route,
            ...(from ? { from } : {}),
            ...(to ? { to } : {}),
            source: endpoint(entity?.source?.entity_id),
            sink: endpoint(entity?.sink?.entity_id),
            windows,
            mode,
            ...(mode === 'always-on' && alternative.alwaysOnReasons?.[id] ? { always_on_reason: alternative.alwaysOnReasons[id] } : {}),
            ...(() => {
                const named = mode === 'always-on' ? alwaysOnNamedOf(alternative.alwaysOnReasons?.[id], alternative.assumptions?.entityNames) : undefined;
                return named === undefined ? {} : { always_on_named: named };
            })(),
            ...(own_clock ? { own_clock } : {}),
            on_ticks,
            on_share,
            wake_ups_per_minute: kind === 'inserter' ? wake_ups_by_id.get(id) ?? null : null,
        });
    }
    return rows.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'inserter' ? -1 : 1) || a.number - b.number);
}

/** Whether the engine counted the clock's wake-ups: it does only over a long run of a clock that held */
export function wakeUpsCounted(alternative: Pick<ClockAlternativeView, 'asBuilt'>): boolean {
    return alternative.asBuilt?.wake_ups !== undefined;
}
