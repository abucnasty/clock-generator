import { isItemRef, ItemSet } from "clock-generator/light";
import { TargetType } from 'clock-generator/light';
import type { BeltFormData, ChestFormData, DrillFormData, InserterFormData, MachineFormData } from './configForm/formData';
import { beltBufferItemOf, containerItems, isBufferChest, isContainerChest, isInfinityChest, machineIconName } from './configForm/formData';
import { chestLabel, entityLabel } from './entityLabel';
import type { EntitySelectorOption } from './entitySelector';
import type { RecipeLookup } from '../hooks/useSimulationWorker';
import { drillItemsInto, sourceItemsOf } from './inferInserterItems';

export interface EntityOption extends EntitySelectorOption {
    type: InserterFormData['source']['type'];
}

/**
 * One option list for the live row and the draft dialog, with in-game names supplied by the caller. A container lists
 * what it holds and what the drills that drop into it mine, and with `inserters` and `getRecipeInfo` what its incoming
 * inserters bring too. With `inserters`, an empty infinity chest that a belt pickup fills lists the belt's one item.
 */
export function entityOptionsOf(machines: MachineFormData[], belts: BeltFormData[], chests: ChestFormData[], recipeLabel: (recipe: NonNullable<MachineFormData['recipe']>) => string,
    context?: { inserters?: InserterFormData[]; getRecipeInfo?: RecipeLookup; drills?: readonly DrillFormData[] }): EntityOption[] {
    return [
        ...machines.map(m => ({ type: TargetType.MACHINE, id: m.id, label: entityLabel('machine', m.id), icon: machineIconName(m), sublabel: m.recipe ? recipeLabel(m.recipe) : 'No recipe', ingredientIcons: m.recipe ? [m.recipe] : undefined })),
        ...belts.map(b => ({ type: TargetType.BELT, id: b.id, label: entityLabel('belt', b.id), icon: b.type, ingredientIcons: b.lanes.map(l => l.ingredient).filter(isItemRef), belt: b })),
        ...chests.map(c => {
            const held = context?.inserters ? beltBufferItemOf(c, { inserters: context.inserters, belts }) : null;
            const items = held ? [held] : isBufferChest(c) ? (c.item_filter ? [c.item_filter] : []) : isInfinityChest(c) ? c.item_filter.map(f => f.item_name).filter(isItemRef)
                : context?.getRecipeInfo ? sourceItemsOf({ type: 'chest', id: c.id }, machines, belts, chests, context.getRecipeInfo, context.inserters, context.drills)
                : [...new ItemSet([...containerItems(c), ...drillItemsInto(c.id, context?.drills)])];
            const removesUnfiltered = isInfinityChest(c) && c.remove_unfiltered_items;
            const emptyLabel = removesUnfiltered ? 'Removes all incoming items' : isBufferChest(c) ? 'No item filter'
                : isContainerChest(c) ? 'No items inferred' : 'No filters';
            return { type: TargetType.CHEST, id: c.id, label: chestLabel(c),
                icon: isInfinityChest(c) ? 'infinity-chest' : isContainerChest(c) ? c.type : 'steel-chest',
                ingredientIcons: items.length ? items : undefined,
                sublabel: items.length ? undefined : emptyLabel,
                itemSuffix: items.length && removesUnfiltered ? 'removes unfiltered items' : undefined };
        }),
    ];
}

export function findOption(options: EntityOption[], type: EntityOption['type'], id: number): EntityOption | undefined {
    return options.find(o => o.type === type && o.id === id);
}
