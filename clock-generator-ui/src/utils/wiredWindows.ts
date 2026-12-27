import type { ClockAlternativeView } from '@/worker/resultTypes';

/**
 * The enable windows that switch something in a run of the clock. The blueprint wires a combinator only to the inserters in its
 * wiring list, so any other inserter is on all the time, also where the plan has windows for it. A run of the plan has all of
 * them, and so has a clock saved before the wiring list was kept.
 */
export function wiredWindowsOf(clock: Pick<ClockAlternativeView, 'clockWindows'> & { install?: ClockAlternativeView['install'] },
    mode: 'clock' | 'plan' = 'clock'): ClockAlternativeView['clockWindows'] {
    if (mode === 'plan' || !clock.install) return clock.clockWindows;
    const wired = new Set(clock.install.wiring.flat().map(id => `inserter:${id}`));
    return Object.fromEntries(Object.entries(clock.clockWindows).filter(([id]) => !id.startsWith('inserter:') || wired.has(id)));
}
