import { z } from "zod";
import { FrontEndSupplySchema } from "../../config/pickup-capture";
import { EnableControlOverrideConfigSchema } from "../../config/schema-entities";
import { strictObject } from "../../config/zod-issues";
import { isStoppedByCircuit } from "../record/enabled";
import { value } from "../record/fields";
import { FILTER_ROWS } from "../record/filter";
import { recordKind, type RecordOfKind } from "../record/kind";
import { StatedItemSchema } from "../record/stated";

export const INSERTER = recordKind({
    kind: "inserter",
    types: ["inserter"],
    blueprint: {
        use_filters: value(z.boolean()),
        /** Kept also where `use_filters` is off */
        filters: FILTER_ROWS,
        filter_mode: value(z.enum(["whitelist", "blacklist"])),
        spoil_priority: value(z.enum(["spoiled-first", "fresh-first"])),
        /** The hand size */
        override_stack_size: value(z.number().int().min(0)),
    },
    items: {},
    circuit_set: {
        schema: strictObject({
            enabled: z.literal(true),
            // null: a circuit sets the filters, and the user has not said which ones to calculate with. An empty list is an answer: no filter.
            filters: z.array(StatedItemSchema).nullable(),
            override_stack_size: z.literal(true),
        }).partial(),
        of: circuit => {
            const { control_behavior: { circuit_set_filters, circuit_set_stack_size }, wired } = circuit;
            const enabled = isStoppedByCircuit(circuit), stack_size = wired && circuit_set_stack_size === true;
            // the import counts this flag also without a wire
            const filters = circuit_set_filters === true;
            return enabled || filters || stack_size
                ? { ...(enabled && { enabled: true as const }), ...(filters && { filters: null }), ...(stack_size && { override_stack_size: true as const }) }
                : undefined;
        },
    },
    stated: {
        front_end_supply: FrontEndSupplySchema,
        overrides: strictObject({ enable_control: EnableControlOverrideConfigSchema }).partial(),
    },
});
export type InserterRecord = RecordOfKind<typeof INSERTER>;
