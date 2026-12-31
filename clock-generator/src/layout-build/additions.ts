/** What a build states beside its blueprint, by entity number, as the import and its rows take it. A record holds the same (stored-build/statements.ts). */
import type { BuildHead } from "../build/head";
import type { StatedOfBelt, StatedOfEntity, StatedOfLane } from "../build/edits/places";
import type { ConfigOverrides } from "../config/schema";
import type { ImportList } from "../import/outcome";

export type EntityAddition = Partial<StatedOfEntity>;
export type LaneAddition = Partial<StatedOfLane>;
export interface BeltAddition { flow_direction?: StatedOfBelt["flow_direction"]; lane_1?: LaneAddition; lane_2?: LaneAddition }

/** All that a build states beside its blueprint */
export interface BuildStatements extends Pick<BuildHead, "name" | "setpoint" | "research" | "section"> {
    /** By the names of a configuration */
    advanced?: Pick<ConfigOverrides, "terminal_swing_count" | "search_for_fewer_wake_ups" | "judged_start">;
    additions?: { entities?: Record<number, EntityAddition>; belts?: Record<number, BeltAddition> };
    /** The number of the row of an entity, by the list that it is in */
    numbers?: Partial<Record<ImportList, Record<number, number>>>;
}
