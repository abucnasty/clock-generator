import { byRank, qualifiesAtOutputWait } from 'clock-generator/light';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { statusOf } from '@/utils/clockSummary';

/** The longest wait of an output inserter that the generation worked with. A number is a rule of the ranking. */
export type OutputWait = number | null | undefined;
export type BetterRun = 'generator' | 'backward_scheduling' | 'tie' | 'none';

export const isShownStable = (clock: ClockAlternativeView): boolean => statusOf(clock).kind === 'stable';

/** The order of the page's list of clocks: first those that keep to the output wait, then by rank */
export function compareClocks(a: ClockAlternativeView, b: ClockAlternativeView, wait: OutputWait): number {
    const keeps = (clock: ClockAlternativeView) => Number(typeof wait === 'number' && qualifiesAtOutputWait(clock, wait));
    return keeps(b) - keeps(a) || byRank(a.ranking, b.ranking);
}

/** The run with the better clock, `none` where neither clock is Stable */
export function betterRunOf(generator: ClockAlternativeView | null, backward_scheduling: ClockAlternativeView | null, wait: OutputWait): BetterRun {
    if (![generator, backward_scheduling].some(clock => clock !== null && isShownStable(clock))) return 'none';
    if (backward_scheduling === null) return 'generator';
    if (generator === null) return 'backward_scheduling';
    const order = compareClocks(generator, backward_scheduling, wait);
    return order === 0 ? 'tie' : order < 0 ? 'generator' : 'backward_scheduling';
}
