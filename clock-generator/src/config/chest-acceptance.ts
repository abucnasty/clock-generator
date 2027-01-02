import { FactorioDataService } from '../data/factorio-data-service';
import { sameItem, type ItemRef } from '../data/item-ref';
import { filterRowsOf } from './belt-buffer';
import type { ChestConfig } from './schema';

/** Optional slot-count lookup for callers that hold game data directly without initializing FactorioDataService. */
export type ContainerSlotsLookup = (type: ChestConfig['type'], quality: string) => number;

/** Configured acceptance, not free space or a promise of downstream removal. */
export function configuredChestAcceptance(
    chest: ChestConfig,
    item: ItemRef,
    containerSlots: ContainerSlotsLookup = (type, quality) => FactorioDataService.containerSlots(type, quality),
): boolean | undefined {
    if (chest.type === 'infinity-chest') return chest.remove_unfiltered_items === true || filterRowsOf(chest).some(filter => sameItem(filter.item_name, item));
    if (chest.type === 'buffer-chest') return sameItem(chest.item_filter, item);
    if (chest.type === 'rocket-silo') return true;
    const filters = new Map((chest.slot_filters ?? []).map(filter => [filter.slot, filter.item]));
    if ([...filters.values()].some(entry => sameItem(entry, item))) return true;
    try { return filters.size < containerSlots(chest.type, ('quality' in chest ? chest.quality : undefined) ?? 'normal'); }
    catch { return undefined; }
}

/** Existing ordinary-source coverage treats unavailable slot-count data conservatively. */
export function chestAcceptsItem(chest: ChestConfig, item: ItemRef, containerSlots?: ContainerSlotsLookup): boolean {
    return configuredChestAcceptance(chest, item, containerSlots) ?? true;
}
