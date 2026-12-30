import { z } from "zod";
import { SlotContentConfigSchema } from "../../config/schema";
import { object, value } from "../record/fields";
import { FILTER_ROWS } from "../record/filter";
import { recordKind, type RecordOfKind } from "../record/kind";

const INVENTORY = object({}, { bar: value(z.number().int().min(0)), filters: FILTER_ROWS });

/** A car, a tank or a cargo wagon, which a build uses as a chest */
export const VEHICLE = recordKind({
    kind: "vehicle",
    types: ["car", "cargo-wagon"],
    blueprint: {
        orientation: value(z.number()),
        /** The slots of a wagon */
        inventory: INVENTORY,
        /** The slots of a car or a tank */
        trunk_inventory: INVENTORY,
    },
    items: {},
    stated: {
        /** What it holds at the start, by slot */
        contents: z.array(SlotContentConfigSchema),
    },
});
export type VehicleRecord = RecordOfKind<typeof VEHICLE>;
