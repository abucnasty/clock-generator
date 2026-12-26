import type { Config } from '../../config';
import { closedWindowsOfClock } from '../../config/outside-supply';
import type { BlueprintGenerationResult, GenerateClockOptions } from '../plan/unclocked-run-types';
import { roundedDownWindowCycleTicks } from '../../common/subtick-window-cycle';
import * as made from './generate-clock';

/**
 * The clock as made, or the refusal of a build whose own enable windows do not open in it. The makers of the listed clocks go
 * on to other window cycles instead, and list a subtick clock by itself. Here `blueprint` is the plain one, which counts a
 * fractional window cycle rounded down, and which is exported (`blueprintFileFor`) also where a subtick clock is beside it.
 */
function keepingOwnWindows(config: Config, clock: BlueprintGenerationResult): BlueprintGenerationResult {
    const closed = closedWindowsOfClock(config, { ticks: roundedDownWindowCycleTicks(clock.simulation_duration.ticks, clock.simulation_duration.exact_ticks) });
    if (closed !== null) throw new Error(closed.reason);
    return clock;
}

/** `generateClockForConfig` of generate-clock.ts for a caller that wants this one clock */
export function generateClockForConfig(config: Config, options: GenerateClockOptions = {}): BlueprintGenerationResult {
    return keepingOwnWindows(config, made.generateClockForConfig(config, options));
}

/** `generateClockWithSwingBackoff` of generate-clock.ts for a caller that wants this one clock */
export function generateClockWithSwingBackoff(config: Config, options: GenerateClockOptions = {},
    generate: (config: Config, options: GenerateClockOptions) => BlueprintGenerationResult = generateClockForConfig): BlueprintGenerationResult {
    // the planned clock by its own maker, by which the backoff knows it; a count whose windows are closed is no reason to lower it
    return keepingOwnWindows(config, made.generateClockWithSwingBackoff(config, options, generate === generateClockForConfig ? made.generateClockForConfig : generate));
}
