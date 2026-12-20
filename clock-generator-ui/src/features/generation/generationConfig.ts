import type { Config } from 'clock-generator/browser';
import type { KeptResults } from '@/utils/resultsCache';
import { ordinaryListing } from '@/features/results/selection';

export function ordinaryResults(results: KeptResults): boolean {
    return (results.planner === undefined || results.planner === 'ordinary')
        && results.alternatives.every(ordinaryListing);
}

// A resumed plan may already carry the original parsed input. A fresh one includes the one-run flag.
export function comparisonConfig(parsed: Config, search_deeper: boolean, original: boolean | undefined): Config {
    if (!search_deeper || original === true || parsed.overrides?.search_for_fewer_wake_ups !== true) return parsed;
    const { overrides, ...rest } = parsed;
    const kept = { ...overrides };
    if (original === undefined) delete kept.search_for_fewer_wake_ups;
    else kept.search_for_fewer_wake_ups = original;
    return Object.keys(kept).length ? { ...rest, overrides: kept } : rest;
}
