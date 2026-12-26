import type { ItemRef } from "clock-generator/light";

/** An omitted or empty filter list follows the source and destination. */
export function usesAutomaticFilters(filters: ItemRef[] | undefined): boolean {
    return !filters?.length;
}

/** An active blacklist names the items the inserter skips. */
export function usesBlacklist(inserter: { filters?: ItemRef[]; filter_mode?: string }): boolean {
    return inserter.filter_mode === 'blacklist' && !usesAutomaticFilters(inserter.filters);
}

/** The change that sets an inserter's filters: an empty list drops the blacklist too, so filters picked next name what it takes. */
export function filtersUpdate(filters: ItemRef[] | undefined): { filters: ItemRef[] | undefined; filter_mode?: undefined } {
    return usesAutomaticFilters(filters) ? { filters, filter_mode: undefined } : { filters };
}

export const BLACKLIST_NOTE = 'The inserter skips the listed items.';

/**
 * How a view names an inserter's filters, given its own words for Automatic and for filters set by hand. A captured
 * blacklist is named so in every view, so it is never taken for the items the inserter moves.
 */
export function filtersLabel(inserter: { filters?: ItemRef[]; filter_mode?: string }, automatic: string, explicit: string): string {
    return usesAutomaticFilters(inserter.filters) ? automatic : usesBlacklist(inserter) ? 'Blacklist' : explicit;
}

function result(filters: ItemRef[], was_automatic: boolean) {
    // Compact empty entries too: a slot can never put a null hole in exported JSON.
    const kept = filters.filter(Boolean);
    return { filters: kept.length ? kept : undefined, becameExplicit: was_automatic && kept.length > 0 };
}

export function setFilterSlot(filters: ItemRef[] | undefined, inferred: ItemRef[], slot: number, item: ItemRef) {
    const automatic = usesAutomaticFilters(filters);
    const next = [...(automatic ? inferred : filters!)];
    next[Math.min(Math.max(slot, 0), next.length)] = item;
    return result(next, automatic);
}

export function removeFilterSlot(filters: ItemRef[] | undefined, inferred: ItemRef[], slot: number) {
    const automatic = usesAutomaticFilters(filters);
    const next = [...(automatic ? inferred : filters!)];
    next.splice(slot, 1);
    return result(next, automatic);
}
