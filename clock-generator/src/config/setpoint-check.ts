import { setpointOutputOf, setpointOutputOfRecipe, SetpointOutput } from "../data/setpoint-output";
import { fluidSetpointProductOf, modeledFluidProducts, reasonString, refusalOfPickIn, SetpointReason } from "./setpoint-refusal";
import { BETWEEN_FIELDS } from "./between-fields";
import { FactorioDataService } from "../data/factorio-data-service";
import { ItemSet, itemRef, sameItem, type ItemRef } from "../data/item-ref";
import { recipeWithItemQuality } from "../entities/machine/recipe/recipe-metadata";
import type { Config } from "./schema";
import type { MachineConfiguration, TargetCounts } from "./schema-entities";
import type { FluidTopology } from "./fluid-topology";
import type { Recipe } from "../data/factorio-data-types";

type MachineRecipe = Pick<MachineConfiguration, "recipe">;

/** A fluid-only conversion the engine cannot run. Name the fluid only when it is the setpoint. */
export function unsupportedFluidRefusalOf(recipe: Recipe | null | undefined, item: ItemRef | null): SetpointReason | undefined {
    if (!recipe || !Array.isArray(recipe.results) || recipe.results.length === 0 || recipe.results.some(result => result.type !== "fluid")
        || !Array.isArray(recipe.ingredients) || !recipe.ingredients.some(input => input.type === "fluid")
        || setpointOutputOfRecipe(recipeWithItemQuality(recipe)).kind !== "none") return undefined;
    if (item && recipe.results.some(result => sameItem(itemRef(result.name), item))) {
        return { code: "unsupported-fluid-output", recipe: recipe.name, item };
    }
    return { code: "unsupported-fluid-recipe", recipe: recipe.name };
}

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

export type SetpointSchemaRefusal =
    | { kind: "fluid-quality"; message: string }
    | { kind: "reason"; reason: SetpointReason };

/** Single source of truth for ConfigSchema's setpoint item refusals, in schema order. */
export function setpointSchemaRefusalOf(config: {
    setpoint?: { item: ItemRef; counts?: TargetCounts };
    machines: readonly MachineRecipe[];
    fluid_topology?: FluidTopology;
}): SetpointSchemaRefusal | null {
    if (!FactorioDataService.isAvailable() || config.setpoint === undefined) return null;
    const { item, counts } = config.setpoint;
    const recipes = config.machines.map(machine => machine.recipe.name);
    const fluid = FactorioDataService.isFluid(item.name);
    if (fluid && item.quality !== "normal") {
        return { kind: "fluid-quality", message: `Fluid "${FactorioDataService.prototypeDisplayName(item.name)}" has no quality; use normal.` };
    }
    const invalid_item = !fluid && !FactorioDataService.isItem(item.name);
    const recipe = invalid_item && counts !== "destroyed" && recipes.includes(item.name)
        ? FactorioDataService.findRecipe(item.name) : undefined;
    const reason = invalid_item
        ? unsupportedFluidRefusalOf(recipe, item) ?? { code: "not-an-item-or-fluid" as const, name: item.name }
        : refusalOfFluidSetpoint(item, counts, recipes, config.fluid_topology)
            ?? (counts === "destroyed" ? null : refusalOfSetpoint(item, config.machines));
    return reason === null ? null : { kind: "reason", reason };
}

/** The schema issue of a refusal of `setpointSchemaRefusalOf`, at `path` (the item of a setpoint) */
export function setpointRefusalIssueOf(refusal: SetpointSchemaRefusal, path: (string | number)[]) {
    return refusal.kind === "fluid-quality"
        ? { code: "custom" as const, ...BETWEEN_FIELDS, path, message: refusal.message }
        : { code: "custom" as const, path, params: { reason: refusal.reason },
            message: reasonString(refusal.reason, item => FactorioDataService.itemErrorLabel(item)) };
}

/**
 * The refusal of an item picked among the outputs of the recipes of a build (in machine order): `not-counted-yet` with the
 * output the engine counts, or null. Applies to a setpoint that counts the item made.
 */
export function refusalOfPick(item: ItemRef, recipes: readonly string[]): SetpointReason | null {
    return refusalOfPickIn(item, recipes, memoOutputOf());
}

/**
 * The refusal of the item a setpoint names, for the recipes of the build's machines (in machine order): {@link refusalOfPick},
 * comparing both the prototype and quality of each output.
 */
export function refusalOfSetpoint(item: ItemRef, machines: readonly (string | MachineRecipe)[]): SetpointReason | null {
    const outputOf = memoOutputOf();
    const outputOfMachine = (machine: string | MachineRecipe): SetpointOutput | null => {
        if (typeof machine === "string") return outputOf(machine);
        const quality = machine.recipe.quality;
        if (quality === "normal") return outputOf(machine.recipe.name);
        const recipe = FactorioDataService.findRecipe(machine.recipe);
        return recipe === null ? null : setpointOutputOfRecipe(recipeWithItemQuality(recipe, quality));
    };
    let choice: ItemRef | undefined;
    for (const machine of machines) {
        const output = outputOfMachine(machine);
        if (output?.kind !== "output") continue;
        if (sameItem(output.item, item) || sameItem(output.fluid_choice, item)) return null;
        if (choice === undefined && output.choices.some(choice => sameItem(choice, item))) choice = output.item;
    }
    if (choice !== undefined) return { code: "not-counted-yet", item, choice };
    return null;
}

/** A fluid target must count a supported fluid made without a consumer in the build. */
export function refusalOfFluidSetpoint(item: ItemRef, counts: TargetCounts | undefined, names: readonly string[],
    topology?: FluidTopology): SetpointReason | null {
    const recipes = [...new Set(names)].flatMap(name => FactorioDataService.findRecipe(name) ?? []);
    const modeled = modeledFluidProducts(topology).some(fluid => sameItem(fluid, item));
    for (const recipe of recipes) {
        const results = Array.isArray(recipe.results) ? recipe.results : [];
        const fluids = results.filter(result => result.type === "fluid");
        if (fluids.length === 0) continue;
        const output = setpointOutputOf(recipe.name);
        const fluid = fluidSetpointProductOf(output);
        if (fluids.length !== results.length) {
            if (!fluids.some(fluid => fluid.name === item.name)) continue;
            if (!sameItem(fluid, item) && output?.kind === "output") {
                return { code: "not-counted-yet", item, choice: output.item };
            }
        }
        if (!sameItem(fluid, item) || counts === "destroyed"
            || (!modeled && recipes.some(other => Array.isArray(other.ingredients) && other.ingredients.some(input => input.type === "fluid" && input.name === item.name)))) {
            return unsupportedFluidRefusalOf(recipe, item) ?? { code: "no-countable-output", recipe: recipe.name };
        }
    }
    return null;
}

export function isFluidSetpoint(config: Pick<Config, "machines" | "setpoint">): boolean {
    const { setpoint, machines } = config;
    if (setpoint === undefined || setpoint.counts === "destroyed") return false;
    return machines?.some(machine => sameItem(fluidSetpointProductOf(setpointOutputOf(machine.recipe.name)), setpoint.item)) ?? false;
}

/** The terminal fluid products available for a pasted selection, regardless of its initial suggestion. */
export function terminalFluidProducts(recipes: readonly string[]): ItemRef[] {
    if (!FactorioDataService.isAvailable()) return [];
    const names = [...new Set(recipes)];
    const consumed = new Set(names.flatMap(name => {
        const inputs = FactorioDataService.findRecipe(name)?.ingredients;
        return Array.isArray(inputs) ? inputs.filter(input => input.type === "fluid").map(input => input.name) : [];
    }));
    return [...new ItemSet(names.flatMap(name => {
        const fluid = fluidSetpointProductOf(setpointOutputOf(name));
        return fluid !== undefined && !consumed.has(fluid.name) ? [fluid] : [];
    })).values()];
}
