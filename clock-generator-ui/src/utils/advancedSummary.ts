import type { ConfigFormData } from './configForm/formData';

/**
 * How many of Advanced's settings are in use: the forced output swings, the search for fewer wake-ups, the cold start (the
 * backpressure start is the default), the other-start checks and the kick start. Shown on the closed section ("Advanced ·
 * 2 set"), which folds again after Import, Paste and Reset, so a build that sets any is not taken for one that sets none.
 */
export function advancedSetCount(overrides: ConfigFormData['overrides']): number {
    if (!overrides) {
        return 0;
    }
    return [
        overrides.terminal_swing_count !== undefined,
        overrides.search_for_fewer_wake_ups === true,
        overrides.judged_start === 'cold',
        overrides.check_start_dependence !== undefined,
        overrides.kick_start_items !== undefined,
    ].filter(Boolean).length;
}
