import { z } from "zod";
import { strictObject } from "../../config/zod-issues";
import { STATED_ON_BELT } from "../belt/record";
import { object, value } from "../record/fields";
import { FILTER } from "../record/filter";
import { recordKind, type RecordOfKind } from "../record/kind";

const PRIORITY = value(z.enum(["left", "right", "none"]));

export const SPLITTER = recordKind({
    kind: "splitter",
    types: ["splitter"],
    blueprint: { input_priority: PRIORITY, output_priority: PRIORITY, filter: object({}, FILTER) },
    circuit_set: {
        schema: strictObject({ filter: z.literal(true), input_priority: z.literal(true).optional(), output_priority: z.literal(true).optional() }),
        // the import counts on no filter where a splitter has any circuit, so `filter` is always there
        of: ({ control_behavior: { set_input_side, set_output_side }, wired }) => wired ? {
            filter: true as const,
            ...(set_input_side === true && { input_priority: true as const }),
            ...(set_output_side === true && { output_priority: true as const }),
        } : undefined,
    },
    stated: STATED_ON_BELT,
});
export type SplitterRecord = RecordOfKind<typeof SPLITTER>;
