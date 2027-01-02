import { ItemSet, type ItemRef } from '../data/item-ref';
import { canBurnFuel } from './burner-fuels';
import { PHYSICAL_LANES, laneKey, listOf, own } from './flows-helpers';
import type { FlowInserter, FlowsSolveContext } from './flows-lanes';

/** The items at each place of a build: on a lane of a belt piece, in a chest, in front of a furnace and behind it. */
export interface Places {
    lane: Map<string, ItemSet>;
    chest: Map<number, ItemSet>;
    /** What is offered to each furnace with no recipe */
    offered: Map<number, ItemSet>;
    /** What each furnace with no recipe could make of it */
    made: Map<number, ItemSet>;
}

/** What one run of the fixed point knows when it asks. */
export interface Known {
    /** The items found so far */
    places: Pick<Places, "lane" | "chest">;
    /** The furnaces with no recipe yet */
    undecided: ReadonlySet<number>;
    /** The belt-fed infinity chests whose item is not settled yet */
    unsettled: ReadonlySet<number>;
    /** What the filters that were used as a hint said, by inserter */
    hints: ReadonlyMap<number, ItemSet>;
    /** The ores that drills put straight into a furnace and that it can smelt */
    drilled: ReadonlyMap<number, ItemSet>;
    /** What an inserter's source gives where the places hold these items; null where nothing is known to be there */
    sourceItems: (ins: FlowInserter, at: Pick<Places, "lane" | "chest">) => ItemSet | null;
    /** What an inserter can carry of these items */
    carried: (ins: FlowInserter, given: ItemSet | null) => ItemSet | null;
}

const NOTHING: ReadonlySet<number> = new Set();

/** Makes a value when it is first asked for */
function onDemand<T extends object>(make: () => T): () => T {
    let made: T | undefined;
    return () => (made ??= make());
}

/** Whether an item offered to a furnace counts as its input: it can smelt it, or may burn it as no fuel is stated */
export function countsForFurnace({ world, data, furnaceRecipes, hasStatedFuel }: FlowsSolveContext, n: number, item: ItemRef): boolean {
    const { name } = world.entity(n)!;
    return furnaceRecipes(name, item).length > 0
        || (!hasStatedFuel(n) && canBurnFuel(listOf(own(data.crafting_machines, name)?.burner_fuels), item));
}

/**
 * What may still arrive while furnaces have no recipe and filters are unused. It only holds a decision back, and never
 * gives an item as a fact. Each question is answered for the state at hand, so the order of the inserters has no part in it.
 */
export function mayArrive(ctx: FlowsSolveContext, known: Known) {
    const { world, data, inserters, itemsOf, categoriesOf, furnaceRecipes, whitelist, fillsChest, drop_lanes, downstream, outside_paths, unproven_lanes, line_of_piece } = ctx;
    const { undecided, unsettled, hints, drilled, sourceItems, carried } = known;

    /** What a furnace makes of these items, a set for each recipe */
    const productsOf = (n: number, offered: Iterable<ItemRef>): ItemSet[] =>
        [...offered].flatMap(item => furnaceRecipes(world.entity(n)!.name, item).map(recipe => itemsOf(recipe, "results", item.quality)));
    /** Lets items go on until nothing new arrives. The inserters in `naming` bring all that their filters name; the furnaces in `silent` make nothing but what `made` says. */
    const spread = (naming: ReadonlySet<number>, silent: ReadonlySet<number>, made?: readonly [number, ItemSet]): Places => {
        const copy = <K>(sets: ReadonlyMap<K, ItemSet>) => new Map([...sets].map(([key, set]) => [key, new ItemSet(set)]));
        const at: Places = { lane: copy(known.places.lane), chest: copy(known.places.chest), offered: new Map(), made: new Map() };
        let grew = true;
        const add = <K>(sets: Map<K, ItemSet>, key: K, items: Iterable<ItemRef>) => {
            const set = sets.get(key) ?? new ItemSet();
            const before = set.size;
            for (const item of items) set.add(item);
            if (set.size === before) return;
            sets.set(key, set);
            grew = true;
        };
        for (const [n, ores] of drilled) if (undecided.has(n)) add(at.offered, n, ores);
        if (made !== undefined) add(at.made, ...made);
        while (grew) {
            grew = false;
            for (const ins of inserters) {
                if (ins.sink === null) continue;
                const n = ins.sink.entity_number;
                const items = carried(ins, naming.has(ins.n) ? whitelist(ins.n) : given(ins, at));
                if (items === null || items.size === 0) continue;
                if (ins.sink.target === "belt") for (const key of drop_lanes.get(ins.n) ?? []) add(at.lane, key, items);
                else if (fillsChest(n) || unsettled.has(n)) add(at.chest, n, items);
                else if (undecided.has(n)) add(at.offered, n, [...items].filter(item => countsForFurnace(ctx, n, item)));
            }
            for (const [n, offered] of at.offered) {
                if (silent.has(n)) continue;
                for (const products of productsOf(n, offered)) add(at.made, n, products);
            }
        }
        return at;
    };
    /** Whether a recipe of a furnace makes an item, whatever is offered to the furnace */
    const couldMake = (n: number, item: ItemRef): boolean => {
        const categories = categoriesOf(world.entity(n)!.name);
        return Object.entries(data.recipes).some(([name, row]) => listOf(row.categories).some(c => categories.has(c)) && itemsOf(name, "results", item.quality).has(item));
    };
    /** What is at an inserter's source, with what its filter said where nothing is known there: null for nothing */
    const given = (ins: FlowInserter, at: Places): ItemSet | null => {
        const n = ins.source?.entity_number ?? 0;
        const items = (unsettled.has(n) ? at.chest.get(n) : undecided.has(n) ? at.made.get(n) : sourceItems(ins, at)) ?? [];
        const said = hints.has(ins.n) && sourceItems(ins, known.places) === null ? hints.get(ins.n)! : [];
        const all = new ItemSet([...items, ...said]);
        return all.size > 0 ? all : null;
    };

    /** The furnaces and chests still to be settled that can change what is at an inserter's source */
    const upstream = (ins: FlowInserter): number[] => {
        const n = ins.source?.entity_number;
        return n === undefined ? [] : [...undecided, ...unsettled].filter(open => open === n || downstream(open).has(n));
    };
    /** Whether a belt from outside the blueprint may bring items to an inserter's source */
    const fromOutside = (ins: FlowInserter): boolean => ins.source?.target === "belt" && PHYSICAL_LANES.some(l =>
        unproven_lanes.has(laneKey(ins.source!.entity_number, l)) || outside_paths.has(`lane-item:${line_of_piece.get(ins.source!.entity_number)}:${l}`));
    /** The inserters whose filter could stand in for a source where nothing is known yet. What a furnace makes follows from its recipe alone. */
    const unused = inserters.filter(ins => {
        const n = ins.source?.entity_number ?? 0;
        return ins.sink !== null && whitelist(ins.n) !== null && !hints.has(ins.n) && !undecided.has(n) && carried(ins, null) === null
            && (unsettled.has(n) || sourceItems(ins, known.places) === null);
    });
    /** What arrives whatever the furnaces with no recipe make */
    const sure = onDemand(() => spread(NOTHING, undecided));
    /** Where something arrives for sure, a filter only lets part of it through, or nothing. The others here may still name what arrives. */
    const naming = onDemand((): ReadonlySet<number> => {
        const numbers = (arms: readonly FlowInserter[]) => new Set(arms.map(ins => ins.n));
        const open = unused.filter(ins => given(ins, sure()) === null);
        if (open.length === 0) return NOTHING;
        const most = spread(numbers(open), NOTHING);
        // a furnace that surely gets something also brings something, where each of its recipes does
        const by_recipe = [...sure().offered.keys()].map(n =>
            productsOf(n, most.offered.get(n) ?? []).map(products => spread(NOTHING, undecided, [n, products])));
        return numbers(open.filter(ins => !by_recipe.some(runs => runs.length > 0 && runs.every(at => given(ins, at) !== null))));
    });
    const views = new Map<string, Places>();
    /** What may arrive: also what the filters name whose source gets nothing for sure. What `silent` furnaces make is left out. */
    const named = (silent: readonly number[] = []): Places => {
        const key = silent.join();
        let found = views.get(key);
        if (found === undefined) views.set(key, found = spread(naming(), new Set(silent)));
        return found;
    };

    return {
        /** What an inserter may still carry */
        inHand: (ins: FlowInserter): ItemSet => carried(ins, given(ins, named())) ?? new ItemSet(),
        /** What may still be offered to a furnace with no recipe. What it makes itself does not count: it needs something else first. */
        atFurnace: (n: number): ItemSet => {
            const items = named().offered.get(n) ?? new ItemSet();
            return items.size < 2 ? items : named([n]).offered.get(n) ?? new ItemSet();
        },
        /**
         * What the filters say that can be used as a hint now. Where nothing arrives, a filter stands in for the source; where
         * something arrives, it lets through of that, or nothing. It waits for every chest upstream that is not settled and
         * every furnace upstream that could still bring something, for what it refuses has arrived too, and for other filters
         * that could name something there. `waiting` gives the filters that only wait for each other.
         */
        hints: (waiting: boolean): Map<number, ItemSet> => {
            const next = new Map<number, ItemSet>();
            // the sets of one source only grow from `sure` over silent furnaces to all that may arrive, so a count tells them apart
            const count = (ins: FlowInserter, at: Places) => given(ins, at)?.size ?? 0;
            for (const ins of unused) {
                const open = upstream(ins);
                if (open.some(n => unsettled.has(n)) || count(ins, named(open)) !== count(ins, named())) continue;
                // a furnace that nothing is offered to could make anything: its belt says more only where it comes from outside
                const unfed = fromOutside(ins) ? [] : open.filter(n => !named().offered.has(n));
                if (unfed.some(n => [...whitelist(ins.n)!].some(item => couldMake(n, item)))) continue;
                if (waiting !== (count(ins, named()) !== count(ins, sure()))) continue;
                next.set(ins.n, carried(ins, given(ins, named()) ?? whitelist(ins.n)) ?? new ItemSet());
            }
            return next;
        },
    };
}
