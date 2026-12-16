import {z} from "zod";
import {RecipeRefSchema} from "../../../src/config/schema";
import {recipeRef} from "../../../src/data/item-ref";
import type {Recording} from "../../../src/verification/recording";

const machines = z.array(z.object({
    id: z.number(),
    recipe: z.union([RecipeRefSchema, z.string().transform(name => recipeRef(name))]),
    crafting_speed: z.number(),
    productivity: z.number(),
}));

/** Read machine settings from both current recordings and captures made before config format 2. */
export function recordedMachines(recording: Recording) {
    return machines.parse(recording.config.machines);
}
