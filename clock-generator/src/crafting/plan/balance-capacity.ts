/**
 * The parts of the machines that fill an export belt where an even share is more than one of them can make. The balance
 * (balance.ts) gives every filler an even share, as long as each machine can make its own.
 */
import { isAboveCapacity } from "../../config/setpoint-rate";
import { sameItem, type ItemRef } from "../../data/item-ref";
import Fraction, { fraction, lcm } from "../../data-types/fraction";
import { fractionOf } from "../../entities/traits/ratio";
import { sourceOf, type FillerView } from "./balance-rings";
import { isConstantSupplyOf, nodeKeyOf } from "./feasibility/demand";

/** The most parts of a cycle's hand that the search for capped shares goes to: more would only lengthen the window cycle */
const MAX_PARTS = 100;
/** The most parts that it goes to for shares that leave every machine some room: a clock for a machine that never rests is harder to find */
const MAX_PARTS_FOR_ROOM = 8;

/** The inserters that take the item out of a machine or container and not into a machine, as `outputInsertersOf` counts them */
function outletsOf(view: FillerView, place: string, item: ItemRef): readonly string[] {
    return [...view.edges_of].filter(([entity, edges]) => edges[0].via === "inserter" && sourceOf(view, entity)?.place === place
        && edges.some(edge => sameItem(edge.item, item)) && view.node.get(nodeKeyOf(edges[0].to))?.kind !== "machine").map(([entity]) => entity);
}

/** What an export pass has to share out: the cycle, and what it has asked of each machine so far, in items a cycle */
export interface ExportPass {
    readonly cycle_ticks: Fraction;
    readonly asked: ReadonlyMap<string, Fraction>;
}

/** What an inserter can bring of an item a cycle at most */
interface Supply {
    /** An even part, among its inserters, of what each machine behind it makes */
    readonly part: Fraction;
    /** What the machines behind it can still make beside what the export belts already ask */
    readonly left: Fraction;
}

/** The supply of an inserter that takes an item straight out of a machine that makes it as its main product; else null */
function machineSupply(view: FillerView, entity: string, item: ItemRef, { cycle_ticks, asked }: ExportPass): Supply & { machine: string } | null {
    const node = view.node.get(sourceOf(view, entity)?.place ?? "");
    const main = node?.kind === "machine" ? node.yield.results.find(it => it.main) : undefined;
    if (node?.kind !== "machine" || main === undefined || !sameItem(main.item, item)) return null;
    const all = fractionOf(node.production.crafts_per_second).multiply(fractionOf(main.per_craft)).multiply(cycle_ticks).divide(60);
    return { machine: node.key, part: all.divide(Math.max(1, outletsOf(view, node.key, item).length)), left: all.subtract(asked.get(node.key) ?? 0).max(0) };
}

/** The supply of an inserter out of a machine, or out of a container that machines alone fill, each straight; else null */
function supplyOf(view: FillerView, filler: string, item: ItemRef, pass: ExportPass): Supply | null {
    const source = sourceOf(view, filler);
    if (source?.kind !== "container") return machineSupply(view, filler, item, pass);
    if (isConstantSupplyOf(view.node.get(source.place), item)) return null;
    const left = new Map<string, Fraction>();
    let part = fraction(0);
    for (const edge of (view.into.get(source.place) ?? []).filter(it => sameItem(it.item, item))) {
        const supply = edge.via === "inserter" ? machineSupply(view, edge.entity, item, pass) : null;
        if (supply === null) return null;
        part = part.add(supply.part);
        left.set(supply.machine, supply.left);
    }
    if (left.size === 0) return null;
    return { part: part.divide(Math.max(1, outletsOf(view, source.place, item).length)), left: [...left.values()].reduce((sum, it) => sum.add(it)) };
}

/**
 * `items` a cycle shared among fillers with these hands, in hands, none above its capacity in items a cycle: even but for
 * the fillers that cannot make an even share, in the largest parts of a hand that fit, without
 * a filler at its capacity where few parts do that. "even" where the even shares fit, and
 * null where no shares do.
 */
export function cappedShares(items: Fraction, hands: readonly number[], capacities: readonly Fraction[]): Fraction[] | "even" | null {
    const even = items.divide(hands.length).toDecimal();
    if (!capacities.some(capacity => isAboveCapacity(even, capacity.toDecimal()))) return "even";
    const unit = hands.reduce(lcm);
    const needed = items.divide(unit);
    const tries = [...Array.from({ length: MAX_PARTS_FOR_ROOM }, (_, at) => ({ times: at + 1, full: false })),
        ...Array.from({ length: MAX_PARTS }, (_, at) => ({ times: at + 1, full: true }))];
    for (const { times, full: may_be_full } of tries) {
        const parts = needed.get_denominator * times;
        let left = needed.get_numerator * times;
        if (!Number.isSafeInteger(parts) || !Number.isSafeInteger(left)) return null;
        // the rounding of the capacity counts as room, as everywhere a rate is held against a capacity
        const room = capacities.map(capacity => {
            const most = capacity.toDecimal() / unit * parts;
            return may_be_full ? Math.floor(most * (1 + 1e-9)) : Math.max(0, Math.ceil(most * (1 - 1e-9)) - 1);
        });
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
 * cannot make an even share; else null. Each machine first keeps the parts of its other inserters for their own belts. Where
 * that is too little, it gives all it has left. `from`: the container, whose outlets each ask for their own part.
 */
export function cappedFillerShares(
    view: FillerView, fillers: readonly string[], item: ItemRef, items: Fraction, pass: ExportPass, handOf: (filler: string) => number, from?: string,
): ReadonlyMap<string, Fraction> | null {
    if (fillers.length < 2) return null;
    const supplies = fillers.map(filler => supplyOf(view, filler, item, pass));
    if (!supplies.every(it => it !== null)) return null;
    const outlets = from === undefined ? 1 : Math.max(1, outletsOf(view, from, item).length);
    const places = fillers.map(filler => sourceOf(view, filler)?.place);
    const hands = fillers.map(handOf);
    const shares = cappedShares(items, hands, supplies.map(({ part, left }) => part.divide(outlets).min(left)))
        ?? cappedShares(items, hands, supplies.map(({ left }, at) => left.divide(places.filter(it => it === places[at]).length)));
    return shares === null || shares === "even" ? null : new Map(fillers.map((filler, at) => [filler, shares[at]]));
}
