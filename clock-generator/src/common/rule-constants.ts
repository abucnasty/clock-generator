// Constants of the game's rules and the engine's checks that the entities' traits read as well as the simulator: kept here,
// with no engine imports, so that the traits do not depend on the crafting modules that use them.

/**
 * Ticks between the clock reaching a value and an inserter acting on its decider (combinator output, then the
 * inserter reading it). An inserter acts in every tick of its window this much later, the first one included.
 */
export const CIRCUIT_LATENCY_TICKS = 2;

/** Items added to the larger of the stack size and machine input limit for a direct drop with no configured margin. */
export const DEFAULT_DIRECT_MACHINE_STOP_MARGIN = 64;

/** The recorded force setups fit four stack inserter hands. Omission represents the legacy margin. */
export function drillStopMarginForResearch(stack_size_bonus: number, bulk_capacity_bonus: number): number | undefined {
    const margin = 4 * (1 + stack_size_bonus + bulk_capacity_bonus);
    return margin === DEFAULT_DIRECT_MACHINE_STOP_MARGIN ? undefined : margin;
}

/**
 * A build whose items spoil is tried only with losses shorter than this share of the shortest spoil time of its items
 * (see lossLimitOf).
 */
export const SPOIL_LIMIT_SHARE = 3 / 4;
