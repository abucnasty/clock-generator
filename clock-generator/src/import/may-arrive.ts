import { ItemMap, ItemSet, type ItemRef } from '../data/item-ref';
import { pushTo } from '../common/group-by';
import { PHYSICAL_LANES, laneKey } from './flows-helpers';
import type { FlowInserter, FlowsSolveContext } from './flows-lanes';

/** What one run of the fixed point knows when it asks. */
export interface Known {
    /** The furnaces with no recipe yet */
    undecided: ReadonlySet<number>;
    /** The belt-fed infinity chests whose item is not settled yet, with what is in them so far */
    unsettled: ReadonlyMap<number, ItemSet>;
    /** What the filters that were used as a hint said, by inserter */
    hints: ReadonlyMap<number, ItemSet>;
    /** The ores that drills put straight into a furnace and that it can smelt */
    drilled: ReadonlyMap<number, ItemSet>;
    /** What an inserter's source gives, with `more` there beside what was found; null where nothing is there */
    sourceItems: (ins: FlowInserter, more?: ItemSet) => ItemSet | null;
    /** What an inserter can carry of these items */
    carried: (ins: FlowInserter, given: ItemSet | null) => ItemSet | null;
}

/** Items by entity. The mark of an item says what it depends on, one bit for each thing; 0 for nothing. */
type Marked = Map<number, ItemMap<bigint>>;

interface Run {
    /** What comes to a belt piece or a chest beside what was found there, and what a furnace with no recipe could make */
    at: Marked;
    /** What is offered to each furnace with no recipe */
    offered: Marked;
}

interface RunOptions {
    /** The inserters that bring all that their filters name */
    naming?: ReadonlySet<number>;
    /** What a furnace makes of an item that is offered to it. Without this, no furnace makes anything. */
    make?: (n: number, item: ItemRef, mark: bigint) => Iterable<[ItemRef, bigint]>;
    /** Items that are there from the start */
    start?: Iterable<[number, ItemRef, bigint]>;
    /** The mark of an item that comes on two ways */
    join?: (a: bigint, b: bigint) => bigint;
}

const NOTHING: ReadonlySet<number> = new Set();

/** Makes a value when it is first asked for */
function onDemand<T extends object>(make: () => T): () => T {
    let made: T | undefined;
    return () => (made ??= make());
}

/** Whether an item offered to a furnace counts as its input: a recipe of the furnace takes it. One that it could only burn does not count. */
export function countsForFurnace({ world, furnaceRecipes }: FlowsSolveContext, n: number, item: ItemRef): boolean {
    return furnaceRecipes(world.entity(n)!.name, item).length > 0;
}

/**
 * What may still arrive while furnaces have no recipe and filters are unused. `inHand` and `atFurnace` only hold a
 * decision back. `hints` gives what a filter says of its source: the solver takes that as what the inserter carries, and
 * it stays. Each question is answered for the state at hand, so the order of the inserters has no part in it.
 * An answer says what is on its lane: what an inserter that `stops` there only may bring does not come to it.
 */
export function mayArrive(ctx: FlowsSolveContext, known: Known, stops: (ins: FlowInserter) => boolean = () => false) {
    const { world, inserters, smeltsTo, couldMake, whitelist, fillsChest, dropPieces, dropPiecesToAnswers, downstream, outside_paths, unproven_lanes, line_of_piece } = ctx;
    const { undecided, unsettled, hints, drilled, sourceItems, carried } = known;

    const sourceOf = (ins: FlowInserter): number => ins.source?.entity_number ?? 0;
    const takers = new Map<number, FlowInserter[]>();
    for (const ins of inserters) pushTo(takers, sourceOf(ins), ins);
    const found = new Map(inserters.map(ins => [ins.n, sourceItems(ins)]));
    /** What was found at an inserter's source, or what its filter said of it */
    const first = (ins: FlowInserter): ItemSet | null => found.get(ins.n) ?? hints.get(ins.n) ?? null;
    /** What is at an inserter's source in a run: null for nothing */
    const given = (ins: FlowInserter, { at }: Pick<Run, "at">): ItemSet | null => {
        const n = sourceOf(ins), more = at.get(n);
        if (more === undefined) return first(ins);
        const there = new ItemSet(more.keys());
        return new ItemSet([...(unsettled.has(n) || undecided.has(n) ? there : sourceItems(ins, there) ?? []), ...(first(ins) ?? [])]);
    };
    /** Lets items go on until nothing new arrives */
    const spread = ({ naming = NOTHING, make = () => [], start = [], join = (a, b) => a & b }: RunOptions = {}): Run => {
        const at: Marked = new Map(), offered: Marked = new Map();
        const todo = new Set(inserters);
        /** Whether this item, or its mark, is new there */
        const add = (places: Marked, n: number, item: ItemRef, mark: bigint): boolean => {
            const there = places.get(n) ?? new ItemMap<bigint>();
            const before = there.get(item), after = before === undefined ? mark : join(before, mark);
            if (after === before) return false;
            places.set(n, there.set(item, after));
            return true;
        };
        const bring = (n: number, item: ItemRef, mark: bigint) => {
            if (add(at, n, item, mark)) for (const ins of takers.get(n) ?? []) todo.add(ins);
        };
        const offer = (n: number, item: ItemRef, mark: bigint) => {
            if (add(offered, n, item, mark)) for (const [product, its_mark] of make(n, item, mark)) bring(n, product, its_mark);
        };
        for (const [n, items] of unsettled) for (const item of items) bring(n, item, 0n);
        for (const [n, ores] of drilled) if (undecided.has(n)) for (const ore of ores) offer(n, ore, 0n);
        for (const [n, item, mark] of start) bring(n, item, mark);
        // an inserter that gets something new comes back to the end of this set
        for (const ins of todo) {
            todo.delete(ins);
            if (ins.sink === null) continue;
            const n = ins.sink.entity_number, names = naming.has(ins.n);
            for (const item of carried(ins, names ? whitelist(ins.n) : given(ins, { at })) ?? []) {
                const mark = names || first(ins)?.has(item) ? 0n : at.get(sourceOf(ins))?.get(item) ?? 0n;
                if (ins.sink.target === "belt") for (const piece of (stops(ins) ? dropPiecesToAnswers : dropPieces)(ins.n, item)) bring(piece, item, mark);
                else if (fillsChest(n) || unsettled.has(n)) bring(n, item, mark);
                else if (undecided.has(n) && countsForFurnace(ctx, n, item)) offer(n, item, mark);
            }
        }
        return { at, offered };
    };
    /** What a furnace makes of an item, a set for each recipe */
    const productsOf = (n: number, item: ItemRef): readonly ItemSet[] => smeltsTo(world.entity(n)!.name, item);

    /** Whether a belt from outside the blueprint may bring items to an inserter's source */
    const fromOutside = (ins: FlowInserter): boolean => ins.source?.target === "belt" && PHYSICAL_LANES.some(l =>
        unproven_lanes.has(laneKey(ins.source!.entity_number, l)) || outside_paths.has(`lane-item:${line_of_piece.get(ins.source!.entity_number)}:${l}`));
    /** The inserters whose filter could stand in for a source where nothing is known yet. What a furnace makes follows from its recipe alone. */
    const unused = inserters.filter(ins => ins.sink !== null && whitelist(ins.n) !== null && !hints.has(ins.n) && !undecided.has(sourceOf(ins))
        && carried(ins, null) === null && (unsettled.has(sourceOf(ins)) || found.get(ins.n) === null));
    const bits = new Map([...undecided].map((n, i) => [n, 1n << BigInt(i)]));
    /** Each product depends on the furnace that makes it, and on all that its input depends on */
    const make: RunOptions["make"] = (n, item, mark) =>
        productsOf(n, item).flatMap(products => [...products].map((product): [ItemRef, bigint] => [product, mark | bits.get(n)!]));
    /** What arrives whatever the furnaces with no recipe make */
    const sure = onDemand(() => spread());
    /** Where something arrives for sure, a filter only lets part of it through, or nothing. The others here may still name what arrives. */
    const naming = onDemand((): ReadonlySet<number> => {
        const numbers = (arms: readonly FlowInserter[]) => new Set(arms.map(ins => ins.n));
        const open = unused.filter(ins => given(ins, sure()) === null);
        if (open.length === 0) return NOTHING;
        const most = spread({ naming: numbers(open), make });
        // a furnace that surely gets something also brings something, where each of its recipes does: a bit for each recipe
        const start: [number, ItemRef, bigint][] = [], recipes: bigint[] = [];
        let next = 1n;
        for (const n of sure().offered.keys()) {
            let all = 0n;
            for (const item of most.offered.get(n)?.keys() ?? []) for (const products of productsOf(n, item)) {
                for (const product of products) start.push([n, product, next]);
                all |= next;
                next <<= 1n;
            }
            if (all !== 0n) recipes.push(all);
        }
        const { at } = spread({ start, join: (a, b) => a | b });
        return numbers(open.filter(ins => {
            const brought = [...(at.get(sourceOf(ins))?.values() ?? [])].reduce((a, b) => a | b, 0n);
            return !recipes.some(all => (brought & all) === all);
        }));
    });
    /** What may arrive: also what the filters name whose source gets nothing for sure. A mark has the furnaces without which the item does not come. */
    const named = onDemand(() => spread({ naming: naming(), make }));

    /** What an inserter may still carry */
    const inHand = (ins: FlowInserter): ItemSet => carried(ins, given(ins, named())) ?? new ItemSet();
    /** What may still be offered to a furnace with no recipe. What only comes through the furnace itself does not count: it needs something else first. */
    const atFurnace = (n: number): ItemSet => {
        const items = [...(named().offered.get(n) ?? [])];
        return new ItemSet((items.length < 2 ? items : items.filter(([, mark]) => (mark & bits.get(n)!) === 0n)).map(([item]) => item));
    };

    return {
        inHand,
        atFurnace,
        /** Whether an inserter brings one item and no other, and surely: from its source, or from furnaces that each surely get one input */
        bringsOne: (ins: FlowInserter): boolean => {
            const [item, second] = inHand(ins);
            if (item === undefined || second !== undefined) return false;
            if (given(ins, sure())?.has(item)) return true;
            const mark = named().at.get(sourceOf(ins))?.get(item) ?? 0n;
            return mark !== 0n && [...bits].every(([n, bit]) => (mark & bit) === 0n || (sure().offered.has(n) && atFurnace(n).size === 1));
        },
        /**
         * What the filters say that can be used as a hint now. A filter speaks only where all that may arrive at its source
         * arrives for sure: of that it lets a part through, or nothing, and where nothing arrives it stands in for the source.
         * So it never passes on what only may arrive, and filters that wait for each other do not speak. It also waits for
         * every chest upstream that is not settled.
         */
        hints: (): Map<number, ItemSet> => {
            const next = new Map<number, ItemSet>();
            for (const ins of unused) {
                const source = sourceOf(ins), arrives = given(ins, sure());
                const isUpstream = (n: number) => n === source || downstream(n).has(source);
                // the items of one source only grow from `sure` to `named`, so a count tells them apart
                if (given(ins, named())?.size !== arrives?.size || [...unsettled.keys()].some(isUpstream)) continue;
                // a furnace that nothing is offered to could make anything: its belt says more only where it comes from outside
                if (!fromOutside(ins) && [...undecided].some(n => !named().offered.has(n)
                    && [...whitelist(ins.n)!].some(item => couldMake(world.entity(n)!.name, item)) && isUpstream(n))) continue;
                next.set(ins.n, carried(ins, arrives ?? whitelist(ins.n)) ?? new ItemSet());
            }
            return next;
        },
    };
}

/**
 * What may still arrive where lanes have answers. With `stop` an answered lane keeps out what only may come to it. What
 * surely comes still counts beside the answer: what an inserter in `dropping` has dropped, and what one is sure to bring
 * and brings alone. Without `stop` the answers keep nothing out, and a filter speaks only if it says the same either way.
 */
export function mayArriveBesideAnswers(ctx: FlowsSolveContext, known: Known, dropping: ReadonlySet<number>, stop: boolean): ReturnType<typeof mayArrive> {
    const surely = mayArrive(ctx, known, ins => !dropping.has(ins.n));
    const stopped = mayArrive(ctx, known, ins => !dropping.has(ins.n) && !surely.bringsOne(ins));
    if (stop) return stopped;
    const all = mayArrive(ctx, known);
    const hints = () => {
        const others = stopped.hints();
        return new Map([...all.hints()].filter(([n, says]) => {
            const other = others.get(n);
            return other?.size === says.size && [...says].every(item => other.has(item));
        }));
    };
    return { ...all, hints };
}
