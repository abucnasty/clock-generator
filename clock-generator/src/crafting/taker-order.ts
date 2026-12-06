/**
 * In what order the inserters that take one product from one machine are served in a tick. The game serves them in one
 * stable local order in the measured intervals: the first takes up to its hand, the next what is left, in the same tick, and the one that
 * took last is not passed over (recorded on the #100 supercapacitor plant, 59 of 62 decided ticks one way, and on the
 * pentapod egg biochambers of #90, every contested tick one way). Which taker the game puts first is not known from a
 * config, so a clock is checked under several orders (`takerOrdersToCheck`, `otherTakerOrdersOf` in trial.ts): "descending" config ids, "ascending",
 * the descending order turned round by `rotation` places in each machine's group, or an order drawn from a seed. The
 * sampled order stays the same for the whole simulation run; this is not a universal native scheduling rule.
 * Sources can have different local priorities. The default is "descending".
 */
type SingleTakerOrder = "descending" | "ascending" | { rotation: number } | { seed: number };
export type TakerOrder = SingleTakerOrder | { source_orders: Readonly<Record<string, SingleTakerOrder>> };

export const DEFAULT_TAKER_ORDER: SingleTakerOrder = "descending";

/**
 * The orders a clock is checked under where `takers` inserters at most take one product from one machine: the default
 * alone where no machine has two, both ways round where the most is two, and where it is more, the descending order
 * and each of its rotations, so that every taker of a group is served first once and last once (two orders would leave
 * the middle ones never first nor last). For multiple contested sources, independentTakerOrdersToCheck adds one-source-at-a-time checks.
 */
export function takerOrdersToCheck(takers: number): SingleTakerOrder[] {
    if (takers < 2) return [DEFAULT_TAKER_ORDER];
    if (takers === 2) return ["descending", "ascending"];
    return [DEFAULT_TAKER_ORDER, ...Array.from({ length: takers - 1 }, (_, index) => ({ rotation: index + 1 }))];
}

/**
 * The existing global orders plus changing one contested source at a time. This adds independent mixed orders without
 * multiplying every source's choices: the circuit export build has up to 512 combinations before its windows are considered.
 * Joint changes of several sources are not exhausted; this is a strict extension of the existing sampled-order gate.
 */
export function independentTakerOrdersToCheck(sources: readonly { id: string; size: number; contested: number }[]): TakerOrder[] {
    const groups = sources.filter(it => it.contested > 1);
    if (groups.length === 0) return [DEFAULT_TAKER_ORDER];
    const together = Math.max(...groups.map(it => it.contested));
    const size = Math.max(...groups.filter(it => it.contested >= 3).map(it => it.size), 0);
    const global = takerOrdersToCheck(together >= 3 ? size : together);
    if (groups.length === 1) return global;
    const local = groups.flatMap(source => takerOrdersToCheck(source.contested >= 3 ? source.size : 2).slice(1)
        .map(order => ({source_orders: {[source.id]: order}})));
    return [...global, ...local];
}

/** How an order is named in a line of the generator: "descending", "ascending", "rotated by 2", "drawn from seed 1" */
export function takerOrderName(order: TakerOrder): string {
    if (typeof order === "string") return order;
    if ("source_orders" in order) return `source orders ${JSON.stringify(order.source_orders)}`;
    return "rotation" in order ? `rotated by ${order.rotation}` : `drawn from seed ${order.seed}`;
}
