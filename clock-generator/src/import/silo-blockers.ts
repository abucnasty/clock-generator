import type { InserterConfig, MiningDrillConfig } from '../config';
import { filterRowsOf } from '../config/belt-buffer';
import { filtersExclude } from '../config/inserter-filters';
import { chestAsModelled } from '../config/modelled-chest';
import type { FactorioData } from '../data/factorio-data-types';
import { itemRef, sameItem, type ItemQuality, type ItemRef } from '../data/item-ref';
import { own } from './assemble-data';
import type { BlueprintEntityRead } from './blueprint-entities';
import type { FlowsData } from './flows-helpers';
import type { ImportBuild, SiloBlocker } from './outcome';

type ListedRows = Pick<ImportBuild, "machines" | "drills" | "inserters" | "belts" | "chests">;

/** The items a recipe of the game data takes or makes, at its quality; none for an unknown recipe */
function recipeItems(data: FlowsData, recipe: { name: string; quality: ItemQuality }, field: "ingredients" | "results"): ItemRef[] {
    return (data.recipeForQuality?.(recipe.name, recipe.quality)?.[field] ?? []).filter(entry => entry.type !== "fluid").map(entry => entry.name);
}

/**
 * The silos set to automatic requests to which an inserter or a drill brings cargo: a known item that is no ingredient of
 * the silo's recipe at its quality. An inserter carries what its source gives through its filters; where the source's items
 * are not known, what its whitelist names. An item still asked is not known, and its answer runs the import again. No key
 * where there is none.
 */
export function siloBlockersOf(rows: ListedRows, chests: readonly { id: number; entity_number: number; name: string }[],
    entity_of: ReadonlyMap<number, BlueprintEntityRead>, data: FactorioData, flows_data: FlowsData): { silo_blockers?: SiloBlocker[] } {
    const automatic = chests.flatMap(({ id, entity_number, name }) => {
        const read = entity_of.get(entity_number);
        const recipe = own(data.rocket_silo, name)?.fixed_recipe;
        if (recipe === undefined || read?.use_transitional_requests !== true) return [];
        return [{ id, entity_number, ingredients: recipeItems(flows_data, { name: recipe, quality: (read.recipe_quality ?? "normal") as ItemQuality }, "ingredients") }];
    });
    const minedBy = (drill: MiningDrillConfig) => itemRef(data.resource[drill.mined_item_name.name].minable.result, drill.mined_item_name.quality);
    const carriedBy = (inserter: InserterConfig, seen: ReadonlySet<number>): ItemRef[] => {
        const { source, filters } = inserter;
        const given = source.type === "belt" ? rows.belts.find(belt => belt.id === source.id)?.lanes.flatMap(lane => lane.ingredient ?? []) ?? []
            : source.type === "machine" ? rows.machines.filter(machine => machine.id === source.id).flatMap(machine => recipeItems(flows_data, machine.recipe, "results"))
            : givenByChest(source.id, seen);
        if (given.length === 0 && source.type !== "belt" && inserter.filter_mode !== "blacklist") return filters ?? [];
        return given.filter(item => !filtersExclude(inserter, item));
    };
    // a container without items of its own gives what the build puts into it
    const givenByChest = (id: number, seen: ReadonlySet<number>): ItemRef[] => {
        const found = rows.chests.find(chest => chest.id === id);
        if (found === undefined || seen.has(id)) return [];
        const chest = chestAsModelled(rows, found, data);
        if (chest.type === "buffer-chest") return [chest.item_filter];
        const stocked = chest.type === "infinity-chest" ? filterRowsOf(chest).filter(row => row.request_count > 0).map(row => row.item_name) : [];
        if (stocked.length > 0) return stocked;
        const within = new Set(seen).add(id);
        const into = (target: { type: string; id: number } | undefined) => target?.type === "chest" && target.id === id;
        return [
            ...rows.inserters.filter(inserter => into(inserter.sink)).flatMap(inserter => carriedBy(inserter, within)),
            ...rows.drills.filter(drill => into(drill.target)).map(minedBy),
            ...rows.machines.filter(machine => into(machine.result_target)).flatMap(machine => recipeItems(flows_data, machine.recipe, "results")),
        ];
    };
    const silo_blockers = automatic.flatMap(({ id, entity_number, ingredients }) => {
        const isCargo = (item: ItemRef) => !ingredients.some(ingredient => sameItem(ingredient, item));
        const inserters = rows.inserters.filter(({ sink }) => sink.type === "chest" && sink.id === id)
            .filter(inserter => carriedBy(inserter, new Set([id])).some(isCargo)).map(inserter => inserter.id!);
        const drills = rows.drills.filter(({ target }) => target.type === "chest" && target.id === id)
            .filter(drill => isCargo(minedBy(drill))).map(drill => drill.id);
        return inserters.length + drills.length === 0 ? [] : [{ entity_number, inserters, drills }];
    }).sort((a, b) => a.entity_number - b.entity_number);
    return silo_blockers.length > 0 ? { silo_blockers } : {};
}
