import { z } from "zod";
import { BeltFlowDirectionConfigSchema, ExportBeltLaneConfigSchema } from "../../config/schema";
import { strictObject } from "../../config/zod-issues";
import { ENABLED_BY_CIRCUIT } from "../record/enabled";
import { recordKind, type RecordOfKind } from "../record/kind";
import { StatedItemSchema } from "../record/stated";

const { supply_rate, sharing, stack_size, consumption_per_second } = ExportBeltLaneConfigSchema.shape;

const LaneSchema = strictObject({
    /** `null` for a lane that the user stated to be empty */
    item: StatedItemSchema.nullable(),
    supply_rate,
    lane_end: z.enum(["dead_end", "infinite", "unknown"]),
    sharing,
    stack_size,
    secondary_setpoint: consumption_per_second,
}).partial();

/** What the user states on one tile and means for the whole belt. On a splitter it is only about the splitter. */
export const STATED_ON_BELT = {
    flow_direction: BeltFlowDirectionConfigSchema,
    /** By the number of the lane, as the game counts them */
    lanes: strictObject({ 1: LaneSchema, 2: LaneSchema }).partial(),
};

export const BELT = recordKind({
    kind: "belt",
    types: ["transport-belt"],
    blueprint: {},
    circuit_set: ENABLED_BY_CIRCUIT,
    stated: STATED_ON_BELT,
});
export type BeltRecord = RecordOfKind<typeof BELT>;
