import type { FuelLevelSeries } from 'clock-generator/browser';
import type { FuelViewData } from '../worker/resultTypes';
import { formatNumberText } from './numberText';
import { sentenceStart } from './entityLabel';
import { entityLabel } from 'clock-generator/light';

export interface FuelEventRow {
    inserter_number: number;
    machine_number: number;
    start_tick: number;
    end_tick: number;
    amount: number;
}

export function fuelEventRows(fuel: FuelViewData): FuelEventRow[] {
    if (!fuel.run) return [];
    const run = fuel.run;
    return fuel.plan.inserters.flatMap(inserter => (run.swings[inserter.inserter_id] ?? []).map(swing => ({
        inserter_number: inserter.inserter_number,
        machine_number: inserter.machine_number,
        start_tick: swing.start,
        end_tick: swing.end,
        amount: swing.amount,
    }))).sort((a, b) => a.start_tick - b.start_tick || a.inserter_number - b.inserter_number || a.end_tick - b.end_tick);
}

/** These are the chart's sampled bins containing an empty level, never exact empty-interval boundaries. */
export function fuelSampledEmptyIntervals(levels: FuelLevelSeries, duration_ticks: number): { start_tick: number; end_tick: number }[] {
    const intervals: { start_tick: number; end_tick: number }[] = [];
    if (levels.empty_ticks <= 0) return intervals;
    levels.min.forEach((min, sample) => {
        if (min > 0) return;
        const start_tick = Math.min(sample * levels.ticks_per_sample, duration_ticks);
        const end_tick = Math.min((sample + 1) * levels.ticks_per_sample, duration_ticks);
        if (start_tick >= end_tick) return;
        const previous = intervals.at(-1);
        if (previous?.end_tick === start_tick) previous.end_tick = end_tick;
        else intervals.push({ start_tick, end_tick });
    });
    return intervals;
}

/**
 * The fuel trace of one machine in words; `machine` names it as a sentence does ("the Biochamber that makes Rocket fuel
 * from jelly", machineInSentence), "Machine 1" without it
 */
export function fuelTraceSummary(levels: FuelLevelSeries, duration_ticks: number, machine = entityLabel('machine', levels.machine_number)): string {
    const intervals = fuelSampledEmptyIntervals(levels, duration_ticks);
    const quantity = (value: number) => formatNumberText(value, { max_decimals: 3 });
    return `${sentenceStart(machine)}, over ${duration_ticks} ticks: fuel started at ${quantity(levels.start_level)} items and ended at ${quantity(levels.end_level)} items. `
        + `Minimum ${quantity(levels.min_level)} items; maximum ${quantity(levels.max_level)} items. ${quantity(levels.inserted)} items inserted; ${quantity(levels.burned)} items burned (fuel amounts rounded for display). `
        + `${levels.empty_ticks} ticks with no fuel.`
        + (levels.first_empty_tick !== null ? ` First empty tick: ${levels.first_empty_tick}.` : '')
        + (intervals.length ? ` Sampled intervals containing an empty level: ${intervals.map(range => `${range.start_tick} to ${range.end_tick}`).join(', ')} ticks. Exact empty-interval boundaries are unavailable.` : '');
}
