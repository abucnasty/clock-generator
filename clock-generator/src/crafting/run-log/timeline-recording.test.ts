import { beforeAll, describe, expect, it } from 'vitest';
import { itemRef, sameItem } from '../../data/item-ref';
import { loadConfigFromFile } from '../../config/loader';
import { config_paths } from '../../config/config-paths';
import { test_config_paths } from '../../../tests/configs/paths';
import type { Config } from '../../config';
import { SIMULATION_BUDGET_TICKS } from '../plan/clock-window-cycle-limit';
import { runBuild, trialRunOf } from '../plan/unclocked-run-build';
import { recordSimulationTimeline } from './record-timeline';
import { runClockOnBuild } from '../trial/trial-core';
import { quiet } from '../generate-blueprint-test-helpers';
import { expandStateTransitionHistory } from '../sequence/compact-history';

let config: Config;
beforeAll(async () => { config = await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_330); });

describe('optional timeline observer', () => {
    it.each([
        { numerator: 10648, denominator: 1, max_ticks: 0 },
        { numerator: 640, denominator: 3, max_ticks: 214 },
    ])('records an exact clock period of $numerator/$denominator ticks', ({ numerator, denominator, max_ticks }) => {
        const window_cycle_ticks = numerator / denominator;
        const run = runClockOnBuild(config, new Map(), { numerator, denominator }, quiet, {
            warmup_window_cycles: 0,
            timeline_recording: { window_cycle_ticks, max_ticks },
        });
        expect(run.timeline_recording).toMatchObject({
            window_cycle_ticks,
            end_tick: Math.min(max_ticks, Math.ceil(window_cycle_ticks)),
            requested_ticks: window_cycle_ticks,
            truncated: max_ticks === 0,
        });
    });

    it('uses the clock period for the span and reports the timeline period', () => {
        const run = runClockOnBuild(config, new Map(), 240, quiet, {
            warmup_window_cycles: 0,
            timeline_recording: { window_cycle_ticks: 120, settle_window_cycles: 2 },
        });
        expect(run.timeline_recording).toMatchObject({
            window_cycle_ticks: 120, requested_ticks: 240, end_tick: 240, ticks_before_recording: 480,
        });
    });

    it('rejects an exact clock tick outside the existing warm-up budget instead of silently replaying an earlier tick', () => {
        const window_cycle_ticks = Math.floor(SIMULATION_BUDGET_TICKS / 2) + 1;
        // Below the absolute ceiling but past the one whole window cycle the existing budget permits.
        expect(() => recordSimulationTimeline({config, mode: 'clock', window_cycle_ticks,
            terminal_swing_count: 2, windows: {}, settle_ticks: window_cycle_ticks + 1}))
            .toThrow('This window cycle time cannot be recorded safely.');
    });
    it('does not change the normal run or its histories and records the requested period on demand', () => {
        const plain = runBuild(config, { logger: quiet });
        const detailed = runBuild(config, { logger: quiet, timeline_recording: { window_cycle_ticks: plain.duration.ticks } });
        expect(plain.timeline_recording).toBeUndefined();
        expect(trialRunOf(detailed).serializable_transfer_history).toEqual(trialRunOf(plain).serializable_transfer_history);
        expect(expandStateTransitionHistory(trialRunOf(detailed).serializable_state_transition_history))
            .toEqual(expandStateTransitionHistory(trialRunOf(plain).serializable_state_transition_history));
        const before = JSON.stringify(config);
        const request = { config, mode: 'clock' as const, window_cycle_ticks: plain.duration.ticks,
            terminal_swing_count: 2, windows: {} };
        const recorded = recordSimulationTimeline(request);
        expect(recorded.end_tick).toBe(request.window_cycle_ticks);
        expect(recorded.events.some(event => event.kind === 'drop' && event.amount > 0 && event.item)).toBe(true);
        expect(recorded.entities.find(e => e.id === 'machine:1')?.signals.find(s => s.id.startsWith("input:") && sameItem(s.item, itemRef("accumulator")))?.ticks[0]).toBe(0);
        expect(recorded.ticks_before_recording).toBeGreaterThan(0);
        expect(JSON.stringify(config)).toBe(before);
        expect(() => recordSimulationTimeline({ ...request, window_cycle_ticks: 0 })).toThrow('cannot be recorded');
    });

    it('records a settled period when asked for periods from the cold start, and the first one after the warm-up when not', () => {
        const window_cycle_ticks = runBuild(config, { logger: quiet }).duration.ticks;
        const request = { config, mode: 'clock' as const, window_cycle_ticks, terminal_swing_count: 2, windows: {} };
        const first = recordSimulationTimeline(request);
        // fewer window cycles than the warm-up already runs change nothing
        expect(recordSimulationTimeline({ ...request, settle_window_cycles: 3 })).toEqual(first);
        const settled = recordSimulationTimeline({ ...request, settle_window_cycles: 25 });
        expect(settled).toMatchObject({ end_tick: window_cycle_ticks, ticks_before_recording: 25 * window_cycle_ticks });
        expect(first.ticks_before_recording).toBe(10 * window_cycle_ticks);
        // the plan run is of the planning controls: it is never settled
        const plan = recordSimulationTimeline({ ...request, mode: 'plan' });
        expect(recordSimulationTimeline({ ...request, mode: 'plan', settle_window_cycles: 25 })).toEqual(plan);
    });
});

it('records real burner inventory and energy while replaying the saved independent fuel clock', async () => {
    const fuel_config = await loadConfigFromFile(test_config_paths.BIOCHAMBER_FUEL);
    const planned = runBuild(fuel_config, { logger: quiet });
    const clocks = Object.fromEntries([...planned.inserter_clocks].map(([id, clock]) => [id, {
        ...clock, window: { start: clock.window.start_inclusive, end: clock.window.end_inclusive },
    }]));
    const recording = recordSimulationTimeline({ config: fuel_config, mode: 'clock', window_cycle_ticks: planned.duration.ticks,
        terminal_swing_count: planned.used_terminal_swing_count, windows: {}, inserter_clocks: clocks });
    const machine = recording.entities.find(entity => entity.type === 'machine' && entity.signals.some(signal => signal.id === 'fuel'))!;
    expect(machine.signals.find(signal => signal.id === 'fuel')?.unit).toBe('items');
    expect(machine.signals.find(signal => signal.id === 'burning')?.values.some(value => Number(value) > 0)).toBe(true);
    const fuel_id = [...planned.inserter_clocks].find(([, clock]) => clock.own_clock)![0];
    const enabled = recording.entities.find(entity => entity.id === fuel_id)!.signals.find(signal => signal.id === 'enabled')!;
    expect(enabled.ticks[0]).toBe(0);
    expect(enabled.values).toContain(0);
    expect(enabled.values).toContain(1);
});
