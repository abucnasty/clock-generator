/**
 * The parts of the machines that fill an export belt where an even share is more than one of them can make. The balance
 * (balance.ts) gives every filler an even share, as long as each machine can make its own.
 */
import { isAboveCapacity } from "../../config/setpoint-rate";
import { sameItem, type ItemRef } from "../../data/item-ref";
import Fraction, { fraction, lcm } from "../../data-types/fraction";
import type { GraphEdge } from "../../data-types/planner-graph";
import { fractionOf } from "../../entities/traits/ratio";
import { sourceOf, type FillerView } from "./balance-rings";
import { isConstantSupplyOf, nodeKeyOf } from "./feasibility/demand";

/** The most parts of a cycle's hand that the search for capped shares goes to: more would only lengthen the window cycle */
const MAX_PARTS = 100;

/** The inserters that take the item out of a machine or container and not into a machine, as `outputInsertersOf` counts them */
function outletsOf(view: FillerView, place: string, item: ItemRef): readonly string[] {
    return [...view.edges_of].filter(([entity, edges]) => edges[0].via === "inserter" && sourceOf(view, entity)?.place === place
        && edges.some(edge => sameItem(edge.item, item)) && view.node.get(nodeKeyOf(edges[0].to))?.kind !== "machine").map(([entity]) => entity);
}

/** The items a second that an inserter can bring straight out of a machine: an even part of the main product the machine makes at most */
function machineOutletCapacity(view: FillerView, entity: string, item: ItemRef): Fraction | null {
    const node = view.node.get(sourceOf(view, entity)?.place ?? "");
    const main = node?.kind === "machine" ? node.yield.results.find(it => it.main) : undefined;
    if (node?.kind !== "machine" || main === undefined || !sameItem(main.item, item)) return null;
    return fractionOf(node.production.crafts_per_second).multiply(fractionOf(main.per_craft)).divide(Math.max(1, outletsOf(view, node.key, item).length));
}

/**
 * The items a second that each of the inserters can bring of the item, or null where no machine limits one of them. Out of
 * a container it is an even part of what machines put there. `outlets`: the inserters that share what these bring.
 */
function capacitiesOf(view: FillerView, fillers: readonly string[], item: ItemRef, outlets = 1): readonly Fraction[] | null {
    const capacities: Fraction[] = [];
    for (const filler of fillers) {
        const source = sourceOf(view, filler);
        let capacity = machineOutletCapacity(view, filler, item);
        if (source?.kind === "container" && !isConstantSupplyOf(view.node.get(source.place), item)) {
            const into: readonly GraphEdge[] = (view.into.get(source.place) ?? []).filter(edge => sameItem(edge.item, item));
            const parts = into.map(edge => edge.via === "inserter" ? machineOutletCapacity(view, edge.entity, item) : null);
            if (parts.length > 0 && parts.every(part => part !== null)) {
                capacity = parts.reduce((sum, part) => sum.add(part), fraction(0)).divide(Math.max(1, outletsOf(view, source.place, item).length));
            }
        }
        if (capacity === null) return null;
        capacities.push(capacity.divide(outlets));
    }
    return capacities;
}

/**
 * `items` a cycle shared among fillers with these hands, in hands, none above its capacity in items a cycle: even but for
 * the fillers that cannot make an even share, in the largest parts of a hand that fit. Null where the even shares fit, or
 * where no shares do.
 */
export function cappedShares(items: Fraction, hands: readonly number[], capacities: readonly Fraction[]): Fraction[] | null {
    const even = items.divide(hands.length).toDecimal();
    if (!capacities.some(capacity => isAboveCapacity(even, capacity.toDecimal()))) return null;
    const unit = hands.reduce(lcm);
    const needed = items.divide(unit);
    for (let times = 1; times <= MAX_PARTS; times++) {
        const parts = needed.get_denominator * times;
        let left = needed.get_numerator * times;
        if (!Number.isSafeInteger(parts) || !Number.isSafeInteger(left)) return null;
        // the rounding of the capacity counts as room, as everywhere a rate is held against a capacity
        const room = capacities.map(capacity => Math.floor(capacity.toDecimal() / unit * parts * (1 + 1e-9)));
        if (room.reduce((sum, it) => sum + it, 0) < left) continue;
        const shares = room.map(() => 0);
        let open = room.map((_, at) => at);
        for (;;) {
            const level = Math.floor(left / open.length);
            const full = open.filter(at => room[at] <= level);
            if (full.length === 0) {
                open.forEach((at, place) => { shares[at] = level + (place < left - level * open.length ? 1 : 0); });
                break;
            }
            for (const at of full) {
                shares[at] = room[at];
                left -= room[at];
            }
            open = open.filter(at => !full.includes(at));
            if (open.length === 0) break;
        }
        return shares.map((share, at) => fraction(share, parts).multiply(unit).divide(hands[at]));
    }
    return null;
}

/**
 * The hands a cycle of each filler of an export belt, or of a container that an export belt is filled from, where a machine
 * cannot make an even share; else null. `from`: the container, whose outlets each ask for their own part.
 */
export function cappedFillerShares(
    view: FillerView, fillers: readonly string[], item: ItemRef, items: Fraction, cycle_ticks: Fraction,
    handOf: (filler: string) => number, from?: string,
): ReadonlyMap<string, Fraction> | null {
    const capacities = fillers.length < 2 ? null : capacitiesOf(view, fillers, item, from === undefined ? 1 : Math.max(1, outletsOf(view, from, item).length));
    const shares = capacities && cappedShares(items, fillers.map(handOf), capacities.map(it => it.multiply(cycle_ticks).divide(60)));
    return shares && new Map(fillers.map((filler, at) => [filler, shares[at]]));
}
