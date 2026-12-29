import { ItemSet, type ItemRef } from 'clock-generator/light';
import { containerSlotCount, filtersInside, slotCounts } from './containerSlotFilters';
import { isContainerChest, isRocketSilo, type ChestFormData, type SlotContainerFormData } from './configForm/formData';

/** A container whose free slots several items share, so that some can fill them all and shut another out */
export interface SharedSlots {
    chest_id: number;
    type: SlotContainerFormData['type'];
    /** The slots that are neither filtered nor blocked */
    free: number;
    /** Whether the build has another container of this type */
    one_of_several: boolean;
}

/** An item that goes into a container with shared slots */
export interface SharedItem {
    item: ItemRef;
    /** Whether a slot of the container is filtered to it, which keeps room for it */
    has_filtered_slot: boolean;
}

/**
 * The slots of a car, tank or cargo wagon where one of `items` (each different) can be shut out: two or more items, a free
 * slot, and an item with no filtered slot of its own. Cargo in a rocket silo has no slots, only a weight limit.
 */
export function sharedSlotsOf<T extends { item: ItemRef }>(chest: ChestFormData, chests: readonly ChestFormData[], items: readonly T[]): { slots: SharedSlots; items: (T & SharedItem)[] } | null {
    if (!isContainerChest(chest) || isRocketSilo(chest)) return null;
    const count = containerSlotCount(chest);
    const filters = chest.slot_filters ?? [];
    const filtered = new ItemSet(filtersInside(filters, count).flatMap(filter => filter.blocked ? [] : [filter.item]));
    const shared = items.map(row => ({ ...row, has_filtered_slot: filtered.has(row.item) }));
    const { free } = slotCounts(filters, count);
    if (shared.length < 2 || free === 0 || shared.every(row => row.has_filtered_slot)) return null;
    return { items: shared, slots: { chest_id: chest.id, type: chest.type, free,
        one_of_several: chests.some(other => other !== chest && other.type === chest.type) } };
}
