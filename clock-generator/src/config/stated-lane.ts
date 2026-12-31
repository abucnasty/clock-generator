import type { LaneEnd } from "../entities/traits/lane-facts";

/**
 * What a lane of the config states of its end. A secondary setpoint gives the lane an infinite end, and "unknown" is an end
 * that the config states as not known. A lane of which nothing says how it ends is "not_stated": each reader has its own
 * end for that lane.
 */
export type StatedEnd = "not_stated" | LaneEnd["kind"] | "secondary_setpoint";

/** A lane as the config writes it, or as a draft of the page has it */
interface LaneRow {
    /** null for an empty lane. A draft can leave the member out, and that lane is not an empty one. */
    readonly ingredient?: unknown;
    readonly lane_end?: { readonly kind: LaneEnd["kind"] };
    readonly consumption_per_second?: number;
}

/** The items a second that consumers outside the config take off the lane, where it states them */
export const secondarySetpointOf = (row: LaneRow): number | undefined => row.consumption_per_second;

/** The end a lane states. The schema refuses a lane with both an end and a secondary setpoint; in a draft the end counts. */
export function statedEndOf(row: LaneRow): StatedEnd {
    if (row.lane_end !== undefined) return row.lane_end.kind;
    return secondarySetpointOf(row) === undefined ? "not_stated" : "secondary_setpoint";
}

/** The lane whose end lane `index` of a belt has: an empty lane that states none has the end of a lane beside it with an item */
export function endGiverOf(lanes: readonly LaneRow[], index: number): number {
    const lane = lanes[index];
    const other = lanes[1 - index];
    return lane.ingredient === null && statedEndOf(lane) === "not_stated" && other !== undefined && other.ingredient !== null ? 1 - index : index;
}
