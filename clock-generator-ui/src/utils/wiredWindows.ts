import type { ClockAlternativeView } from '@/worker/resultTypes';

/**
 * Only wired inserters follow the blueprint's windows. Unwired inserters are always on.
 * Older saves without a wiring list keep every window.
 */
export function wiredWindowsOf(clock: Pick<ClockAlternativeView, 'clockWindows'> & { install?: ClockAlternativeView['install'] }): ClockAlternativeView['clockWindows'] {
    if (!clock.install) return clock.clockWindows;
    const wired = new Set(clock.install.wiring.flat().map(id => `inserter:${id}`));
    return Object.fromEntries(Object.entries(clock.clockWindows).filter(([id]) => !id.startsWith('inserter:') || wired.has(id)));
}
