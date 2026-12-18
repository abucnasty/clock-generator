import { describe, expect, it } from 'vitest';
import type { AsBuiltStabilityCheck, CompactEntityStateTransitions, FuelInserterPlan } from 'clock-generator/browser';
import type { FuelViewData } from '../worker/types';
import { modeText } from './wakeWindowCopy';
import type { EntityOption } from './inserterOptions';
import {
    buildWakeWindowRows,
    coverage,
    lastTickOf,
    normalizeWindows,
    wakeUpsCounted,
    windowLengthTicks,
    type TickSpan,
    type WakeWindowSource,
} from './wakeWindows';

type Pair = [start: number, end: number];

const spans = (...pairs: Pair[]): TickSpan[] => pairs.map(([start, end]) => ({ start, end }));
const normalize = (window_cycle_ticks: number, ...pairs: Pair[]) => normalizeWindows(spans(...pairs), window_cycle_ticks);

function entity(id: string, extra: Partial<CompactEntityStateTransitions> = {}): CompactEntityStateTransitions {
    const [type, number] = id.split(':');
    return {
        entity_id: id,
        entity_type: type as CompactEntityStateTransitions['entity_type'],
        label: `${type} ${number}`,
        items: [],
        initial_status: 'IDLE',
        initial_factorio_state: 'working',
        columns: { tick: new Int32Array(0), from: new Uint8Array(0), to: new Uint8Array(0), reason: new Uint32Array(0), state_tick: new Int32Array(0), state: new Uint8Array(0) },
        ...extra,
    };
}

function asBuilt(wake_ups: Record<string, number> | null): AsBuiltStabilityCheck {
    const inserters = Object.entries(wake_ups ?? {}).map(([inserter_id, wake_ups_per_minute]) => ({
        inserter_id,
        wake_ups_per_minute,
        alarms_per_minute: wake_ups_per_minute,
        enabled_share: 0.5,
        waiting_share: 0.1,
        uncounted_per_minute: { 'arm away': 0 },
        input_wake_ups_per_minute: 0,
        output_wake_ups_per_minute: wake_ups_per_minute,
    }));
    return {
        holds: true,
        actual_output_items: 10,
        start_phases_checked: 3,
        ...(wake_ups === null ? {} : {
            wake_ups: {
                ticks: 36000,
                true_starts_unknown: [],
                uncounted_per_minute: { 'arm away': 0 },
                wake_ups_per_minute: inserters.reduce((sum, it) => sum + it.wake_ups_per_minute, 0),
                inserters,
            },
        }),
    };
}

function fuelView(inserter_id: string): FuelViewData {
    const inserter: Partial<FuelInserterPlan> = {
        inserter_id,
        modulus: 400,
        window: { start: 10, end: 15 },
        enables_per_minute: 9,
        fuel_item: { name: "coal", quality: "normal" },
    };
    return { plan: { window_cycle_ticks: 600, merged_clock_ticks: 1200, machines: [], inserters: [inserter as FuelInserterPlan] }, run: null };
}

type SourceFields = Partial<WakeWindowSource> & { entities?: (string | CompactEntityStateTransitions)[] };

/** A clock of 600 ticks with only what a test gives; `entities` are the run's, by id or in full */
function source({ entities = [], ...extra }: SourceFields = {}): WakeWindowSource {
    return {
        simulationDurationTicks: 600,
        clockWindows: {},
        stateTransitionHistory: { reasons: [], total_duration_ticks: 600, entities: entities.map(one => typeof one === 'string' ? entity(one) : one) },
        asBuilt: null,
        fuelView: null,
        ...extra,
    };
}

const rowsOf = (fields?: SourceFields, options?: EntityOption[]) => buildWakeWindowRows(source(fields), options);

describe('normalizeWindows', () => {
    const shape = (window_cycle_ticks: number, ...pairs: Pair[]) => normalize(window_cycle_ticks, ...pairs).map(w => [w.start, w.end, w.length, w.wraps]);

    it('projects clock windows into the visible period', () => {
        const cases: [string, number, Pair[], [number, number, number, boolean][]][] = [
            ['sorts windows', 600, [[50, 59], [0, 9]], [[0, 9, 10, false], [50, 59, 10, false]]],
            ['merges touching windows', 600, [[0, 9], [10, 19]], [[0, 19, 20, false]]],
            ['merges overlapping windows', 600, [[0, 15], [10, 19], [30, 31]], [[0, 19, 20, false], [30, 31, 2, false]]],
            ['clamps a window that runs past the period', 600, [[590, 640]], [[590, 599, 10, false]]],
            ['drops an inverted window', 600, [[20, 10], [700, 710]], []],
            ['leaves an empty list empty', 600, [], []],
            ['does not wrap a lone window at tick 0', 100, [[0, 4]], [[0, 4, 5, false]]],
            ['keeps the wrapped window last, after the others', 100, [[0, 4], [40, 49], [96, 99]], [[40, 49, 10, false], [96, 4, 9, true]]],
        ];
        for (const [, window_cycle_ticks, raw, windows] of cases) {
            expect(shape(window_cycle_ticks, ...raw)).toEqual(windows);
        }
    });

    it('represents wrapping and fractional periods in whole ticks', () => {
        expect(normalize(100, [0, 4], [96, 99])).toEqual([{ start: 96, end: 4, length: 9, segments: spans([96, 99], [0, 4]), wraps: true }]);

        expect([lastTickOf(550.957), lastTickOf(600)]).toEqual([550, 599]);
        expect(shape(550.957, [540, 550.957], [0, 3])).toEqual([[540, 3, 15, true]]);
    });
});

describe('windowLengthTicks', () => {
    it('counts both ends of a window', () => {
        expect(windowLengthTicks({ segments: spans([212, 240]) })).toBe(29);
        expect(windowLengthTicks({ segments: spans([5, 5]) })).toBe(1);
        expect(windowLengthTicks({ segments: spans([96, 99], [0, 4]) })).toBe(9);
    });
});

describe('coverage', () => {
    it('reports the rest of a partial or repeated window', () => {
        const cases: [string, number, Pair[], number][] = [
            ['is 1 for a window over the whole period', 600, [[0, 599]], 1],
            ['adds the windows up', 600, [[0, 28], [212, 240]], 58 / 600],
            ['counts a wrapped window once', 100, [[0, 4], [96, 99]], 9 / 100],
            ['uses the fractional period', 550.957, [[0, 99]], 100 / 550.957],
            ['is at most 1 over a fractional period', 550.957, [[0, 550.957]], 1],
        ];
        for (const [, window_cycle_ticks, raw, share] of cases) {
            expect(coverage(normalize(window_cycle_ticks, ...raw), window_cycle_ticks)).toBe(share);
        }
    });
});

describe('buildWakeWindowRows', () => {
    it('orders inserters then drills, by number', () => {
        const rows = rowsOf({ entities: ['drill:1', 'inserter:10', 'machine:1', 'inserter:2'] });
        expect(rows.map(row => [row.id, row.label])).toEqual([['inserter:2', 'Inserter 2'], ['inserter:10', 'Inserter 10'], ['drill:1', 'Drill 1']]);
    });

    it('says what a row moves, between what, in the names every view uses', () => {
        const [inserter, drill] = rowsOf({
            entities: [
                entity('inserter:3', {
                    items: [{ name: "iron-plate", quality: "normal" }],
                    source: { entity_id: 'belt:1', entity_type: 'belt', label: 'Belt 1' },
                    sink: { entity_id: 'machine:2', entity_type: 'machine', label: 'Machine 2 (iron-gear-wheel)' },
                }),
                entity('drill:1', { items: [{ name: "iron-ore", quality: "normal" }], sink: { entity_id: 'furnace:4', entity_type: 'furnace', label: 'Machine 4 (iron-plate)' } }),
            ],
        }, [
            { type: 'belt', id: 1, label: 'Belt 1', icon: 'transport-belt' },
            { type: 'machine', id: 2, label: 'Machine 2', icon: 'assembling-machine-3', sublabel: 'Iron gear wheel' },
            { type: 'machine', id: 4, label: 'Machine 4', icon: 'electric-furnace', sublabel: 'Iron plate' },
        ]);
        // each end's word and number stay together when the row wraps
        expect(inserter).toMatchObject({ items: [{ name: "iron-plate", quality: "normal" }], route: 'Belt\u00a01 to Machine\u00a02', source: { id: 1 }, sink: { sublabel: 'Iron gear wheel' } });
        expect(drill).toMatchObject({ items: [{ name: "iron-ore", quality: "normal" }], route: 'into Machine\u00a04', sink: { sublabel: 'Iron plate' } });
        expect(drill.source).toBeUndefined();
    });

    it('names the two ends of a route and the recipe of a machine sink, from the engine\'s labels, with no options', () => {
        const [inserter, chest, drill] = rowsOf({
            entities: [
                entity('inserter:3', {
                    items: [{ name: "iron-plate", quality: "normal" }],
                    source: { entity_id: 'belt:1', entity_type: 'belt', label: 'Belt 1' },
                    sink: { entity_id: 'machine:2', entity_type: 'machine', label: 'Machine 2 (iron-gear-wheel)' },
                }),
                entity('drill:1', { items: [{ name: "iron-ore", quality: "normal" }], sink: { entity_id: 'furnace:4', entity_type: 'furnace', label: 'Machine 4 (iron-plate)' } }),
                entity('inserter:5', {
                    items: [{ name: "iron-gear-wheel", quality: "normal" }],
                    source: { entity_id: 'machine:2', entity_type: 'machine', label: 'Machine 2 (iron-gear-wheel)' },
                    sink: { entity_id: 'chest:1', entity_type: 'chest', label: 'Car 1' },
                }),
            ],
        });
        expect(inserter).toMatchObject({ from: { label: 'Belt 1' }, to: { label: 'Machine 2', recipe: 'iron-gear-wheel' } });
        expect(inserter.from).not.toHaveProperty('recipe');
        expect(drill).toMatchObject({ to: { label: 'Machine 4', recipe: 'iron-plate' } });
        expect(drill).not.toHaveProperty('from');
        expect(chest).toMatchObject({ from: { label: 'Machine 2' }, to: { label: 'Car 1' } });
        expect(chest.from).not.toHaveProperty('recipe');
    });

    it('tells the modes apart', () => {
        const rows = rowsOf({
            clockWindows: { 'inserter:1': spans([0, 9]), 'inserter:2': [] },
            entities: ['inserter:1', 'inserter:2', 'inserter:3', 'inserter:4', 'drill:1'],
            fuelView: fuelView('inserter:4'),
        });
        expect(rows.map(row => [row.id, row.mode, row.on_share])).toEqual([
            ['inserter:1', 'windows', 10 / 600],
            ['inserter:2', 'never', 0],
            ['inserter:3', 'always-on', 1],
            ['inserter:4', 'own-clock', 6 / 400],
            ['drill:1', 'always-on', 1],
        ]);
        expect(rows[3].own_clock).toEqual({ window_ticks: 6, every_ticks: 400, per_minute: 9, item: { name: "coal", quality: "normal" } });
        expect(rows[0].on_ticks).toBe(10);
    });

    it('carries the engine\'s reason on a row the clock leaves always on, and on no other', () => {
        const rows = rowsOf({
            clockWindows: { 'inserter:1': spans([0, 9]) },
            alwaysOnReasons: { 'inserter:2': { kind: 'full-duty-cycle', window_cycle_ticks: 24 }, 'inserter:1': { kind: 'loop' } },
            entities: ['inserter:1', 'inserter:2', 'inserter:3'],
        });
        expect(rows.map(row => [row.id, row.mode, row.always_on_reason])).toEqual([
            ['inserter:1', 'windows', undefined],
            ['inserter:2', 'always-on', { kind: 'full-duty-cycle', window_cycle_ticks: 24 }],
            ['inserter:3', 'always-on', undefined],
        ]);
    });

    it('explains why an output clock keeps its supply inserter always on', () => {
        const [row] = rowsOf({
            entities: ['inserter:3'],
            alwaysOnReasons: { 'inserter:3': { kind: 'output-witness' } },
        });
        expect(modeText(row)).toBe('Always on: this inserter supplies machines whose output inserters are timed');
    });

    it('keeps a fuel inserter on the period clock when it has windows', () => {
        const [row] = rowsOf({ clockWindows: { 'inserter:4': spans([0, 5]) }, fuelView: fuelView('inserter:4') });
        expect(row.mode).toBe('windows');
        expect(row.own_clock).toBeUndefined();
    });

    it('reads window and wakeup evidence independently by entity ID', () => {
        const rows = rowsOf({ clockWindows: { 'inserter:5': spans([0, 9]), 'drill:2': spans([100, 120]) }, asBuilt: asBuilt({ 'inserter:6': 3 }) });
        expect(rows.map(row => row.id)).toEqual(['inserter:5', 'inserter:6', 'drill:2']);
        expect(rows[0]).toMatchObject({ items: [], route: '' });

        const clock_windows = { 'inserter:1': spans([0, 9]), 'inserter:2': spans([20, 29]), 'drill:1': spans([0, 9]) };
        const wakeUps = (check: AsBuiltStabilityCheck | null) => rowsOf({ clockWindows: clock_windows, asBuilt: check }).map(row => row.wake_ups_per_minute);
        expect(wakeUps(asBuilt({ 'inserter:1': 12.5, 'inserter:2': 3, 'drill:1': 99 }))).toEqual([12.5, 3, null]);
        expect(wakeUps(null)).toEqual([null, null, null]);
        expect(wakeUps(asBuilt(null))).toEqual([null, null, null]);
    });
});

describe('wakeUpsCounted', () => {
    it('is true where the engine counted the wake-ups', () => {
        expect(wakeUpsCounted({ asBuilt: asBuilt({ 'inserter:1': 12.25, 'inserter:2': 3.5, 'inserter:3': 0 }) })).toBe(true);
    });

    it('is false where it did not count them', () => {
        expect(wakeUpsCounted({ asBuilt: asBuilt(null) })).toBe(false);
        expect(wakeUpsCounted({ asBuilt: null })).toBe(false);
    });
});
