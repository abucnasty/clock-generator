import { CraftingRate } from "./crafting-rate";
import { productivityRatioOf } from "../../../data-types/productivity-percent";

export interface BonusProductivityRate {
    readonly progress_per_second: number;
    readonly progress_per_tick: number;
    readonly bonus_crafts_per_tick: number;
    readonly bonus_per_craft: number;
    readonly ticks_per_bonus: number;
    readonly amount_per_bonus: number;
}

function createEmpty(): BonusProductivityRate {
    return {
        progress_per_second: 0,
        progress_per_tick: 0,
        bonus_crafts_per_tick: 0,
        bonus_per_craft: 0,
        ticks_per_bonus: 0,
        amount_per_bonus: 0
    };
}

function fromCraftingRate(
    crafting_rate: CraftingRate,
    productivity_percent: number
): BonusProductivityRate {
    // if the productivity percent is 0, there is no bonus productivity and thus no need to calculate further
    if (productivity_percent === 0) {
        return createEmpty();
    }

    // if the productivity percent is greater than 0, calculate the bonus productivity 
    // rate for example, if the productivity is 50%, then the bonus productivity will
    // occur every 2 crafts.
    // if the productivity is 100%, then the bonus productivity will occur every craft.
    // if the crafting rate is 120 ticks per craft, and the productivity is 50%, then
    // the bonus productivity will occur every 240 ticks.
    const productivity = productivityRatioOf(productivity_percent);
    const progress_per_tick = crafting_rate.crafts_per_tick * productivity;
    const progress_per_second = progress_per_tick * 60;

    const bonus_crafts_per_tick = crafting_rate.crafts_per_tick * productivity;
    const amount_per_bonus = crafting_rate.amount_per_craft

    const ticks_per_bonus = crafting_rate.ticks_per_craft / productivity

    const bonus_per_craft = productivity;

    return {
        progress_per_second,
        progress_per_tick,
        bonus_crafts_per_tick,
        bonus_per_craft,
        ticks_per_bonus,
        amount_per_bonus
    };
}

export const BonusProductivityRate = { 
    fromCraftingRate,
    createEmpty,
}