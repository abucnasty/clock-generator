import Fraction, { fraction } from "../../../data-types/fraction";
import { TICKS_PER_SECOND } from "../../../data-types";

export interface CraftingRate {
    readonly ticks_per_craft: number;
    readonly crafts_per_tick: number;
    readonly amount_per_craft: number;
    readonly amount_per_tick: number;
    readonly amount_per_second: number;
}


function fromCraftingSpeed(
    amount_per_craft: Fraction,
    crafting_speed: number,
    energy_required: number
): CraftingRate {
    const recipe_time_in_seconds = energy_required;
    const ticks_per_craft = fraction(recipe_time_in_seconds).divide(crafting_speed).multiply(60);
    const crafts_per_tick = fraction(1).divide(ticks_per_craft);
    const amount_per_tick = amount_per_craft.multiply(crafts_per_tick);
    return {
        ticks_per_craft: ticks_per_craft.toDecimal(),
        crafts_per_tick: crafts_per_tick.toDecimal(),
        amount_per_craft: amount_per_craft.toDecimal(),
        amount_per_tick: amount_per_tick.toDecimal(),
        amount_per_second: amount_per_tick.multiply(TICKS_PER_SECOND).toDecimal()
    };
}

export const CraftingRate = {
    fromCraftingSpeed,
}