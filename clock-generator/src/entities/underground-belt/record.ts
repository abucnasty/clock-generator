import { z } from "zod";
import { STATED_ON_BELT } from "../belt/record";
import { value } from "../record/fields";
import { recordKind, type RecordOfKind } from "../record/kind";

export const UNDERGROUND_BELT = recordKind({
    kind: "underground-belt",
    types: ["underground-belt"],
    blueprint: { type: value(z.enum(["input", "output"])) },
    stated: {
        ...STATED_ON_BELT,
        /** What becomes of the items at an entrance that has no exit */
        output_end: z.enum(["drain", "shut"]),
    },
});
export type UndergroundBeltRecord = RecordOfKind<typeof UNDERGROUND_BELT>;
