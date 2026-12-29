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
 * Whether `own` is updated before `other` at one machine or container, both switched on in one tick, as the simulator updates them
 * (docs/simulator.md, "When a waiting inserter acts"): the one wired last first, and in a tick it does not sort by the
 * wires, or of two with one place there, the one with the later place in its update list's members. Where neither order is known, `other` first
 */
export function switchedOnFirst(own: SwitchOnPlaces, other: SwitchOnPlaces, unsorted: boolean): boolean {
    const one_place = own.decider_build_order !== undefined && own.decider_build_order === other.decider_build_order;
    const place = unsorted || one_place ? "scheduler_place" : "decider_build_order";
    return (own[place] ?? -1) > (other[place] ?? Infinity);
}
