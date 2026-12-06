import type { InserterConfig } from './schema';

/** Whether an inserter's filters leave the item out: a whitelist without it, or a blacklist with it; no filters take every item */
export function filtersExclude(inserter: Pick<InserterConfig, 'filters' | 'filter_mode'>, item: string): boolean {
    if (!inserter.filters?.length) return false;
    return inserter.filter_mode === 'blacklist' ? inserter.filters.includes(item) : !inserter.filters.includes(item);
}
