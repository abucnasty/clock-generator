import { expect, it } from 'vitest';
import type { Config } from 'clock-generator/browser';
import type { ClockAlternativeView } from '../worker/types';
import { settledWindowCycleLabel, timelineRequestFor } from './timelineRequest';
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
    expect(settledWindowCycleLabel(timelineRequestFor(config, measured, 'clock'), { mode: 'clock', ticks_before_recording: 1200 }))
        .toBe('Window cycle from tick 1200, at steady state');
});
it('says which period a settled replay shows, and says nothing of the first one', () => {
    const request = timelineRequestFor(config, { ...clock, simulationDurationTicks: 24, asBuilt: { first_judged_tick: 960 } } as ClockAlternativeView, 'clock');
    expect(settledWindowCycleLabel(request, { mode: 'clock', ticks_before_recording: 960 })).toBe('Window cycle from tick 960, at steady state');
    expect(settledWindowCycleLabel(request, { mode: 'plan', ticks_before_recording: 240 })).toBeNull();
    expect(settledWindowCycleLabel(timelineRequestFor(config, clock, 'clock'), { mode: 'clock', ticks_before_recording: 240 })).toBeNull();
    expect(settledWindowCycleLabel(null, null)).toBeNull();
});
