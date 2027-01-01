import { z } from "zod";
import { strictObject } from "../../config/zod-issues";
import { STATED_ON_BELT } from "../belt/record";
import { isStoppedByCircuit } from "../record/enabled";
import { value } from "../record/fields";
import { FILTER_ROWS } from "../record/filter";
import { recordKind, type RecordOfKind } from "../record/kind";
import { EDITOR_LOADER } from "../record/kinds";
import { StatedItemSchema } from "../record/stated";

export const LOADER = recordKind({
    kind: "loader",
    blueprint: {
        type: value(z.enum(["input", "output"])),
        use_filters: value(z.boolean()),
        filters: FILTER_ROWS,
        filter_mode: value(z.enum(["whitelist", "blacklist"])),
    },
    circuit_set: {
        schema: strictObject({
            enabled: z.literal(true),
            // null: a circuit sets the filters, and the user has not said which ones to calculate with
            filters: z.array(StatedItemSchema).nullable(),
        }).partial(),
        of: circuit => {
            // the import takes no item from an editor loader with any circuit setting, also without a wire
            const enabled = circuit.prototype === EDITOR_LOADER || isStoppedByCircuit(circuit);
            const filters = circuit.wired && circuit.control_behavior.circuit_set_filters === true;
            return enabled || filters ? { ...(enabled && { enabled: true as const }), ...(filters && { filters: null }) } : undefined;
        },
    },
    stated: STATED_ON_BELT,
});
export type LoaderRecord = RecordOfKind<typeof LOADER>;
