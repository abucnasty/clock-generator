import { isItemRef, ITEM_QUALITIES, itemRef, ItemSet, sameItem, type ItemRef } from "clock-generator/light";
import {
    beltBufferItemOf,
    containerItems,
    isBufferChest,
    isInfinityChest,
    isRocketSilo,
    type BeltFormData,
    type ChestFormData,
    type ContainerChestFormData,
    type DrillFormData,
    type InserterFormData,
    type MachineFormData,
    type RocketSiloFormData,
} from '@/utils/configForm/formData';
import type { CraftingMachineData, RecipeLookup } from '../worker/types';
import { containerSlotCount, slotCounts } from './containerSlotFilters';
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
    /** Leave out the items that only a container's slot filters name: a filter lets an item in and brings none */
    without_slot_filters = false,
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
            if (!isContainer(c)) return [];
            // Match the engine's container supply: configured items plus what incoming inserters, drills and machines can bring.
            const own_items = without_slot_filters ? (c.contents ?? []).map(content => content.item) : containerItems(c);
            const items = [...new ItemSet([...own_items.filter(isItemRef), ...itemsPutInto(c, { machines, belts, chests, getRecipeInfo, inserters, drills })])];
            return leavesSilo(items, c, getRecipeInfo);
        }
    }
    return [];
}

/** The parts of the build that bring items into a container */
export interface Suppliers {
    machines: MachineFormData[];
    belts: BeltFormData[];
    chests: ChestFormData[];
    getRecipeInfo?: RecipeLookup;
    inserters: InserterFormData[];
    drills: readonly DrillFormData[];
}

const isContainer = (chest: ChestFormData): chest is ContainerChestFormData => !isBufferChest(chest) && !isInfinityChest(chest);

/** What the build puts into a container, also through other containers, as the engine's `itemsPutInto` follows them */
export function itemsPutInto(container: ContainerChestFormData, suppliers: Suppliers): ItemRef[] {
    const { machines, chests, getRecipeInfo, inserters, drills } = suppliers;
    const sourceContainer = ({ source, filters }: InserterFormData) => filters?.length || source.type !== 'chest' ? undefined
        : chests.find((chest): chest is ContainerChestFormData => chest.id === source.id && isContainer(chest));
    const into = (id: number) => inserters.filter(({ sink }) => sink.type === 'chest' && sink.id === id);
    // the container and those that inserters without filters take from on the way to it
    const on_the_way = new Set([container]);
    for (const { id } of on_the_way) {
        for (const incoming of into(id)) {
            const source = sourceContainer(incoming);
            if (source) on_the_way.add(source);
        }
    }
    // the nearest last; those in a ring give each other items until no list grows
    const containers = [...on_the_way].reverse();
    const put_into = new Map(containers.map(({ id }) => [id, new ItemSet([...drillItemsInto(id, drills), ...machineItemsInto(id, machines, getRecipeInfo)].filter(isItemRef))]));
    const count = () => containers.reduce((sum, { id }) => sum + put_into.get(id)!.size, 0);
    let before: number;
    do {
        before = count();
        for (const { id } of containers) {
            for (const incoming of into(id)) {
                const source = sourceContainer(incoming);
                const brought = source ? [...(source.contents ?? []).map(content => content.item).filter(isItemRef),
                    ...leavesSilo([...put_into.get(source.id)!].filter(item => hasSlotFor(source, item)), source, getRecipeInfo)] : broughtBy(incoming, suppliers);
                brought.forEach(item => put_into.get(id)!.add(item));
            }
        }
    } while (count() > before);
    return [...put_into.get(container.id)!];
}

/** What an inserter into a container brings: its filters' items, or else those of its source, which is no other container */
function broughtBy({ source, filters, filter_mode }: InserterFormData, { machines, belts, chests, getRecipeInfo, inserters }: Suppliers): ItemRef[] {
    if (!filters?.length) return sourceItemsOf(source, machines, belts, chests, getRecipeInfo, inserters).filter(isItemRef);
    if (filter_mode !== 'blacklist') {
        // an infinity chest that lists an item with 0 removes it, so this inserter takes none of it (items-put-into.ts)
        const removed = removedBy(source, chests);
        return filters.filter(isItemRef).filter(item => !removed.some(gone => sameItem(gone, item)));
    }
    return source.type === 'belt' ? sourceItemsOf(source, machines, belts, chests).filter(item => !filters.some(entry => sameItem(entry, item))) : [];
}

/** Whether a container has a slot that the item may go into; a rocket silo takes any item */
function hasSlotFor(container: ContainerChestFormData, item: ItemRef): boolean {
    if (isRocketSilo(container)) return true;
    const filters = container.slot_filters ?? [];
    return filters.some(filter => sameItem(filter.item, item)) || slotCounts(filters, containerSlotCount(container)).free > 0;
}

/** The items that come out of a container again: a rocket silo keeps the ingredients of its recipe */
function leavesSilo(items: ItemRef[], container: ContainerChestFormData, getRecipeInfo?: RecipeLookup): ItemRef[] {
    if (!isRocketSilo(container)) return items;
    return items.filter(item => !isRocketPartIngredient(item, container, getRecipeInfo));
}

/** Whether a rocket silo uses the item for rocket parts, at the quality of its recipe, instead of taking it as cargo */
function isRocketPartIngredient(item: ItemRef, { recipe_quality = 'normal' }: RocketSiloFormData, getRecipeInfo?: RecipeLookup): boolean {
    return item.quality === recipe_quality
        && (getRecipeInfo?.({ name: 'rocket-part', quality: recipe_quality })?.ingredients.some(input => sameItem(input, item)) ?? false);
}

/** Whether the build brings a rocket silo an ingredient of rocket parts */
export function getsRocketPartIngredient(silo: RocketSiloFormData, suppliers: Suppliers): boolean {
    return itemsPutInto(silo, suppliers).some(item => isRocketPartIngredient(item, silo, suppliers.getRecipeInfo));
}

/** The items that an infinity chest lists with a count of 0: it removes them, and no inserter from it takes them */
function removedBy(source: EntityRef, chests: ChestFormData[]): ItemRef[] {
    const chest = source.type === 'chest' ? chests.find(it => it.id === source.id) : undefined;
    if (chest === undefined || !isInfinityChest(chest)) return [];
    return chest.item_filter.filter(filter => filter.request_count <= 0).map(filter => filter.item_name).filter(isItemRef);
}

/** Whether an inserter's filters let the item through; no filters take every item */
export function filtersTake(inserter: InserterFormData, item: ItemRef): boolean {
    const filters = inserter.filters?.filter(isItemRef) ?? [];
    return filters.length === 0 || filters.some(entry => sameItem(entry, item)) === (inserter.filter_mode !== 'blacklist');
}

/**
 * The fuel a burner machine takes, as the engine's `machineFuelOf` picks it: the one it names, else the first of its
 * burner's fuels that an inserter brings to it, a higher quality only where none brings a lower one, else the first of them
 */
function machineFuelOf(machine: MachineFormData, crafting_machines: CraftingMachineData, inserters: readonly InserterFormData[],
    itemsFrom: (source: EntityRef) => ItemRef[]): ItemRef | undefined {
    if (machine.fuel) return machine.fuel;
    const names = fuelsOf(machine, crafting_machines);
    if (names.length === 0) return undefined;
    const brought = new ItemSet(inserters.filter(inserter => inserter.sink.type === 'machine' && inserter.sink.id === machine.id)
        .flatMap(inserter => itemsFrom(inserter.source).filter(item => filtersTake(inserter, item))));
    return ITEM_QUALITIES.flatMap(quality => names.map(name => itemRef(name, quality))).find(fuel => brought.has(fuel)) ?? itemRef(names[0]);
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
        machine => machineFuelOf(machine, crafting_machines, withEdited(inserters, inserter), source => sourceItemsOf(source, machines, belts, chests, getRecipeInfo, inserters, drills, true)));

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
            const fuel = machine && machineFuelOf(machine, crafting_machines, withEdited(inserters, inserter), source => sourceItemsOf(source, machines, belts, chests, getRecipeInfo, inserters, drills, true));
            if (fuel) items.add(fuel);
        }
    }
    return [...items];
}
