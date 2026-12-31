import { z } from "zod";
import { SlotContentConfigSchema } from "../../config/schema";
import { object, value } from "../record/fields";
import { FILTER_ROWS } from "../record/filter";
import { recordKind, type RecordOfKind } from "../record/kind";
import { REQUEST_FILTERS } from "../record/requests";

const INVENTORY = object({}, { bar: value(z.number().int().min(0)), filters: FILTER_ROWS });

/** A car, a tank or a cargo wagon, which a build uses as a chest */
export const VEHICLE = recordKind({
    kind: "vehicle",
    blueprint: {
        orientation: value(z.number()),
        /** The slots of a wagon */
        inventory: INVENTORY,
        /** The slots of a car or a tank */
        trunk_inventory: INVENTORY,
        /** Of a tank. The import compares it to find where the next copy stands. */
        request_filters: REQUEST_FILTERS,
    },
    items: {},
    stated: {
        /** What it holds at the start, by slot */
        contents: z.array(SlotContentConfigSchema),
    },
});
export type VehicleRecord = RecordOfKind<typeof VEHICLE>;
