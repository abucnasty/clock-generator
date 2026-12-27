import { describe, expect, it } from 'vitest';
import { ConfigSchema, FactorioDataService, installRunBackend, recordSimulationTimeline, type Config } from 'clock-generator/browser';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import { automationRow } from 'clock-generator/test-data';
import { installBrowserSimulatorForTests } from '@/test/browserSimulator';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { timelineRequestFor } from './timelineRequest';

installBrowserSimulatorForTests(installRunBackend);

const belts = [{ id: 1, type: 'transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1, lane_end: { kind: 'infinite' } }, { ingredient: { name: "copper-plate", quality: "normal" }, stack_size: 1 }] }];
const config = { belts, overrides: { kick_start_items: 0 } } as unknown as Config;
/** The end of each lane of the replayed config */
const endsOf = (replayed: Config | undefined) => replayed?.belts.flatMap(belt => belt.lanes.map(lane => lane.lane_end?.kind));
const clock = { simulationDurationTicks: 100, terminalSwingCount: 2, clockWindows: {}, beltLabel: 'backed-up', fuelView: null } as ClockAlternativeView;
it('replays only wired inserter windows when the saved clock includes its wiring', () => {
    const clock_windows = {
        'inserter:1': [{ start: 5, end: 10 }],
        'inserter:2': [{ start: 15, end: 20 }],
        'inserter:3': [{ start: 25, end: 30 }],
        'drill:1': [{ start: 35, end: 40 }],
    };
    const installed = { ...clock, clockWindows: clock_windows, install: { book: false, wiring: [[1, 2]], drills: [[1]], lines: {} } };
    expect(timelineRequestFor(config, installed, 'clock')?.windows).toEqual({
        'inserter:1': clock_windows['inserter:1'],
        'inserter:2': clock_windows['inserter:2'],
        'drill:1': clock_windows['drill:1'],
    });
    expect(timelineRequestFor(config, installed, 'plan')?.windows).toEqual(clock_windows);
    expect(timelineRequestFor(config, { ...clock, clockWindows: clock_windows }, 'clock')?.windows).toEqual(clock_windows);
});
it('reproduces the other belt choice for legacy results on every lane, a stated end too, without mutating the saved build', () => {
    expect(endsOf(timelineRequestFor(config, clock, 'clock')?.config)).toEqual(['dead_end', 'dead_end']);
    expect(timelineRequestFor(config, clock, 'clock')?.config.overrides).toEqual({ kick_start_items: 0 });
    expect(config.overrides).toEqual({ kick_start_items: 0 });
    expect(endsOf(config)).toEqual(['infinite', undefined]);
    expect(endsOf(timelineRequestFor(config, { ...clock, backedUpBelts: false }, 'clock')?.config)).toEqual(['infinite', 'infinite']);
});
it('requires measured independent fuel clocks for an exact exported replay of older results', () => {
    const fuel_clock = { ...clock, fuelView: {} } as ClockAlternativeView;
    expect(timelineRequestFor(config, fuel_clock, 'clock')).toBeNull();
    expect(timelineRequestFor(config, { ...fuel_clock, inserterClocks: {} }, 'clock')).not.toBeNull();
    expect(timelineRequestFor(config, fuel_clock, 'plan')).not.toBeNull();
});
it('reads old result names without changing their belt supply assumption', () => {
    const old_config = { belts, overrides: { kick_start_items: 0 } } as unknown as Config;
    const old_clock = { ...clock, beltLabel: '', nonMovingBelts: false };
    expect(endsOf(timelineRequestFor(old_config, old_clock, 'clock')?.config)).toEqual(['infinite', 'infinite']);
    expect(endsOf(timelineRequestFor(old_config, { ...clock, beltLabel: 'non-moving' }, 'clock')?.config)).toEqual(['dead_end', 'dead_end']);
    expect(old_config.overrides).toEqual({ kick_start_items: 0 });
});
it('asks the clock replay for the period the long run first judges, and no other replay', () => {
    const settled = { ...clock, simulationDurationTicks: 24, asBuilt: { first_judged_tick: 960 } } as ClockAlternativeView;
    expect(timelineRequestFor(config, settled, 'clock')?.settle_window_cycles).toBe(40);
    expect(timelineRequestFor(config, settled, 'plan')).not.toHaveProperty('settle_window_cycles');
    // judged from the first window cycle, or no long run (or a result kept before it was carried): the replay is what it was
    expect(timelineRequestFor(config, { ...settled, asBuilt: { first_judged_tick: 0 } } as ClockAlternativeView, 'clock')).not.toHaveProperty('settle_window_cycles');
    expect(timelineRequestFor(config, { ...settled, asBuilt: null }, 'clock')).not.toHaveProperty('settle_window_cycles');
    expect(timelineRequestFor(config, clock, 'clock')).not.toHaveProperty('settle_window_cycles');
});
it('uses the measured clock origin rather than the judged stock index when both are available', () => {
    const measured = { ...clock, simulationDurationTicks: 24,
        asBuilt: { first_judged_tick: 960, clock_tick_at_first_judged: 1200 } } as ClockAlternativeView;
    expect(timelineRequestFor(config, measured, 'clock')?.settle_ticks).toBe(1200);
    expect(timelineRequestFor(config, measured, 'plan')).not.toHaveProperty('settle_window_cycles');
    expect(timelineRequestFor(config, measured, 'plan')).not.toHaveProperty('settle_ticks');
    expect(timelineRequestFor(config, { ...measured, asBuilt: { clock_tick_at_first_judged: 1201 } } as ClockAlternativeView, 'clock')?.settle_ticks).toBe(1201);
});

describe('the replay of a clock rounded down to whole ticks', () => {
    const exact = 76.76929228308677;
    /** 25.01 a second: 1% too fast at 76 ticks, so it is judged with its exact ticks: 40 cycles come before the first judged tick */
    const rounded = { ...clock, simulationDurationTicks: exact, roundedWindowCycleTicks: 76, cycleTicks: exact, terminalSwingCount: 1, replayReadsConfig: true,
        clockWindows: { 'inserter:1': [{ start: 75, end: 75 }], 'inserter:2': [{ start: 21, end: 40 }], 'inserter:3': [{ start: 1, end: 13 }, { start: 40, end: 52 }] },
        ranking: { window_cycle_ticks: exact }, asBuilt: { first_judged_tick: 3071 } } as unknown as ClockAlternativeView;
    /** The same clock, tried on its whole ticks */
    const tried = (as_built: object) => ({ ...rounded, ranking: { window_cycle_ticks: 76 }, asBuilt: as_built }) as unknown as ClockAlternativeView;

    it('lands a window on tick 75 at position 1 after the circuit latency, as the blueprint does', () => {
        expect((75 + 2) % timelineRequestFor(config, rounded, 'clock')!.window_cycle_ticks).toBeCloseTo(1, 4);
    });

    it.each([['the user', 1], ['the generator', 2]])('swings an inserter in the window on tick 75 that %s gives it', (_, id) => {
        FactorioDataService.initialize(JSON.parse(factorioData));
        const gear = { name: 'iron-gear-wheel', quality: 'normal' };
        const base = automationRow({ machines: 1, pitch: 9, items_per_second: 25.01 });
        const row = ConfigSchema.parse({ ...base, chests: [{ id: 1, type: 'infinity-chest', item_filter: [{ item_name: gear, request_count: 100 }] }],
            inserters: [{ source: { type: 'chest', id: 1 }, sink: { type: 'belt', id: 1 }, stack_size: 16, filters: [gear],
                overrides: { enable_control: { mode: 'CLOCKED', ranges: [{ start: 75, end: 75 }] } } }, ...base.inserters] });
        const recording = recordSimulationTimeline(timelineRequestFor(row, { ...rounded, clockWindows: { ...rounded.clockWindows, [`inserter:${id}`]: [{ start: 75, end: 75 }] } }, 'clock')!);
        expect(recording).toMatchObject({ window_cycle_ticks: 76, end_tick: 76, ticks_before_recording: 40 * 76 });
        const enabled = recording.entities.find(entity => entity.id === `inserter:${id}`)!.signals.find(signal => signal.id === 'enabled')!;
        expect([enabled.ticks, enabled.values]).toEqual([[0, 1, 76], [1, 0, 1]]);
        expect(recording.events.filter(event => event.entity_id === `inserter:${id}` && event.kind === 'drop').reduce((sum, event) => sum + event.amount, 0)).toBe(16);
    });

    /** The positions of the rounded clock on which the replay enables inserter 2 with these windows: tick 0 of a recording is position 1 */
    const enabledPositionsOf = (windows: { start: number; end: number }[]) => {
        FactorioDataService.initialize(JSON.parse(factorioData));
        const row = ConfigSchema.parse(automationRow({ machines: 1, pitch: 9, items_per_second: 25.01 }));
        const recording = recordSimulationTimeline(timelineRequestFor(row, { ...rounded, clockWindows: { ...rounded.clockWindows, 'inserter:2': windows } }, 'clock')!);
        const { ticks, values } = recording.entities.find(entity => entity.id === 'inserter:2')!.signals.find(signal => signal.id === 'enabled')!;
        return Array.from({ length: 76 }, (_, tick) => tick).filter(tick => values[ticks.filter(from => from <= tick).length - 1] === 1).map(tick => (tick + 1) % 76);
    };

    it.each([
        ['cuts a window that ends after the last whole tick', [{ start: 73, end: 76 }], [75, 0, 1]],
        ['keeps a window that ends on the last whole tick', [{ start: 73, end: 75 }], [75, 0, 1]],
        ['drops a window that starts after the last whole tick', [{ start: 20, end: 22 }, { start: 76, end: 76 }], [22, 23, 24]],
    ])('%s', (_, windows, enabled) => {
        expect(enabledPositionsOf(windows).sort((a, b) => a - b)).toEqual(enabled.sort((a, b) => a - b));
    });

    it('starts a window from 6 ticks before the exact end at tick 71, as the blueprint does', () => {
        const windows = [{ start: 70.769292, end: 76.769292 }];
        expect(timelineRequestFor(config, { ...rounded, clockWindows: { 'inserter:2': windows } }, 'clock')?.windows).toEqual({ 'inserter:2': [{ start: 71, end: 75 }] });
        expect(enabledPositionsOf(windows).sort((a, b) => a - b)).toEqual([0, 1, 73, 74, 75]);
    });

    it.each([
        ['starts after the last whole tick', { start: 76, end: 76 }],
        ['holds no whole tick', { start: 20.3, end: 20.6 }],
    ])('never enables an inserter whose only window %s', (_, window) => {
        expect(enabledPositionsOf([window])).toEqual([]);
    });

    it('never enables a drill whose only window is cut away, and always enables one with no windows', () => {
        FactorioDataService.initialize(JSON.parse(factorioData));
        const drill = (id: number) => ({ id, type: 'big-mining-drill', mined_item_name: { name: 'iron-ore', quality: 'normal' }, speed_bonus: 0, productivity: 0, target: { type: 'chest', id } });
        const row = ConfigSchema.parse({ ...automationRow({ machines: 1, pitch: 9, items_per_second: 25.01 }),
            chests: [1, 2].map(id => ({ id, type: 'car' })), drills: { configs: [drill(1), drill(2)] } });
        const recording = recordSimulationTimeline(timelineRequestFor(row, { ...rounded, clockWindows: { ...rounded.clockWindows, 'drill:1': [{ start: 76, end: 76 }] } }, 'clock')!);
        const statesOf = (id: string) => recording.entities.find(entity => entity.id === id)!.signals.find(signal => signal.id === 'state')!.values;
        expect(statesOf('drill:1')).toEqual(['DISABLED']);
        expect(statesOf('drill:2')).toEqual(['WORKING']);
    });

    describe('with windows that end after the last whole tick', () => {
        const windows = { 'inserter:1': [{ start: 73, end: 76 }], 'inserter:2': [{ start: 76, end: 76 }], 'drill:1': [{ start: 70, end: 76 }] };
        const own_clocks = { 'inserter:3': { window_cycle_ticks: exact, window: { start: 73, end: 76 }, windows: [{ start: 73, end: 76 }] } } as unknown as ClockAlternativeView['inserterClocks'];
        const past_end = { ...rounded, clockWindows: windows, inserterClocks: own_clocks };

        const off = { kind: 'off', modulus: 76, own_clock: false, window: { start: 0, end: -1 }, windows: [] };

        it('cuts the windows of inserters and drills, and keeps one off that has none left, not the other inserter_clocks nor the saved clock', () => {
            const request = timelineRequestFor(config, past_end, 'clock')!;
            expect(request.windows).toEqual({ 'inserter:1': [{ start: 73, end: 75 }], 'inserter:2': [], 'drill:1': [{ start: 70, end: 75 }] });
            expect(request.inserter_clocks).toEqual({ ...own_clocks, 'inserter:2': off });
            expect(past_end.clockWindows).toEqual({ 'inserter:1': [{ start: 73, end: 76 }], 'inserter:2': [{ start: 76, end: 76 }], 'drill:1': [{ start: 70, end: 76 }] });
            expect(past_end.inserterClocks).not.toHaveProperty('inserter:2');
            const left = { 'inserter:1': windows['inserter:1'], 'drill:1': windows['drill:1'] };
            expect(timelineRequestFor(config, { ...past_end, clockWindows: left }, 'clock')!.inserter_clocks).toBe(own_clocks);
        });

        it('keeps one off whose windows the check on the whole ticks cut away, and leaves one alone that had none before', () => {
            const kept_empty = { 'inserter:1': [{ start: 73, end: 75 }], 'inserter:2': [] };
            const as_tried = { ...tried({ first_judged_tick: 3040 }), clockWindows: kept_empty, inserterClocks: own_clocks };
            expect(timelineRequestFor(config, as_tried, 'clock')).toMatchObject({ windows: kept_empty, inserter_clocks: { ...own_clocks, 'inserter:2': off } });
            expect(timelineRequestFor(config, { ...past_end, clockWindows: kept_empty }, 'clock')).toMatchObject({ windows: kept_empty, inserter_clocks: own_clocks });
            expect(timelineRequestFor(config, { ...past_end, clockWindows: kept_empty }, 'clock')!.inserter_clocks).toBe(own_clocks);
        });

        it('gives whole windows as they are, on a clock of whole ticks and on a rounded one', () => {
            const whole = { 'inserter:1': [{ start: 0, end: 0 }, { start: 40, end: 52 }], 'inserter:2': [{ start: 0, end: 75 }], 'drill:1': [{ start: 74, end: 75 }] };
            const of_76 = { ...rounded, simulationDurationTicks: 76, roundedWindowCycleTicks: undefined, clockWindows: whole, ranking: { window_cycle_ticks: 76 }, inserterClocks: own_clocks } as unknown as ClockAlternativeView;
            const request = timelineRequestFor(config, of_76, 'clock')!;
            expect(request.windows).toBe(whole);
            expect(request.inserter_clocks).toBe(own_clocks);
            expect(timelineRequestFor(config, { ...past_end, clockWindows: whole }, 'clock')!.windows).toStrictEqual(whole);
        });

        it('gives the same request as before in planning mode, and for a clock without rounded ticks', () => {
            const unchanged = { config, window_cycle_ticks: exact, terminal_swing_count: 1, windows, inserter_clocks: own_clocks };
            expect(timelineRequestFor(config, past_end, 'plan')).toStrictEqual({ ...unchanged, mode: 'plan' });
            expect(timelineRequestFor(config, { ...past_end, roundedWindowCycleTicks: undefined }, 'clock')).toStrictEqual({ ...unchanged, mode: 'clock', settle_window_cycles: 40 });
        });
    });

    it('settles a clock judged with its exact ticks for as many cycles as were judged, each of whole ticks', () => {
        const settled = timelineRequestFor(config, rounded, 'clock')!;
        expect(settled.settle_window_cycles).toBe(40);
        // 120 cycles of the exact ticks are 9213 ticks, in which 121 cycles of 76 fit
        const longer = { ...rounded, asBuilt: { first_judged_tick: Math.ceil(120 * exact) } } as ClockAlternativeView;
        expect(timelineRequestFor(config, longer, 'clock')?.settle_window_cycles).toBe(120);
        // a clock tick counted in the exact ticks is no tick of the replay
        const with_tick = { ...rounded, asBuilt: { first_judged_tick: 3071, clock_tick_at_first_judged: 3839 } } as ClockAlternativeView;
        expect(timelineRequestFor(config, with_tick, 'clock')).toMatchObject({ settle_window_cycles: 50 });
        expect(timelineRequestFor(config, with_tick, 'clock')).not.toHaveProperty('settle_ticks');
    });

    it('settles a clock tried on its whole ticks to the tick it was judged from', () => {
        const by_tick = timelineRequestFor(config, tried({ first_judged_tick: 0, clock_tick_at_first_judged: 608 }), 'clock');
        expect(by_tick).toMatchObject({ window_cycle_ticks: 76, settle_ticks: 608 });
        expect(by_tick).not.toHaveProperty('settle_window_cycles');
        expect(timelineRequestFor(config, tried({ first_judged_tick: 3040 }), 'clock')).toMatchObject({ window_cycle_ticks: 76, settle_window_cycles: 40 });
    });

    it('keeps planning mode, and a clock kept without its rounded ticks, on the exact ticks', () => {
        const plan = timelineRequestFor(config, rounded, 'plan');
        expect(plan?.window_cycle_ticks).toBe(exact);
        expect(plan).not.toHaveProperty('settle_window_cycles');
        expect(timelineRequestFor(config, { ...rounded, roundedWindowCycleTicks: undefined }, 'clock')).toMatchObject({ window_cycle_ticks: exact, settle_window_cycles: 40 });
        // a ranking kept from before it named the ticks that were judged
        expect(timelineRequestFor(config, { ...rounded, ranking: {} } as ClockAlternativeView, 'clock')).toMatchObject({ window_cycle_ticks: 76, settle_window_cycles: 40 });
    });
});
