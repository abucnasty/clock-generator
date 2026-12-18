import type { Config, RecordTimelineRequest, TimelineRecording } from 'clock-generator/browser';
import type { ClockAlternativeView } from '../worker/types';
import { withEveryLaneEnd } from 'clock-generator/light';
import { formatNumberText } from './numberText';

/**
 * Reproduce a candidate from its saved inputs. Never use the editable form or guess missing fuel clocks. A clock of this
 * engine (`replayReadsConfig`) replays the saved config as it is, so that each lane has the end its generation gave
 * it; a clock kept before gets the belt it was made for as the end of every lane (withEveryLaneEnd), which an end the
 * lane states does not defeat.
 */
export function timelineRequestFor(config: Config | null | undefined, clock: ClockAlternativeView | null, mode: 'clock' | 'plan'): RecordTimelineRequest | null {
    if (!config || !clock || (mode === 'clock' && clock.inserterClocks === undefined && clock.fuelView)) return null;
    // Read former saved-result spellings only at this compatibility boundary.
    const overrides = config.overrides;
    const legacy = clock as ClockAlternativeView & { non_moving_belts?: boolean };
    const backed_up = clock.backedUpBelts ?? legacy.non_moving_belts ?? ['backed-up', 'non-moving'].includes(clock.beltLabel);
    // the clock's replay shows a window cycle the long run judges, not the first after warm-up, where it judges the build later
    const clock_tick = mode === 'clock' ? clock.asBuilt?.clock_tick_at_first_judged : undefined;
    const settle = mode === 'clock' && clock_tick === undefined
        ? Math.floor((clock.asBuilt?.first_judged_tick ?? 0) / clock.simulationDurationTicks) : 0;
    const replayed = !clock.replayReadsConfig ? withEveryLaneEnd({ ...config, overrides }, backed_up ? 'dead_end' : 'infinite')
        : overrides === config.overrides ? config : { ...config, overrides };
    const wired = mode === 'clock' && clock.install ? new Set(clock.install.wiring.flat()) : null;
    const windows = wired === null ? clock.clockWindows : Object.fromEntries(
        Object.entries(clock.clockWindows).filter(([id]) => !id.startsWith('inserter:') || wired.has(Number(id.slice('inserter:'.length)))),
    );
    return { config: replayed, mode,
        window_cycle_ticks: clock.simulationDurationTicks, terminal_swing_count: clock.terminalSwingCount,
        windows, inserter_clocks: clock.inserterClocks,
        ...(clock_tick !== undefined ? { settle_ticks: clock_tick } : settle > 0 ? { settle_window_cycles: settle } : {}) };
}

/** Which window cycle a settled replay shows; nothing where the replay is the first window cycle after the warm-up */
export function settledWindowCycleLabel(request: RecordTimelineRequest | null, recording: Pick<TimelineRecording, 'mode' | 'ticks_before_recording'> | null | undefined): string | null {
    return ((request?.settle_ticks ?? 0) > 0 || (request?.settle_window_cycles ?? 0) > 0) && recording?.mode === 'clock'
        ? `Window cycle from tick ${formatNumberText(recording.ticks_before_recording, { max_decimals: 0 })}, at steady state` : null;
}
