import { FactorioDataService } from "../data/factorio-data-service";
import { itemsPutInto } from "../entities/chest/items-put-into";
import { BurnerEnergySource } from "../entities/machine/fuel/energy-source";
import { modelledBurnerOf } from "../entities/traits/energy";
import { filtersExclude } from "./inserter-filters";
import type { ChestConfig, Config, MachineConfiguration } from "./schema";

/** What the rule reads of a config: the entities that can bring a machine an item */
type SupplyConfig = Pick<Config, "machines" | "belts" | "chests" | "inserters" | "drills">;

/** The burner a machine burns its fuel from (energy.ts); undefined where its fuel is not modelled */
function burnerOf(machine: Pick<MachineConfiguration, "prototype">) {
    return modelledBurnerOf(machine.prototype === undefined ? null : FactorioDataService.findCraftingMachine(machine.prototype));
}

/** The results of a recipe; none for a recipe the data does not hold */
function recipeResults(recipe: string): string[] {
    return FactorioDataService.findRecipe(recipe)?.results.map(result => result.name) ?? [];
}

/** What a drill mines; nothing for a resource the data does not hold */
function minedItem(resource: string): string[] {
    try {
        return [FactorioDataService.getResourceOrThrow(resource).minable.result];
    } catch {
        return [];
    }
}

/**
 * What a chest gives an inserter that takes from it, as the chest of the run gives it (`getItemFilters`): a buffer chest
 * its item, an infinity chest each item it holds a stock of, and a chest of mixed items (a car, a tank, a cargo wagon, a
 * rocket silo) its contents, its slots' items and the items the build puts into it (`itemsPutInto`)
 */
function chestGives(config: SupplyConfig, chest: ChestConfig): string[] {
    if (chest.type === "buffer-chest") return [chest.item_filter];
    if (chest.type === "infinity-chest") return chest.item_filter.filter(filter => filter.request_count > 0).map(filter => filter.item_name);
    const slot_items = "slot_filters" in chest ? (chest.slot_filters ?? []).flatMap(filter => filter.item === undefined ? [] : [filter.item]) : [];
    let put_in: string[];
    try {
        put_in = itemsPutInto(config, chest.id, {
            machineOutputs: id => recipeResults(config.machines.find(machine => machine.id === id)?.recipe ?? ""),
            beltItems: id => config.belts.find(belt => belt.id === id)?.lanes.map(lane => lane.ingredient) ?? [],
        });
    } catch {
        // a drill into the chest whose resource the data does not hold: the build is refused where it is built
        put_in = [];
    }
    return [...(chest.contents ?? []).map(content => content.item), ...slot_items, ...put_in];
}

/**
 * The items the build supplies to a machine: for each inserter into it, what its source gives (a belt's lanes, a chest's
 * items by `chestGives`, a machine's recipe results) that its filters let through; what each drill into it mines; and the
 * results of each machine that places its results into it. Read from the config alone, before any entity is built: which
 * items an inserter carries into a burner follows from the fuel this picks.
 */
function itemsSuppliedTo(config: SupplyConfig, machine_id: number): Set<string> {
    const items = new Set<string>();
    for (const inserter of config.inserters) {
        if (inserter.sink.type !== "machine" || inserter.sink.id !== machine_id) continue;
        const source = inserter.source;
        const chest = source.type === "chest" ? config.chests?.find(it => it.id === source.id) : undefined;
        const gives = source.type === "belt" ? config.belts.find(belt => belt.id === source.id)?.lanes.map(lane => lane.ingredient) ?? []
            : chest !== undefined ? chestGives(config, chest)
                : source.type === "machine" ? recipeResults(config.machines.find(machine => machine.id === source.id)?.recipe ?? "")
                    : [];
        gives.filter(item => !filtersExclude(inserter, item)).forEach(item => items.add(item));
    }
    for (const drill of config.drills?.configs ?? []) {
        if (drill.target.type === "machine" && drill.target.id === machine_id) minedItem(drill.mined_item_name).forEach(item => items.add(item));
    }
    for (const machine of config.machines) {
        if (machine.result_target?.type === "machine" && machine.result_target.id === machine_id) recipeResults(machine.recipe).forEach(item => items.add(item));
    }
    return items;
}

/**
 * The fuel a burner machine of the config burns: the one it names; else the first of its burner's fuels, in the game
 * data's order, that the build supplies to it (`itemsSuppliedTo`); else its burner's first (wood for a stone furnace),
 * which nothing brings it, so the coverage check reports it as missing. The data's order decides between two supplied
 * fuels: it is the order the default was taken from before (a build supplied with its burner's first fuel keeps it), and
 * it does not change with the order the config lists its inserters, chests or lanes in. Undefined for a machine whose
 * fuel is not modelled; a named fuel its burner does not burn is refused, with the fuels it does.
 */
export function machineFuelOf(machine: Pick<MachineConfiguration, "id" | "prototype" | "fuel">, config: SupplyConfig): string | undefined {
    const source = burnerOf(machine);
    if (source === undefined) return undefined;
    if (machine.fuel !== undefined || source.fuels.length < 2) return BurnerEnergySource.selectFuel(source, machine.fuel).item_name;
    const supplied = itemsSuppliedTo(config, machine.id);
    return (source.fuels.find(fuel => supplied.has(fuel.item_name)) ?? BurnerEnergySource.selectFuel(source)).item_name;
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
        if (fuel === undefined || fuel === burnerOf(machine)?.fuels[0]?.item_name) return machine;
        changed = true;
        return { ...machine, fuel };
    });
    return changed ? { ...config, machines } : config;
}
