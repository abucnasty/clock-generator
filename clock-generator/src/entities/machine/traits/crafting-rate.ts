import Fraction, { fraction } from "../../../data-types/fraction";
import { TICKS_PER_SECOND } from "../../../data-types";

/** How fast a recipe is crafted. The decimals are for display and for time; `perSecondOf` is the exact rate. */
export interface CraftingRate {
    readonly crafting_speed: number;
    readonly energy_required: number;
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
        crafting_speed,
        energy_required,
        ticks_per_craft: ticks_per_craft.toDecimal(),
        crafts_per_tick: crafts_per_tick.toDecimal(),
        amount_per_craft: amount_per_craft.toDecimal(),
        amount_per_tick: amount_per_tick.toDecimal(),
        amount_per_second: amount_per_tick.multiply(TICKS_PER_SECOND).toDecimal()
    };
}

/** The exact amount a second of what a craft makes, in the order of the core's `main_product_rate`: the noisy speed comes last, so the small numbers cancel first */
function perSecondOf(crafting_rate: CraftingRate, amount_per_craft: Fraction): Fraction {
    return amount_per_craft.divide(crafting_rate.energy_required).multiply(crafting_rate.crafting_speed);
}

export const CraftingRate = {
    perSecondOf,
    fromCraftingSpeed,
}