/** The fields that the record of every kind has. `entity_number`, `kind` and `prototype` stand beside them (kind.ts). */
import { z } from "zod";
import { object, value, type NeededValues, type StatedValues, type BlueprintRest } from "./fields";

/** The highest number that a build stores, far below where whole numbers end */
export const HIGHEST_ROW_NUMBER = 1_000_000;

export const RowNumberSchema = z.number().int().positive().max(HIGHEST_ROW_NUMBER);

/** What the game writes for every entity, but for its `name`, which is the `prototype` of the record */
export const COMMON_NEEDED = {
    entity_number: value(z.number().int()),
    position: object({ x: value(z.number()), y: value(z.number()) }, {}),
};
export const COMMON_STATED = {
    direction: value(z.number().int().min(0).max(15)),
    mirror: value(z.boolean()),
    quality: value(z.string()),
};

export type CommonRecord = NeededValues<typeof COMMON_NEEDED> & StatedValues<typeof COMMON_STATED> & {
    kind: string;
    prototype: string;
    /** The number in "Machine 1" */
    number?: number;
    blueprint_rest?: BlueprintRest;
};
