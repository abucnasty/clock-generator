import { type ItemRef } from "../../../data/item-ref";
import Fraction from "../../../data-types/fraction";
import { TICKS_PER_SECOND } from "../../../data-types";
import { CraftingRate } from "../traits";
import { ItemName } from "../../../data";

export interface ProductionRate {
    readonly item: ItemRef;
    readonly amount_per_second: Fraction;
    readonly amount_per_tick: Fraction;
}


function limitTo(production_rate: ProductionRate, max_rate_per_second: Fraction): ProductionRate {
    return {
        item: production_rate.item,
        amount_per_second: max_rate_per_second,
        amount_per_tick: max_rate_per_second.divide(60)
    };
}


function fromItemsPerSecond(item: ItemName, rate_per_second: Fraction): ProductionRate {
    const rate_per_tick = rate_per_second.divide(60);
    return {
        item,
        amount_per_second: rate_per_second,
        amount_per_tick: rate_per_tick
    };
}

function fromItemsPerTick(item: ItemName, rate_per_tick: Fraction): ProductionRate {
    const rate_per_second = rate_per_tick.multiply(TICKS_PER_SECOND);
    return {
        item,
        amount_per_second: rate_per_second,
        amount_per_tick: rate_per_tick
    };
}

/** The rate of a product that a craft makes `amount_per_craft` of, its productivity included */
function fromCraftingRate(item: ItemName, crafting_rate: CraftingRate, amount_per_craft: Fraction): ProductionRate {
    return fromItemsPerSecond(item, CraftingRate.perSecondOf(crafting_rate, amount_per_craft));
}

export const ProductionRate = {
    limitTo,
    perSecond: fromItemsPerSecond,
    perTick: fromItemsPerTick,
    fromCraftingRate
}