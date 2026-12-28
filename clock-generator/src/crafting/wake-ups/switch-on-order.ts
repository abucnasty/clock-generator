import type { WatchingInserter } from "./wake-ups-types";

type SwitchOnPlaces = Pick<WatchingInserter, "decider_build_order" | "scheduler_place">;

/** The places of an inserter by which two switched on in one tick are ordered */
export function switchOnPlacesOf({ decider_build_order, scheduler_place }: SwitchOnPlaces): SwitchOnPlaces {
    return { ...(decider_build_order !== undefined && { decider_build_order }), ...(scheduler_place !== undefined && { scheduler_place }) };
}

/** Whether the simulator cannot sort the switch-ons of a tick by their deciders where a clock switches this inserter on in it */
export function leavesUnsorted({ decider_build_order, scheduler_place }: SwitchOnPlaces): boolean {
    return decider_build_order === undefined && scheduler_place !== undefined;
}

/**
 * Whether `own` is updated before `other` at one machine, both switched on in one tick, as the simulator updates them
 * (docs/simulator.md, "When a waiting inserter acts"): the one whose decider was built last first, and in a tick it does not sort by
 * the deciders the one with the later place in its update list's members. On one decider, or where neither order is known, `other` first
 */
export function switchedOnFirst(own: SwitchOnPlaces, other: SwitchOnPlaces, unsorted: boolean): boolean {
    if (own.decider_build_order !== undefined && own.decider_build_order === other.decider_build_order) return false;
    const place = unsorted ? "scheduler_place" : "decider_build_order";
    return (own[place] ?? -1) > (other[place] ?? Infinity);
}
