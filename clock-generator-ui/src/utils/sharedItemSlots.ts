import { sameItem, type ItemRef } from 'clock-generator/light';
import type { CraftingMachineData } from '../worker/types';
import { isContainerChest, isInfinityChest, type ContainerChestFormData } from './configForm/formData';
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

/** Whether inserters take the item out of the chest into a machine, also through other containers and buffer chests */
function reachesMachine(item: ItemRef, chest_id: number, { machines, belts, chests, getRecipeInfo, inserters, drills }: Suppliers, crafting_machines?: CraftingMachineData): boolean {
    const on_the_way = new Set([chest_id]);
    for (const id of on_the_way) {
        for (const inserter of inserters) {
            const { source, sink } = inserter;
            if (source.type !== 'chest' || source.id !== id || sink.type === 'belt' || !filtersTake(inserter, item)
                || !inferInserterItems(inserter, machines, belts, chests, getRecipeInfo, inserters, crafting_machines, drills).some(it => sameItem(it, item))) continue;
            if (sink.type === 'machine') return true;
            // an infinity chest takes and gives without end, so nothing behind it backs up into this one
            if (chests.some(chest => chest.id === sink.id && !isInfinityChest(chest))) on_the_way.add(sink.id);
        }
    }
    return false;
}

/**
 * The containers where an item that a machine waits for can be shut out. One whose items only drills bring is left to
 * `sharedDrillSlots`. One whose items reach no machine only collects: what fills it leaves again.
 */
export function sharedItemSlots(build: Suppliers, crafting_machines?: CraftingMachineData): SharedItemSlots[] {
    const { chests } = build;
    return chests.flatMap((chest): SharedItemSlots[] => {
        if (!isContainerChest(chest) || onlyDrillsBring(chest, build)) return [];
        const shared = sharedSlotsOf(chest, chests, itemsPutInto(chest, build).map(item => ({ item })));
        if (!shared) return [];
        return shared.items.some(({ item }) => reachesMachine(item, chest.id, build, crafting_machines)) ? [{ ...shared.slots, items: shared.items }] : [];
    });
}
