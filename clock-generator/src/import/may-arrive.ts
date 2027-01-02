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
    /** The ore that a drill puts straight into a furnace */
    drilled: ReadonlyMap<number, ItemRef>;
    /** What an inserter's source gives where the places hold these items; null where nothing is known to be there */
    sourceItems: (ins: FlowInserter, at: Pick<Places, "lane" | "chest">) => ItemSet | null;
    /** What an inserter can carry of these items */
    carried: (ins: FlowInserter, given: ItemSet | null) => ItemSet | null;
}

const NOTHING: ReadonlySet<number> = new Set();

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

    /** Lets items go on until nothing new arrives. The inserters in `naming` bring all that their filters name; the furnaces in `silent` make nothing. */
    const spread = (naming: ReadonlySet<number>, silent: ReadonlySet<number>): Places => {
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
        for (const [n, ore] of drilled) if (undecided.has(n)) add(at.offered, n, [ore]);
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
                for (const item of offered) {
                    for (const recipe of furnaceRecipes(world.entity(n)!.name, item)) add(at.made, n, itemsOf(recipe, "results", item.quality));
                }
            }
        }
        return at;
    };
    /** Whether a recipe of a furnace makes an item, whatever is offered to the furnace */
    const couldMake = (n: number, item: ItemRef): boolean => {
        const categories = categoriesOf(world.entity(n)!.name);
        return Object.entries(data.recipes).some(([name, row]) => listOf(row.categories).some(c => categories.has(c)) && itemsOf(name, "results", item.quality).has(item));
    };
    /** What is at an inserter's source, or what its filter said in its place */
    const given = (ins: FlowInserter, at: Places): ItemSet | null => {
        const n = ins.source?.entity_number ?? 0;
        const items = unsettled.has(n) ? at.chest.get(n) : undecided.has(n) ? at.made.get(n) : sourceItems(ins, at);
        return items !== null && items !== undefined && items.size > 0 ? items : hints.get(ins.n) ?? null;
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
    const open_sources = new Map(unused.map(ins => [ins, upstream(ins)]));

    type View = { sure: Places; named: Places };
    const views = new Map<string, View>();
    /** `sure` holds what arrives with no hint, `named` also what the unused filters could bring. */
    const view = (silent: ReadonlySet<number> = NOTHING): View => {
        const key = [...silent].sort((a, b) => a - b).join();
        let found = views.get(key);
        if (found === undefined) {
            const sure = spread(NOTHING, silent);
            // a filter can still speak where nothing arrives, or where what arrives rests on what is still to be settled
            const naming = unused.filter(ins => given(ins, sure) === null || open_sources.get(ins)!.length > 0);
            found = { sure, named: naming.length === 0 ? sure : spread(new Set(naming.map(ins => ins.n)), silent) };
            views.set(key, found);
        }
        return found;
    };

    return {
        /** What an inserter may still carry */
        inHand: (ins: FlowInserter): ItemSet => carried(ins, given(ins, view().named)) ?? new ItemSet(),
        /** What may still be offered to a furnace with no recipe. What it makes itself does not count: it needs something else first. */
        atFurnace: (n: number): ItemSet => {
            const items = view().named.offered.get(n) ?? new ItemSet();
            return items.size < 2 ? items : view(new Set([n])).named.offered.get(n) ?? new ItemSet();
        },
        /**
         * What the filters say that can be used as a hint now. A filter speaks alone where nothing arrives, and else lets
         * through of what arrives. It waits for a chest upstream that is not settled, for a furnace upstream that could
         * still make what it lets through, and for another filter that could name something there. `waiting` gives the filters that only wait for each other.
         */
        hints: (waiting: boolean): Map<number, ItemSet> => {
            const next = new Map<number, ItemSet>();
            for (const ins of unused) {
                const own = open_sources.get(ins)!;
                if (own.some(n => unsettled.has(n))) continue;
                // a furnace that nothing is offered to could make anything: its belt says more only where it comes from outside
                const unfed = fromOutside(ins) ? [] : own.filter(n => !view().named.offered.has(n));
                if (unfed.some(n => [...whitelist(ins.n)!].some(item => couldMake(n, item)))) continue;
                // a furnace upstream holds the filter back where it could make what the filter lets through
                const through = (items: ItemSet | null) => items === null ? 0 : carried(ins, items)?.size ?? 0;
                const { sure, named } = view(new Set(own));
                const there = given(ins, named);
                if (through(given(ins, view().named)) !== through(there)) continue;
                const waits = (given(ins, sure)?.size ?? 0) !== (there?.size ?? 0);
                if (waits === waiting) next.set(ins.n, carried(ins, there ?? whitelist(ins.n)) ?? new ItemSet());
            }
            return next;
        },
    };
}
