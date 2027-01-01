import { isItemRef, ItemMap, type ItemRef } from 'clock-generator/light';
import type { Config, TimelineEntity, TimelineEvent, TimelineRecording, TimelineSeries, TimelineValue } from 'clock-generator/browser';
import { flowReplayIndex, flowReplaySnapshot } from '@/utils/flowReplay';
import type { BuildPicture } from '@/utils/layoutBuildPicture';
import { timelineValueAt, upperBound } from '@/utils/timelineInspection';

/** Base rotation speeds from game data (verified against the simulator in replayState.test.ts). */
const ROTATION_SPEEDS: Readonly<Record<string, number>> = {
    'burner-inserter': 0.013, 'inserter': 0.014, 'long-handed-inserter': 0.02,
    'fast-inserter': 0.04, 'bulk-inserter': 0.04, 'stack-inserter': 0.04,
};
const QUALITY_LEVELS: Readonly<Record<string, number>> = { normal: 0, uncommon: 1, rare: 2, epic: 3, legendary: 5 };

/** Turn time in ticks from pickup to drop, matching the engine's `rotationTicks(prototype, quality)`. */
export function inserterRotationTicks(prototype = 'stack-inserter', quality = 'legendary'): number {
    const base = Object.hasOwn(ROTATION_SPEEDS, prototype) ? ROTATION_SPEEDS[prototype] : ROTATION_SPEEDS['stack-inserter'];
    const level = Object.hasOwn(QUALITY_LEVELS, quality) ? QUALITY_LEVELS[quality] : QUALITY_LEVELS.legendary;
    return Math.max(1, Math.ceil(0.5 / (base * (1 + 0.3 * level)) - 1e-9) - 2);
}

/** A contiguous burst of same-kind transfer events (`pickup` or `drop`) for one inserter. */
export interface ArmRun {
    kind: 'pickup' | 'drop';
    start: number;
    end: number;
    /** True when the hand was full at `end`, so the engine starts swinging on the next tick. */
    full?: boolean;
    /** False when a drop run ended with items still in hand (e.g. a truncated recording clipped during a chest/belt wait). */
    emptied?: boolean;
    /** First tick after a part-hand pickup where a chest/belt sink is recorded as full, so the arm already arrived. */
    wait_at_drop?: number;
}

/** Groups sorted transfer events for one inserter into alternating pickup and drop runs. */
function armRunsOf(events: readonly TimelineEvent[]): ArmRun[] {
    const runs: ArmRun[] = [];
    for (const event of events) {
        if (event.kind !== 'pickup' && event.kind !== 'drop') continue;
        const last = runs.at(-1);
        if (last?.kind === event.kind) { if (event.tick > last.end) last.end = event.tick; }
        else runs.push({ kind: event.kind, start: event.tick, end: event.tick });
    }
    return runs;
}

const lerp = (from: number, to: number, tick: number) => to <= from ? 1 : (tick - from) / (to - from);

function swingBetween(prev: ArmRun, next: ArmRun, turn_span: number, tick: number, sink_can_wait_at_drop: boolean): number {
    if (prev.kind === 'pickup' && next.kind === 'drop') {
        if (prev.full) {
            const arrive = sink_can_wait_at_drop ? Math.min(next.start, prev.end + turn_span) : next.start;
            return tick >= arrive ? 1 : lerp(prev.end, arrive, tick);
        }
        if (prev.wait_at_drop !== undefined) {
            const arrive = Math.min(next.start, prev.wait_at_drop);
            const start = Math.max(prev.end, arrive - turn_span);
            return tick <= start ? 0 : tick >= arrive ? 1 : lerp(start, arrive, tick);
        }
        const start = Math.max(prev.end, next.start - turn_span);
        return tick <= start ? 0 : lerp(start, next.start, tick);
    }
    if (prev.kind === 'drop' && next.kind === 'pickup') {
        const arrive = Math.min(next.start, prev.end + turn_span);
        return tick >= arrive ? 0 : 1 - lerp(prev.end, arrive, tick);
    }
    return prev.kind === 'drop' ? 1 : 0;
}

const shiftRun = (run: ArmRun, delta: number): ArmRun => ({
    ...run,
    start: run.start + delta,
    end: run.end + delta,
    ...(run.wait_at_drop !== undefined && { wait_at_drop: run.wait_at_drop + delta }),
});

/**
 * Pure arm position in [0, 1] (0 at pickup, 1 at drop) from recorded pickup/drop runs and `rotation_ticks`.
 * A full hand turns immediately after its last pickup for `rotation_ticks` swing ticks (`turn_span = rotation_ticks + 1`)
 * and then waits over a full chest/belt until the drop. A part hand uses recorded wait-at-drop where known and otherwise
 * starts at the latest tick that reaches the drop. After its last drop, an empty hand turns back immediately.
 * Non-truncated periodic recordings wrap across `period`, including drop or pickup runs split across the period boundary.
 */
export function armAngleAt(
    runs: readonly ArmRun[], rotation_ticks: number, tick: number,
    options: { period: number; wrap: boolean; sink_can_wait_at_drop?: boolean; rest_at_drop?: boolean; start_at_drop?: boolean },
): number {
    if (runs.length === 0) return options.rest_at_drop ? 1 : 0;
    const first = runs[0], last = runs[runs.length - 1];
    const turn_span = Math.max(1, rotation_ticks) + 1;
    const sink_waits = options.sink_can_wait_at_drop ?? true;
    const wraps = options.wrap && options.period > 0;

    if (tick < first.start) {
        if (wraps) {
            if (first.kind === last.kind) return first.kind === 'drop' ? 1 : 0;
            return swingBetween(shiftRun(last, -options.period), first, turn_span, tick, sink_waits);
        }
        if (first.kind === 'pickup') return 0;
        if (options.start_at_drop) return 1;
        const start = first.start - turn_span;
        return tick <= start ? 0 : lerp(start, first.start, tick);
    }
    if (tick > last.end) {
        if (wraps) {
            if (first.kind === last.kind) return last.kind === 'drop' ? 1 : 0;
            return swingBetween(last, shiftRun(first, options.period), turn_span, tick, sink_waits);
        }
        if (last.kind === 'drop') {
            if (last.emptied === false) return 1;
            const arrive = last.end + turn_span;
            return tick >= arrive ? 0 : 1 - lerp(last.end, arrive, tick);
        }
        if (last.full) {
            const arrive = last.end + turn_span;
            return tick >= arrive ? 1 : lerp(last.end, arrive, tick);
        }
        return 0;
    }

    let lo = 0, hi = runs.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (runs[mid].start <= tick) lo = mid + 1; else hi = mid; }
    const prev = runs[lo - 1];
    if (tick <= prev.end) return prev.kind === 'drop' ? 1 : 0;
    return swingBetween(prev, runs[lo], turn_span, tick, sink_waits);
}

export type ReplayFilter = 'everything' | 'states' | 'hands' | 'inventories';

export interface ReplayStock {
    id: string;
    label: string;
    kind: 'input' | 'output' | 'fuel' | 'stock' | 'buffer';
    item?: ItemRef;
    value: TimelineValue;
    unit: string;
    limit?: number;
}

export type UnrecordedReason = 'outside-supply' | 'other-section' | 'not-clocked' | 'unrecorded';

export type LayoutEntityReplayState =
    | {
        kind: 'recorded'; row_id: string; entity_type: Exclude<TimelineEntity['type'], 'belt'>;
        state?: string; enabled?: boolean; craft?: number; bonus?: number; has_bonus: boolean;
        produced?: number; pending?: number; produced_item?: ItemRef; output_count: number;
        hand?: number; hand_limit?: number; hand_item: ItemRef | null; arm_angle?: number;
        source?: string; sink?: string; recipe?: string; note?: string;
        inventory: ReplayStock[]; fuel: ReplayStock[];
        events: TimelineEvent[]; transfers: TimelineEvent[];
    }
    | { kind: 'belt'; row_id: string | null; items: ItemRef[]; note?: string; transfers: TimelineEvent[] }
    | { kind: 'unrecorded'; row_id: string | null; reason: UnrecordedReason };

interface ArmMeta {
    runs: readonly ArmRun[];
    rotation_ticks: number;
    sink_can_wait_at_drop: boolean;
    hand_limit: number;
    start_at_drop: boolean;
}

interface EntityExtras {
    bonus?: TimelineSeries;
    has_bonus: boolean;
    pending?: TimelineSeries;
    produced_item?: ItemRef;
    inventory: readonly TimelineSeries[];
    fuel: readonly TimelineSeries[];
    hand_items: readonly ItemRef[];
}

export interface LayoutReplayIndex {
    recording: TimelineRecording;
    flow: ReturnType<typeof flowReplayIndex>;
    picture: BuildPicture;
    recorded_keys: ReadonlySet<string>;
    recorded_inserter_keys: ReadonlySet<string>;
    config_rows: ReadonlySet<string>;
    arms: ReadonlyMap<string, ArmMeta>;
    extras: ReadonlyMap<string, EntityExtras>;
    all_events: readonly TimelineEvent[];
    all_event_ticks: readonly number[];
}

const isState = (value: TimelineValue | undefined, name: string) => !isItemRef(value) && value === name;

function firstDropWaitTick(
    state_signal: TimelineSeries | undefined, hand_signal: TimelineSeries | undefined, min_tick: number, before_tick: number,
): number | undefined {
    if (!state_signal) return undefined;
    for (let i = 0; i < state_signal.ticks.length; i++) {
        const t = state_signal.ticks[i];
        if (t < min_tick) continue;
        if (t >= before_tick) break;
        if (isState(state_signal.values[i], 'waiting_for_space_in_destination')) {
            const held = hand_signal ? timelineValueAt(hand_signal, t) : 0;
            if (!isItemRef(held) && typeof held === 'number' && held > 0) return t;
        }
    }
    return undefined;
}

/** Builds the replay lookup index once per `(picture, recording, config)` triple. */
export function createLayoutReplayIndex(picture: BuildPicture, recording: TimelineRecording, config: Config | null): LayoutReplayIndex {
    const flow = flowReplayIndex(recording);
    const all_events = [...recording.events].sort((a, b) => a.tick - b.tick);
    const all_event_ticks = all_events.map(ev => ev.tick);
    const config_rows = new Set<string>();
    const specs = new Map<string, { prototype?: string; quality?: string }>();
    if (config) {
        for (const m of config.machines) config_rows.add(`machine:${m.id}`);
        config.inserters.forEach((ins, i) => { const id = `inserter:${ins.id ?? i + 1}`; config_rows.add(id); specs.set(id, { prototype: ins.prototype, quality: ins.quality }); });
        for (const b of config.belts) config_rows.add(`belt:${b.id}`);
        for (const c of config.chests ?? []) config_rows.add(`chest:${c.id}`);
        for (const d of config.drills?.configs ?? []) config_rows.add(`drill:${d.id}`);
    }
    const by_ins = new Map<string, TimelineEvent[]>();
    for (const ev of flow.events) {
        if (ev.kind !== 'pickup' && ev.kind !== 'drop') continue;
        const list = by_ins.get(ev.entity_id);
        if (list) list.push(ev); else by_ins.set(ev.entity_id, [ev]);
    }
    const arms = new Map<string, ArmMeta>();
    const extras = new Map<string, EntityExtras>();
    for (const entity of recording.entities) {
        const inventory: TimelineSeries[] = [], fuel: TimelineSeries[] = [];
        let bonus: TimelineSeries | undefined, pending: TimelineSeries | undefined, produced_signal: TimelineSeries | undefined;
        let hand_signal: TimelineSeries | undefined, hand_item_signal: TimelineSeries | undefined, state_signal: TimelineSeries | undefined;
        for (const s of entity.signals) {
            if (s.id === 'bonus') bonus = s;
            else if (s.id === 'pending') pending = s;
            else if (s.id === 'produced') produced_signal = s;
            else if (s.id === 'hand') hand_signal = s;
            else if (s.id === 'hand-item') hand_item_signal = s;
            else if (s.id === 'state') state_signal = s;
            else if (s.group === 'inventory') inventory.push(s);
            else if (s.group === 'fuel') fuel.push(s);
        }
        const has_bonus = bonus !== undefined && (bonus.ticks.length > 1 || bonus.values.some(v => !isItemRef(v) && typeof v === 'number' && v > 0));
        const seen_hand = new ItemMap<boolean>();
        for (const item of entity.items) seen_hand.set(item, true);
        if (hand_item_signal) {
            for (const v of hand_item_signal.values) if (isItemRef(v)) seen_hand.set(v, true);
        }
        const produced_item = produced_signal?.item ?? pending?.item ?? entity.items[0];
        extras.set(entity.id, { bonus, has_bonus, pending, produced_item, inventory, fuel, hand_items: [...seen_hand.keys()] });
        if (entity.type === 'inserter') {
            const spec = specs.get(entity.id);
            const rotation_ticks = inserterRotationTicks(spec?.prototype, spec?.quality);
            const hand_limit = hand_signal?.limit ?? 0;
            const sink_can_wait_at_drop = !entity.sink || !entity.sink.startsWith('machine:');
            const raw_runs = armRunsOf(by_ins.get(entity.id) ?? []);
            const runs: ArmRun[] = raw_runs.map((run, i) => {
                const held = hand_signal ? timelineValueAt(hand_signal, run.end) : undefined;
                const held_num = !isItemRef(held) && typeof held === 'number' ? held : 0;
                if (run.kind === 'drop') return { ...run, emptied: held_num === 0 };
                const full = hand_limit > 0 && held_num >= hand_limit;
                const next = raw_runs[i + 1];
                let wait_at_drop: number | undefined;
                if (!full && sink_can_wait_at_drop) {
                    if (next?.kind === 'drop') {
                        wait_at_drop = firstDropWaitTick(state_signal, hand_signal, run.end + rotation_ticks + 1, next.start);
                    } else if (!recording.truncated && next === undefined && raw_runs[0]?.kind === 'drop') {
                        const tail = firstDropWaitTick(state_signal, hand_signal, run.end + rotation_ticks + 1, recording.end_tick + 1);
                        if (tail !== undefined) wait_at_drop = tail;
                        else {
                            const head = firstDropWaitTick(state_signal, hand_signal, Math.max(0, run.end + rotation_ticks + 1 - recording.end_tick), raw_runs[0].start);
                            if (head !== undefined) wait_at_drop = head + recording.end_tick;
                        }
                    }
                }
                return { ...run, full, ...(wait_at_drop !== undefined && { wait_at_drop }) };
            });
            const hand_0 = hand_signal ? timelineValueAt(hand_signal, 0) : 0;
            const state_0 = state_signal ? timelineValueAt(state_signal, 0) : undefined;
            const start_at_drop = sink_can_wait_at_drop && !isItemRef(hand_0) && typeof hand_0 === 'number' && hand_0 > 0
                && isState(state_0, 'waiting_for_space_in_destination');
            arms.set(entity.id, { runs, rotation_ticks, sink_can_wait_at_drop, hand_limit, start_at_drop });
        }
    }
    const recorded_keys = new Set<string>(), recorded_inserter_keys = new Set<string>();
    for (const [key, row_id] of picture.rows) {
        const entry = flow.entities.get(row_id);
        if (!entry || entry.entity.type === 'belt') continue;
        recorded_keys.add(key);
        if (entry.entity.type === 'inserter') recorded_inserter_keys.add(key);
    }
    return { recording, flow, picture, recorded_keys, recorded_inserter_keys, config_rows, arms, extras, all_events, all_event_ticks };
}

const stockKindOf = (s: TimelineSeries): ReplayStock['kind'] =>
    s.group === 'fuel' ? 'fuel' : s.id === 'buffer' ? 'buffer' : s.id.startsWith('input:') ? 'input' : s.id.startsWith('output:') ? 'output' : 'stock';

function eventsAtTick(index: LayoutReplayIndex, tick: number): TimelineEvent[] {
    const start = upperBound(index.all_event_ticks, tick - 1);
    const end = upperBound(index.all_event_ticks, tick);
    return start < end ? index.all_events.slice(start, end) : [];
}

/** A pickup touches its source entity; a drop touches its sink entity. */
const isLocalTransfer = (ev: TimelineEvent, row_id: string) =>
    (ev.kind === 'pickup' && ev.source === row_id) || (ev.kind === 'drop' && ev.sink === row_id);

/**
 * Source of truth for "what is the state of entity X at tick T", read by both the canvas layer and the entity panel.
 * Fractional `tick` values sample step signals at `floor(tick)` while turning inserter arms smoothly.
 */
export function entityStateAt(index: LayoutReplayIndex, entity_key: string, tick: number): LayoutEntityReplayState {
    const item = index.picture.scene.by_key?.get(entity_key);
    const row_id = index.picture.rows.get(entity_key) ?? null;
    const clamped = Math.max(0, Math.min(index.recording.end_tick, tick));
    const discrete_tick = Math.floor(clamped);
    const entry = row_id === null ? undefined : index.flow.entities.get(row_id);

    if (entry === undefined) {
        if (index.picture.outside_section?.has(entity_key)) return { kind: 'unrecorded', row_id, reason: 'other-section' };
        if (item?.kind === 'piece') return { kind: 'belt', row_id, items: [], transfers: [] };
        if (row_id !== null && index.config_rows.has(row_id)) {
            if ((row_id.startsWith('inserter:') || row_id.startsWith('chest:')) && index.recording.entities.length > 0) {
                return { kind: 'unrecorded', row_id, reason: 'outside-supply' };
            }
            return { kind: 'unrecorded', row_id, reason: 'unrecorded' };
        }
        if (row_id !== null && index.config_rows.size === 0) return { kind: 'unrecorded', row_id, reason: 'unrecorded' };
        if (index.picture.outside_section == null) return { kind: 'unrecorded', row_id, reason: 'unrecorded' };
        return { kind: 'unrecorded', row_id, reason: 'not-clocked' };
    }

    const tick_events = eventsAtTick(index, discrete_tick);
    if (entry.entity.type === 'belt') {
        const transfers = tick_events.filter(ev => isLocalTransfer(ev, row_id!));
        return { kind: 'belt', row_id: row_id!, items: entry.entity.items, note: entry.entity.note, transfers };
    }

    const snapshot = flowReplaySnapshot(index.flow, row_id!, discrete_tick);
    const extra = index.extras.get(row_id!);
    const arm = entry.entity.type === 'inserter' ? index.arms.get(row_id!) : undefined;
    const bonus_raw = extra?.bonus ? timelineValueAt(extra.bonus, discrete_tick) : undefined;
    const pending_raw = extra?.pending ? timelineValueAt(extra.pending, discrete_tick) : undefined;
    const toStock = (s: TimelineSeries): ReplayStock => ({
        id: s.id, label: s.label, kind: stockKindOf(s), item: s.item, value: timelineValueAt(s, discrete_tick) ?? 0, unit: s.unit, limit: s.limit,
    });
    const own_events = tick_events.filter(ev => ev.entity_id === row_id);
    const transfers = entry.entity.type === 'inserter' ? [] : tick_events.filter(ev => isLocalTransfer(ev, row_id!));

    return {
        kind: 'recorded', row_id: row_id!, entity_type: entry.entity.type,
        state: snapshot.state, enabled: snapshot.enabled, craft: snapshot.craft, produced: snapshot.produced,
        bonus: !isItemRef(bonus_raw) && typeof bonus_raw === 'number' ? bonus_raw : undefined,
        has_bonus: extra?.has_bonus ?? false,
        pending: !isItemRef(pending_raw) && typeof pending_raw === 'number' ? pending_raw : undefined,
        produced_item: extra?.produced_item,
        output_count: entry.entity.type === 'machine' ? entry.entity.items.length : 0,
        hand: snapshot.hand, hand_limit: arm && arm.hand_limit > 0 ? arm.hand_limit : undefined, hand_item: snapshot.hand_item,
        arm_angle: arm && armAngleAt(arm.runs, arm.rotation_ticks, clamped, {
            period: index.recording.end_tick,
            wrap: !index.recording.truncated,
            sink_can_wait_at_drop: arm.sink_can_wait_at_drop,
            start_at_drop: arm.start_at_drop,
            rest_at_drop: arm.sink_can_wait_at_drop && (snapshot.hand ?? 0) > 0
                && (snapshot.state === 'waiting_for_space_in_destination' || (arm.hand_limit > 0 && (snapshot.hand ?? 0) >= arm.hand_limit)),
        }),
        source: entry.entity.source, sink: entry.entity.sink, recipe: entry.entity.recipe, note: entry.entity.note,
        inventory: (extra?.inventory ?? []).map(toStock),
        fuel: (extra?.fuel ?? []).map(toStock),
        events: own_events,
        transfers,
    };
}
