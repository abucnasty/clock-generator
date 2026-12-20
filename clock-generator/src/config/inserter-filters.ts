import type { InserterConfig } from './schema-entities';
import { sameItem, type ItemRef } from '../data/item-ref';

/** Whether an inserter's filters leave the item out: a whitelist without it, or a blacklist with it; no filters take every item */
export function filtersExclude(inserter: Pick<InserterConfig, 'filters' | 'filter_mode'>, item: ItemRef): boolean {
    if (!inserter.filters?.length) return false;
    const listed = inserter.filters.some(filter => sameItem(filter, item));
    return inserter.filter_mode === 'blacklist' ? listed : !listed;
}
