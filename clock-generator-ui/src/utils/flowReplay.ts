import { isItemRef, ItemMap, type ItemRef } from 'clock-generator/light';
import type { TimelineEvent, TimelineRecording, TimelineValue } from 'clock-generator/browser';
import { outputCycles } from './outputCycles';
import { timelineValueAt, upperBound } from './timelineInspection';

export function flowReplayIndex(recording: TimelineRecording) {
    const events = recording.events.filter(event => ['pickup', 'drop', 'produce'].includes(event.kind)).sort((a, b) => a.tick - b.tick);
    return {
        entities: new Map(recording.entities.map(entity => [entity.id, { entity, signals: new Map(entity.signals.map(signal => [signal.id, signal])) }])),
        events, eventTicks: events.map(event => event.tick),
        transferTicks: [...new Set(events.filter(event => event.kind !== 'produce').map(event => event.tick))],
    };
}
type FlowReplayIndex = ReturnType<typeof flowReplayIndex>;
export interface FlowReplaySnapshot {
    state?: string; enabled?: boolean; craft?: number; hand?: number; hand_item: ItemRef | null; produced?: number;
    inventory: { label: string; item?: ItemRef; value: TimelineValue; unit: string }[];
}
/** Random-access snapshots make backward seeking identical to forward playback. */
export function flowReplaySnapshot(index: FlowReplayIndex, entity_id: string, tick: number): FlowReplaySnapshot {
    const entry = index.entities.get(entity_id);
    const value = (id: string) => { const signal = entry?.signals.get(id); return signal ? timelineValueAt(signal, tick) : undefined; };
    const numeric = (id: string) => {
        const reading = value(id);
        return !isItemRef(reading) && typeof reading === 'number' ? reading : undefined;
    };
    const hand_item = value('hand-item');
    const state = value('state');
    return { state: !isItemRef(state) && typeof state === 'string' ? state : undefined, enabled: value('enabled') === undefined ? undefined : Boolean(value('enabled')),
        craft: numeric('craft'), hand: numeric('hand'), hand_item: isItemRef(hand_item) ? hand_item : null, produced: numeric('produced'),
        inventory: (entry?.entity.signals ?? []).filter(signal => ['inventory', 'fuel'].includes(signal.group)).map(signal => ({ label: signal.label, item: signal.item, value: timelineValueAt(signal, tick)!, unit: signal.unit })),
    };
}
export function flowReplayEvents(index: FlowReplayIndex, start: number, end: number): TimelineEvent[] {
    return index.events.slice(upperBound(index.eventTicks, start - 1), upperBound(index.eventTicks, end));
}
/** Strictly before/after the cursor, including multiple transfers at a tick as one step. */
export function adjacentTransfer(index: Pick<FlowReplayIndex, 'transferTicks'>, tick: number, direction: -1 | 1, start = 0, end = Infinity): number | null {
    const ticks = index.transferTicks;
    const position = direction === 1 ? upperBound(ticks, tick) : upperBound(ticks, tick - 1) - 1;
    const next = ticks[position];
    return next !== undefined && next >= start && next <= end ? next : null;
}

/** Aggregate only presentation effects; the underlying events and tick inspector stay exact. */
export function flowEventSummary(events: TimelineEvent[], entity_id: string) {
    const by_kind = new Map<TimelineEvent['kind'], { items: ItemMap<number>; unlabelled: number }>();
    for (const event of events) {
        if (event.entity_id !== entity_id) continue;
        const group = by_kind.get(event.kind) ?? { items: new ItemMap<number>(), unlabelled: 0 };
        if (event.item === undefined) group.unlabelled += event.amount;
        else group.items.set(event.item, (group.items.get(event.item) ?? 0) + event.amount);
        by_kind.set(event.kind, group);
    }
    return [...by_kind].flatMap(([kind, { items, unlabelled }]) => [
        ...[...items].map(([item, amount]) => ({ kind, item, amount })),
        ...(unlabelled !== 0 ? [{ kind, item: undefined, amount: unlabelled }] : []),
    ]);
}

/** The recorder rounds its last simulated tick up; that fraction is not an extra planned cycle. */
export function flowReplayCycles(cycle_ticks: number, recording: Pick<TimelineRecording, 'window_cycle_ticks' | 'end_tick'>) {
    return outputCycles(cycle_ticks, Math.min(recording.end_tick, recording.window_cycle_ticks));
}

/** Transfer stepping follows whole routes through connected inserters, not machine production events. */
export function flowTransferTicks(index: FlowReplayIndex, entity_id: string | null): number[] {
    if (entity_id === null) return index.transferTicks;
    const inserters = new Set<string>();
    if (index.entities.get(entity_id)?.entity.type === 'inserter') inserters.add(entity_id);
    for (const { entity } of index.entities.values()) {
        if (entity.type === 'inserter' && (entity.source === entity_id || entity.sink === entity_id)) inserters.add(entity.id);
    }
    return [...new Set(index.events.filter(event => event.kind !== 'produce' && (inserters.has(event.entity_id) || event.source === entity_id || event.sink === entity_id)).map(event => event.tick))];
}

const FLOW_TRAIL_TICKS = 12;
/** Quantities always describe one exact tick. Trails carry no amounts and do not change with playback speed. */
export function flowReplayFrame(index: FlowReplayIndex, tick: number) {
    const recent_start = Math.max(0, tick - FLOW_TRAIL_TICKS);
    return { events: flowReplayEvents(index, tick, tick), recentStart: recent_start,
        recentTransfers: flowReplayEvents(index, recent_start, tick - 1).filter(event => event.kind !== 'produce') };
}
export interface FlowTransferAmount { item?: ItemRef; amount: number }
export function flowTransferAmounts(events: readonly TimelineEvent[]): FlowTransferAmount[] {
    const amounts = new ItemMap<number>();
    let unlabelled = 0;
    for (const event of events) {
        if (event.item === undefined) unlabelled += event.amount;
        else amounts.set(event.item, (amounts.get(event.item) ?? 0) + event.amount);
    }
    return [...[...amounts].map(([item, amount]) => ({ item, amount })),
        ...(unlabelled !== 0 ? [{ amount: unlabelled }] : [])];
}
