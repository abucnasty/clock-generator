/**
 * An inserter that puts the lane's items onto it from a chest that never runs out (a feeder): where it puts them down, and
 * how its arm moves. It is never disabled by a clock: it runs as the game runs an unwired inserter.
 */
export interface SharedLaneFeeder {
    /** Its drop spot, the middle of its belt tile, in tiles from the lane's entry along the flow */
    readonly spot_tiles: number;
    /** Items in a full hand (`effectiveHandSize`) */
    readonly hand_items: number;
    /** Items it puts down at once on the lane (`beltDropSize`), or what is left in its hand where that is less */
    readonly drop_items: number;
    /** Ticks the arm turns each way between the chest and the belt */
    readonly rotation_ticks: number;
    /** Ticks it takes to pick a hand up from the chest */
    readonly pickup_ticks: number;
}
