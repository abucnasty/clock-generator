/**
 * In what order the inserters that take one product from one machine are served in a tick. The game serves them in one
 * stable local order in the measured intervals: the first takes up to its hand, the next what is left, in the same tick, and the one that
 * took last is not passed over (recorded supercapacitor plant, 59 of 62 decided ticks one way, and on the
 * pentapod egg biochambers, every contested tick one way). Which taker the game puts first is not known from a
 * config, so the start runs (start-dependence.ts) try several orders: "descending" config ids, "ascending",
 * the descending order turned round by `rotation` places in each machine's group, or an order drawn from a seed. The
 * sampled order stays the same for the whole simulation run; this is not a universal native scheduling rule.
 * Sources can have different local priorities. The default is "descending".
 */
type SingleTakerOrder = "descending" | "ascending" | { rotation: number } | { seed: number };
export type TakerOrder = SingleTakerOrder | { source_orders: Readonly<Record<string, SingleTakerOrder>> };

export const DEFAULT_TAKER_ORDER: SingleTakerOrder = "descending";
