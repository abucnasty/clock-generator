import type { ClockAlternativeView } from '../worker/types';
import { formatNumberText } from './numberText';
import { normalizeWindows } from './wakeWindows';

type SwingUnit = 'swing' | 'output swing' | 'hand';

/** A swing count always names the span it covers. */
export function swingCountText(count: number, span = 'per output cycle', unit: SwingUnit = 'swing'): string {
    return `${formatNumberText(count)} ${unit}${count === 1 ? '' : 's'} ${span}`;
}

type OutputCount = Pick<ClockAlternativeView, 'assessment' | 'counts' | 'terminalSwingCount' | 'cycleTicks'>;

export function outputSwingText(clock: OutputCount, withDuration = false): string | null {
    if (clock.assessment.product_kind === 'fluid') return null;
    const span = withDuration ? `per ${formatNumberText(clock.cycleTicks)}-tick output cycle` : 'per output cycle';
    return clock.counts === 'destroyed'
        ? swingCountText(clock.terminalSwingCount, `brought in ${span}`, 'hand')
        : swingCountText(clock.terminalSwingCount, span);
}

type OutputWindows = Pick<ClockAlternativeView,
    'outputInserterIds' | 'counts' | 'clockWindows' | 'install' | 'simulationDurationTicks' | 'roundedWindowCycleTicks'>;

/** Count the installed enable windows. A window across the cycle boundary is still one window. */
export function outputEnableWindowsText(clock: OutputWindows): string | null {
    if (!clock.outputInserterIds?.length) return null;
    const wired = new Set(clock.install.wiring.flat().map(id => `inserter:${id}`));
    const ticks = clock.roundedWindowCycleTicks ?? clock.simulationDurationTicks;
    const counts = clock.outputInserterIds.filter(id => wired.has(id)).map(id =>
        normalizeWindows(clock.clockWindows[id] ?? [], ticks).length);
    if (!counts.length) return null;
    const min = Math.min(...counts), max = Math.max(...counts);
    const count = min === max ? formatNumberText(max) : `${formatNumberText(min)}–${formatNumberText(max)}`;
    const inserter = clock.counts === 'destroyed' ? 'inserter bringing the item in' : 'output inserter';
    const scope = counts.length === clock.outputInserterIds.length ? inserter : `clocked ${inserter}`;
    return `${count} enable ${max === 1 && min === 1 ? 'window' : 'windows'} per ${scope} in each ${formatNumberText(ticks)}-tick window cycle`;
}
