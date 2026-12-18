import { type ItemRef } from "../../../data/item-ref";
import Fraction from "../../../data-types/fraction";

export interface ConsumptionRate {
    readonly item: ItemRef;
    readonly rate_per_second: number;
    readonly rate_per_tick: number;
    readonly amount_per_craft: number;
}


function fromCraftingSpeed(item: ItemRef, crafting_speed: number, crafting_time: number, ingredient_amount: number): ConsumptionRate {
    const items_per_second = new Fraction(ingredient_amount).multiply(crafting_speed).divide(crafting_time);
    const items_per_tick = items_per_second.divide(60);
    return {
        item,
        rate_per_second: items_per_second.toDecimal(),
        rate_per_tick: items_per_tick.toDecimal(),
        amount_per_craft: ingredient_amount,
    };
}

export const ConsumptionRate = {
    fromCraftingSpeed,
}