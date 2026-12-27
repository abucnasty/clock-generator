import type { ClockAlternativeView } from '../worker/resultTypes';
import { formatNumberText, TICK_DECIMALS } from './numberText';
import { normalizeWindows, opensOncePerCycle, type WakeWindow } from './wakeWindows';

type SwingUnit = 'swing' | 'output swing' | 'input swing';
interface RecordingSpan { ticks: number; each?: boolean }

const tickFigure = (ticks: number, max_decimals = TICK_DECIMALS) => formatNumberText(ticks, { max_decimals });

function ticksText(ticks: number): string {
    return `${tickFigure(ticks)} ${ticks === 1 ? 'tick' : 'ticks'}`;
}

function shortTicks(ticks: number, max_decimals?: number): string {
    return `${tickFigure(ticks, max_decimals)}t`;
}

export function swingQuantityText(count: number, unit: SwingUnit = 'swing'): string {
    return `${formatNumberText(count)} ${unit}${count === 1 ? '' : 's'}`;
}

/** Keep the count and the recording apart so a tile can emphasize the count. */
export function shortSwingCount(count: number, span: RecordingSpan): { count: string; span: string } {
    return { count: formatNumberText(count), span: `/${shortTicks(span.ticks)}` };
}

/** The full wording names the recording the swing count covers. */
export function swingCountText(count: number, span: RecordingSpan): string {
    const quantity = swingQuantityText(count);
    return span.each
        ? `${quantity} in each ${tickFigure(span.ticks)}-tick recording`
        : `${quantity} recorded over ${ticksText(span.ticks)}`;
}

/** "3 output swings in a row": the swings a clock plans one after another for each output machine */
export function swingsInARowText(count: number, unit: SwingUnit = 'output swing'): string {
    return `${swingQuantityText(count, unit)} in a row`;
}

type OutputCount = Pick<ClockAlternativeView, 'counts' | 'terminalSwingCount' | 'cycleTicks' | 'simulationDurationTicks'> & {
    assessment: Pick<ClockAlternativeView['assessment'], 'product_kind'>;
};

/** The output swings of each output machine in one period; for an item destroyed, the input swings of each machine that destroys it */
function outputSwingsEachPeriod(clock: OutputCount): number {
    return clock.terminalSwingCount * Math.round(clock.simulationDurationTicks / clock.cycleTicks);
}

/** "2 output swings in a row", beside a clock's name; none for a fluid, which no inserter takes out */
export function outputSwingText(clock: Pick<OutputCount, 'terminalSwingCount' | 'assessment' | 'counts'>): string | null {
    if (clock.assessment.product_kind === 'fluid') return null;
    return swingsInARowText(clock.terminalSwingCount, clock.counts === 'destroyed' ? 'input swing' : 'output swing');
}

/** The rail's short form, "2 in a row" and " · 972t", the clock's period: its tooltip says it in full */
export function outputSwingRailText(clock: OutputCount & Parameters<typeof windowCycleTicksOf>[0]): { count: string; span: string } | null {
    if (clock.assessment.product_kind === 'fluid') return null;
    return { count: `${formatNumberText(clock.terminalSwingCount)} in a row`, span: ` · ${shortTicks(windowCycleTicksOf(clock), 2)}` };
}

/** The tile of the output swings: the swings in a row, and those of a whole period */
export function outputSwingTile(clock: OutputCount): { count: string; span: string } {
    return { count: formatNumberText(clock.terminalSwingCount), span: `in a row · ${formatNumberText(outputSwingsEachPeriod(clock))} a period` };
}

export function outputSwingDetail(clock: OutputCount & OutputWindows): string | undefined {
    if (clock.assessment.product_kind === 'fluid') return undefined;
    const swings = outputSwingsEachPeriod(clock), destroyed = clock.counts === 'destroyed';
    const count = `Period: ${ticksText(windowCycleTicksOf(clock))}. ${destroyed ? 'Each machine that destroys the item gets' : 'Each output machine makes'} `
        + `${swingQuantityText(swings, destroyed ? 'input swing' : 'output swing')} a period, ${formatNumberText(clock.terminalSwingCount)} in a row.`;
    const windows = outputEnableWindowsText(clock);
    return windows ? `${count} ${windows}.` : count;
}

type OutputWindows = Pick<ClockAlternativeView,
    'outputInserterIds' | 'counts' | 'clockWindows' | 'install' | 'cycleTicks' | 'simulationDurationTicks' | 'roundedWindowCycleTicks' | 'inserterClocks'>;

/** The exported window cycle, or the original cycle if it needed no rounding. */
export function windowCycleTicksOf(clock: Pick<OutputWindows, 'roundedWindowCycleTicks' | 'simulationDurationTicks'>): number {
    return clock.roundedWindowCycleTicks ?? clock.simulationDurationTicks;
}

function evenSpacing(windows: readonly WakeWindow[], ticks: number): number | null {
    if (!windows.length) return null;
    const spacing = ticks / windows.length;
    return windows.every((window, index) => {
        const next = windows[index + 1]?.start ?? windows[0].start + ticks;
        return window.length < spacing && Math.abs(next - window.start - spacing) < 1e-9;
    }) ? spacing : null;
}

/** Count the openings in one period, including the opening of a wrapped window just once. None where a window does not open once in every period, or on a counter of its own. */
export function outputEnableWindowsText(clock: OutputWindows): string | null {
    const ticks = windowCycleTicksOf(clock);
    if (!clock.outputInserterIds?.length || !(ticks > 0)) return null;

    const wired = new Set(clock.install.wiring.flat().map(id => `inserter:${id}`));
    const schedules = clock.outputInserterIds.filter(id => wired.has(id)).map(id =>
        normalizeWindows(clock.clockWindows[id] ?? [], ticks));
    if (!schedules.length || clock.outputInserterIds.some(id => wired.has(id) && clock.inserterClocks?.[id]?.own_clock)) return null;
    if (!schedules.every(windows => opensOncePerCycle(windows, ticks))) return null;

    const counts = schedules.map(windows => windows.length);
    const min = Math.min(...counts), max = Math.max(...counts);
    const count = min === max ? formatNumberText(max) : `${formatNumberText(min)}–${formatNumberText(max)}`;
    const inserter = clock.counts === 'destroyed' ? 'inserter that brings the item in' : 'output inserter';
    const scope = schedules.length === clock.outputInserterIds.length ? inserter : `clocked ${inserter}`;
    const spacing = evenSpacing(schedules[0], ticks);
    // one window a period is one every period: the spacing would say it twice
    const cadence = max > 1 && spacing !== null && schedules.every(windows => evenSpacing(windows, ticks) === spacing)
        ? `, one every ${ticksText(spacing)}` : '';
    return `Each ${scope} has ${count} enable ${min === 1 && max === 1 ? 'window' : 'windows'} a period${cadence}`;
}
