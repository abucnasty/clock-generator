/**
 * The fuel a crafting machine's burner takes, read from the game data as the engine's energy trait reads it: the items
 * with a fuel value whose fuel categories meet the burner's. No item is named here: in Factorio 2.1 the biochamber burns
 * nutrients and the captive biter spawner bioflux only because the data says so.
 */
import { compareItems, itemRef, type ItemRef, type ItemSet } from "../data/item-ref";
import type { FactorioData } from "../data/factorio-data-types";

/** The items a crafting machine burns, sorted; none for a machine with no burner or one the data does not hold */
export function burnerFuelsOf(data: Pick<FactorioData, "crafting_machine" | "item_prototype">, machine: string): ItemRef[] {
    const row = Object.prototype.hasOwnProperty.call(data.crafting_machine, machine) ? data.crafting_machine[machine as keyof typeof data.crafting_machine] : undefined;
    const categories = Array.isArray(row?.burner_fuel_categories) ? row.burner_fuel_categories : [];
    if (categories.length === 0) return [];
    return Object.entries(data.item_prototype ?? {})
        .filter(([, fields]) => fields.fuel_value !== undefined && (fields.fuel_categories ?? []).some((category) => categories.includes(category)))
        .map(([item]) => itemRef(item))
        .sort(compareItems);
}

/**
 * The one item a machine takes only as its fuel: the burner's fuels less the recipe's item ingredients, where exactly one
 * is left. Null where the recipe takes no item (the captive biter spawner's egg), and where none or several are left (a
 * biochamber making pentapod eggs takes its nutrients as an ingredient; a furnace burns many fuels)
 */
export function soleFuelOf(fuels: readonly ItemRef[], ingredients: ItemSet): ItemRef | null {
    if (ingredients.size === 0) return null;
    const left = fuels.filter((item) => !ingredients.has(item));
    return left.length === 1 ? left[0] : null;
}
