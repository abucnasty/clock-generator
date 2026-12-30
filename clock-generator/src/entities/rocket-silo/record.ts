import { z } from "zod";
import { ItemCountConfigSchema, RocketSiloConfigSchema } from "../../config/schema";
import { strictObject } from "../../config/zod-issues";
import { value } from "../record/fields";
import { recordKind, type RecordOfKind } from "../record/kind";

const { crafting_speed, productivity, remove_cargo } = RocketSiloConfigSchema.shape;

export const ROCKET_SILO = recordKind({
    kind: "rocket-silo",
    types: ["rocket-silo"],
    blueprint: {
        recipe: value(z.string()),
        recipe_quality: value(z.string()),
        /** Automatic requests from space platforms. The game writes no key where they are off. */
        use_transitional_requests: value(z.literal(true)),
    },
    items: { module_inventory: 4 },
    stated: {
        /** What the rocket holds at the start */
        contents: z.array(ItemCountConfigSchema),
        /** Whether its cargo is taken out continuously. Absent: the import decides. */
        remove_cargo,
        overrides: strictObject({ crafting_speed, productivity }).partial(),
    },
});
export type RocketSiloRecord = RecordOfKind<typeof ROCKET_SILO>;
