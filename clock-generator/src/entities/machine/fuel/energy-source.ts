import { itemLabel, sameItem } from "../../../data/item-ref";
import { ItemName } from "../../../data";

export interface Fuel {
    readonly item_name: ItemName;
    /** Energy released by burning one item, in MJ. */
    readonly fuel_value_mj: number;
}

/**
 * A machine energy source that burns fuel items while it works, from the game data: the prototype's `energy_usage` and
 * the items of its burner's fuel categories (entities/traits/energy.ts builds it).
 */
export interface BurnerEnergySource {
    /** Energy usage while crafting at 100% energy consumption, in kW. */
    readonly energy_usage_kw: number;
    /** Share of the fuel's energy the burner turns into work: 1 on every burner. */
    readonly effectivity: number;
    /**
     * Fuels the machine accepts, in the game data's order, each at normal quality: it burns every quality of them, at the
     * same energy (docs/burner-fuel.md). A machine that names no fuel burns the first the build supplies
     * to it (config/supplied-fuel.ts), and the first of all where the build supplies none.
     */
    readonly fuels: readonly Fuel[];
}

/** The fuel to burn: the requested one, in its quality, if the source accepts it by its name; with none requested, the source's default. */
function selectFuel(source: BurnerEnergySource, item_name?: ItemName): Fuel {
    if (item_name === undefined) {
        return source.fuels[0];
    }
    const fuel = source.fuels.find(f => f.item_name.name === item_name.name);
    if (!fuel) {
        const accepted = source.fuels.map(f => itemLabel(f.item_name)).join(", ");
        throw new Error(`Unsupported fuel ${itemLabel(item_name)}; accepted fuels: ${accepted}`);
    }
    return sameItem(fuel.item_name, item_name) ? fuel : { ...fuel, item_name };
}

export const BurnerEnergySource = {
    selectFuel,
};
