import { z } from "zod";
import { ItemQualitySchema } from "../../config/schema-entities";
import { strictObject } from "../../config/zod-issues";
import type { ItemRef, RecipeRef } from "../../data/item-ref";

/** A name and a quality that the user stated. The schemas of a configuration add a quality that is left out, and a record is never changed by its check. */
const RefSchema = strictObject({ name: z.string().min(1).regex(/^[^/]+$/), quality: ItemQualitySchema });
export const StatedItemSchema: z.ZodType<ItemRef> = RefSchema;
export const StatedRecipeSchema: z.ZodType<RecipeRef> = RefSchema;
