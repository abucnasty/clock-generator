import { describe, expect, it } from 'vitest';
import type { TimelineRecording } from 'clock-generator/browser';
import { adjacentTransfer, recordingIndex, recordingSnapshot } from './recordingIndex';

const recording = {
    entities: [{
        id: 'inserter:1', type: 'inserter', source: 'belt:1', sink: 'machine:1', items: [{ name: 'iron-plate', quality: 'normal' }],
        signals: [
            { id: 'hand', ticks: [0, 3, 5, 8], values: [0, 16, 10, 0], group: 'hand', unit: 'items' },
            { id: 'hand-item', ticks: [0, 3, 8], values: [null, { name: 'iron-plate', quality: 'normal' }, null], group: 'hand', unit: 'state' },
            { id: 'enabled', ticks: [0, 7], values: [1, 0], group: 'state', unit: 'enabled' },
        ],
    }, {
        id: 'machine:1', type: 'machine',
        signals: [
            { id: 'input:iron-plate', label: 'Ingredient', item: { name: 'iron-plate', quality: 'normal' }, ticks: [0, 5, 8], values: [2, 8, 18], group: 'inventory', unit: 'items' },
            { id: 'burning', label: 'Burning fuel remaining', ticks: [0, 5], values: [3.2, 2.8], group: 'fuel', unit: 'MJ' },
        ],
    }],
    events: [
        { tick: 8, kind: 'drop', entity_id: 'inserter:1', amount: 10, item: { name: 'iron-plate', quality: 'normal' } },
        { tick: 5, kind: 'drop', entity_id: 'inserter:1', amount: 6, item: { name: 'iron-plate', quality: 'normal' } },
        { tick: 3, kind: 'pickup', entity_id: 'inserter:1', amount: 16, item: { name: 'iron-plate', quality: 'normal' } },
        { tick: 5, kind: 'produce', entity_id: 'machine:1', amount: 2, item: { name: 'gear', quality: 'normal' } },
        { tick: 5, kind: 'craft-complete', entity_id: 'machine:1', amount: 1 },
    ],
} as TimelineRecording;
const index = recordingIndex(recording);

describe('recording index', () => {
    it('supports exact backward seeking, partial deliveries and baseline inventory/fuel without mutating the recording', () => {
        expect(recordingSnapshot(index, 'inserter:1', 8)).toMatchObject({ hand: 0, hand_item: null, enabled: false });
        expect(recordingSnapshot(index, 'inserter:1', 5)).toMatchObject({ hand: 10, hand_item: { name: 'iron-plate', quality: 'normal' }, enabled: true });
        expect(recordingSnapshot(index, 'inserter:1', 0).hand).toBe(0);
        expect(recordingSnapshot(index, 'machine:1', 0).inventory).toEqual([
            { label: 'Ingredient', item: { name: 'iron-plate', quality: 'normal' }, value: 2, unit: 'items' },
            { label: 'Burning fuel remaining', item: undefined, value: 3.2, unit: 'MJ' },
        ]);
        expect(recording.events[0].tick).toBe(8);
    });

    it('steps strictly between transfer ticks within bounds', () => {
        expect(adjacentTransfer(index, 3, 1)).toBe(5);
        expect(adjacentTransfer(index, 5, -1)).toBe(3);
        expect(adjacentTransfer(index, 5, -1, 4, 8)).toBeNull();
        expect(adjacentTransfer(index, 5, 1, 0, 7)).toBeNull();
        expect(adjacentTransfer(index, 8, 1)).toBeNull();
    });
});
