import type { Config, RecordTimelineRequest } from 'clock-generator/browser';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { windowsRoundedTo, withEveryLaneEnd } from 'clock-generator/light';
import { windowCycleTicksOf } from './swingCounts';

/** The ticks a recording of the clock runs: those the blueprint counts, or in planning mode the exact ones of the plan */
export function recordedTicksOf(clock: ClockAlternativeView, mode: 'clock' | 'plan'): number {
    return mode === 'clock' ? windowCycleTicksOf(clock) : clock.simulationDurationTicks;
}

/**
 * Reproduce a candidate from its saved inputs. Never use the editable form or guess missing fuel clocks. A clock of this
 * engine (`replayReadsConfig`) replays the saved config as it is, so that each lane has the end its generation gave
 * it; a clock kept before gets the belt it was made for as the end of every lane (withEveryLaneEnd), which an end the
 * lane states does not defeat.
 */
export function timelineRequestFor(config: Config | null | undefined, clock: ClockAlternativeView | null, mode: 'clock' | 'plan'): RecordTimelineRequest | null {
    if (!config || !clock || (mode === 'clock' && clock.inserterClocks === undefined && clock.fuelView)) return null;
    // Read former saved-result spellings only at this compatibility boundary.
    const legacy = clock as ClockAlternativeView & { non_moving_belts?: boolean };
    const backed_up = clock.backedUpBelts ?? legacy.non_moving_belts ?? ['backed-up', 'non-moving'].includes(clock.beltLabel);
    const recorded_ticks = recordedTicksOf(clock, mode);
    // A clock that rounding makes more than 0.1% too fast is not tried on its whole ticks. It is judged with its exact ticks.
    // A tick of that run is at another position of the rounded clock, so the replay settles for as many cycles as came before it.
    const judged_ticks = clock.roundedWindowCycleTicks === undefined ? recorded_ticks : clock.ranking.window_cycle_ticks ?? clock.simulationDurationTicks;
    // the clock's replay shows a window cycle the long run judges, not the first after warm-up, where it judges the build later
    const judged_from = mode === 'clock' ? clock.asBuilt?.clock_tick_at_first_judged : undefined;
    const clock_tick = judged_ticks === recorded_ticks ? judged_from : undefined;
    const settle = mode === 'clock' && clock_tick === undefined
        ? Math.floor((judged_from ?? clock.asBuilt?.first_judged_tick ?? 0) / judged_ticks) : 0;
    const replayed = !clock.replayReadsConfig ? withEveryLaneEnd({ ...config, overrides: config.overrides }, backed_up ? 'dead_end' : 'infinite')
        : config;
    const wired = mode === 'clock' && clock.install ? new Set(clock.install.wiring.flat()) : null;
    const windows = wired === null ? clock.clockWindows : Object.fromEntries(
        Object.entries(clock.clockWindows).filter(([id]) => !id.startsWith('inserter:') || wired.has(Number(id.slice('inserter:'.length)))),
    );
    const rounded = mode === 'clock' && clock.roundedWindowCycleTicks !== undefined ? windowsRoundedTo(windows, recorded_ticks) : null;
    // An empty list alone would enable the entity on every tick. The blueprint never enables one whose windows are all cut away, so
    // it is kept off. A clock tried on its whole ticks is saved with its windows already cut.
    const cut_away = rounded === null ? [] : Object.keys(rounded).filter(id => rounded[id].length === 0
        && (windows[id].length > 0 || judged_ticks === recorded_ticks) && clock.inserterClocks?.[id]?.kind !== 'off');
    const off = { kind: 'off', modulus: recorded_ticks, own_clock: false, window: { start: 0, end: -1 }, windows: [] } as const;
    return { config: replayed, mode,
        window_cycle_ticks: recorded_ticks, terminal_swing_count: clock.terminalSwingCount,
        windows: rounded ?? windows,
        inserter_clocks: cut_away.length === 0 ? clock.inserterClocks : { ...clock.inserterClocks, ...Object.fromEntries(cut_away.map(id => [id, off])) },
        ...(clock_tick !== undefined ? { settle_ticks: clock_tick } : settle > 0 ? { settle_window_cycles: settle } : {}) };
}
