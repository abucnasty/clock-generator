import { isItemRef, type ItemRef } from 'clock-generator/light';
import type { TimelineRecording, TimelineValue } from 'clock-generator/browser';
import { timelineValueAt, upperBound } from './timelineInspection';

/** Indexed entity signals and sorted transfer events for random-access replay queries. */
export function recordingIndex(recording: TimelineRecording) {
    const events = recording.events.filter(event => ['pickup', 'drop', 'produce'].includes(event.kind)).sort((a, b) => a.tick - b.tick);
    return {
        entities: new Map(recording.entities.map(entity => [entity.id, { entity, signals: new Map(entity.signals.map(signal => [signal.id, signal])) }])),
        events, eventTicks: events.map(event => event.tick),
        transferTicks: [...new Set(events.filter(event => event.kind !== 'produce').map(event => event.tick))],
    };
}
type RecordingIndex = ReturnType<typeof recordingIndex>;

export interface RecordingSnapshot {
    state?: string; enabled?: boolean; craft?: number; hand?: number; hand_item: ItemRef | null; produced?: number;
    inventory: { label: string; item?: ItemRef; value: TimelineValue; unit: string }[];
}

/** Random-access snapshots make backward seeking identical to forward playback. */
export function recordingSnapshot(index: RecordingIndex, entity_id: string, tick: number): RecordingSnapshot {
    const entry = index.entities.get(entity_id);
    const value = (id: string) => { const signal = entry?.signals.get(id); return signal ? timelineValueAt(signal, tick) : undefined; };
    const numeric = (id: string) => {
        const reading = value(id);
        return !isItemRef(reading) && typeof reading === 'number' ? reading : undefined;
    };
    const hand_item = value('hand-item');
    const state = value('state');
    return {
        state: !isItemRef(state) && typeof state === 'string' ? state : undefined,
        enabled: value('enabled') === undefined ? undefined : Boolean(value('enabled')),
        craft: numeric('craft'), hand: numeric('hand'), hand_item: isItemRef(hand_item) ? hand_item : null, produced: numeric('produced'),
        inventory: (entry?.entity.signals ?? []).filter(signal => ['inventory', 'fuel'].includes(signal.group)).map(signal => ({
            label: signal.label, item: signal.item, value: timelineValueAt(signal, tick)!, unit: signal.unit,
        })),
    };
}

/** Strictly before/after the cursor, including multiple transfers at a tick as one step. */
export function adjacentTransfer(index: Pick<RecordingIndex, 'transferTicks'>, tick: number, direction: -1 | 1, start = 0, end = Infinity): number | null {
    const ticks = index.transferTicks;
    const position = direction === 1 ? upperBound(ticks, tick) : upperBound(ticks, tick - 1) - 1;
    const next = ticks[position];
    return next !== undefined && next >= start && next <= end ? next : null;
}
