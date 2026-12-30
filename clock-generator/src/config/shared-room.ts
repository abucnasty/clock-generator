import { ItemSet, type ItemRef } from "../data/item-ref";

/** The room of a container: what any item can take, and what is kept for one item */
export interface ContainerRoom {
    /** Whether any item can take some of the room: a free slot of a car, tank or cargo wagon, the lift weight of a rocket silo */
    free: boolean;
    /** The items with room that no other item can take, such as a filtered slot */
    kept_for: readonly ItemRef[];
}

/** The items of one container that share its room */
export interface SharedRoom {
    /** The items that can fill the room that any item can take */
    can_fill: ItemRef[];
    /** Those that have no room once another item fills it */
    without_room: ItemRef[];
}

/**
 * Which of the items that get into a container (each different) can fill it, and which of them then have no room: the one
 * rule for a car, a tank, a cargo wagon and a rocket silo. Null where no item can shut another out: fewer than two items, no
 * room that any item can take, or room of its own for each item. It reads the room only: whether an item does fill it
 * depends on what takes the items out.
 */
export function sharedRoomOf(items: readonly ItemRef[], { free, kept_for }: ContainerRoom): SharedRoom | null {
    const kept = new ItemSet(kept_for);
    const without_room = items.filter(item => !kept.has(item));
    return items.length < 2 || !free || without_room.length === 0 ? null : { can_fill: [...items], without_room };
}
