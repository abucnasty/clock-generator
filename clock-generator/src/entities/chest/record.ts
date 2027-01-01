import { z } from "zod";
import { strictObject } from "../../config/zod-issues";
import { object, rows, value } from "../record/fields";
import { recordKind, type RecordOfKind } from "../record/kind";
import { REQUEST_FILTERS } from "../record/requests";

const text = value(z.string()), number = value(z.number()), boolean = value(z.boolean());

/** Each chest that does not move. Only some have requests, and only an infinity chest has `infinity_settings`. */
export const CHEST = recordKind({
    kind: "chest",
    blueprint: {
        /** The red bar: the number of slots that are open */
        bar: value(z.number().int().min(0)),
        infinity_settings: object({}, {
            filters: rows({ name: text }, { index: number, quality: text, count: number, mode: text }),
            remove_unfiltered_items: boolean,
        }),
        request_filters: REQUEST_FILTERS,
    },
    items: {},
    circuit_set: {
        schema: strictObject({ enabled: z.literal(true), requests: z.literal(true) }).partial(),
        of: ({ control_behavior: { circuit_condition_enabled, set_requests }, wired }) => {
            // the game has another key here than on all other entities
            const enabled = wired && circuit_condition_enabled === true, requests = wired && set_requests === true;
            return enabled || requests ? { ...(enabled && { enabled: true as const }), ...(requests && { requests: true as const }) } : undefined;
        },
    },
    stated: {},
});
export type ChestRecord = RecordOfKind<typeof CHEST>;
