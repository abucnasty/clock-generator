import { parseItemKey } from 'clock-generator/light';
import type { BeltFormData, ChestFormData, DrillFormData, InserterFormData, MachineFormData } from '../hooks/useConfigForm';
import { beltBufferItemOf, containerItems, isBufferChest, isInfinityChest, isRocketSilo } from './configForm/formData';
import type { CraftingMachineData, RecipeLookup } from '../worker/types';
import { burnsNutrients, NO_CRAFTING_MACHINES } from './machinePrototype';

type EntityRef = { type: 'machine' | 'belt' | 'chest'; id: number };

/**
 * What the drills that drop into a chest put into it: each one's resource, as the engine's `itemsPutInto` adds it. The
 * form names a drill's resource by the item it mines (every solid resource of the game data mines the item of its own
 * name, which `drillItemsInto.test.ts` checks).
 */
export function drillItemsInto(chestId: number, drills: readonly DrillFormData[] = []): string[] {
    return [...new Set(drills.filter(drill => drill.target.type === 'chest' && drill.target.id === chestId && drill.mined_item_name)
        .map(drill => drill.mined_item_name))];
}

/**
 * What the machines that place their results into a chest put into it: every result of each one's recipe, as the
 * engine's `itemsPutInto` adds them. Needs the recipes' results, so none without them.
 */
export function machineItemsInto(chestId: number, machines: readonly MachineFormData[], getRecipeInfo?: RecipeLookup): string[] {
    if (!getRecipeInfo) return [];
    return [...new Set(machines.filter(machine => machine.result_target?.type === 'chest' && machine.result_target.id === chestId && machine.recipe)
        .flatMap(machine => getRecipeInfo(machine.recipe, machine)?.results ?? []))];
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
): string[] {
    if (source.type === 'machine') {
        const m = machines.find(m => m.id === source.id);
        if (m?.recipe && getRecipeInfo) return getRecipeInfo(m.recipe, m)?.results ?? [];
    } else if (source.type === 'belt') {
        const b = belts.find(b => b.id === source.id);
        if (b) return b.lanes.map(l => l.ingredient).filter(Boolean);
    } else if (source.type === 'chest') {
        const c = chests.find(c => c.id === source.id);
        if (c) {
            if (isBufferChest(c) && c.item_filter) return [c.item_filter];
            if (isInfinityChest(c)) {
                // an empty one that a belt pickup fills holds the belt's one item
                const held = beltBufferItemOf(c, { inserters, belts });
                return held ? [held] : c.item_filter.filter(filter => filter.request_count > 0).map(f => f.item_name).filter(Boolean);
            }
            if (!isBufferChest(c)) {
                // Match the engine's container supply: configured items plus what incoming inserters, drills and machines can bring.
                const items = new Set([...containerItems(c), ...drillItemsInto(c.id, drills), ...machineItemsInto(c.id, machines, getRecipeInfo)].filter(Boolean));
                for (const incoming of inserters) {
                    if (incoming.sink.type !== 'chest' || incoming.sink.id !== c.id) continue;
                    if (incoming.filters?.length) {
                        if (incoming.filter_mode !== 'blacklist') incoming.filters.filter(Boolean).forEach(item => items.add(item));
                        else if (incoming.source.type === 'belt') {
                            sourceItemsOf(incoming.source, machines, belts, chests)
                                .filter(item => !incoming.filters?.includes(item)).forEach(item => items.add(item));
                        }
                    } else {
                        // Container-to-container supply uses the source's starting contents, as the engine does.
                        const sourceChest = incoming.source.type === 'chest' ? chests.find(chest => chest.id === incoming.source.id) : undefined;
                        const supplied = sourceChest && !isBufferChest(sourceChest) && !isInfinityChest(sourceChest)
                            ? (sourceChest.contents ?? []).map(content => content.item)
                            : sourceItemsOf(incoming.source, machines, belts, chests, getRecipeInfo, inserters);
                        supplied.filter(Boolean).forEach(item => items.add(item));
                    }
                }
                if (!isRocketSilo(c)) return [...items];
                const recipe_quality = c.recipe_quality ?? 'normal';
                const inputs = getRecipeInfo?.('rocket-part', { recipe_quality, use_recipe_quality: recipe_quality !== 'normal' })?.ingredients
                    .filter(item => parseItemKey(item)?.quality === recipe_quality) ?? [];
                return [...items].filter(item => !inputs.includes(item));
            }
        }
    }
    return [];
}

function getSinkNeeds(
    sink: EntityRef,
    sourceItems: string[],
    machines: MachineFormData[],
    chests: ChestFormData[],
    getRecipeInfo?: RecipeLookup,
    craftingMachines: CraftingMachineData = NO_CRAFTING_MACHINES,
): string[] | undefined {
    if (sink.type === 'machine') {
        const m = machines.find(m => m.id === sink.id);
        if (m?.recipe && (getRecipeInfo || m.use_recipe_quality)) {
            const ingredients = getRecipeInfo?.(m.recipe, m)?.ingredients ?? [];
            // Fuel is accepted separately from recipe inputs, including recipes that produce their own nutrients.
            const fuel = m.fuel ?? (burnsNutrients(m, craftingMachines) ? 'nutrients' : undefined);
            const items = [...new Set([...ingredients, ...(fuel ? [fuel] : [])])];
            return items.length > 0 || m.use_recipe_quality ? items : undefined;
        }
    } else if (sink.type === 'belt') {
        return sourceItems;
    } else if (sink.type === 'chest') {
        const c = chests.find(c => c.id === sink.id);
        if (c) {
            if (isBufferChest(c) && c.item_filter) return [c.item_filter];
            if (isInfinityChest(c)) return c.remove_unfiltered_items ? sourceItems : c.item_filter.map(f => f.item_name).filter(Boolean);
            return sourceItems;
        }
        return sourceItems;
    }
    return undefined;
}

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
    /** The crafting machines of the game data: a machine burning nutrients takes them as fuel */
    craftingMachines: CraftingMachineData = NO_CRAFTING_MACHINES,
    /** The drills: a container holds what the ones that drop into it mine */
    drills: readonly DrillFormData[] = [],
): string[] {
    const sourceItems = sourceItemsOf(inserter.source, machines, belts, chests, getRecipeInfo, inserters, drills);
    const chest = inserter.sink.type === 'chest' ? chests.find(chest => chest.id === inserter.sink.id) : undefined;
    // an empty infinity chest that a belt pickup fills takes only the belt's one item
    const held = chest ? beltBufferItemOf(chest, { inserters, belts }) : null;
    if (held) return [...new Set(sourceItems.filter(item => item === held))];
    if (chest && isInfinityChest(chest) && !chest.remove_unfiltered_items && !chest.item_filter.some(filter => filter.item_name)) return [];
    const sinkNeeds = getSinkNeeds(inserter.sink, sourceItems, machines, chests, getRecipeInfo, craftingMachines);

    return sinkNeeds ? sourceItems.filter(item => sinkNeeds.includes(item)) : sourceItems;
}

/** Items available to rule expressions at either end, including a machine's inputs and outputs. */
export function itemsAround(inserter: InserterFormData, machines: MachineFormData[], belts: BeltFormData[], chests: ChestFormData[], getRecipeInfo?: RecipeLookup, inserters: InserterFormData[] = [],
    craftingMachines: CraftingMachineData = NO_CRAFTING_MACHINES, drills: readonly DrillFormData[] = []): string[] {
    const items = new Set<string>();
    for (const ref of [inserter.source, inserter.sink]) {
        sourceItemsOf(ref, machines, belts, chests, getRecipeInfo, inserters, drills).forEach(item => items.add(item));
        if (ref.type === 'machine') {
            const machine = machines.find(m => m.id === ref.id);
            if (machine?.recipe) getRecipeInfo?.(machine.recipe, machine)?.ingredients.forEach(item => items.add(item));
            const fuel = machine?.fuel ?? (machine && burnsNutrients(machine, craftingMachines) ? 'nutrients' : undefined);
            if (fuel) items.add(fuel);
        }
    }
    return [...items];
}
