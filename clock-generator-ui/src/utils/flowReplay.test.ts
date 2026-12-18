import { describe, expect, it } from 'vitest';
import type { TimelineRecording } from 'clock-generator/browser';
import { adjacentTransfer, flowEventSummary, flowReplayCycles, flowReplayEvents, flowReplayFrame, flowReplayIndex, flowReplaySnapshot, flowTransferAmounts, flowTransferTicks } from './flowReplay';
import { validInspection } from './timelineInspection';
import { outputCycles, outputCycleAt, outputCycleIndex, outputCycleRange } from './outputCycles';

const recording = { entities: [{ id: 'inserter:1', type: 'inserter', source: 'belt:1', sink: 'machine:1', items: [{ name: "iron-plate", quality: "normal" }], signals: [
    { id: 'hand', ticks: [0, 3, 5, 8], values: [0, 16, 10, 0], group: 'hand', unit: 'items' },
    { id: 'hand-item', ticks: [0, 3, 8], values: [null, { name: 'iron-plate', quality: 'normal' }, null], group: 'hand', unit: 'state' },
    { id: 'enabled', ticks: [0, 7], values: [1, 0], group: 'state', unit: 'enabled' },
] }, { id: 'machine:1', type: 'machine', signals: [
    { id: 'input:iron-plate', label: 'Ingredient', item: { name: "iron-plate", quality: "normal" }, ticks: [0, 5, 8], values: [2, 8, 18], group: 'inventory', unit: 'items' },
    { id: 'burning', label: 'Burning fuel remaining', ticks: [0, 5], values: [3.2, 2.8], group: 'fuel', unit: 'MJ' },
] }], events: [
    { tick: 8, kind: 'drop', entity_id: 'inserter:1', amount: 10, item: { name: "iron-plate", quality: "normal" } },
    { tick: 5, kind: 'drop', entity_id: 'inserter:1', amount: 6, item: { name: "iron-plate", quality: "normal" } },
    { tick: 3, kind: 'pickup', entity_id: 'inserter:1', amount: 16, item: { name: "iron-plate", quality: "normal" } },
    { tick: 5, kind: 'produce', entity_id: 'machine:1', amount: 2, item: { name: "gear", quality: "normal" } },
    { tick: 5, kind: 'craft-complete', entity_id: 'machine:1', amount: 1 },
] } as TimelineRecording;
const index = flowReplayIndex(recording);

describe('flow replay', () => {
    it('supports exact backward seeking, partial deliveries and baseline inventory/fuel without mutating the recording', () => {
        expect(flowReplaySnapshot(index, 'inserter:1', 8)).toMatchObject({ hand: 0, hand_item: null, enabled: false });
        expect(flowReplaySnapshot(index, 'inserter:1', 5)).toMatchObject({ hand: 10, hand_item: { name: "iron-plate", quality: "normal" }, enabled: true });
        expect(flowReplaySnapshot(index, 'inserter:1', 0).hand).toBe(0);
        expect(flowReplaySnapshot(index, 'machine:1', 0).inventory).toEqual([
            { label: 'Ingredient', item: { name: "iron-plate", quality: "normal" }, value: 2, unit: 'items' },
            { label: 'Burning fuel remaining', item: undefined, value: 3.2, unit: 'MJ' },
        ]);
        expect(recording.events[0].tick).toBe(8);
    });
    it('steps strictly between transfer ticks and respects the selected crafting-cycle bounds', () => {
        expect(adjacentTransfer(index, 3, 1)).toBe(5);
        expect(adjacentTransfer(index, 5, -1)).toBe(3);
        expect(adjacentTransfer(index, 5, -1, 4, 8)).toBeNull();
        expect(adjacentTransfer(index, 5, 1, 0, 7)).toBeNull();
        expect(adjacentTransfer(index, 8, 1)).toBeNull();
    });
    it('groups only visual effects, keeping production distinct from transferred quantities', () => {
        expect(flowReplayEvents(index, 5, 5)).toHaveLength(2);
        const effects = flowReplayEvents(index, 3, 8);
        expect(flowEventSummary(effects, 'inserter:1')).toEqual([
            { kind: 'pickup', item: { name: "iron-plate", quality: "normal" }, amount: 16 }, { kind: 'drop', item: { name: "iron-plate", quality: "normal" }, amount: 16 },
        ]);
        expect(flowEventSummary(effects, 'machine:1')).toEqual([{ kind: 'produce', item: { name: "gear", quality: "normal" }, amount: 2 }]);
    });
    it('preserves valid replay context and rejects unsafe saved viewport values', () => {
        const context = { view: 'flow', replaySpeed: 4, replayCycleOnly: true, replayTransferScope: 'selection', replayViewport: { x: 20, y: -30, zoom: 0.8 } } as const;
        expect(validInspection(context)).toMatchObject(context);
        const invalid = validInspection({ replayTransferScope: 'broken', replaySpeed: 1000, replayViewport: { x: NaN, y: 0, zoom: -1 } });
        for (const key of ['replaySpeed', 'replayTransferScope', 'replayViewport']) expect(invalid).not.toHaveProperty(key);
        expect(validInspection({ replayTransferScope: 'all' }).replayTransferScope).toBe('all');
    });
});

it('uses the exact window cycle time for fractional output cycles, including truncated excerpts', () => {
    expect(flowReplayCycles(50.087, { window_cycle_ticks: 50.087 * 11, end_tick: 551 })?.count).toBe(11);
    expect(flowReplayCycles(50.087, { window_cycle_ticks: 50.087 * 11, end_tick: 120 })?.count).toBe(3);
});

describe('route-aware transfers', () => {
    const routes = {
        ...recording,
        entities: [...recording.entities,
            { id: 'belt:1', type: 'belt', signals: [] },
            { id: 'inserter:2', type: 'inserter', source: 'belt:1', sink: 'machine:2', signals: [] },
            { id: 'inserter:3', type: 'inserter', source: 'machine:1', sink: 'chest:1', signals: [] },
            { id: 'inserter:4', type: 'inserter', source: 'belt:2', sink: 'machine:2', signals: [] },
            { id: 'drill:1', type: 'drill', signals: [] },
        ],
        events: [...recording.events,
            { tick: 2, kind: 'pickup', entity_id: 'inserter:4', amount: 2 },
            { tick: 4, kind: 'pickup', entity_id: 'inserter:2', amount: 5 },
            { tick: 6, kind: 'drop', entity_id: 'inserter:2', amount: 5 },
            { tick: 5, kind: 'pickup', entity_id: 'inserter:3', amount: 2 },
            { tick: 7, kind: 'drop', entity_id: 'inserter:3', amount: 2 },
            { tick: 9, kind: 'produce', entity_id: 'machine:1', amount: 4 },
        ],
    } as TimelineRecording;
    const route_index = flowReplayIndex(routes);
    it('includes both halves of every connected route for belts and machines, excluding unrelated transfers and production', () => {
        expect(flowTransferTicks(route_index, 'belt:1')).toEqual([3, 4, 5, 6, 8]);
        expect(flowTransferTicks(route_index, 'machine:1')).toEqual([3, 5, 7, 8]);
        expect(flowTransferTicks(route_index, 'inserter:1')).toEqual([3, 5, 8]);
        expect(flowTransferTicks(route_index, 'drill:1')).toEqual([]);
        expect(flowTransferTicks(route_index, null)).toEqual([2, 3, 4, 5, 6, 7, 8]);
    });
    it('steps forward and backward within the chosen scope and cycle bounds', () => {
        const scoped = { transferTicks: flowTransferTicks(route_index, 'machine:1') };
        expect(adjacentTransfer(scoped, 5, 1)).toBe(7);
        expect(adjacentTransfer(scoped, 5, -1)).toBe(3);
        expect(adjacentTransfer(scoped, 5, 1, 0, 6)).toBeNull();
        expect(adjacentTransfer(scoped, 5, -1, 4, 8)).toBeNull();
        expect(adjacentTransfer(route_index, 5, 1)).toBe(6);
    });
});

describe('exact-tick quantities', () => {
    it('groups separately decoded item references by item and quality', () => {
        const item = { name: 'iron-plate', quality: 'uncommon' };
        const events = [
            { tick: 3, kind: 'drop', entity_id: 'inserter:1', item, amount: 4 },
            { tick: 3, kind: 'drop', entity_id: 'inserter:1', item: { ...item }, amount: 2 },
        ] as unknown as TimelineRecording['events'];
        expect(flowTransferAmounts(events)).toEqual([{ item, amount: 6 }]);
    });

    it('separates quantities from an unnumbered fixed recent trail and excludes future events', () => {
        const frame = flowReplayFrame(index, 5);
        expect(frame.events.map(event => [event.kind, event.amount])).toEqual([['drop', 6], ['produce', 2]]);
        expect(frame.recentTransfers.map(event => event.tick)).toEqual([3]);
        expect(flowEventSummary(frame.events, 'inserter:1')).toEqual([{ kind: 'drop', item: { name: "iron-plate", quality: "normal" }, amount: 6 }]);
        expect(flowReplayFrame(index, 5)).toEqual(frame); // Seeking back yields the same frame as playback.
        expect(flowReplayFrame(index, 0).recentTransfers).toEqual([]);
        expect(flowReplayFrame(index, 21).recentTransfers).toEqual([]);
    });
    it('keeps each item separate when several transfers share an edge and tick', () => {
        const events = [
            { tick: 5, kind: 'drop', entity_id: 'inserter:1', item: { name: "iron-plate", quality: "normal" }, amount: 6 },
            { tick: 5, kind: 'drop', entity_id: 'inserter:1', item: { name: "copper-plate", quality: "normal" }, amount: 3 },
            { tick: 5, kind: 'drop', entity_id: 'inserter:1', item: { name: "iron-plate", quality: "normal" }, amount: 2 },
        ] as TimelineRecording['events'];
        expect(flowTransferAmounts(events)).toEqual([
            { item: { name: "iron-plate", quality: "normal" }, amount: 8 }, { item: { name: "copper-plate", quality: "normal" }, amount: 3 },
        ]);
    });
});

it('uses the Swing Plan definition: five 96-tick output cycles in a 480-tick clock', () => {
    const cycles = outputCycles(96, 480)!;
    expect(cycles.count).toBe(5);
    expect(outputCycleAt(cycles, 0)).toEqual({ start: 0, end: 96, partial: false });
    expect(outputCycleAt(cycles, 1)).toEqual({ start: 96, end: 192, partial: false });
    expect(outputCycleAt(cycles, 4)).toEqual({ start: 384, end: 480, partial: false });
    expect(outputCycleAt(cycles, 5)).toBeNull();
    expect(outputCycleIndex(cycles, 95)).toBe(0);
    expect(outputCycleIndex(cycles, 96)).toBe(1);
    expect(outputCycleIndex(cycles, 480)).toBe(4);
    expect(outputCycleRange(outputCycleAt(cycles, 1)!, 480)).toEqual({ start: 96, end: 192 });
});

it('retains fractional planned boundaries without rounding or allocating an array per cycle', () => {
    const cycles = outputCycles(0.1, 0.3)!;
    expect(cycles.count).toBe(3);
    expect(outputCycleAt(cycles, 2)?.start).toBeCloseTo(0.2);
    expect(outputCycleAt(cycles, 2)?.end).toBeCloseTo(0.3);
    expect(outputCycleAt(cycles, 2)?.partial).toBe(false);
    expect(outputCycles(0.001, 24000)?.count).toBe(24_000_000);
});

it('handles bounded excerpts and missing saved metadata without inventing cycle lengths', () => {
    const cycles = outputCycles(96, 200)!;
    expect(outputCycleAt(cycles, 2)).toEqual({ start: 192, end: 200, partial: true });
    expect(outputCycleAt(cycles, -1)).toBeNull();
    expect(outputCycles(0, 480)).toBeNull();
    expect(outputCycles(NaN, 480)).toBeNull();
    expect(outputCycles(96, Infinity)).toBeNull();
});
