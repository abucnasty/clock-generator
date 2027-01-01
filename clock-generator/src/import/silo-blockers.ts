import type { InserterConfig, MiningDrillConfig } from '../config';
import { filterRowsOf } from '../config/belt-buffer';
import { filtersExclude } from '../config/inserter-filters';
import { chestAsModelled } from '../config/modelled-chest';
import { removedCargoProblem } from '../config/removed-cargo';
import type { FactorioData } from '../data/factorio-data-types';
import { ItemSet, itemRef, sameItem, type ItemQuality, type ItemRef } from '../data/item-ref';
import { own } from './assemble-data';
import { ofKind, type BuildEntity } from './build-entity';
import { chestOffer, extractableChestContents, siloIngredients, type ChestOffer } from './chest-offer';
import { recipeItems, type FlowsData } from './flows-helpers';
import type { ImportBuild, SiloBlocker } from './outcome';

type SiloId = { id: number; entity_number: number; name: string };
type ListedRows = Pick<ImportBuild, "machines" | "drills" | "inserters" | "belts" | "chests">;

/**
 * The silos set to automatic requests to which an inserter or a drill brings cargo: a known item that is no ingredient of
 * the silo's recipe at its quality. An inserter carries what its source gives through its filters; where the source's items
 * are not known, what its whitelist names. An item still asked is not known, and its answer runs the import again. No key
 * where there is none.
 */
export function siloBlockersOf(rows: ListedRows, chests: readonly SiloId[],
    entity_of: ReadonlyMap<number, BuildEntity>, data: FactorioData, flows_data: FlowsData): { silo_blockers?: SiloBlocker[] } {
    const automatic = chests.flatMap(({ id, entity_number, name }) => {
        const read = ofKind(entity_of.get(entity_number), "rocket-silo");
        const recipe = own(data.rocket_silo, name)?.fixed_recipe;
        if (recipe === undefined || read?.use_transitional_requests !== true) return [];
        return [{ id, entity_number, ingredients: siloIngredients(flows_data, recipe, read.recipe_quality as ItemQuality | undefined) }];
    });
    const { carriedBy, minedBy } = cargoOf(rows, chests, data, flows_data);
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

/**
 * The chests with the cargo taken out continuously (`remove_cargo`) of each rocket silo at the end of a line: inserters alone
 * fill it, none of them from a belt or with an ingredient of rocket parts, and nothing takes from it
 */
export function withEndSiloCargoRemoved(rows: ListedRows, chests: readonly SiloId[], data: FactorioData, flows_data: FlowsData): ListedRows["chests"] {
    const { carriedBy } = cargoOf(rows, chests, data, flows_data);
    return rows.chests.map(chest => {
        if (chest.type !== "rocket-silo") return chest;
        const isAt = (end: { type: string; id: number } | undefined) => end?.type === "chest" && end.id === chest.id;
        const ingredients = siloIngredients(flows_data, own(data.rocket_silo, chests.find(({ id }) => id === chest.id)!.name)?.fixed_recipe, chest.recipe_quality);
        const fillers = rows.inserters.filter(({ sink }) => isAt(sink));
        const is_end = fillers.length > 0 && removedCargoProblem(rows.inserters, chest.id) === null
            && !rows.drills.some(drill => isAt(drill.target)) && !rows.machines.some(machine => isAt(machine.result_target))
            && !fillers.some(filler => carriedBy(filler, new Set([chest.id])).some(item => ingredients.some(ingredient => sameItem(ingredient, item))));
        return is_end ? { ...chest, remove_cargo: true } : chest;
    });
}

/** What the drills mine and the inserters carry in the listed rows */
function cargoOf(rows: ListedRows, chests: readonly SiloId[], data: FactorioData, flows_data: FlowsData) {
    const minedBy = (drill: MiningDrillConfig) => itemRef(data.resource[drill.mined_item_name.name].minable.result, drill.mined_item_name.quality);
    const productsOf = ({ name, quality }: { name: string; quality: ItemQuality }) => recipeItems(flows_data, name, "results", quality);
    const carriedBy = (inserter: InserterConfig, seen: ReadonlySet<number>): ItemRef[] => {
        const { source, filters } = inserter;
        const offer = source.type === "chest" ? offerOfChest(source.id, seen) : undefined;
        const given = source.type === "belt" ? rows.belts.find(belt => belt.id === source.id)?.lanes.flatMap(lane => lane.ingredient ?? []) ?? []
            : source.type === "machine" ? rows.machines.filter(machine => machine.id === source.id).flatMap(machine => productsOf(machine.recipe))
            : [...(offer?.items ?? [])];
        if (given.length === 0 && source.type !== "belt" && !offer?.has_stated_contents && inserter.filter_mode !== "blacklist") return filters ?? [];
        return given.filter(item => !filtersExclude(inserter, item));
    };
    // a container without items of its own gives what the build puts into it
    const offerOfChest = (id: number, seen: ReadonlySet<number>): ChestOffer => {
        const found = rows.chests.find(chest => chest.id === id);
        if (found === undefined || seen.has(id)) return chestOffer(new ItemSet(), new ItemSet());
        const chest = chestAsModelled(rows, found, data);
        if (chest.type === "buffer-chest") return chestOffer(new ItemSet([chest.item_filter]), undefined);
        const stocked = chest.type === "infinity-chest" ? filterRowsOf(chest).filter(row => row.request_count > 0).map(row => row.item_name) : [];
        if (stocked.length > 0) return chestOffer(new ItemSet(stocked), undefined);
        const has_stated = (chest.type === "car" || chest.type === "tank" || chest.type === "cargo-wagon" || chest.type === "rocket-silo")
            && chest.contents !== undefined;
        const stated = has_stated
            ? new ItemSet(extractableChestContents(chest.contents!, chest.type !== "rocket-silo" ? []
                : siloIngredients(flows_data, own(data.rocket_silo, chests.find(silo => silo.id === chest.id)?.name ?? "")?.fixed_recipe, chest.recipe_quality)))
            : undefined;
        const within = new Set(seen).add(id);
        const into = (target: { type: string; id: number } | undefined) => target?.type === "chest" && target.id === id;
        const incoming = new ItemSet([
            ...rows.inserters.filter(inserter => into(inserter.sink)).flatMap(inserter => carriedBy(inserter, within)),
            ...rows.drills.filter(drill => into(drill.target)).map(minedBy),
            ...rows.machines.filter(machine => into(machine.result_target)).flatMap(machine => productsOf(machine.recipe)),
        ]);
        return chestOffer(new ItemSet(), incoming, stated);
    };
    return { carriedBy, minedBy };
}
