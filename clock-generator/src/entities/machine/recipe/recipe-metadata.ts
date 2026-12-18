import Fraction, { fraction } from "../../../data-types/fraction";
import assert from "../../../common/assert"
import { Ingredient, EnrichedIngredient, EnrichedRecipe, FactorioDataService, Recipe } from "../../../data";
import type { MachineConfiguration } from "../../../config/schema";
import { isItemRef, isRecipeRef, ItemMap, itemRef, recipeRef, sameItem, type ItemRef, type ItemQuality, type RecipeRef } from "../../../data/item-ref";

export interface IngredientRatio {
    input: EnrichedIngredient;
    output: EnrichedIngredient | FluidProduct;
    fraction: Fraction;
}

export interface RecipeMetadata {
    readonly name: string;
    readonly quality: ItemQuality;
    readonly ref: RecipeRef;
    readonly energy_required: number;
    /** The selected fluid or the recipe's usual main product */
    readonly output: EnrichedIngredient | FluidProduct;
    /** Every item result, with the main item first */
    readonly outputs: readonly EnrichedIngredient[];
    readonly input_to_output_ratios: ItemMap<IngredientRatio>;
    readonly output_to_input_ratios: ItemMap<IngredientRatio>;
    readonly inputs_per_craft: ItemMap<EnrichedIngredient>;
    readonly raw: EnrichedRecipe;
}

export type FluidProduct = Ingredient<ItemRef> & { type: "fluid"; item?: never };

/** A fixed fluid result that can leave the machine immediately. Lava is supplied to the two lava foundry recipes. */
export function fixedFluidProduct(name: string, ingredients: readonly Ingredient<ItemRef>[], results: readonly Ingredient<ItemRef>[]): FluidProduct | undefined {
    const lava_recipe = name === "molten-iron-from-lava" || name === "molten-copper-from-lava";
    const fluids = results.filter(result => result.type === "fluid");
    if (fluids.length !== 1 || (lava_recipe
        ? results.length !== 2 || ingredients.some(input => input.type === "fluid" && input.name.name !== "lava")
        : results.length !== 1 || ingredients.some(input => input.type === "fluid"))) return undefined;
    const result = fluids[0];
    const { amount, chance, extra } = yieldOf(result);
    return Number.isFinite(amount) && amount > 0 && chance === 1 && extra === 0
        && !("amount_min" in result) && !("amount_max" in result) ? { ...result, type: "fluid" } : undefined;
}

/**
 * A result's chance: `probability` before Factorio 2.1; since 2.1 `independent_probability` (the jellynut seed, rolled on
 * its own; recycling iron ore gives the ore back at 0.25) or `shared_probability`, a slice {min, max} of one roll shared
 * by the recipe's results (uranium processing: uranium-235 takes 0 to 0.007 of it, uranium-238 the rest; the asteroid
 * reprocessing recipes' results the same way), whose chance is max less min. `extra_count_fraction` is the chance of
 * one item more when the result comes: recycling an item made by a recipe gives each ingredient's amount / 4 that way,
 * an amount of 0 and a chance of one (recycling a gear gives an iron plate at 0.5).
 */
type ResultExtras = {
    probability?: number,
    independent_probability?: number,
    shared_probability?: { min: number, max: number },
    extra_count_fraction?: number,
    ignored_by_stats?: number,
    ignored_by_productivity?: number,
};

/** The chance that a craft yields the result at all */
function chanceOf(extras: ResultExtras): number {
    return extras.shared_probability !== undefined
        ? extras.shared_probability.max - extras.shared_probability.min
        : extras.independent_probability ?? extras.probability ?? 1;
}

/** The amount a result yields per craft on average, before productivity */
export function expectedAmount(result: Ingredient<string | ItemRef>): number {
    const extras = result as Ingredient<string | ItemRef> & ResultExtras;
    return (result.amount + (extras.extra_count_fraction ?? 0)) * chanceOf(extras);
}

/**
 * What one roll of a result yields: `amount` with `chance`, and one more at `extra` when it comes (the parts of
 * `expectedAmount`); a chance of 1 and no extra for a result that always comes in its amount
 */
export function yieldOf(result: Ingredient<string | ItemRef>): { amount: number; chance: number; extra: number } {
    const extras = result as Ingredient<string | ItemRef> & ResultExtras;
    return { amount: result.amount, chance: chanceOf(extras), extra: extras.extra_count_fraction ?? 0 };
}

/** Whether what a craft yields of a result varies: it comes by chance, or one more comes at its extra count fraction */
export function isStochastic(result: Ingredient<string | ItemRef>): boolean {
    const yield_value = yieldOf(result);
    return yield_value.chance < 1 || yield_value.extra > 0;
}

/**
 * The variance of what one craft yields of a result, before productivity: 0 for a result that always comes in the same
 * amount. A craft yields the amount, and one more at `extra_count_fraction`, all with the result's chance, each roll on
 * its own (recorded on the recycler: the returns of a tick follow a binomial of its crafts).
 */
export function amountVariance(result: Ingredient<string | ItemRef>): number {
    const extras = result as Ingredient<string | ItemRef> & ResultExtras;
    const chance = chanceOf(extras);
    const extra = extras.extra_count_fraction ?? 0;
    const amount = result.amount;
    // E[X²] of amount + Bernoulli(extra), times the chance, less the square of the mean
    const mean_square = chance * (amount * amount + 2 * amount * extra + extra);
    const mean = chance * (amount + extra);
    return Math.max(0, mean_square - mean * mean);
}

/**
 * How much of the amount productivity does not multiply: the result's `ignored_by_productivity`, which the game
 * defaults to its `ignored_by_stats` (the chunks asteroid crushing returns, the barrel a filled barrel comes back as),
 * and 0 when neither is set. It is deducted from what a craft yields, so it never exceeds the expected amount ("any
 * excess is ignored": a chunk returned at 0.3 with 1 ignored leaves 0.3, none of it multiplied).
 */
export function amountIgnoredByProductivity(result: Ingredient<string | ItemRef>): number {
    const extras = result as Ingredient<string | ItemRef> & ResultExtras;
    return Math.min(extras.ignored_by_productivity ?? extras.ignored_by_stats ?? 0, expectedAmount(result));
}

function toOutput(result: EnrichedIngredient): EnrichedIngredient {
    return { ...result };
}

/** Apply the recipe's item identity to either loaded or injected recipe data. */
export function recipeWithItemQuality(recipe: EnrichedRecipe, quality?: ItemQuality): EnrichedRecipe;
export function recipeWithItemQuality(recipe: Recipe<string | ItemRef>, quality?: ItemQuality): Recipe<ItemRef>;
export function recipeWithItemQuality(recipe: Recipe<string | ItemRef> | EnrichedRecipe, quality?: ItemQuality): Recipe<ItemRef> {
    if (recipe.allow_quality === false && quality !== undefined && quality !== "normal") {
        throw new Error(`Recipe ${recipe.name}: quality is disabled`);
    }
    const qualify = (part: Ingredient<string | ItemRef> | EnrichedIngredient): Ingredient<ItemRef> => {
        const prototype = isItemRef(part.name) ? part.name.name : part.name;
        if (quality !== undefined && part.type === "item" && ("quality_min" in part || "quality_max" in part || "quality_change" in part)) {
            throw new Error(`Recipe ${recipe.name}: unsupported quality override on ${prototype}`);
        }
        const name = itemRef(prototype, part.type === "fluid" ? "normal" : quality ?? (isItemRef(part.name) ? part.name.quality : "normal"));
        return { ...part, name, ...("item" in part && { item: { ...part.item, name } }) };
    };
    return {
        ...recipe,
        ingredients: Array.isArray(recipe.ingredients) ? recipe.ingredients.map(qualify) : recipe.ingredients,
        results: Array.isArray(recipe.results) ? recipe.results.map(qualify) : recipe.results,
    };
}

function fromRecipe(source: EnrichedRecipe, target?: ItemRef, quality?: ItemQuality): RecipeMetadata {
    const recipe = recipeWithItemQuality(source, quality);
    const {
        name,
        energy_required,
        ingredients,
        results
    } = recipe;


    const fluid = fixedFluidProduct(name, [...ingredients, ...source.fluid_ingredients], [...results, ...source.fluid_results]);
    assert(results.length >= 1 || fluid !== undefined, source.fluid_results.length > 0
        ? `Recipe ${name} makes only fluids (${source.fluid_results.map(it => it.name.name).join(", ")}): fluid products are not supported yet.`
        : `Recipe ${name} has no products.`);

    const main_product_index = results.reduce(
        (best, result, index) => expectedAmount(result) > expectedAmount(results[best]) ? index : best,
        0,
    );
    const output = results[main_product_index];
    const outputs = output === undefined ? [] : [output, ...results.filter((_, index) => index !== main_product_index)].map(toOutput);

    const output_item = fluid !== undefined && (outputs.length === 0 || sameItem(fluid.name, target)) ? fluid : outputs[0];
    // a recycling recipe's main product comes in an amount of 0 and a chance of one: its ratios go by what a craft gives on average
    const output_per_craft = fraction(expectedAmount(output_item));

    const input_to_output_ratios = new ItemMap<IngredientRatio>();
    const output_to_input_ratios = new ItemMap<IngredientRatio>();
    const inputs_per_craft = new ItemMap<EnrichedIngredient>();

    ingredients.forEach(input => {
        input_to_output_ratios.set(input.name, {
            input: {
                name: input.name,
                amount: input.amount,
                type: input.type,
                item: input.item,
            },
            output: output_item,
            fraction: fraction(input.amount).divide(output_per_craft),
        });
        output_to_input_ratios.set(input.name, {
            input: {
                name: input.name,
                amount: input.amount,
                type: input.type,
                item: input.item,
            },
            output: output_item,
            fraction: output_per_craft.divide(input.amount),
        });

        inputs_per_craft.set(input.name, {
            name: input.name,
            amount: input.amount,
            type: input.type,
            item: input.item,
        })
    })


    return {
        name,
        quality: quality ?? "normal",
        ref: recipeRef(name, quality),
        energy_required,
        output: output_item,
        outputs,
        input_to_output_ratios,
        output_to_input_ratios,
        inputs_per_craft,
        raw: recipe,
    };
}

function fromRecipeName(recipe_name: string | RecipeRef, target?: ItemRef, quality?: ItemQuality): RecipeMetadata {
    const recipe = FactorioDataService.findRecipeOrThrow(recipe_name);
    return fromRecipe(recipe, target, isRecipeRef(recipe_name) ? recipe_name.quality : quality);
}

function fromConfig(config: MachineConfiguration, target?: ItemRef): RecipeMetadata {
    return fromRecipeName(config.recipe, target);
}

export const RecipeMetadata = {
    fromRecipe,
    fromRecipeName,
    fromConfig,
}
