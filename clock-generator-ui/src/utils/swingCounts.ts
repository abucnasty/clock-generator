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

type OutputCount = Pick<ClockAlternativeView, 'counts' | 'terminalSwingCount' | 'outputSwingsByMachine' | 'sharedOutputContainer' | 'cycleTicks' | 'simulationDurationTicks' | 'roundedWindowCycleTicks'> & {
    assessment: Pick<ClockAlternativeView['assessment'], 'product_kind'>;
};

/** The equal parts of the period, one for each group of output swings in a row */
const partsOf = (clock: Pick<OutputCount, 'cycleTicks' | 'simulationDurationTicks'>) => Math.round(clock.simulationDurationTicks / clock.cycleTicks);

/** Whole but for the rounding of a division */
const isWhole = (value: number) => Math.abs(value - Math.round(value)) < 1e-6;

/** "4", or "4–10" where the machines differ */
function countRangeText(counts: readonly number[]): string {
    const min = Math.min(...counts), max = Math.max(...counts);
    return min === max ? formatNumberText(max) : `${formatNumberText(min)}–${formatNumberText(max)}`;
}

/**
 * The output swings in a row of every output machine, from its swings in one period and the parts of the period: "3", "4–10"
 * for machines of unequal speed, and "3–4" for a machine that makes 25/8 in a part on average
 */
function swingsInARowRange(by_machine: readonly number[], parts: number): string {
    return countRangeText(by_machine.flatMap(swings => {
        const in_a_part = Number((swings / parts).toFixed(6));
        return [Math.max(1, Math.floor(in_a_part)), Math.max(1, Math.ceil(in_a_part))];
    }));
}

/** Who makes the swings that are counted: "Each output machine makes" */
export function swingMakerText(destroyed: boolean, shared_container: boolean): string {
    if (destroyed) return 'Each machine that destroys the item gets';
    return shared_container ? 'Each output machine, or group of output machines that fill one container, makes' : 'Each output machine makes';
}

/** The same swings as a sentence part: "4–10 output swings a period, 4–10 in a row" */
export function machineSwingsText(by_machine: readonly number[], parts: number, unit: SwingUnit): string {
    const plural = by_machine.every(swings => swings === 1) ? '' : 's';
    return `${countRangeText(by_machine)} ${unit}${plural} a period, ${swingsInARowRange(by_machine, parts)} in a row`;
}

type InARow = Pick<ClockAlternativeView, 'terminalSwingCount' | 'outputSwingsByMachine'> & Partial<Pick<ClockAlternativeView, 'cycleTicks' | 'simulationDurationTicks'>>;

function inARowOf({ terminalSwingCount, outputSwingsByMachine, cycleTicks, simulationDurationTicks }: InARow): string {
    return !outputSwingsByMachine?.length || !cycleTicks || !simulationDurationTicks ? formatNumberText(terminalSwingCount)
        : swingsInARowRange(outputSwingsByMachine, partsOf({ cycleTicks, simulationDurationTicks }));
}

/** The output swings of each output machine in one period; for an item destroyed, the input swings of each machine that destroys it */
function outputSwingsEachPeriod(clock: OutputCount): readonly number[] {
    // a clock kept before the swings of each machine were carried has only the planned count
    return clock.outputSwingsByMachine?.length ? clock.outputSwingsByMachine : [clock.terminalSwingCount * partsOf(clock)];
}

/** "2 output swings in a row", beside a clock's name; none for a fluid, which no inserter takes out */
export function outputSwingText(clock: InARow & Pick<OutputCount, 'assessment' | 'counts'>): string | null {
    if (clock.assessment.product_kind === 'fluid') return null;
    const count = inARowOf(clock);
    return `${count} ${clock.counts === 'destroyed' ? 'input swing' : 'output swing'}${count === '1' ? '' : 's'} in a row`;
}

/**
 * The rail's short form, "2" and " in a row, every 108t", how often the swings come: its tooltip also gives the period. A
 * machine that needs a fraction of a swing in a part does not swing at that pace, so its swings of the period stand there: "6" and " a period"
 */
export function outputSwingRailText(clock: OutputCount): { count: string; span: string } | null {
    if (clock.assessment.product_kind === 'fluid') return null;
    const swings = outputSwingsEachPeriod(clock), parts = partsOf(clock);
    if (swings.some(it => !isWhole(it / parts))) return { count: countRangeText(swings), span: ' a period' };
    return { count: inARowOf(clock), span: ` in a row, every ${shortTicks(windowCycleTicksOf(clock) / parts, 2)}` };
}

/** The tile of the output swings: the swings in a row, and those of a whole period */
export function outputSwingTile(clock: OutputCount): { count: string; span: string } {
    return { count: inARowOf(clock), span: `in a row · ${countRangeText(outputSwingsEachPeriod(clock))} a period` };
}

export function outputSwingDetail(clock: OutputCount & OutputWindows): string | undefined {
    if (clock.assessment.product_kind === 'fluid') return undefined;
    const destroyed = clock.counts === 'destroyed';
    const count = `Period: ${ticksText(windowCycleTicksOf(clock))}. ${swingMakerText(destroyed, clock.sharedOutputContainer === true)} `
        + `${machineSwingsText(outputSwingsEachPeriod(clock), partsOf(clock), destroyed ? 'input swing' : 'output swing')}.`;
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
