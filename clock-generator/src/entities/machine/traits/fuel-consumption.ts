import { ItemName } from "../../../data";
import { TICKS_PER_SECOND } from "../../../data-types";
import { BurnerEnergySource, Fuel } from "../fuel";

/** Factorio clamps the energy consumption effect at -80%. */
export const MIN_ENERGY_CONSUMPTION_BONUS_PERCENT = -80;

export interface FuelConsumption {
    readonly item: ItemName;
    /** Fuel items burned per second while the machine is crafting. */
    readonly rate_per_second: number;
    readonly rate_per_tick: number;
    /** Fuel items burned over one craft, including crafting speed. */
    readonly amount_per_craft: number;
}

/**
 * Burner machines burn fuel only while crafting. Energy usage scales with the
 * energy consumption bonus (speed modules raise it, efficiency modules lower it)
 * and is independent of productivity and crafting speed. A burner whose effectivity
 * is below 1 burns the usage over it in fuel (the game's: 2.1.21 has none below 1).
 *
 * @param source the machine's energy source
 * @param fuel the fuel being burned
 * @param crafting_speed total crafting speed of the machine
 * @param crafting_time recipe energy_required in seconds
 * @param energy_consumption_bonus_percent total consumption effect, e.g. 50 for +50%
 */
function fromCraftingSpeed(
    source: BurnerEnergySource,
    fuel: Fuel,
    crafting_speed: number,
    crafting_time: number,
    energy_consumption_bonus_percent: number = 0,
): FuelConsumption {
    const bonus = Math.max(energy_consumption_bonus_percent, MIN_ENERGY_CONSUMPTION_BONUS_PERCENT);
    // plain numbers: decimal crafting speeds and bonuses make fractions with numerators and denominators too big to keep exact
    const kw = source.energy_usage_kw * (100 + bonus) / 100 / source.effectivity;
    const items_per_second = kw / (fuel.fuel_value_mj * 1000);
    const seconds_per_craft = crafting_time / crafting_speed;
    return {
        item: fuel.item_name,
        rate_per_second: items_per_second,
        rate_per_tick: items_per_second / TICKS_PER_SECOND.toDecimal(),
        amount_per_craft: items_per_second * seconds_per_craft,
    };
}

export const FuelConsumption = {
    fromCraftingSpeed,
}
