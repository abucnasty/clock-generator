import { ItemMap, itemRef as fixtureItem, type ItemRef } from 'clock-generator/light';
import type { Config, TimelineRecording } from 'clock-generator/browser';
import { describe, expect, it } from 'vitest';
import { AUTOMATION_240, viewsOf } from '@/test/checkedLanesFixtures';
import { timelineRequestFor } from '@/utils/timelineRequest';
import { wiredWindowsOf } from '@/utils/wiredWindows';
import { recordedSwingText } from './chartLogic';
import { enableChanges } from './enableChanges';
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
    it('puts only always-on routes from infinity chests last in source → sink order', () => {
        const build: Config = {
            ...config,
            chests: [
                { id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: false },
                { id: 2, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: false },
                { id: 3, type: 'buffer-chest', prototype: 'iron-chest', storage_size: 48, item_filter: fixtureItem('iron-ore') },
            ],
            inserters: [
                { id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'belt', id: 1 } },
                { id: 2, source: { type: 'chest', id: 2 }, sink: { type: 'belt', id: 2 } },
                { id: 3, source: { type: 'chest', id: 3 }, sink: { type: 'chest', id: 1 } },
                { id: 4, source: { type: 'chest', id: 2 }, sink: { type: 'belt', id: 2 } },
            ],
        };
        const saved = { ...clock, clockWindows: { 'inserter:2': [{ start: 1, end: 5 }] },
            install: { book: false, wiring: [[2]], drills: [], lines: {} } };
        const rows = rowsOf('windows', build, saved, new ItemMap(), null, itemLabel);
        const groups = groupRows(rows, 'route', itemLabel);
        expect(groups.map(group => group.rows.map(row => row.number))).toEqual([[2, 4], [3], [1]]);
        expect(groupRows(rows, 'none', itemLabel)[0].rows).toEqual(rows);
        expect(groupRows(rows, 'item', itemLabel)[0].rows[0].number).toBe(1);
    });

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

    it('names the chest of a build at the end of a route, for its icon', () => {
        const build: Config = {
            ...config,
            chests: [{ id: 2, type: 'buffer-chest', prototype: 'iron-chest', storage_size: 48, item_filter: { name: "iron-ore", quality: "normal" } },
                { id: 3, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
            inserters: [{ id: 1, source: { type: 'chest', id: 2 }, sink: { type: 'chest', id: 3 } }],
        };
        const [row] = rowsOf('windows', build, clock, new ItemMap(), null, itemLabel);
        expect(row.source).toMatchObject({ key: 'chest:2', chest: 'iron-chest' });
        expect(row.sink).toMatchObject({ key: 'chest:3', chest: 'infinity-chest' });
    });

    it('says that the drops of a drill are not recorded, and gives no swing in its windows', () => {
        const build: Config = {
            ...config, drills: { configs: [{ id: 1, type: 'electric-mining-drill', mined_item_name: { name: "iron-ore", quality: "normal" },
                speed_bonus: 0, productivity: 0, target: { type: 'chest', id: 2 } }] },
            inserters: [{ id: 1, source: { type: 'chest', id: 2 }, sink: { type: 'belt', id: 1 } }],
        };
        const recording: TimelineRecording = {
            version: 1, mode: 'clock', start_tick: 0, end_tick: 120, window_cycle_ticks: 120, requested_ticks: 120,
            ticks_before_recording: 0, ticks_per_second: 60, copies: 1, truncated: false, events: [], entities: [],
        };
        const window = [{ start: 0, end: 40 }];
        const saved = { ...clock, simulationDurationTicks: 120, roundedWindowCycleTicks: undefined, inserterClocks: undefined,
            clockWindows: { 'inserter:1': window, 'drill:1': window }, install: { book: false, wiring: [[1]], drills: [[1]], lines: {} } };
        const [inserter_row, drill_row] = rowsOf('transfers', build, saved, new ItemMap(), recording, itemLabel);
        expect([inserter_row.note, recordedSwingText(inserter_row)]).toEqual(['No swings', '0 swings recorded over 120 ticks']);
        expect([drill_row.note, recordedSwingText(drill_row)]).toEqual(['Drops not recorded', 'Drops not recorded']);
        const [inserter_windows, drill_windows] = rowsOf('windows', build, saved, new ItemMap(), recording, itemLabel);
        expect(inserter_windows.bars).toMatchObject([{ text: 'On (window 0–40), no swing', idle: true }]);
        expect(drill_windows.bars).toMatchObject([{ start: 0, end: 41, text: 'On (window 0–40)' }]);
        expect(drill_windows.bars[0].idle).toBeUndefined();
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

describe('an inserter that its combinator never switches on, or switches on by a clock of its own', () => {
    const build: Config = { ...config, inserters: [{ id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'belt', id: 1 } }] };
    const install = (wiring: number[][]) => ({ book: false, wiring, drills: [], lines: {} });
    /** What the chart, the count over one period and the recording make of inserter 1 */
    const seen = (fields: Partial<typeof clock>) => {
        const saved = { ...clock, simulationDurationTicks: 120, roundedWindowCycleTicks: undefined, inserterClocks: {}, fuelView: null, ...fields };
        const [row] = rowsOf('windows', build, saved, new ItemMap(), null, itemLabel);
        const cycle = saved.roundedWindowCycleTicks ?? saved.simulationDurationTicks;
        const changes = enableChanges(['inserter:1'], wiredWindowsOf(saved), cycle, { start: 0, end: 120 }, saved.inserterClocks);
        const request = timelineRequestFor(build, saved, 'clock')!;
        return { note: row.note, reason: row.reason, bars: row.bars.map(bar => [bar.start, bar.end]),
            on_from: changes.filter(change => change.on.length > 0).map(change => change.tick),
            recorded: { windows: request.windows['inserter:1'], clock: request.inserter_clocks?.['inserter:1'] } };
    };
    const off = { kind: 'off' as const, modulus: 120, own_clock: false, window: { start: 0, end: -1 }, windows: [] };

    it('is never on where it serves only unused machines: its combinator is wired and has no window', () => {
        expect(seen({ clockWindows: { 'inserter:1': [] }, inserterClocks: { 'inserter:1': off }, install: install([[1]]) }))
            .toEqual({ note: 'Never on', reason: undefined, bars: [], on_from: [], recorded: { windows: [], clock: off } });
    });

    it('is never on where the rounded period cuts all its windows away', () => {
        const cut = seen({ simulationDurationTicks: 76.769, roundedWindowCycleTicks: 76, clockWindows: { 'inserter:1': [{ start: 76, end: 76.7 }] }, install: install([[1]]) });
        expect(cut).toMatchObject({ note: 'Never on', bars: [], on_from: [], recorded: { windows: [], clock: { kind: 'off' } } });
    });

    it('is always on without a combinator, also where its windows are cut away', () => {
        const not_wired = seen({ simulationDurationTicks: 76.769, roundedWindowCycleTicks: 76, clockWindows: { 'inserter:1': [{ start: 76, end: 76.7 }] }, install: install([]) });
        expect(not_wired).toMatchObject({ note: 'Always on', bars: [[0, 76]], on_from: [0], recorded: { windows: undefined, clock: undefined } });
    });

    it('keeps the windows of its own clock', () => {
        const own = { kind: 'fuel' as const, modulus: 60, own_clock: true, window: { start: 10, end: 19 } };
        expect(seen({ clockWindows: {}, inserterClocks: { 'inserter:1': own }, install: install([[1]]) }))
            .toEqual({ note: undefined, reason: undefined, bars: [[10, 20]], on_from: [10, 70], recorded: { windows: undefined, clock: own } });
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
