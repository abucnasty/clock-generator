import { ItemMap, ItemSet, type ItemRef } from 'clock-generator/light';
import { containerSlotCount, filtersInside, slotCounts } from './containerSlotFilters';
import { isContainerChest, isRocketSilo, type ChestFormData, type DrillFormData, type SlotContainerFormData } from './configForm/formData';

/** An ore that drills drop into a container */
interface SharedOre {
    item: ItemRef;
    /** How many drills bring it */
    drills: number;
    /** Whether a slot of the container is filtered to it, which keeps room for it */
    has_filtered_slot: boolean;
}

/** A container whose free slots drills with different ores share, so that one ore can fill them all and shut another out */
export interface SharedDrillSlots {
    chest_id: number;
    type: SlotContainerFormData['type'];
    /** In the order of their first drill */
    ores: readonly SharedOre[];
    /** The slots that are neither filtered nor blocked */
    free: number;
    /** Whether the build has another container of this type */
    one_of_several: boolean;
}

/**
 * The cars, tanks and cargo wagons where an ore can be shut out: two or more ores, a free slot, and an ore with no
 * filtered slot of its own. The engine refuses two ores in a steel chest. Cargo in a rocket silo has no slots, only a weight limit.
 */
export function sharedDrillSlots(drills: readonly Pick<DrillFormData, 'mined_item_name' | 'target'>[], chests: readonly ChestFormData[]): SharedDrillSlots[] {
    return chests.flatMap((chest): SharedDrillSlots[] => {
        if (!isContainerChest(chest) || isRocketSilo(chest)) return [];
        const drills_of = new ItemMap<number>();
        for (const { target, mined_item_name: item } of drills) {
            if (target.type === 'chest' && target.id === chest.id && item !== null) drills_of.set(item, (drills_of.get(item) ?? 0) + 1);
        }
        const count = containerSlotCount(chest);
        const filters = chest.slot_filters ?? [];
        const filtered = new ItemSet(filtersInside(filters, count).flatMap(filter => filter.blocked ? [] : [filter.item]));
        const ores = [...drills_of].map(([item, drills]) => ({ item, drills, has_filtered_slot: filtered.has(item) }));
        const { free } = slotCounts(filters, count);
        if (ores.length < 2 || free === 0 || ores.every(ore => ore.has_filtered_slot)) return [];
        return [{ chest_id: chest.id, type: chest.type, ores, free,
            one_of_several: chests.some(other => other !== chest && other.type === chest.type) }];
    });
}
