import type { ClockAlternativeView } from '../worker/types';
import { formatNumberText } from './numberText';
import { normalizeWindows, type WakeWindow } from './wakeWindows';

type SwingUnit = 'swing' | 'output swing' | 'hand';
type SwingSpan =
    | { kind: 'output cycle'; ticks?: number }
    | { kind: 'recording'; ticks: number; each?: boolean };

function ticksText(ticks: number): string {
    return `${formatNumberText(ticks)} ${ticks === 1 ? 'tick' : 'ticks'}`;
}

function shortTicks(ticks: number): string {
    return `${formatNumberText(ticks)}t`;
}

export function swingQuantityText(count: number, unit: SwingUnit = 'swing'): string {
    return `${formatNumberText(count)} ${unit}${count === 1 ? '' : 's'}`;
}

/** Keep the count and span separate so a tile can emphasize the count. */
export function shortSwingCount(count: number, span: SwingSpan): { count: string; span: string } {
    return {
        count: formatNumberText(count),
        span: span.kind === 'recording' ? `/${shortTicks(span.ticks)}`
            : `per ${span.ticks === undefined ? 'output cycle' : ticksText(span.ticks)}`,
    };
}

/** The full wording names the span the swing count covers. */
export function swingCountText(count: number, span: SwingSpan, unit: SwingUnit = 'swing'): string {
    const quantity = swingQuantityText(count, unit);
    const action = unit === 'hand' ? `${quantity} brought in` : quantity;
    if (span.kind === 'recording') {
        return span.each
            ? `${action} in each ${formatNumberText(span.ticks)}-tick recording`
            : `${action} recorded over ${ticksText(span.ticks)}`;
    }
    return `${action} per ${span.ticks === undefined ? '' : `${formatNumberText(span.ticks)}-tick `}output cycle`;
}

type OutputCount = Pick<ClockAlternativeView, 'counts' | 'terminalSwingCount' | 'cycleTicks'> & {
    assessment: Pick<ClockAlternativeView['assessment'], 'product_kind'>;
};

export function outputSwingText(clock: OutputCount): string | null {
    if (clock.assessment.product_kind === 'fluid') return null;
    return swingQuantityText(clock.terminalSwingCount, clock.counts === 'destroyed' ? 'hand' : 'swing');
}

export function outputSwingSpanText(clock: Pick<OutputCount, 'cycleTicks'>): string {
    return ` / ${shortTicks(clock.cycleTicks)}`;
}

export function outputSwingDetail(clock: OutputCount & OutputWindows): string | undefined {
    if (clock.assessment.product_kind === 'fluid') return undefined;
    const span = { kind: 'output cycle', ticks: clock.cycleTicks } as const;
    const count = clock.counts === 'destroyed'
        ? `${swingCountText(clock.terminalSwingCount, span, 'hand')} per machine that destroys the item`
        : `${swingCountText(clock.terminalSwingCount, span)} per output machine`;
    const windows = outputEnableWindowsText(clock);
    return windows ? `${count}. ${windows}.` : `${count}.`;
}

type OutputWindows = Pick<ClockAlternativeView,
    'outputInserterIds' | 'counts' | 'clockWindows' | 'install' | 'cycleTicks' | 'simulationDurationTicks' | 'roundedWindowCycleTicks'>;

function openingCounts(windows: readonly WakeWindow[], outputCycles: number, windowCycleTicks: number): number[] {
    const counts = new Map<number, number>();
    for (const window of windows) {
        const cycle = Math.floor(window.start * outputCycles / windowCycleTicks);
        counts.set(cycle, (counts.get(cycle) ?? 0) + 1);
    }
    return counts.size < outputCycles ? [0, ...counts.values()] : [...counts.values()];
}

function evenSpacing(windows: readonly WakeWindow[], ticks: number): number | null {
    if (!windows.length) return null;
    const spacing = ticks / windows.length;
    return windows.every((window, index) => {
        const next = windows[index + 1]?.start ?? windows[0].start + ticks;
        return window.length < spacing && Math.abs(next - window.start - spacing) < 1e-9;
    }) ? spacing : null;
}

/** Count openings in each output cycle, including the opening of a wrapped window just once. */
export function outputEnableWindowsText(clock: OutputWindows): string | null {
    if (!clock.outputInserterIds?.length || !(clock.cycleTicks > 0)) return null;
    const outputCycles = Math.round(clock.simulationDurationTicks / clock.cycleTicks);
    const ticks = clock.roundedWindowCycleTicks ?? clock.simulationDurationTicks;
    if (!(outputCycles > 0) || !(ticks > 0)) return null;

    const wired = new Set(clock.install.wiring.flat().map(id => `inserter:${id}`));
    const schedules = clock.outputInserterIds.filter(id => wired.has(id)).map(id =>
        normalizeWindows(clock.clockWindows[id] ?? [], ticks));
    if (!schedules.length) return null;

    // The rounded export fits the same number of output cycles into its shorter window cycle.
    let min = Infinity;
    let max = 0;
    for (const windows of schedules) {
        for (const count of openingCounts(windows, outputCycles, ticks)) {
            min = Math.min(min, count);
            max = Math.max(max, count);
        }
    }
    const count = min === max ? formatNumberText(max) : `${formatNumberText(min)}–${formatNumberText(max)}`;
    const inserter = clock.counts === 'destroyed' ? 'inserter bringing the item in' : 'output inserter';
    const scope = schedules.length === clock.outputInserterIds.length ? inserter : `clocked ${inserter}`;
    const spacing = evenSpacing(schedules[0], ticks);
    const cadence = spacing !== null && schedules.every(windows => evenSpacing(windows, ticks) === spacing)
        ? `, one every ${ticksText(spacing)}` : '';
    return `${count} enable ${min === 1 && max === 1 ? 'window' : 'windows'} per ${scope} in each output cycle${cadence}`;
}
