import { entityLabel } from "../common/entity-label";
import { FactorioDataService } from "../data/factorio-data-service";
import { unknownRecipeText, type RecipeRef } from "../data/item-ref";
import type { Config } from "./schema";

/** A machine whose recipe the game data does not have (a mod's, say), with the recipe as the config names it */
export interface UnknownRecipeMachine {
    machine_id: number;
    recipe: RecipeRef;
}

/** The refusal of a build with such machines: it names each of them */
export class UnknownRecipeError extends Error {
    constructor(public readonly machines: readonly UnknownRecipeMachine[]) {
        super(machines.map(({ machine_id, recipe }) => `${entityLabel("machine", machine_id)} recipe: ${unknownRecipeText(recipe)}`).join("\n"));
        this.name = "UnknownRecipeError";
    }
}

/** The machines whose recipe the game data does not have. A machine without a recipe (an editor's draft) is not one of them. */
export function unknownRecipeMachines(config: { machines: readonly { id: number; recipe: RecipeRef | null }[] }): UnknownRecipeMachine[] {
    return config.machines.flatMap(({ id, recipe }) =>
        recipe !== null && FactorioDataService.findRecipe(recipe) === null ? [{ machine_id: id, recipe }] : []);
}

export function assertRecipesKnown(config: Pick<Config, "machines">): void {
    const machines = unknownRecipeMachines(config);
    if (machines.length > 0) throw new UnknownRecipeError(machines);
}
