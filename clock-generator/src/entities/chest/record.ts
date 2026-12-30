import { z } from "zod";
import { strictObject } from "../../config/zod-issues";
import { object, rows, value } from "../record/fields";
import { FILTER } from "../record/filter";
import { recordKind, type RecordOfKind } from "../record/kind";

const text = value(z.string()), number = value(z.number()), boolean = value(z.boolean());

/** One item that robots bring. With no `type` it is an item. */
const REQUESTS = rows({ index: number, count: number }, {
    ...FILTER, type: text, import_from: text, request_from: text, max_count: number, minimum_delivery_count: number,
});

/** Each chest that does not move. Only some have requests, and only an infinity chest has `infinity_settings`. */
export const CHEST = recordKind({
    kind: "chest",
    types: ["container", "logistic-container", "infinity-container", "linked-container"],
    blueprint: {
        /** The red bar: the number of slots that are open */
        bar: value(z.number().int().min(0)),
        infinity_settings: object({}, {
            filters: rows({ name: text }, { index: number, quality: text, count: number, mode: text }),
            remove_unfiltered_items: boolean,
        }),
        request_filters: object({}, {
            sections: rows({ index: number }, { active: boolean, group: text, multiplier: number, filters: REQUESTS }),
            trash_not_requested: boolean,
        }),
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
