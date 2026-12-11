import { setpointOutputOf, SetpointOutput } from "../data/setpoint-output";
import { refusalOfPickIn, SetpointReason } from "./setpoint-refusal";
import { FactorioDataService } from "../data/factorio-data-service";
import type { Config, TargetCounts } from "./schema";

/** `setpointOutputOf`, read once for each recipe of one check */
function memoOutputOf(): (recipe: string) => SetpointOutput | null {
    const known = new Map<string, SetpointOutput | null>();
    return recipe => {
        if (!known.has(recipe)) {
            known.set(recipe, setpointOutputOf(recipe));
        }
        return known.get(recipe)!;
    };
}

/**
 * The refusal of an item picked among the outputs of the recipes of a build (in machine order): `not-counted-yet` with the
 * output the engine counts, or null. Applies to a setpoint that counts the item made.
 */
export function refusalOfPick(item: string, recipes: readonly string[]): SetpointReason | null {
    return refusalOfPickIn(item, recipes, memoOutputOf());
}

/**
 * The refusal of the item a setpoint names, for the recipes of the build's machines (in machine order): {@link refusalOfPick},
 * else `no-countable-output` where the name is a recipe with no item result and no machine of the build makes that name
 * as its output; null otherwise.
 */
export function refusalOfSetpoint(item: string, recipes: readonly string[]): SetpointReason | null {
    const outputOf = memoOutputOf();
    const pick = refusalOfPickIn(item, recipes, outputOf);
    if (pick !== null) {
        return pick;
    }
    const named = outputOf(item);
    const made = recipes.some(recipe => {
        const output = outputOf(recipe);
        return output?.kind === "output" && output.item === item;
    });
    return named?.kind === "none" && !made ? { code: "no-countable-output", recipe: item } : null;
}

/** Fluid-only recipes can run only as producers of the made target, with no consumer in the build. */
export function refusalOfFluidSetpoint(item: string, counts: TargetCounts | undefined, names: readonly string[]): SetpointReason | null {
    const recipes = [...new Set(names)].flatMap(name => FactorioDataService.findRecipe(name) ?? []);
    for (const recipe of recipes) {
        const results = Array.isArray(recipe.results) ? recipe.results : [];
        const fluids = results.filter(result => result.type === "fluid");
        if (fluids.length === 0) continue;
        const output = setpointOutputOf(recipe.name);
        if (fluids.length !== results.length) {
            if (fluids.some(fluid => fluid.name === item) && output?.kind === "output") {
                return { code: "not-counted-yet", item, choice: output.item };
            }
            continue;
        }
        if (output?.kind !== "output" || output.product_kind !== "fluid" || counts === "destroyed" || output.item !== item
            || recipes.some(other => Array.isArray(other.ingredients) && other.ingredients.some(input => input.type === "fluid" && input.name === item))) {
            return { code: "no-countable-output", recipe: recipe.name };
        }
    }
    return null;
}

export function isFluidSetpoint(config: Pick<Config, "machines" | "setpoint">): boolean {
    const { setpoint, machines } = config;
    if (setpoint === undefined || setpoint.counts === "destroyed") return false;
    return machines?.some(machine => {
        const output = setpointOutputOf(machine.recipe);
        return output?.kind === "output" && output.product_kind === "fluid" && output.item === setpoint.item;
    }) ?? false;
}

/** The terminal fluid products available for a pasted selection, regardless of its initial suggestion. */
export function terminalFluidProducts(recipes: readonly string[]): string[] {
    if (!FactorioDataService.isAvailable()) return [];
    const names = [...new Set(recipes)];
    const consumed = new Set(names.flatMap(name => {
        const inputs = FactorioDataService.findRecipe(name)?.ingredients;
        return Array.isArray(inputs) ? inputs.filter(input => input.type === "fluid").map(input => input.name) : [];
    }));
    return [...new Set(names.flatMap(name => {
        const output = setpointOutputOf(name);
        return output?.kind === "output" && output.product_kind === "fluid" && !consumed.has(output.item) ? [output.item] : [];
    }))];
}
