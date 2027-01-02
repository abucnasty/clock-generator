/**
 * The one way from the entities of a build to its rows, for a pasted blueprint and for a saved build. `contextOf` places the
 * entities, and `resolve` calculates with what is stated for them. A saved build needs the two apart: what it states for a belt
 * is on one tile, and only the placed belts tell for which belt it is.
 */
import type { FactorioData } from "../data/factorio-data-types";
import { isItemQuality, isRecipeRef } from "../data/item-ref";
import { machineCanMake } from "../entities/machine/machine-rule";
import { assembleWhole, chosenPartOf, type AssembledWhole, type BuildContext, type BuildSource } from "../import/assemble";
import { geometryDataOf, Notes, own, worldDataOf } from "../import/assemble-data";
import { ofKind, type BuildEntity } from "../import/build-entity";
import { geometryOf } from "../import/geometry";
import { asksCircuitRecipe } from "../import/ids";
import type { ImportBuild, ImportInputs, ImportOutcome } from "../import/outcome";
import { isCombinator } from "../import/stored-blueprint";
import { admitWorldEntities, worldOf } from "../import/world";
import type { AssemblyMarks } from "../import/stated-marks";
import { statedContradictionsOf } from "./physical";

type CircuitRecipes = ImportInputs["circuit_recipes"];

/** The entities with each recipe that a prototype fixes or that the user chose where a circuit sets it, and what the user can choose */
function withRecipes(admitted: readonly BuildEntity[], circuit_recipes: CircuitRecipes, data: FactorioData): Pick<BuildContext, "entities" | "recipe_choices" | "used_circuit_recipes"> {
    const recipe_choices: BuildContext["recipe_choices"] = [];
    const used_circuit_recipes = new Set<number>();
    const options_by_machine = new Map<string, string[]>();
    const entities = admitted.map((entity_read): BuildEntity => {
        const machine_entity = ofKind(entity_read, "machine");
        if (machine_entity === undefined) return entity_read;
        // A machine whose recipe the game fixes makes it, also where the blueprint names none.
        const fixed_recipe = machine_entity.recipe ? undefined : own(data.crafting_machine, machine_entity.prototype)?.fixed_recipe;
        const entity = fixed_recipe === undefined ? machine_entity : { ...machine_entity, recipe: fixed_recipe };
        // Model only the explicit choice. Never read a live circuit value as a fixed recipe.
        if (!entity.circuit_set?.recipe?.wired) return entity;
        const machine = own(data.crafting_machine, entity.prototype);
        if (!asksCircuitRecipe(machine)) return entity;
        let options = options_by_machine.get(entity.prototype);
        if (!options) {
            options = Object.values(data.recipe)
                .filter(recipe => !recipe.hidden
                    && Array.isArray(recipe.categories) && machineCanMake(machine, recipe.categories))
                .map(recipe => recipe.name);
            options_by_machine.set(entity.prototype, options);
        }
        const bp_name = machine_entity.recipe;
        const bp_valid = bp_name !== undefined && options.includes(bp_name);
        const bp_quality = bp_valid && data.recipe[bp_name].allow_quality !== false && isItemQuality(machine_entity.recipe_quality)
            ? machine_entity.recipe_quality
            : "normal";
        const blueprint_recipe = bp_valid ? { name: bp_name, quality: bp_quality } : undefined;
        const offered = bp_valid ? [bp_name, ...options.filter(name => name !== bp_name)] : options;
        recipe_choices.push({ entity_number: entity.entity_number, options: offered, ...(blueprint_recipe && { blueprint_recipe }) });
        const chosen = circuit_recipes?.[entity.entity_number];
        if (!isRecipeRef(chosen) || !options.includes(chosen.name)
            || (chosen.quality !== "normal" && data.recipe[chosen.name].allow_quality === false)) return entity;
        used_circuit_recipes.add(entity.entity_number);
        const { recipe: _removed, ...rest_circuit } = entity.circuit_set;
        const { circuit_set: _old, ...without_circuit } = entity;
        return {
            ...without_circuit,
            recipe: chosen.name,
            recipe_quality: chosen.quality,
            ...(Object.keys(rest_circuit).length > 0 && { circuit_set: rest_circuit }),
        };
    });
    return { entities, recipe_choices, used_circuit_recipes };
}

/** The entities of a build where they stand, each with its recipe. The geometry compares copies by their recipes, so it needs those that the user chose. */
export function contextOf(source: BuildSource, circuit_recipes: CircuitRecipes, data: FactorioData): BuildContext {
    const { entities: admitted, invalid, duplicates } = admitWorldEntities(source.entities);
    const { entities, recipe_choices, used_circuit_recipes } = withRecipes(admitted, circuit_recipes, data);
    const world = worldOf(entities, worldDataOf(data));
    const notes = new Notes();
    for (const entry of invalid) notes.add("world:bad-entity", entry.entity_number, { subject_name: entry.name });
    for (const [number, duplicate] of duplicates) notes.add("world:duplicate-number", number, { duplicate });
    if (source.circuit_wires || source.entities.some(({ prototype }) => isCombinator({ name: prototype }))) notes.add("circuit:removed", 0);
    return { source, entities, recipe_choices, used_circuit_recipes, world, geometry: geometryOf(world, entities, geometryDataOf(data)), paste_notes: notes.list() };
}

/** The whole build, `chosen` (the section or product that the inputs choose, or the whole build again), and the chosen run's marks */
export interface ResolvedBuild { whole: AssembledWhole; chosen: ImportBuild; chosen_marks: AssemblyMarks }

/** The rows, questions and notes of a build, or why there are none. Pure: it reads only its arguments. */
export function resolve(context: BuildContext, inputs: ImportInputs, data: FactorioData): ResolvedBuild | Extract<ImportOutcome, { kind: "problem" }> {
    const whole = assembleWhole(context, inputs, data);
    if ("kind" in whole) return whole;
    const chosen_part = chosenPartOf(whole, inputs, data);
    if ("kind" in chosen_part) return chosen_part;
    const { build: chosen, marks: chosen_marks, walked_stacks, walked_items } = chosen_part;
    const stated_contradictions = statedContradictionsOf(chosen, {
        world: whole.world, geometry: whole.geometry, singleItemFeeders: whole.singleItemFeeders,
        proven_lane_feeds: whole.flows.proven_lane_feeds, offered_lane_answers: whole.flows.offered_lane_answers,
        walked_stacks, walked_items,
    }, inputs, data);
    return { whole, chosen: stated_contradictions.length === 0 ? chosen : { ...chosen, stated_contradictions }, chosen_marks };
}
