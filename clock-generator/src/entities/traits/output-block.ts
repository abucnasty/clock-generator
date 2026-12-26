import { type EnrichedIngredient } from "../../data";
import { type ItemRef } from "../../data/item-ref";
import { OutputBlock } from "../machine/output/output-block";
import { RecipeMetadata, yieldOf } from "../machine/recipe";
import { OverloadMultiplier } from "../machine/traits/overload-multiplier";
import { RecipeSelectionTrait } from "./recipe-selection";

/** When a machine stops taking ingredients for a result, and how much of it it gathers */
export interface OutputBlockResult {
    readonly item: ItemRef;
    /** The machine's rule: "overload" for a machine set to its recipe, "stack" for a furnace's */
    readonly rule: "overload" | "stack";
    /** The amount of the result from which the machine takes no more ingredients; may be more than a stack */
    readonly ingredients_blocked_at: number;
    /** The lesser of the block and a stack: the most the machine gathers before it takes no more or cannot craft */
    readonly held_limit: number;
    readonly stack: number;
}

export interface OutputBlockTrait {
    /**
     * The rule of every product, from the recipe selection: the overload multiplier times a craft's amount for a machine set
     * to its recipe (the stack where the recipe has no item ingredients), the stack for one that picks it by input
     */
    readonly rule: "overload" | "stack";
    readonly per_result: readonly OutputBlockResult[];
}

function resultOf(block: OutputBlock, rule: OutputBlockResult["rule"]): OutputBlockResult {
    return {
        item: block.item_name,
        rule,
        ingredients_blocked_at: block.ingredients_blocked_at,
        held_limit: block.held_limit,
        stack: block.max_stack_size,
    };
}

/** The rule of a machine's products, by how it comes to its recipe: a machine that picks it by input blocks at the stack */
function ruleOf(selection: RecipeSelectionTrait): OutputBlockTrait["rule"] {
    return selection.mode === "by-input" ? "stack" : "overload";
}

/** The output block of one of a machine's products, the main one unless given (output-block.ts); the machine (machine.ts) reads it from here */
export function productOutputBlock(selection: RecipeSelectionTrait, recipe: RecipeMetadata, overload_multiplier: OverloadMultiplier, output: EnrichedIngredient = recipe.outputs[0]): OutputBlock {
    return ruleOf(selection) === "stack" ? OutputBlock.forFurnace(recipe, output) : OutputBlock.forMachine(recipe, overload_multiplier, output);
}

/**
 * The amount of the main product from which the machine really takes no more ingredients, as the simulated machine
 * (world.rs `output_views`): its output block, but for a machine that places its results the first amount at which the most
 * a craft gives might not fit its stack. A fluid has no such amount: the overload multiplier stands for it.
 */
export function ingredientsStopAt(selection: RecipeSelectionTrait, recipe: RecipeMetadata, overload_multiplier: OverloadMultiplier, places_results: boolean): number {
    if (recipe.output.item === undefined) return overload_multiplier.overload_multiplier;
    const block = productOutputBlock(selection, recipe, overload_multiplier);
    if (!places_results) return block.ingredients_blocked_at;
    const { amount, extra } = yieldOf(recipe.output);
    return Math.max(1, block.max_stack_size - (amount + (extra > 0 ? 1 : 0)) + 1);
}

/** A machine's output block, each product at its own by the one rule */
export function machineOutputBlock(selection: RecipeSelectionTrait, recipe: RecipeMetadata, overload_multiplier: OverloadMultiplier): OutputBlockTrait {
    const rule = ruleOf(selection);
    return {
        rule,
        per_result: recipe.outputs.map(output => resultOf(productOutputBlock(selection, recipe, overload_multiplier, output), rule)),
    };
}
