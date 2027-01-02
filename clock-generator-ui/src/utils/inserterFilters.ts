import type { ItemRef } from "clock-generator/light";

/** An omitted or empty filter list follows the source and destination. */
export function usesAutomaticFilters(filters: ItemRef[] | undefined): boolean {
    return !filters?.length;
}

/** An active blacklist names the items the inserter skips. */
export function usesBlacklist(inserter: { filters?: ItemRef[]; filter_mode?: string }): boolean {
    return inserter.filter_mode === 'blacklist' && !usesAutomaticFilters(inserter.filters);
}

export const BLACKLIST_NOTE = 'The inserter skips the listed items.';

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
