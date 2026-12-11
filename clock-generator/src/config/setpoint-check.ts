import { setpointOutputOf, setpointOutputOfRecipe, SetpointOutput } from "../data/setpoint-output";
import { fluidSetpointProductOf, modeledFluidProducts, refusalOfPickIn, SetpointReason } from "./setpoint-refusal";
import { FactorioDataService } from "../data/factorio-data-service";
import { recipeItemQuality } from "../data/item-key";
import { recipeWithItemQuality } from "../entities/machine/recipe/recipe-metadata";
import type { Config, MachineConfiguration, TargetCounts } from "./schema";
import type { FluidTopology } from "./fluid-topology";

type MachineRecipe = Pick<MachineConfiguration, "recipe" | "recipe_quality" | "use_recipe_quality">;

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
export function refusalOfSetpoint(item: string, machines: readonly (string | MachineRecipe)[]): SetpointReason | null {
    const outputOf = memoOutputOf();
    const outputOfMachine = (machine: string | MachineRecipe): SetpointOutput | null => {
        if (typeof machine === "string") return outputOf(machine);
        const quality = recipeItemQuality(machine);
        if (quality === undefined) return outputOf(machine.recipe);
        const recipe = FactorioDataService.findRecipe(machine.recipe);
        return recipe === null ? null : setpointOutputOfRecipe(recipeWithItemQuality(recipe, quality));
    };
    let choice: string | undefined;
    for (const machine of machines) {
        const output = outputOfMachine(machine);
        if (output?.kind !== "output") continue;
        if (output.item === item || output.fluid_choice === item) return null;
        if (choice === undefined && output.choices.includes(item)) choice = output.item;
    }
    if (choice !== undefined) return { code: "not-counted-yet", item, choice };
    const named = outputOf(item);
    return named?.kind === "none" ? { code: "no-countable-output", recipe: item } : null;
}

/** A fluid target must count a supported fluid made without a consumer in the build. */
export function refusalOfFluidSetpoint(item: string, counts: TargetCounts | undefined, names: readonly string[],
    topology?: FluidTopology): SetpointReason | null {
    const recipes = [...new Set(names)].flatMap(name => FactorioDataService.findRecipe(name) ?? []);
    const modeled = modeledFluidProducts(topology).includes(item);
    for (const recipe of recipes) {
        const results = Array.isArray(recipe.results) ? recipe.results : [];
        const fluids = results.filter(result => result.type === "fluid");
        if (fluids.length === 0) continue;
        const output = setpointOutputOf(recipe.name);
        const fluid = fluidSetpointProductOf(output);
        if (fluids.length !== results.length) {
            if (!fluids.some(fluid => fluid.name === item)) continue;
            if (fluid !== item && output?.kind === "output") {
                return { code: "not-counted-yet", item, choice: output.item };
            }
        }
        if (fluid !== item || counts === "destroyed"
            || (!modeled && recipes.some(other => Array.isArray(other.ingredients) && other.ingredients.some(input => input.type === "fluid" && input.name === item)))) {
            return { code: "no-countable-output", recipe: recipe.name };
        }
    }
    return null;
}

export function isFluidSetpoint(config: Pick<Config, "machines" | "setpoint">): boolean {
    const { setpoint, machines } = config;
    if (setpoint === undefined || setpoint.counts === "destroyed") return false;
    return machines?.some(machine => fluidSetpointProductOf(setpointOutputOf(machine.recipe)) === setpoint.item) ?? false;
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
        const fluid = fluidSetpointProductOf(setpointOutputOf(name));
        return fluid !== undefined && !consumed.has(fluid) ? [fluid] : [];
    }))];
}
