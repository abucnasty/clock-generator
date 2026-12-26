import { isItemRef, itemRef, ItemSet, sameItem, type ItemRef } from "clock-generator/light";
import {
    beltBufferItemOf,
    containerItems,
    isBufferChest,
    isInfinityChest,
    isRocketSilo,
    type BeltFormData,
    type ChestFormData,
    type DrillFormData,
    type InserterFormData,
    type MachineFormData,
} from '@/utils/configForm/formData';
import type { CraftingMachineData, RecipeLookup } from '../worker/types';
import { fuelsOf, NO_CRAFTING_MACHINES } from './machinePrototype';

type EntityRef = { type: 'machine' | 'belt' | 'chest'; id: number };

/**
 * What the drills that drop into a chest put into it: each one's resource, as the engine's `itemsPutInto` adds it. The
 * form names a drill's resource by the item it mines (every solid resource of the game data mines the item of its own
 * name, which `drillItemsInto.test.ts` checks).
 */
export function drillItemsInto(chest_id: number, drills: readonly DrillFormData[] = []): ItemRef[] {
    return [...new ItemSet(drills.filter(drill => drill.target.type === 'chest' && drill.target.id === chest_id && drill.mined_item_name)
        .map(drill => drill.mined_item_name).filter(isItemRef))];
}

/**
 * What the machines that place their results into a chest put into it: every result of each one's recipe, as the
 * engine's `itemsPutInto` adds them. Needs the recipes' results, so none without them.
 */
export function machineItemsInto(chest_id: number, machines: readonly MachineFormData[], getRecipeInfo?: RecipeLookup): ItemRef[] {
    if (!getRecipeInfo) return [];
    return [...new ItemSet(machines.flatMap(machine =>
        machine.result_target?.type === 'chest' && machine.result_target.id === chest_id && machine.recipe
            ? getRecipeInfo(machine.recipe)?.results ?? [] : []))];
}

export function sourceItemsOf(
    source: EntityRef,
    machines: MachineFormData[],
    belts: BeltFormData[],
    chests: ChestFormData[],
    getRecipeInfo?: RecipeLookup,
    inserters: InserterFormData[] = [],
    /** The drills: a container holds what the ones that drop into it mine */
    drills: readonly DrillFormData[] = [],
): ItemRef[] {
    if (source.type === 'machine') {
        const m = machines.find(m => m.id === source.id);
        if (m?.recipe && getRecipeInfo) return getRecipeInfo(m.recipe)?.results ?? [];
    } else if (source.type === 'belt') {
        const b = belts.find(b => b.id === source.id);
        if (b) return b.lanes.map(l => l.ingredient).filter(isItemRef);
    } else if (source.type === 'chest') {
        const c = chests.find(c => c.id === source.id);
        if (c) {
            if (isBufferChest(c) && c.item_filter) return [c.item_filter];
            if (isInfinityChest(c)) {
                // an empty one that a belt pickup fills holds the belt's one item
                const held = beltBufferItemOf(c, { inserters, belts });
                return held ? [held] : c.item_filter.filter(filter => filter.request_count > 0).map(f => f.item_name).filter(isItemRef);
            }
            if (!isBufferChest(c)) {
                // Match the engine's container supply: configured items plus what incoming inserters, drills and machines can bring.
                const items = new ItemSet([...containerItems(c), ...drillItemsInto(c.id, drills), ...machineItemsInto(c.id, machines, getRecipeInfo)].filter(isItemRef));
                for (const incoming of inserters) {
                    if (incoming.sink.type !== 'chest' || incoming.sink.id !== c.id) continue;
                    if (incoming.filters?.length) {
                        if (incoming.filter_mode !== 'blacklist') {
                            // an infinity chest that lists an item with 0 removes it, so this inserter takes none of it (items-put-into.ts)
                            const removed = removedBy(incoming.source, chests);
                            incoming.filters.filter(isItemRef).filter(item => !removed.some(gone => sameItem(gone, item))).forEach(item => items.add(item));
                        }
                        else if (incoming.source.type === 'belt') {
                            sourceItemsOf(incoming.source, machines, belts, chests)
                                .filter(item => !incoming.filters?.some(entry => sameItem(entry, item))).forEach(item => items.add(item));
                        }
                    } else {
                        // Container-to-container supply uses the source's starting contents, as the engine does.
                        const source_chest = incoming.source.type === 'chest' ? chests.find(chest => chest.id === incoming.source.id) : undefined;
                        const supplied = source_chest && !isBufferChest(source_chest) && !isInfinityChest(source_chest)
                            ? (source_chest.contents ?? []).map(content => content.item)
                            : sourceItemsOf(incoming.source, machines, belts, chests, getRecipeInfo, inserters);
                        supplied.filter(isItemRef).forEach(item => items.add(item));
                    }
                }
                if (!isRocketSilo(c)) return [...items];
                const recipe_quality = c.recipe_quality ?? 'normal';
                const inputs = getRecipeInfo?.({ name: 'rocket-part', quality: recipe_quality })?.ingredients
                    .filter(item => item.quality === recipe_quality) ?? [];
                return [...items].filter(item => !inputs.some(input => sameItem(input, item)));
            }
        }
    }
    return [];
}

/** The items that an infinity chest lists with a count of 0: it removes them, and no inserter from it takes them */
function removedBy(source: EntityRef, chests: ChestFormData[]): ItemRef[] {
    const chest = source.type === 'chest' ? chests.find(it => it.id === source.id) : undefined;
    if (chest === undefined || !isInfinityChest(chest)) return [];
    return chest.item_filter.filter(filter => filter.request_count <= 0).map(filter => filter.item_name).filter(isItemRef);
}

/** Whether an inserter's filters let the item through; no filters take every item */
function filtersTake(inserter: InserterFormData, item: ItemRef): boolean {
    const filters = inserter.filters?.filter(isItemRef) ?? [];
    return filters.length === 0 || filters.some(entry => sameItem(entry, item)) === (inserter.filter_mode !== 'blacklist');
}

/**
 * Whether an inserter whose filter names the fuel can take it from a container that other chests supply: the engine follows
 * a fuel back through any number of them, while `sourceItemsOf` lists only the starting contents of the last one
 */
export function takesFuelThroughChests(inserter: InserterFormData, fuel: ItemRef, itemsFrom: (source: EntityRef) => ItemRef[],
    inserters: readonly InserterFormData[]): boolean {
    const named = inserter.filter_mode !== 'blacklist' && inserter.filters?.some(entry => sameItem(entry, fuel));
    const visited = new Set<number>();
    const holds = (source: EntityRef): boolean => {
        if (itemsFrom(source).some(item => sameItem(item, fuel))) return true;
        if (source.type !== 'chest' || visited.has(source.id)) return false;
        visited.add(source.id);
        return inserters.some(it => it.sink.type === 'chest' && it.sink.id === source.id && filtersTake(it, fuel) && holds(it.source));
    };
    return Boolean(named) && holds(inserter.source);
}

/**
 * The fuel a burner machine takes, as the engine's `machineFuelOf` picks it: the one it names, else the first of its
 * burner's fuels that an inserter brings to it, else the first of them
 */
function machineFuelOf(machine: MachineFormData, crafting_machines: CraftingMachineData, inserters: readonly InserterFormData[],
    itemsFrom: (source: EntityRef) => ItemRef[]): ItemRef | undefined {
    if (machine.fuel) return machine.fuel;
    const fuels = fuelsOf(machine, crafting_machines).map(name => itemRef(name));
    if (fuels.length < 2) return fuels[0];
    const brought = new ItemSet(inserters.filter(inserter => inserter.sink.type === 'machine' && inserter.sink.id === machine.id)
        .flatMap(inserter => itemsFrom(inserter.source).filter(item => filtersTake(inserter, item))));
    return fuels.find(fuel => brought.has(fuel)) ?? fuels[0];
}

function getSinkNeeds(
    sink: EntityRef,
    source_items: ItemRef[],
    machines: MachineFormData[],
    chests: ChestFormData[],
    getRecipeInfo: RecipeLookup | undefined,
    fuelOf: (machine: MachineFormData) => ItemRef | undefined,
): ItemRef[] | undefined {
    if (sink.type === 'machine') {
        const m = machines.find(m => m.id === sink.id);
        if (m?.recipe && (getRecipeInfo || m.recipe.quality !== 'normal')) {
            const ingredients = getRecipeInfo?.(m.recipe)?.ingredients ?? [];
            // Fuel is accepted separately from recipe inputs, including recipes that produce their own nutrients.
            const fuel = fuelOf(m);
            const items = [...new ItemSet([...ingredients, ...(fuel ? [fuel] : [])])];
            return items.length > 0 || m.recipe.quality !== 'normal' ? items : undefined;
        }
    } else if (sink.type === 'belt') {
        return source_items;
    } else if (sink.type === 'chest') {
        const c = chests.find(c => c.id === sink.id);
        if (c) {
            if (isBufferChest(c) && c.item_filter) return [c.item_filter];
            if (isInfinityChest(c)) return c.remove_unfiltered_items ? source_items : c.item_filter.map(f => f.item_name).filter(isItemRef);
            return source_items;
        }
        return source_items;
    }
    return undefined;
}

/** The build's inserters with the one being edited as it is now */
const withEdited = (inserters: readonly InserterFormData[], edited: InserterFormData) => [...inserters.filter(inserter => inserter.id !== edited.id), edited];

/**
 * Infers the items an inserter automatically transfers based on its source and sink
 * entities, without requiring an explicit filter to be set. Mirrors the in-game
 * automatic item detection behaviour.
 */
export function inferInserterItems(
    inserter: InserterFormData,
    machines: MachineFormData[],
    belts: BeltFormData[],
    chests: ChestFormData[],
    getRecipeInfo?: RecipeLookup,
    inserters: InserterFormData[] = [],
    /** The crafting machines of the game data: a burner machine takes its fuel too */
    crafting_machines: CraftingMachineData = NO_CRAFTING_MACHINES,
    /** The drills: a container holds what the ones that drop into it mine */
    drills: readonly DrillFormData[] = [],
): ItemRef[] {
    const source_items = sourceItemsOf(inserter.source, machines, belts, chests, getRecipeInfo, inserters, drills);
    const chest = inserter.sink.type === 'chest' ? chests.find(chest => chest.id === inserter.sink.id) : undefined;
    // an empty infinity chest that a belt pickup fills takes only the belt's one item
    const held = chest ? beltBufferItemOf(chest, { inserters, belts }) : null;
    if (held) return [...new ItemSet(source_items.filter(item => sameItem(item, held)))];
    if (chest && isInfinityChest(chest) && !chest.remove_unfiltered_items && !chest.item_filter.some(filter => filter.item_name)) return [];
    const sink_needs = getSinkNeeds(inserter.sink, source_items, machines, chests, getRecipeInfo,
        machine => machineFuelOf(machine, crafting_machines, withEdited(inserters, inserter), source => sourceItemsOf(source, machines, belts, chests, getRecipeInfo, inserters, drills)));

    return sink_needs ? source_items.filter(item => sink_needs.some(need => sameItem(need, item))) : source_items;
}

/** Items available to rule expressions at either end, including a machine's inputs and outputs. */
export function itemsAround(inserter: InserterFormData, machines: MachineFormData[], belts: BeltFormData[], chests: ChestFormData[], getRecipeInfo?: RecipeLookup, inserters: InserterFormData[] = [],
    crafting_machines: CraftingMachineData = NO_CRAFTING_MACHINES, drills: readonly DrillFormData[] = []): ItemRef[] {
    const items = new ItemSet();
    for (const ref of [inserter.source, inserter.sink]) {
        sourceItemsOf(ref, machines, belts, chests, getRecipeInfo, inserters, drills).forEach(item => items.add(item));
        if (ref.type === 'machine') {
            const machine = machines.find(m => m.id === ref.id);
            if (machine?.recipe) getRecipeInfo?.(machine.recipe)?.ingredients.forEach(item => items.add(item));
            const fuel = machine && machineFuelOf(machine, crafting_machines, withEdited(inserters, inserter), source => sourceItemsOf(source, machines, belts, chests, getRecipeInfo, inserters, drills));
            if (fuel) items.add(fuel);
        }
    }
    return [...items];
}
