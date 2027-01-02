import { z } from "zod";
import { MachineConfigurationSchema } from "../../config/schema-entities";
import { strictObject } from "../../config/zod-issues";
import { isStoppedByCircuit } from "../record/enabled";
import { value } from "../record/fields";
import { recordKind, type RecordOfKind } from "../record/kind";
import { StatedItemSchema, StatedRecipeSchema } from "../record/stated";

const { crafting_speed, productivity, energy_consumption_bonus } = MachineConfigurationSchema.out.shape;

export const MACHINE = recordKind({
    kind: "machine",
    blueprint: { recipe: value(z.string()), recipe_quality: value(z.string()) },
    items: { module_inventory: 4 },
    circuit_set: {
        schema: strictObject({
            enabled: z.literal(true),
            // null: a circuit sets the recipe, and the user has not said which one to calculate with
            recipe: StatedRecipeSchema.nullable(),
        }).partial(),
        of: circuit => {
            const enabled = isStoppedByCircuit(circuit), recipe = circuit.wired && circuit.control_behavior.set_recipe === true;
            return enabled || recipe ? { ...(enabled && { enabled: true as const }), ...(recipe && { recipe: null }) } : undefined;
        },
    },
    stated: {
        fuel: StatedItemSchema,
        overrides: strictObject({ crafting_speed, productivity, energy_consumption_bonus }).partial(),
    },
});
export type MachineRecord = RecordOfKind<typeof MACHINE>;
