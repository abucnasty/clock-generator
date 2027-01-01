import { isItemRef, type ItemRef } from 'clock-generator/light';
import type { Config, TimelineEntity, TimelineEvent, TimelineRecording, TimelineSeries, TimelineValue } from 'clock-generator/browser';
import { flowReplayEvents, flowReplayIndex, flowReplaySnapshot } from '@/utils/flowReplay';
import type { BuildPicture } from '@/utils/layoutBuildPicture';
import { timelineValueAt } from '@/utils/timelineInspection';

/** Base rotation speeds from game data (verified against data-filtered.json in replayState.test.ts). */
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
export interface ArmRun { kind: 'pickup' | 'drop'; start: number; end: number }

/** Groups sorted transfer events for one inserter into alternating pickup and drop runs. */
export function armRunsOf(events: readonly TimelineEvent[]): ArmRun[] {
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
const swingToDrop = (p_end: number, d_start: number, turn: number, tick: number) => {
    const start = Math.max(p_end, d_start - turn);
    return tick <= start ? 0 : lerp(start, d_start, tick);
};
const swingToPickup = (d_end: number, p_start: number, turn: number, tick: number) => {
    const end = Math.min(p_start, d_end + turn);
    return tick >= end ? 0 : 1 - lerp(d_end, end, tick);
};

/**
 * Pure arm position in [0, 1] (0 at pickup, 1 at drop) from recorded pickup/drop runs and `rotation_ticks`.
 * Turn to drop ends at the first drop and starts at most `rotation_ticks` earlier (never before the last pickup).
 * Turn back starts at the last drop and lasts at most `rotation_ticks` (ending by the next pickup).
 * Before the first and after the last event: wraps seamlessly across `period` when `!truncated` and ends alternate;
 * otherwise turns into a leading drop or back from a trailing drop over `rotation_ticks` and rests at pickup.
 */
export function armAngleAt(
    runs: readonly ArmRun[], rotation_ticks: number, tick: number,
    options: { period: number; wrap: boolean; rest_at_drop?: boolean },
): number {
    if (runs.length === 0) return options.rest_at_drop ? 1 : 0;
    const first = runs[0], last = runs[runs.length - 1], turn = Math.max(1, rotation_ticks);
    const wraps = options.wrap && options.period > 0 && first.kind !== last.kind;

    if (tick < first.start) {
        if (!wraps) return first.kind === 'drop' ? swingToDrop(-Infinity, first.start, turn, tick) : 0;
        const prev_end = last.end - options.period;
        return first.kind === 'drop' ? swingToDrop(prev_end, first.start, turn, tick) : swingToPickup(prev_end, first.start, turn, tick);
    }
    if (tick > last.end) {
        if (!wraps) return last.kind === 'drop' ? swingToPickup(last.end, Infinity, turn, tick) : 0;
        const next_start = first.start + options.period;
        return last.kind === 'pickup' ? swingToDrop(last.end, next_start, turn, tick) : swingToPickup(last.end, next_start, turn, tick);
    }

    let lo = 0, hi = runs.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (runs[mid].start <= tick) lo = mid + 1; else hi = mid; }
    const prev = runs[lo - 1];
    if (tick <= prev.end) return prev.kind === 'drop' ? 1 : 0;
    const next = runs[lo];
    if (prev.kind === 'pickup' && next.kind === 'drop') return swingToDrop(prev.end, next.start, turn, tick);
    if (prev.kind === 'drop' && next.kind === 'pickup') return swingToPickup(prev.end, next.start, turn, tick);
    return prev.kind === 'drop' ? 1 : 0;
}

export interface ReplayStock { kind: 'input' | 'output' | 'fuel' | 'stock'; item?: ItemRef; value: TimelineValue; unit: string }
type UnrecordedReason = 'outside-supply' | 'other-section' | 'not-clocked';

export type LayoutEntityReplayState =
    | {
        kind: 'recorded'; row_id: string; entity_type: Exclude<TimelineEntity['type'], 'belt'>;
        state?: string; enabled?: boolean; craft?: number; bonus?: number; produced?: number;
        hand?: number; hand_item: ItemRef | null; arm_angle?: number;
        inventory: ReplayStock[]; fuel: ReplayStock[]; events: TimelineEvent[];
    }
    | { kind: 'belt'; row_id: string; items: ItemRef[] }
    | { kind: 'unrecorded'; row_id: string | null; reason: UnrecordedReason };

export interface LayoutReplayIndex {
    recording: TimelineRecording;
    flow: ReturnType<typeof flowReplayIndex>;
    picture: BuildPicture;
    recorded_keys: ReadonlySet<string>;
    recorded_inserter_keys: ReadonlySet<string>;
    config_rows: ReadonlySet<string>;
    arms: ReadonlyMap<string, { runs: readonly ArmRun[]; rotation_ticks: number }>;
    extras: ReadonlyMap<string, { bonus?: TimelineSeries; inventory: readonly TimelineSeries[]; fuel: readonly TimelineSeries[] }>;
}

/** Builds the replay lookup index once per `(picture, recording, config)` triple. */
export function createLayoutReplayIndex(picture: BuildPicture, recording: TimelineRecording, config: Config | null): LayoutReplayIndex {
    const flow = flowReplayIndex(recording);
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
    const arms = new Map<string, { runs: readonly ArmRun[]; rotation_ticks: number }>();
    const extras = new Map<string, { bonus?: TimelineSeries; inventory: readonly TimelineSeries[]; fuel: readonly TimelineSeries[] }>();
    for (const entity of recording.entities) {
        const inventory: TimelineSeries[] = [], fuel: TimelineSeries[] = [];
        let bonus: TimelineSeries | undefined;
        for (const s of entity.signals) {
            if (s.id === 'bonus') bonus = s;
            else if (s.group === 'inventory') inventory.push(s);
            else if (s.group === 'fuel') fuel.push(s);
        }
        extras.set(entity.id, { bonus, inventory, fuel });
        if (entity.type === 'inserter') {
            const spec = specs.get(entity.id);
            arms.set(entity.id, { runs: armRunsOf(by_ins.get(entity.id) ?? []), rotation_ticks: inserterRotationTicks(spec?.prototype, spec?.quality) });
        }
    }
    const recorded_keys = new Set<string>(), recorded_inserter_keys = new Set<string>();
    for (const [key, row_id] of picture.rows) {
        const entry = flow.entities.get(row_id);
        if (!entry || entry.entity.type === 'belt') continue;
        recorded_keys.add(key);
        if (entry.entity.type === 'inserter') recorded_inserter_keys.add(key);
    }
    return { recording, flow, picture, recorded_keys, recorded_inserter_keys, config_rows, arms, extras };
}

const stockKindOf = (s: TimelineSeries): ReplayStock['kind'] =>
    s.group === 'fuel' ? 'fuel' : s.id.startsWith('input:') ? 'input' : s.id.startsWith('output:') ? 'output' : 'stock';

/**
 * Source of truth for "what is the state of entity X at tick T", read by both the canvas layer and text readouts.
 * Fractional `tick` values sample step signals at `floor(tick)` while turning inserter arms smoothly.
 */
export function entityStateAt(index: LayoutReplayIndex, entity_key: string, tick: number): LayoutEntityReplayState {
    const row_id = index.picture.rows.get(entity_key) ?? null;
    if (row_id === null) return { kind: 'unrecorded', row_id: null, reason: 'not-clocked' };
    const entry = index.flow.entities.get(row_id);
    if (entry === undefined) {
        return { kind: 'unrecorded', row_id, reason: index.config_rows.has(row_id) ? 'outside-supply' : index.config_rows.size > 0 ? 'other-section' : 'not-clocked' };
    }
    if (entry.entity.type === 'belt') return { kind: 'belt', row_id, items: entry.entity.items };

    const discrete_tick = Math.max(0, Math.min(index.recording.end_tick, Math.floor(tick)));
    const smooth_max = index.recording.truncated ? index.recording.end_tick : index.recording.end_tick + 1;
    const smooth_tick = Math.max(0, Math.min(smooth_max, tick));
    const snapshot = flowReplaySnapshot(index.flow, row_id, discrete_tick);
    const extra = index.extras.get(row_id);
    const arm = entry.entity.type === 'inserter' ? index.arms.get(row_id) : undefined;
    const bonus_raw = extra?.bonus ? timelineValueAt(extra.bonus, discrete_tick) : undefined;
    const toStock = (s: TimelineSeries): ReplayStock => ({ kind: stockKindOf(s), item: s.item, value: timelineValueAt(s, discrete_tick) ?? 0, unit: s.unit });

    return {
        kind: 'recorded', row_id, entity_type: entry.entity.type,
        state: snapshot.state, enabled: snapshot.enabled, craft: snapshot.craft, produced: snapshot.produced,
        bonus: !isItemRef(bonus_raw) && typeof bonus_raw === 'number' ? bonus_raw : undefined,
        hand: snapshot.hand, hand_item: snapshot.hand_item,
        arm_angle: arm && armAngleAt(arm.runs, arm.rotation_ticks, smooth_tick, {
            period: index.recording.end_tick + 1, wrap: !index.recording.truncated,
            rest_at_drop: snapshot.state === 'waiting_for_space_in_destination' && (snapshot.hand ?? 0) > 0,
        }),
        inventory: (extra?.inventory ?? []).map(toStock),
        fuel: (extra?.fuel ?? []).map(toStock),
        events: flowReplayEvents(index.flow, discrete_tick, discrete_tick).filter(ev => ev.entity_id === row_id),
    };
}
