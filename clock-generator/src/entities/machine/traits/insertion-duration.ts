import Fraction, { fraction } from "../../../data-types/fraction";
import { ProductionRate } from "../output";

/**
 * Represents a range of ticks during which an inserter can insert items.
 */
export interface InsertionDuration {
    readonly tick_duration: Fraction;
}

/** `blocked_at`: the amount of the main product from which the machine takes no more ingredients (ingredientsStopAt, traits/output-block.ts) */
function create(production_rate: ProductionRate, blocked_at: number): InsertionDuration {
    return {
        tick_duration: fraction(blocked_at).divide(production_rate.amount_per_tick)
    }
}

export const InsertionDuration = {
    create
};
