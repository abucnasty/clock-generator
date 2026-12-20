import { ItemMap, itemRef as fixtureItem, type ItemRef } from 'clock-generator/light';
import type { Config, TimelineRecording } from 'clock-generator/browser';
import { describe, expect, it } from 'vitest';
import { AUTOMATION_240, viewsOf } from '../../../test/checkedLanesFixtures';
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
