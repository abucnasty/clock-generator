import { z } from "zod";
import { ENABLED_BY_CIRCUIT } from "../record/enabled";
import { object, value } from "../record/fields";
import { recordKind, type RecordOfKind } from "../record/kind";

/** Pipes, tanks and pumps. An infinity pipe has settings, and only a pump can be stopped by a circuit. */
export const FLUID = recordKind({
    kind: "fluid",
    types: ["pipe", "pipe-to-ground", "storage-tank", "pump", "infinity-pipe"],
    blueprint: {
        infinity_settings: object({}, {
            name: value(z.string()),
            mode: value(z.string()),
            percentage: value(z.number().min(0)),
            temperature: value(z.number()),
        }),
    },
    circuit_set: ENABLED_BY_CIRCUIT,
    stated: {},
});
export type FluidRecord = RecordOfKind<typeof FLUID>;
