import Fraction, { fraction } from "../../../data-types/fraction";
import { OverloadMultiplier, ProductionRate } from "../output";

/**
 * Represents a range of ticks during which an inserter can insert items.
 */
export interface InsertionDuration {
    readonly tick_duration: Fraction;
}

function create(production_rate: ProductionRate, overload_multiplier: OverloadMultiplier): InsertionDuration {
    return {
        tick_duration: fraction(overload_multiplier.overload_multiplier).divide(production_rate.amount_per_tick)
    }
}

export const InsertionDuration = {
    create
};
