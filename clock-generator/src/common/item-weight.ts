import { FactorioDataService, ItemName } from "../data";

/** The game keeps weights in 1/65536 parts: sums and the lift weight are exact in these units */
const WEIGHT_UNITS = 65536;

/** An item's weight in 1/65536 parts, as the game holds it */
export function weightUnitsOf(item: ItemName): number {
    return Math.round(FactorioDataService.itemWeightOrThrow(item) * WEIGHT_UNITS);
}

/** A weight in the game's units, from a weight as the data writes it */
export function weightUnits(weight: number): number {
    return Math.round(weight * WEIGHT_UNITS);
}
