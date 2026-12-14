// Small integer codes for what a component keeps in a tick, one to one with the strings of state/entity-status.ts.
// Histories, the UI, the recorder comparison and the digest keep the strings (P4 decision D3): a code maps to its string
// where an observer records it. The codes of a recorded history are another table (state/status-codes.ts).

/** A machine's crafting status, named after `defines.entity_status` of the game's runtime API */
export const CraftingStatus = {
    WORKING: 0,
    ITEM_INGREDIENT_SHORTAGE: 1,
    FULL_OUTPUT: 2,
    NO_FUEL: 3,
} as const;
export type CraftingStatus = typeof CraftingStatus[keyof typeof CraftingStatus];

/**
 * A drill's status, named after `defines.entity_status`. The game also shows `waiting_for_space_in_destination` while a
 * drill holds an item it could not drop yet; that is not a status the drill's ticks go by, so it is derived from what
 * the drill holds where its Factorio state is made (`factorioDrillState`).
 */
export const DrillStatusCode = {
    WORKING: 0,
    DISABLED_BY_CONTROL_BEHAVIOR: 1,
} as const;
export type DrillStatusCode = typeof DrillStatusCode[keyof typeof DrillStatusCode];

/**
 * An inserter's phase. Not a game status: the game's status of an inserter is derived from the phase, the hand and
 * the sink (`factorioInserterState`).
 */
export const InserterPhase = {
    IDLE: 0,
    PICKUP: 1,
    SWING: 2,
    DROP: 3,
    TARGET_FULL: 4,
    WAITING_FOR_SINK: 5,
    DISABLED: 6,
} as const;
export type InserterPhase = typeof InserterPhase[keyof typeof InserterPhase];
