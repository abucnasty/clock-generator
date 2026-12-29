import { sameItem } from 'clock-generator/light';
import type { CraftingMachineData } from '../worker/types';
import { isContainerChest, type ContainerChestFormData } from './configForm/formData';
import { filtersTake, inferInserterItems, itemsPutInto, type Suppliers } from './inferInserterItems';
import { sharedSlotsOf, type SharedItem, type SharedSlots } from './sharedSlots';

/** A container whose free slots different items share, which not only drills bring */
export interface SharedItemSlots extends SharedSlots {
    /** In the order the build brings them: by drills, by machines that place their results, by inserters */
    items: readonly SharedItem[];
}

/** Whether nothing but the drills that drop into the container brings items into it */
function onlyDrillsBring(container: ContainerChestFormData, build: Suppliers): boolean {
    const others = build.drills.filter(({ target }) => target.type !== 'chest' || target.id !== container.id);
    return itemsPutInto(container, { ...build, drills: others }).length === 0;
}

/**
 * The containers where an item that a machine waits for can be shut out. One whose items only drills bring is left to
 * `sharedDrillSlots`. One that no inserter empties into a machine only collects: what fills it leaves again.
 */
export function sharedItemSlots(build: Suppliers, crafting_machines?: CraftingMachineData): SharedItemSlots[] {
    const { machines, belts, chests, getRecipeInfo, inserters, drills } = build;
    return chests.flatMap((chest): SharedItemSlots[] => {
        if (!isContainerChest(chest) || onlyDrillsBring(chest, build)) return [];
        const shared = sharedSlotsOf(chest, chests, itemsPutInto(chest, build).map(item => ({ item })));
        if (!shared) return [];
        const feeds_machine = inserters.some(inserter => inserter.source.type === 'chest' && inserter.source.id === chest.id && inserter.sink.type === 'machine'
            && inferInserterItems(inserter, machines, belts, chests, getRecipeInfo, inserters, crafting_machines, drills)
                .some(item => filtersTake(inserter, item) && shared.items.some(row => sameItem(row.item, item))));
        return feeds_machine ? [{ ...shared.slots, items: shared.items }] : [];
    });
}
