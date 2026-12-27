import { ItemMap, itemRef as fixtureItem, type ItemRef } from 'clock-generator/light';
import type { Config, TimelineRecording } from 'clock-generator/browser';
import { describe, expect, it } from 'vitest';
import { AUTOMATION_240, viewsOf } from '@/test/checkedLanesFixtures';
import { groupRows, rowsOf } from './timingRows';

const config: Config = {
    setpoint: { item: { name: "iron-ore", quality: "normal" }, items_per_second: 1, copies: 1 },
    machines: [], belts: [], chests: [], inserters: [],
};
const clock = {
    ...viewsOf(AUTOMATION_240)[AUTOMATION_240.selected_index],
    clockWindows: {},
    stateTransitionHistory: { total_duration_ticks: 120, entities: [], reasons: [] },
};
const itemLabel = (item: ItemRef) => item.name;

describe('timing rows for a saved build', () => {
    it('groups a drill by its target and draws its recorded activity', () => {
        const build: Config = {
            ...config, drills: { configs: [{ id: 1, type: 'electric-mining-drill', mined_item_name: { name: "iron-ore", quality: "normal" },
                speed_bonus: 0, productivity: 0, target: { type: 'chest', id: 2 } }] },
        };
        const recording: TimelineRecording = {
            version: 1, mode: 'clock', start_tick: 0, end_tick: 120, window_cycle_ticks: 120, requested_ticks: 120,
            ticks_before_recording: 0, ticks_per_second: 60, copies: 1, truncated: false, events: [],
            entities: [{ id: 'drill:1', type: 'drill', items: [{ name: "iron-ore", quality: "normal" }],
                signals: [{ id: 'state', label: 'State', group: 'state', unit: 'state', ticks: [0, 40], values: ['working', 'disabled'] }] }],
        };
        const rows = rowsOf('activity', build, clock, new ItemMap(), recording, itemLabel);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            label: 'Drill 1',
            bars: [{ start: 0, end: 40, text: 'Working' }, { start: 40, end: 120, state: 'disabled' }],
        });
        expect(groupRows(rows, 'route', itemLabel)[0].title).toMatch(/Drill 1.*Chest 2/);
    });

    it('draws the enable windows of an inserter on a clock of its own, which repeat apart from the window cycle', () => {
        const build: Config = { ...config, inserters: [{ source: { type: 'chest', id: 1 }, sink: { type: 'belt', id: 1 } }] };
        const own_clocks = { 'inserter:1': { kind: 'own-windows' as const, modulus: 200, own_clock: true,
            window: { start: 0, end: 9 }, windows: [{ start: 0, end: 9 }, { start: 150, end: 159 }] } };
        const [row] = rowsOf('windows', build, { ...clock, inserterClocks: own_clocks, simulationDurationTicks: 120 }, new ItemMap(), null, itemLabel);
        expect(row).toMatchObject({ own_cycle: 200, window_count: 2, bars: [{ start: 0, end: 10 }, { start: 150, end: 160 }] });
        expect(row.note).toBeUndefined();
    });

    it('counts delivered loads and draws partial loads separately for interleaved routes', () => {
        const recording: TimelineRecording = {
            version: 1, mode: 'clock', start_tick: 0, end_tick: 120, window_cycle_ticks: 120, requested_ticks: 120,
            ticks_before_recording: 0, ticks_per_second: 60, copies: 1, truncated: false, entities: [],
            events: [
                { tick: 1, entity_id: 'inserter:1', kind: 'pickup', amount: 2 },
                { tick: 2, entity_id: 'inserter:2', kind: 'drop', amount: 3 },
                { tick: 3, entity_id: 'inserter:1', kind: 'pickup', amount: 1 },
                { tick: 4, entity_id: 'inserter:2', kind: 'pickup', amount: 4 },
                { tick: 5, entity_id: 'inserter:1', kind: 'drop', amount: 3 },
            ],
        };
        const window = [{ start: 1, end: 5 }];
        const saved = { ...clock, simulationDurationTicks: 120, clockWindows: { 'inserter:1': window, 'inserter:2': window } };
        const swings = rowsOf('transfers', config, saved, new ItemMap(), recording, itemLabel);
        expect(swings).toMatchObject([
            { swing_count: 1, bars: [{ start: 1, end: 6, text: '3 items swung' }] },
            { swing_count: 1, bars: [{ start: 2, end: 3, text: '3 items dropped (picked up before the recording)' },
                { start: 4, end: 5, text: '4 items picked up, still held at the end' }] },
        ]);
        const windows = rowsOf('windows', config, saved, new ItemMap(), recording, itemLabel);
        expect(windows[1].bars.filter(bar => !bar.idle).map(bar => [bar.start, bar.end])).toEqual([[2, 3], [4, 5]]);
    });

    it('uses transferred items instead of excluded filters for a blacklisted belt pickup', () => {
        const build: Config = { ...config, inserters: [{
            id: 1, source: { type: 'belt', id: 1 }, sink: { type: 'chest', id: 1 }, filter_mode: 'blacklist', filters: [{ name: "copper-plate", quality: "normal" }],
        }] };
        const with_transfers = { ...clock, transferHistory: { total_duration_ticks: 120, entities: [{
            entity_id: 'inserter:1', entity_type: 'inserter' as const, label: 'Recorded transfers',
            transfers: [{ item_name: fixtureItem('iron-plate'), start_tick: 0, end_tick: 10, amount: 4 }],
        }] } };
        expect(rowsOf('windows', build, with_transfers, new ItemMap(), null, itemLabel)[0].items).toEqual([{ name: "iron-plate", quality: "normal" }]);
        expect(rowsOf('windows', build, { ...clock, transferHistory: { total_duration_ticks: 120, entities: [] } },
            new ItemMap(), null, itemLabel)[0].items).toEqual([]);
    });
});

describe('timing rows of an inserter that the blueprint gives no combinator', () => {
    const route = { source: { type: 'chest', id: 1 }, sink: { type: 'belt', id: 1 } } as const;
    const build: Config = { ...config, inserters: [{ id: 1, ...route }, { id: 2, ...route }, { id: 3, ...route }] };
    const windows = [{ start: 0, end: 9 }];
    const saved = { ...clock, simulationDurationTicks: 120, roundedWindowCycleTicks: undefined, inserterClocks: undefined,
        clockWindows: { 'inserter:1': windows, 'inserter:2': windows } };
    const rowsWith = (install: typeof clock.install | undefined) =>
        rowsOf('windows', build, { ...saved, install: install! }, new ItemMap(), null, itemLabel);
    const on_in_windows = { bars: [{ start: 0, end: 10, text: 'On (window 0–9)' }], window_count: 1 };
    const always_on = { bars: [{ start: 0, end: 120, text: 'Always on' }], note: 'Always on', window_count: 0 };

    it('draws it as always on and says why, and leaves the other rows as they are', () => {
        const [wired, not_wired, no_windows] = rowsWith({ book: false, wiring: [[1]], drills: [], lines: {} });
        expect(not_wired).toMatchObject({ ...always_on, reason: 'Not on the clock, so not wired.' });
        expect(wired).toMatchObject(on_in_windows);
        expect(no_windows).toMatchObject(always_on);
        for (const row of [wired, no_windows]) expect(row).not.toHaveProperty('reason');
        expect(wired.note).toBeUndefined();
    });

    it('draws the windows of a saved clock that has no wiring list', () => {
        const [first, second, no_windows] = rowsWith(undefined);
        for (const row of [first, second]) {
            expect(row).toMatchObject(on_in_windows);
            expect(row).not.toHaveProperty('reason');
        }
        expect(no_windows).toMatchObject(always_on);
    });
});

describe('timing rows without a recorded history', () => {
    it('lists only the items that an infinity chest supplies, not the item it removes', () => {
        const build: Config = {
            ...config,
            inserters: [{ id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'chest', id: 2 } }] as Config['inserters'],
            chests: [
                { type: 'infinity-chest', id: 1, item_filter: [
                    { item_name: { name: 'iron-gear-wheel', quality: 'normal' }, request_count: 0 },
                    { item_name: { name: 'iron-plate', quality: 'normal' }, request_count: 100 },
                ], remove_unfiltered_items: false },
                { type: 'infinity-chest', id: 2, item_filter: [], remove_unfiltered_items: true },
            ] as Config['chests'],
        };
        const rows = rowsOf('activity', build, clock, new ItemMap(), null, itemLabel);
        expect(rows.find(row => row.id === 'inserter:1')?.items.map(item => item.name)).toEqual(['iron-plate']);
    });
});
