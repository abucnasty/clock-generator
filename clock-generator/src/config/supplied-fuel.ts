import { sameItem } from "../data/item-ref";
import { type ItemRef } from "../data/item-ref";
import { itemRef } from "../data/item-ref";
import { FactorioDataService } from "../data/factorio-data-service";
import { Chest } from "../entities/chest/chest";
import { itemsPutInto } from "../entities/chest/items-put-into";
import { recipeWithItemQuality } from "../entities/machine/recipe/recipe-metadata";
import { BurnerEnergySource } from "../entities/machine/fuel/energy-source";
import { modelledBurnerOf } from "../entities/traits/energy";
import { filtersExclude } from "./inserter-filters";
import { filterRowsOf } from "./belt-buffer";
import { chestAsModelled } from "./modelled-chest";
import type { Config } from "./schema";
import type { InserterConfig, MachineConfiguration } from "./schema-entities";

/** What the rule reads of a config: the entities that can bring a machine an item */
type SupplyConfig = Pick<Config, "machines" | "belts" | "chests" | "inserters" | "drills">;

/** The burner a machine burns its fuel from (energy.ts); undefined where its fuel is not modelled */
function burnerOf(machine: Pick<MachineConfiguration, "prototype">) {
    return modelledBurnerOf(machine.prototype === undefined ? null : FactorioDataService.findCraftingMachine(machine.prototype));
}

/** Whether the item is one of the fuels that a machine's burner burns, also where the machine burns another one now. The burner takes each fuel in every quality; its list names the normal one alone */
export const burns = (machine: Pick<MachineConfiguration, "prototype">, item: ItemRef): boolean => burnerOf(machine)?.fuels.some(fuel => fuel.item_name.name === item.name) === true;

/** The results of a recipe; none for a recipe the data does not hold */
function recipeResults(machine: MachineConfiguration | undefined): ItemRef[] {
    if (machine === undefined) return [];
    const recipe = FactorioDataService.findRecipe(machine.recipe);
    return recipe === null ? [] : recipeWithItemQuality(recipe, machine.recipe.quality).results.map(result => result.name);
}

/** What a drill mines; nothing for a resource the data does not hold */
function minedItem(resource: ItemRef): ItemRef | undefined {
    try {
        return itemRef(FactorioDataService.getResourceOrThrow(resource.name).minable.result, resource.quality);
    } catch {
        return undefined;
    }
}

/** Can an inserter bring this item to the burner? Trace finite chests back to stock or an input.
 * A filter can constrain a transfer, but only a source can provide the item. Direct placement
 * into a machine feeds its ingredients. Direct placement into a chest can stock it for a hand.
 */
export function fuelReachesMachine(config: SupplyConfig, machine: number, item: ItemRef): boolean {
    const visited = new Set<number>();
    const machineOutputs = (id: number) => recipeResults(config.machines.find(m => m.id === id));
    const beltItems = (id: number) => config.belts.find(b => b.id === id)?.lanes.map(lane => lane.ingredient) ?? [];

    function carries(inserter: InserterConfig): boolean {
        if (filtersExclude(inserter, item)) return false;
        const { source } = inserter;
        if (source.type === "belt") return beltItems(source.id).some(entry => sameItem(entry, item));
        if (source.type === "machine") return machineOutputs(source.id).some(output => sameItem(output, item));

        const found = config.chests?.find(c => c.id === source.id);
        if (!found || visited.has(found.id)) return false;
        const chest = chestAsModelled(config, found);
        if (chest.type === "infinity-chest") return filterRowsOf(chest).some(f => sameItem(f.item_name, item) && f.request_count > 0);
        if (chest.type === "buffer-chest") {
            if (!sameItem(chest.item_filter, item)) return false;
        } else {
            let container: Chest;
            try {
                const allowed = itemsPutInto(config, chest.id, { machineOutputs, beltItems, minedItem });
                container = Chest.fromConfig(chest, allowed);
            } catch {
                // A partially edited chest can lack valid slots or data. Its builder diagnoses it.
                return false;
            }
            if (!container.acceptsItem(item) || (Chest.isRocketSilo(container) && container.toInput(item))) return false;
            if (!inserter.filters?.length && !container.getItemFilters().some(entry => sameItem(entry, item))) return false;
            if (chest.contents?.some(content => sameItem(content.item, item) && content.count > 0)) return true;
        }
        visited.add(chest.id);
        return config.drills?.configs.some(d => d.target.type === "chest" && d.target.id === chest.id && sameItem(minedItem(d.mined_item_name), item)) === true
            || config.machines.some(m => m.result_target?.type === "chest" && m.result_target.id === chest.id && machineOutputs(m.id).some(output => sameItem(output, item)))
            || config.inserters.some(i => i.sink.type === "chest" && i.sink.id === chest.id && carries(i));
    }

    return config.inserters.some(i => i.sink.type === "machine" && i.sink.id === machine && carries(i));
}

/**
 * The fuel a burner machine of the config burns: the one it names; else the first of its burner's fuels, in the game
 * data's order, that the build supplies to it (`fuelReachesMachine`); else its burner's first (wood for a stone furnace),
 * which nothing brings it, so the coverage check reports it as missing. The data's order decides between two supplied
 * fuels: it is the order the default was taken from before (a build supplied with its burner's first fuel keeps it), and
 * it does not change with the order the config lists its inserters, chests or lanes in. Undefined for a machine whose
 * fuel is not modelled; a named fuel its burner does not burn is refused, with the fuels it does.
 */
export function machineFuelOf(machine: Pick<MachineConfiguration, "id" | "prototype" | "fuel">, config: SupplyConfig): ItemRef | undefined {
    const source = burnerOf(machine);
    if (source === undefined) return undefined;
    if (machine.fuel !== undefined || source.fuels.length < 2) return BurnerEnergySource.selectFuel(source, machine.fuel).item_name;
    return (source.fuels.find(fuel => fuelReachesMachine(config, machine.id, fuel.item_name)) ?? BurnerEnergySource.selectFuel(source)).item_name;
}

/**
 * The config with each burner machine that names no fuel given the one it burns (`machineFuelOf`), so that what builds a
 * machine from its own entry (Machine.fromConfig, machineTraitsOf, a later copy's entry) burns it. A machine whose fuel is
 * its burner's first is left as it is, and the config itself is returned where no machine changes.
 */
export function withBurnedFuels<C extends SupplyConfig>(config: C): C {
    let changed = false;
    const machines = config.machines.map(machine => {
        if (machine.fuel !== undefined) return machine;
        const fuel = machineFuelOf(machine, config);
        if (fuel === undefined || sameItem(fuel, burnerOf(machine)?.fuels[0]?.item_name)) return machine;
        changed = true;
        return { ...machine, fuel };
    });
    return changed ? { ...config, machines } : config;
}
