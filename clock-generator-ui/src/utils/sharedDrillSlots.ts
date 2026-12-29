import { ItemMap } from 'clock-generator/light';
import type { ChestFormData, DrillFormData } from './configForm/formData';
import { sharedSlotsOf, type SharedItem, type SharedSlots } from './sharedSlots';

/** An ore that drills drop into a container */
interface SharedOre extends SharedItem {
    /** How many drills bring it */
    drills: number;
}

/** A container whose free slots drills with different ores share */
export interface SharedDrillSlots extends SharedSlots {
    /** In the order of their first drill */
    ores: readonly SharedOre[];
}

/** The containers where an ore of the drills can be shut out. The engine refuses two ores in a steel chest. */
export function sharedDrillSlots(drills: readonly Pick<DrillFormData, 'mined_item_name' | 'target'>[], chests: readonly ChestFormData[]): SharedDrillSlots[] {
    return chests.flatMap((chest): SharedDrillSlots[] => {
        const drills_of = new ItemMap<number>();
        for (const { target, mined_item_name: item } of drills) {
            if (target.type === 'chest' && target.id === chest.id && item !== null) drills_of.set(item, (drills_of.get(item) ?? 0) + 1);
        }
        const shared = sharedSlotsOf(chest, chests, [...drills_of].map(([item, drills]) => ({ item, drills })));
        return shared ? [{ ...shared.slots, ores: shared.items }] : [];
    });
}
