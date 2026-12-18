import { type ItemRef } from "../../../data/item-ref";
import { Ingredient } from "../../../data";
import { OverloadMultiplier } from "../output";

export interface AutomatedInsertionLimit {
    readonly quantity: number;
    readonly item: ItemRef;
}

function fromIngredient(ingredient: Ingredient<ItemRef>, machine_overload_multiplier: OverloadMultiplier): AutomatedInsertionLimit {
    const quantity = Math.ceil(ingredient.amount * machine_overload_multiplier.overload_multiplier);
    return { quantity, item: ingredient.name };
}

export const AutomatedInsertionLimit = {
    fromIngredient
}