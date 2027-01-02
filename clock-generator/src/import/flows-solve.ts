import { isItemRef, ItemMap, ItemSet, itemRef, sameItem, type ItemQuality, type ItemRef } from '../data/item-ref';
import { ofKind } from './build-entity';
import { soleFuelOf } from './burner-fuels';
import type { BuildGeometry } from './geometry-paths';
import type { LaneFeedConflict } from './outcome';
import type { BeltPiece, PlacedEntity } from './world';
import { chestOffer } from './chest-offer';
import { PHYSICAL_LANES, compareText, dropLanesAtOutlets, intersect, laneKey, listOf, nextLanes, own, sortedOf, splitterLetsThrough, stepFrom, walkBeltLane } from './flows-helpers';
import type { BuildFlows, ChestFlow, DrillFlow, DropHand, Found, LaneFeed, LeftOutDrill, MachineRecipe, OreStep, PieceLane, SectionSupplies, Solved, Tag } from './flows-helpers';
import { laneDropsOf } from './shared-lanes';
import { classifyReadLines, findInternalItems, findSectionSupplies, laneReadPieces, sourceLoopStated, type FlowInserter, type FlowsSolveContext } from './flows-lanes';
import { countsForFurnace, mayArrive, mayArriveBesideAnswers } from './may-arrive';

/**
 * One run of the fixed point. `barred` holds the belt-fed infinity chests whose one item a later feed broke in an
 * earlier run, or a lane of whose belts is still asked: they give no item. `ignored_stated` holds the stated-contents
 * chests whose incoming feed stayed unknown in an earlier run: they are solved as unstated and reported in `unused`.
 */
export function solveFlows(
    ctx: FlowsSolveContext,
    applied: ReadonlyMap<string, ItemRef | null>,
    filled: ReadonlyMap<string, ItemRef>,
    rejected: ReadonlyMap<string, LaneFeedConflict>,
    barred: ReadonlySet<number> = new Set(),
    ignored_stated: ReadonlySet<number> = new Set(),
): Solved {
    const {
        world, geometry, data, reads, filters, protoOf, isItem, itemsOf, circuit_set,
        whitelist, lets, infinityFilters, slotFilters, hasStatedContents, statedContents, blueprint_recipes, categoriesOf,
        furnaceRecipes, smelters, inserters, wired_arms, incoming, drill_rules, recyclers,
        requester_stock, requesterPickup, line_of_piece, read_lines, outlet_of,
        drop_basis, fuel_takers, machineFuels, walkLane, silo_takers, wired_reach,
        belt_chests, belt_chest_set, fillsChest, downstream,
    } = ctx;
    type Inserter = FlowInserter;
    const solve = (
        next_applied: ReadonlyMap<string, ItemRef | null>,
        next_filled: ReadonlyMap<string, ItemRef>,
        next_rejected: ReadonlyMap<string, LaneFeedConflict>,
        next_barred: ReadonlySet<number> = new Set(),
        next_ignored_stated: ReadonlySet<number> = new Set(),
    ): Solved => solveFlows(ctx, next_applied, next_filled, next_rejected, next_barred, next_ignored_stated);
    const recipe = new Map<number, Found>();
    // the item of each belt-fed infinity chest, once the fixed point has settled with every feed of it known and one item
    const latched = new Map<number, ItemRef>();
    // the belt-fed infinity chests settled with no item: two or more items reach them, or their feeds stay unknown or
    // bring none once nothing else changes. Their takers' whitelists choose, as for any chest whose items are not known
    const itemless = new Set<number>(barred);
    // a vehicle or silo with stated initial contents and incoming feeds waits until those feeds settle before its takers read it
    const statedActive = (n: number): boolean => hasStatedContents(n) && !ignored_stated.has(n);
    const stated_chests = new Set([...incoming].filter(statedActive));
    const settled_stated = new Set<number>();
    // A furnace is decided by its output only when no undecided stated chest lies upstream of it.
    const stated_reaches = new Map([...stated_chests].map(n => [n, downstream(n)]));
    const reachedByUnsettledStated = (target: number): boolean =>
        [...stated_reaches].some(([start, reached]) => !settled_stated.has(start) && reached.has(target));
    /** An inserter out of an unsettled belt-fed infinity chest or stated-contents chest: nothing is read from it until the chest settles */
    const waitsOnChest = (ins: Inserter): boolean => ins.source?.target === "chest"
        && ((belt_chest_set.has(ins.source.entity_number) && !latched.has(ins.source.entity_number) && !itemless.has(ins.source.entity_number))
            || (stated_chests.has(ins.source.entity_number) && !settled_stated.has(ins.source.entity_number)));
    const lane = new Map<string, ItemSet>();
    // What drops and loaders put on each lane. Local answers and inferred items are separate.
    const dropped = new Map<string, ItemSet>();
    const upstream_stated = new Map<string, ItemSet>();
    const proven_feeds = new Map<string, ItemSet>();
    const known_feeds = new Map<string, ItemMap<LaneFeedConflict>>();
    const rememberFeed = (key: string, item: ItemRef, source: LaneFeedConflict["source"], entity_number: number) => {
        const feeds = known_feeds.get(key) ?? new ItemMap<LaneFeedConflict>();
        if (!feeds.has(item)) feeds.set(item, { item, source, entity_number });
        known_feeds.set(key, feeds);
    };
    const chest = new Map<number, ItemSet>();
    const tags = new Map<string, Set<Tag>>();
    // the inserters whose one item was put on a belt, and those whose one item was held back as another may arrive
    const dropping = new Set<number>(), held_back = new Set<number>();
    let changes = 0;
    const grow = (set: ItemSet, items: Iterable<ItemRef>) => {
        for (const x of items) {
            if (!set.has(x)) {
                set.add(x);
                changes += 1;
            }
        }
    };
    const chestSet = (n: number) => chest.get(n) ?? (chest.set(n, new ItemSet()), chest.get(n)!);
    const laneSet = (key: string) => lane.get(key) ?? (lane.set(key, new ItemSet()), lane.get(key)!);
    const tag = (key: string, value: Tag) => {
        const set = tags.get(key) ?? (tags.set(key, new Set()), tags.get(key)!);
        if (!set.has(value)) { set.add(value); changes += 1; }
    };

    for (const [n, r] of blueprint_recipes) recipe.set(n, r);

    // a drill's ore: by the rule or by an answer
    const ore_of = new Map<number, { item: ItemRef; steps: OreStep[] }>(), used_drill_ores = new Set<number>();
    for (const d of drill_rules) {
        if (d.target === null) continue;
        const key = `drill-ore:${d.entity_number}`, answer = applied.get(key);
        if (answer !== undefined && answer !== null) {
            ore_of.set(d.entity_number, { item: answer, steps: ["answered"] }); used_drill_ores.add(d.entity_number);
        } else if (d.final.size === 1) {
            const inferred = [...d.final][0], stated = own(ctx.answers, key);
            ore_of.set(d.entity_number, { item: inferred, steps: d.steps });
            if (isItemRef(stated) && sameItem(inferred, stated)) used_drill_ores.add(d.entity_number);
        }
    }
    // the ores that drills put straight into a furnace and that it can smelt
    const drilled = new Map<number, ItemSet>();
    for (const d of drill_rules) {
        const ore = ore_of.get(d.entity_number);
        if (d.target === null || !ore) continue;
        const n = d.target.entity_number;
        if (protoOf(n) === "furnace") {
            if (countsForFurnace(ctx, n, ore.item)) drilled.set(n, new ItemSet([...(drilled.get(n) ?? []), ore.item]));
        }
        else if (d.target.kind === "chest" && !requester_stock.has(n)) grow(chestSet(n), [ore.item]);
    }

    // an answered lane, and a filled one, goes onto the pieces its line is read at
    const read_line_set = new Set(read_lines.map(line => line.first));
    const used_stated_lanes = new Set<string>();
    for (const line of geometry.lines) {
        for (const l of [1, 2] as const) {
            const key = `lane-item:${line.first}:${l}`;
            const answer = applied.has(key) ? applied.get(key) : filled.get(key);
            if (answer === undefined || answer === null) continue;
            const at = line.pickups.length > 0 ? line.pickups.map((p) => p.piece) : line.pieces;
            for (const p of at) grow(laneSet(laneKey(p, l)), [answer]);
            if (!applied.has(key)) continue;
            // An answer can be evidence for another line only along its downstream route.
            const seen = new Set<string>();
            for (const n of line.pieces) {
                const piece = world.piece(n);
                if (!piece) continue;
                walkBeltLane(world, piece, l, seen, (reached_key, reached, reached_lane) => {
                    const reached_line = line_of_piece.get(reached.entity_number);
                    if (reached_line === undefined || reached_line === line.first) return;
                    if (fuel_takers.has(reached_line)) {
                        grow(laneSet(reached_key), [answer]);
                        rememberFeed(reached_key, answer, "belt", line.first);
                        if (read_line_set.has(reached_line)) used_stated_lanes.add(`${line.first}:${l}`);
                        return;
                    }
                    if (applied.has(`lane-item:${reached_line}:${reached_lane}`)) return false;
                    grow(laneSet(reached_key), [answer]);
                    let own = upstream_stated.get(reached_key);
                    if (!own) upstream_stated.set(reached_key, (own = new ItemSet()));
                    grow(own, [answer]);
                    if (read_line_set.has(reached_line)) used_stated_lanes.add(`${line.first}:${l}`);
                }, (from, next) => splitterLetsThrough(from, reads.get(from.entity_number), next, answer));
            }
        }
    }

    const products = (n: number): ItemSet | null => {
        const r = recipe.get(n);
        return r ? itemsOf(r.recipe, "results", r.quality) : null;
    };
    const ingredients = (n: number): ItemSet | null => {
        const r = recipe.get(n);
        return r ? itemsOf(r.recipe, "ingredients", r.quality) : null;
    };
    const beltItems = (n: number, more?: ItemSet): ItemSet | null => {
        const set = new ItemSet(more);
        for (const l of [1, 2]) for (const x of lane.get(laneKey(n, l)) ?? []) set.add(x);
        return set.size > 0 ? set : null;
    };
    const chestOfferOf = (n: number, more?: ItemSet) => chestOffer(
        slotFilters(n), more === undefined ? chest.get(n) : new ItemSet([...(chest.get(n) ?? []), ...more]), statedActive(n) ? statedContents(n) : undefined,
    );
    /** What an inserter's source gives, with `more` there beside what was found: null where nothing is known to be there */
    const sourceItems = (ins: Inserter, more?: ItemSet): ItemSet | null => {
        const src = ins.source;
        if (!src) return null;
        if (src.target === "machine") return products(src.entity_number);
        if (src.target === "chest") {
            const requested = requester_stock.get(src.entity_number);
            if (requested !== undefined) return new ItemSet([...requested].filter(item => lets(ins, item)));
            if (protoOf(src.entity_number) === "infinity-container") {
                const f = infinityFilters(src.entity_number);
                if (f.size > 0) return f;
                // a belt-fed one gives its item only to an inserter whose filters let it through
                const item = latched.get(src.entity_number);
                return item === undefined ? null : new ItemSet(lets(ins, item) ? [item] : []);
            }
            return chestOfferOf(src.entity_number, more).items;
        }
        return world.piece(src.entity_number) ? beltItems(src.entity_number, more) : null;
    };
    /**
     * What an inserter that takes from no belt brings: what its source is known to hold, past its filters. Null where
     * that is not known: its source's items are not known, or its source is a plain chest,
     * a car or a wagon (what such a chest holds is read from its takers' whitelists, which a whitelist alone would then
     * make known)
     */
    const feedOf = (ins: Inserter): ItemSet | null => {
        const src = ins.source;
        if (src === null || (src.target === "chest" && protoOf(src.entity_number) !== "infinity-container")) return null;
        const holds = sourceItems(ins);
        return holds === null ? null : new ItemSet([...holds].filter((x) => lets(ins, x)));
    };
    /**
     * Whether an inserter moves nothing: its source is no belt and no wired circuit-recipe machine, and its filters
     * let none of the source's known items through
     */
    const movesNothing = (ins: Inserter): boolean => ins.source !== null && world.piece(ins.source.entity_number) === undefined
        && !wired_arms.has(ins.n) && feedOf(ins)?.size === 0;
    /** The inserters that take from a belt into a belt-fed infinity chest */
    const beltArmsInto = (n: number): Inserter[] => inserters.filter((ins) => ins.sink?.target === "chest" && ins.sink.entity_number === n
        && ins.source !== null && world.piece(ins.source.entity_number) !== undefined);
    /**
     * The one item of a belt-fed infinity chest: what its belt pickups bring it past each one's filters, as the engine
     * reads the chest (config/belt-buffer.ts), and what anything else puts into it. `unknown` while a feed's items are
     * not known; `none` where the pickups bring no item or two or more, or another feed brings another item.
     */
    const beltChestItem = (n: number): { kind: "item"; item: ItemRef } | { kind: "none" } | { kind: "unknown" } => {
        const items = new ItemSet();
        for (const ins of beltArmsInto(n)) {
            const from = beltItems(ins.source!.entity_number);
            if (from === null) return { kind: "unknown" };
            for (const x of from) if (lets(ins, x)) items.add(x);
        }
        // an arm at a wired circuit-recipe machine that drops into the chest brings what the blueprint cannot show
        if (geometry.ends.some((end) => wired_arms.has(end.inserter) && end.sink?.target === "chest" && end.sink.entity_number === n)) return { kind: "unknown" };
        const others = new ItemSet();
        for (const ins of inserters) {
            if (ins.sink?.target !== "chest" || ins.sink.entity_number !== n || ins.source === null || world.piece(ins.source.entity_number) !== undefined) continue;
            const brings = feedOf(ins);
            if (brings === null) return { kind: "unknown" };
            for (const x of brings) others.add(x);
        }
        for (const d of drill_rules) {
            if (d.target?.entity_number !== n) continue;
            const ore = ore_of.get(d.entity_number);
            if (ore === undefined) return { kind: "unknown" };
            others.add(ore.item);
        }
        if (items.size >= 2 || (items.size === 1 && [...others].some((x) => !items.has(x)))) return { kind: "none" };
        return items.size === 1 ? { kind: "item", item: [...items][0] } : { kind: "unknown" };
    };
    const sinkAccepts = (ins: Inserter): ItemSet | null => {
        if (ins.sink?.target !== "machine") return null;
        const need = ingredients(ins.sink.entity_number);
        if (need === null || !requesterPickup(ins)) return need;
        const fuels = machineFuels(ins.sink.entity_number, ins.sink.name);
        // a recipe that takes no item leaves the machine its fuel alone, where it burns one
        const fuel = need.size === 0 && fuels.length === 1 ? fuels[0] : soleFuelOf(fuels, need);
        if (fuel !== null) need.add(fuel);
        return need;
    };
    /** What an inserter can carry of its source's items: its whitelist, these items and its sink's ingredients met, past a blacklist too */
    const carried = (ins: Inserter, given: ItemSet | null): ItemSet | null => {
        let candidates: ItemSet | null = null;
        const from_requester = requesterPickup(ins);
        const wl = from_requester ? null : whitelist(ins.n), accepts = sinkAccepts(ins);
        // a filter alone says nothing about its source, unless the next machine takes only known items
        if (given === null && accepts === null) return null;
        for (const part of [wl, given, accepts]) {
            if (part === null) continue;
            candidates = candidates === null ? new ItemSet(part) : intersect(candidates, part);
        }
        return from_requester || candidates === null ? candidates : new ItemSet([...candidates].filter((x) => lets(ins, x)));
    };
    // what each filter that stands in for its unknown source says
    const hints = new Map<number, ItemSet>();
    const handItems = (ins: Inserter): ItemSet | null => waitsOnChest(ins) ? null : carried(ins, sourceItems(ins) ?? hints.get(ins.n) ?? null);
    const hasUnknownFeed = (n: number): boolean => inserters.some(ins =>
        ins.sink?.target === "chest" && ins.sink.entity_number === n
        && (wired_arms.has(ins.n) || (!(ins.source !== null && stated_reaches.get(n)?.has(ins.source.entity_number) === true) && handItems(ins) === null)));

    const internalItems = (): ItemSet => findInternalItems(ctx, ingredients, products, handItems);

    /**
     * The output rule of a furnace with no recipe: the recipes of its categories with one item ingredient that make an
     * item each of its output inserters takes, by name, each with the first such item; null where it has no output
     * inserter or one drops into what takes any item. What an inserter takes: the ingredients of a machine with a
     * recipe, or the filter items of a chest, met with its whitelist
     */
    const outputFits = (furnace: PlacedEntity): { recipe: string; via: ItemRef; quality?: ItemQuality }[] | null => {
        const takes: ItemSet[] = [];
        for (const ins of inserters) {
            if (ins.source?.target !== "machine" || ins.source.entity_number !== furnace.entity_number) continue;
            const sink = ins.sink;
            let accepts: ItemSet | null = null;
            if (sink?.target === "machine") accepts = ingredients(sink.entity_number);
            else if (sink?.target === "chest") {
                const filters = slotFilters(sink.entity_number);
                accepts = filters.size > 0 ? filters : null;
            }
            if (accepts === null) return null;
            const wl = whitelist(ins.n);
            takes.push(wl ? intersect(accepts, wl) : accepts);
        }
        if (takes.length === 0) return null;
        const categories = categoriesOf(furnace.name);
        const fits: { recipe: string; via: ItemRef; quality?: ItemQuality }[] = [];
        const qualities = new Set([...takes[0]].map(item => item.quality));
        for (const name of Object.keys(data.recipes).sort(compareText)) {
            const row = data.recipes[name];
            if (!listOf(row.categories).some((c) => categories.has(c))) continue;
            if (listOf(row.ingredients).filter(isItem).length !== 1) continue;
            for (const quality of qualities) {
                const made = sortedOf(itemsOf(name, "results", quality)).find(x => takes.every(set => set.has(x)));
                if (made !== undefined) fits.push({ recipe: name, via: made, ...(quality !== "normal" && { quality }) });
            }
        }
        return fits;
    };

    /** Puts items on a lane of a piece and on every lane that lane runs onto. */
    const push = (piece: BeltPiece, l: number, items: ItemSet, mark: Tag | null,
        source: LaneFeedConflict["source"], entity: number, proven: boolean) => {
        for (const item of items) walkLane(piece, l, new Set(), (key, reached) => {
            grow(laneSet(key), [item]);
            let own = dropped.get(key);
            if (!own) dropped.set(key, (own = new ItemSet()));
            grow(own, [item]);
            const line = line_of_piece.get(reached.entity_number);
            if (line !== undefined && fuel_takers.has(line)) rememberFeed(key, item, source, entity);
            if (mark) tag(key, mark);
        }, item);
        if (!proven) return;
        walkLane(piece, l, new Set(), (key, reached) => {
            if (reached.kind === "splitter" && ofKind(reads.get(reached.entity_number), "splitter")?.filter !== undefined) return false;
            const known = proven_feeds.get(key) ?? new ItemSet();
            grow(known, items);
            proven_feeds.set(key, known);
        });
    };

    // a drill's ore onto its belt; an ore that Check does not take is on the belt too
    for (const { entity_number, target } of drill_rules) {
        const ore = ore_of.get(entity_number);
        if (target?.kind === "belt" && ore) push(world.piece(target.entity_number)!, target.lane, new ItemSet([ore.item]), null, "belt", target.entity_number, true);
    }

    // loaders taking out of an infinity chest onto a belt: the chest's filter items on both lanes of what follows
    for (const piece of world.pieces) {
        if (piece.kind !== "loader" || piece.end !== "output" || !piece.loader || piece.loader.chest === null) continue;
        if (protoOf(piece.loader.chest) !== "infinity-container") continue;
        const f = infinityFilters(piece.loader.chest);
        if (f.size === 0) continue;
        for (const next of world.lineAfter(piece)) for (const l of PHYSICAL_LANES) push(next, l, f, "infinity-loader", "loader", piece.entity_number, true);
    }

    let asked: { changes: number; may: ReturnType<typeof mayArrive> } | undefined;
    const lane_answers = [...applied.keys()].some(key => key.startsWith("lane-item:"));
    let answers_stop = false;
    /** What may still arrive, as long as nothing changed since it was last asked */
    const may = () => {
        if (asked?.changes === changes) return asked.may;
        const known = {
            hints, drilled, sourceItems, carried,
            undecided: new Set(world.entities.flatMap(e => e.prototype === "furnace" && !recipe.has(e.entity_number) ? [e.entity_number] : [])),
            unsettled: new Map(belt_chests.filter(n => !latched.has(n) && !itemless.has(n)).map(n => [n, chest.get(n) ?? new ItemSet()])),
        };
        asked = { changes, may: lane_answers ? mayArriveBesideAnswers(ctx, known, dropping, answers_stop) : mayArrive(ctx, known) };
        return asked.may;
    };
    const fillChests = () => {
        for (const ins of inserters) {
            const { sink, source } = ins;
            if (sink?.target === "chest" && fillsChest(sink.entity_number)) {
                const hand = handItems(ins);
                if (hand !== null && hand.size > 0) grow(chestSet(sink.entity_number), hand);
            }
            if (source?.target === "chest" && fillsChest(source.entity_number) && !statedActive(source.entity_number)) {
                const wl = whitelist(ins.n);
                const accepts = sinkAccepts(ins);
                if (wl && wl.size === 1) grow(chestSet(source.entity_number), wl);
                else if (accepts && accepts.size === 1) grow(chestSet(source.entity_number), accepts);
            }
        }
    };
    /** What reaches each furnace with no recipe */
    const offers = (): Map<number, ItemSet> => {
        const offered = new Map<number, ItemSet>();
        const offer = (n: number, items: Iterable<ItemRef>) => {
            if (recipe.has(n)) return;
            const counting = [...items].filter(item => countsForFurnace(ctx, n, item));
            if (counting.length > 0) offered.set(n, new ItemSet([...(offered.get(n) ?? []), ...counting]));
        };
        for (const [n, ores] of drilled) offer(n, ores);
        for (const ins of inserters) if (ins.sink && protoOf(ins.sink.entity_number) === "furnace") offer(ins.sink.entity_number, handItems(ins) ?? []);
        return offered;
    };
    /** An inserter puts its item on a belt only where no other may arrive in its hand */
    const dropOntoBelts = () => {
        const drops: (() => void)[] = [];
        for (const ins of inserters) {
            const piece = ins.sink?.target === "belt" ? world.piece(ins.sink.entity_number) : undefined;
            const hand = piece && handItems(ins);
            if (!piece || !hand || hand.size !== 1) continue;
            const landing = world.laneOfDrop(ins.drop, piece, ins.mirror);
            if (!landing) continue;
            if (!dropping.has(ins.n) && may().inHand(ins).size !== 1) { held_back.add(ins.n); continue; }
            dropping.add(ins.n);
            const [item] = hand;
            const source = ins.source;
            const proven = source !== null && (source.target === "machine" && products(source.entity_number)?.has(item) === true
                || source.target === "chest" && (chestOfferOf(source.entity_number).proven.has(item) || requester_stock.get(source.entity_number)?.has(item) === true)
                || source.target === "belt" && PHYSICAL_LANES.some(lane => proven_feeds.get(laneKey(source.entity_number, lane))?.has(item) === true));
            drops.push(() => push(piece, landing.line, hand, landing.mark !== null && drop_basis.get(ins.n) === "unread" ? "drop-lane-outside-pin" : null, "inserter", ins.n, proven));
        }
        for (const drop of drops) drop();
    };
    /** A furnace takes its recipe from its input only where nothing in the build may bring it another input. An open belt whose lanes are still asked holds no recipe back. */
    const decideByInput = () => {
        const inputs: [number, Found][] = [];
        for (const [n, offered] of offers()) {
            const [item, second] = offered;
            const fits = second !== undefined ? [] : furnaceRecipes(world.entity(n)!.name, item);
            if (fits.length !== 1 || may().atFurnace(n).size !== 1) continue;
            inputs.push([n, { how: drilled.get(n)?.has(item) ? "ore" : "input", recipe: fits[0], via: item, ...(item.quality !== "normal" && { quality: item.quality }) }]);
        }
        for (const [n, found] of inputs) { recipe.set(n, found); changes += 1; }
    };
    const useFilters = () => {
        for (const [n, says] of may().hints()) { hints.set(n, says); changes += 1; }
    };
    /** A belt-fed infinity chest whose belts are all known and bring one item holds it; one that two or more items reach holds none */
    const settleBeltChests = () => {
        for (const n of belt_chests) {
            if (latched.has(n) || itemless.has(n)) continue;
            const found = beltChestItem(n);
            if (found.kind === "unknown") continue;
            if (found.kind === "item") latched.set(n, found.item);
            else itemless.add(n);
            changes += 1;
        }
    };
    /** Before stated chests settle, so that an upstream furnace decided only by its output still feeds them */
    const decideByOutput = () => {
        const offered_to = offers();
        const outputs: [number, Found][] = [];
        for (const furnace of smelters) {
            const n = furnace.entity_number;
            if (recipe.has(n) || reachedByUnsettledStated(n)) continue;
            const offered = offered_to.get(n);
            if (offered !== undefined && offered.size > 1 && [...offered].some(item => item.quality !== "normal")) continue;
            // a furnace fed from a belt-fed infinity chest not yet settled waits for the chest's item
            if (inserters.some((ins) => ins.sink?.entity_number === n && waitsOnChest(ins))) continue;
            const fits = outputFits(furnace);
            if (fits === null || fits.length !== 1) continue;
            outputs.push([n, { ...fits[0], how: "output" }]);
        }
        for (const [n, found] of outputs) { recipe.set(n, found); changes += 1; }
    };
    /** A stated chest settles once no belt-fed infinity chest that feeds it is open */
    const settleStatedChests = () => {
        const ready = [...stated_chests].filter(n => !settled_stated.has(n)
            && !inserters.some(ins => ins.sink?.target === "chest" && ins.sink.entity_number === n && waitsOnChest(ins)));
        for (const n of ready) { settled_stated.add(n); changes += 1; }
    };
    /** From here on an answered lane keeps out what only may come to it. All that holds either way is decided by now. */
    const stopAtAnswers = () => {
        if (!lane_answers || answers_stop) return;
        answers_stop = true;
        changes += 1;
    };
    /** Breaks loops of stated chests first, so that infinity chests inside or after them can still settle with an item */
    const settleTheRest = () => {
        const loop = sourceLoopStated(stated_chests, settled_stated, stated_reaches);
        for (const n of loop) { settled_stated.add(n); changes += 1; }
        if (loop.length > 0) return;
        for (const n of belt_chests) if (!latched.has(n) && !itemless.has(n)) { itemless.add(n); changes += 1; }
    };
    // Each step starts only when the ones before it find nothing more, and after any change the first one runs again.
    const steps = [fillChests, dropOntoBelts, useFilters, decideByInput, settleBeltChests, decideByOutput, settleStatedChests, stopAtAnswers, settleTheRest];
    while (steps.some(step => {
        const before = changes;
        step();
        return changes > before;
    }));

    // a feed that the chest's own item reached later may bring it a second item: run again without that chest's item
    const broken = [...latched].filter(([n, item]) => {
        const found = beltChestItem(n);
        return found.kind !== "item" || !sameItem(found.item, item);
    }).map(([n]) => n);
    if (broken.length > 0) return solve(applied, filled, rejected, new Set([...barred, ...broken]), ignored_stated);

    // the furnaces with no recipe: those that several recipes fit offer their ingredients to the lanes they take from;
    // those that none fits, or whose output says nothing, are named
    const fit_ingredients = new Map<number, ItemSet>();
    const no_product: number[] = [];
    for (const furnace of smelters) {
        if (recipe.has(furnace.entity_number)) continue;
        const fits = outputFits(furnace);
        if (fits !== null && fits.length > 1) {
            const set = new ItemSet();
            for (const fit of fits) for (const x of itemsOf(fit.recipe, "ingredients", fit.quality)) set.add(x);
            fit_ingredients.set(furnace.entity_number, set);
        } else no_product.push(furnace.entity_number);
    }

    // ------------------------------------------------------ reading the lanes
    const drills_open = new Set(drill_rules.filter((d) => d.target !== null && !ore_of.has(d.entity_number)).map((d) => d.target!.entity_number));
    // an inserter takes the ore of a drill onto a belt anywhere after the drop
    const open_drill_lanes = new Set<string>();
    for (const { entity_number, target } of drill_rules) {
        if (target?.kind === "belt" && !ore_of.has(entity_number)) walkLane(world.piece(target.entity_number)!, target.lane, open_drill_lanes, (_, piece) => { drills_open.add(piece.entity_number); });
    }
    const fedByOpenDrill = (start: number): boolean => {
        const seen = new Set<number>();
        const walk = (n: number): boolean => {
            if (drills_open.has(n)) return true;
            if (seen.has(n)) return false;
            seen.add(n);
            return inserters.some((ins) => ins.sink?.entity_number === n && ins.source !== null && walk(ins.source.entity_number));
        };
        return walk(start);
    };
    // every lane that a drop fed by a drill not yet answered runs onto, through splitters and side loads: a line with
    // such a lane waits for that drill, also where the drop is on a line upstream of a splitter
    const drill_reach = new Set(open_drill_lanes);
    for (const ins of inserters) {
        if (ins.sink?.target !== "belt" || ins.source === null || !fedByOpenDrill(ins.source.entity_number)) continue;
        const piece = world.piece(ins.sink.entity_number);
        if (!piece) continue;
        const landing = world.laneOfDrop(ins.drop, piece, ins.mirror);
        for (const l of landing ? [landing.line] : PHYSICAL_LANES) walkLane(piece, l, drill_reach, () => {});
    }
    const waitsForDrill = (line: BuildGeometry["lines"][number]): boolean => {
        const own = new Set(line.pieces);
        return inserters.some((ins) => ins.sink?.target === "belt" && own.has(ins.sink.entity_number) && ins.source !== null && fedByOpenDrill(ins.source.entity_number))
            || line.pieces.some((p) => drill_reach.has(laneKey(p, 1)) || drill_reach.has(laneKey(p, 2)));
    };
    const line_of_at = new Map(geometry.lines.flatMap((line) => line.pieces.map((p) => [p, line] as const)));

    /** What an inserter brings to a belt: all that may arrive where its one item was held back */
    const beltHand = (ins: Inserter): ItemSet | null => {
        const hand = handItems(ins);
        return hand?.size === 1 && held_back.has(ins.n) && !dropping.has(ins.n) ? may().inHand(ins) : hand;
    };
    // The lanes reached by feeds whose items the drop pass could not read. A filter with several candidates can
    // still draw from a chest whose contents are unknown.
    // An inserter whose filters let none of its source's known items through moves nothing, so it is no feed; one whose
    // source's items are not known stays one
    // An inserter whose filters let none of a belt's known items through moves nothing too: a belt is known where each
    // lane of its line is answered or filled, or a known drop feeds the line, and no unread feed, wired drop or drill
    // not yet answered reaches it
    const unread_fed = new Set<string>();
    const possible_drops = new Map<string, ItemSet>();
    const beltKnown = (piece: number): boolean => {
        const line = line_of_at.get(piece);
        if (line === undefined || waitsForDrill(line)) return false;
        const lanesOf = (l: number) => line.pieces.map((p) => laneKey(p, l));
        if ([1, 2].some((l) => lanesOf(l).some((key) => unread_fed.has(key) || wired_reach.has(key)))) return false;
        const fed = [1, 2].some((l) => lanesOf(l).some((key) => (dropped.get(key)?.size ?? 0) > 0));
        return fed || [1, 2].every((l) => applied.has(`lane-item:${line.first}:${l}`) || filled.has(`lane-item:${line.first}:${l}`));
    };
    const noFeed = (ins: Inserter): boolean => {
        if (ins.source === null || wired_arms.has(ins.n)) return false;
        if (world.piece(ins.source.entity_number) === undefined) return movesNothing(ins);
        return feedOf(ins)?.size === 0 && beltKnown(ins.source.entity_number);
    };
    // a belt read as known can turn unknown once another unread feed reaches it, so this repeats until none is added
    const counted = new Set<number>();
    for (let grew = true; grew;) {
        grew = false;
        for (const ins of inserters) {
            if (counted.has(ins.n) || !ins.sink || ins.sink.target !== "belt") continue;
            const piece = world.piece(ins.sink.entity_number);
            const hand = piece && beltHand(ins);
            if (!piece || (hand && hand.size === 1)) continue;
            if (hand?.size === 0 && noFeed(ins)) continue;
            counted.add(ins.n);
            grew = true;
            const landing = world.laneOfDrop(ins.drop, piece, ins.mirror);
            for (const l of landing ? [landing.line] : PHYSICAL_LANES) {
                walkLane(piece, l, unread_fed, () => {});
                if (!hand?.size) continue;
                for (const item of hand) walkLane(piece, l, new Set(), key => {
                    possible_drops.set(key, (possible_drops.get(key) ?? new ItemSet()).add(item));
                    // beside a known drop, a lane is asked where a held-back item may come to it, or more than the inserter dropped first
                    if ((held_back.has(ins.n) || dropping.has(ins.n)) && dropped.get(key)?.size) grow(dropped.get(key)!, [item]);
                }, item);
            }
        }
    }
    for (const piece of world.pieces) {
        if (piece.kind !== "loader" || piece.end !== "output") continue;
        const read = piece.loader?.chest != null && protoOf(piece.loader.chest) === "infinity-container" && infinityFilters(piece.loader.chest).size > 0;
        if (!read) for (const next of world.lineAfter(piece)) for (const l of PHYSICAL_LANES) walkLane(next, l, unread_fed, () => {});
    }

    const upstream_empty = new Set<string>();
    const empty_reach = new Set<string>();
    for (const line of geometry.lines) {
        for (const l of PHYSICAL_LANES) {
            const key = `lane-item:${line.first}:${l}`;
            if (!applied.has(key)) continue;
            const answer = applied.get(key);
            if (answer === null) {
                const seen = new Set<string>();
                for (const n of line.pieces) {
                    const piece = world.piece(n);
                    if (!piece) continue;
                    walkBeltLane(world, piece, l, seen, (reached_key, reached, reached_lane) => {
                        const reached_line = line_of_piece.get(reached.entity_number);
                        if (reached_line === undefined || reached_line === line.first) return;
                        if (applied.has(`lane-item:${reached_line}:${reached_lane}`)) return false;
                        empty_reach.add(reached_key);
                        if (read_line_set.has(reached_line)) used_stated_lanes.add(`${line.first}:${l}`);
                    });
                }
            } else if (answer !== undefined) {
                const seen = new Set<string>();
                const blocked: [BeltPiece, number][] = [];
                for (const n of line.pieces) {
                    const piece = world.piece(n);
                    if (!piece) continue;
                    walkBeltLane(world, piece, l, seen, (_, reached, reached_lane) => {
                        const reached_line = line_of_piece.get(reached.entity_number);
                        if (reached_line !== undefined && reached_line !== line.first
                            && applied.has(`lane-item:${reached_line}:${reached_lane}`)) return false;
                        for (const [next, next_lane] of nextLanes(world, reached, reached_lane)) {
                            if (!splitterLetsThrough(reached, reads.get(reached.entity_number), next, answer)) blocked.push([next, next_lane]);
                        }
                    }, (from, next) => splitterLetsThrough(from, reads.get(from.entity_number), next, answer));
                }
                const blocked_seen = new Set<string>();
                for (const [start, start_lane] of blocked) {
                    walkBeltLane(world, start, start_lane, blocked_seen, (reached_key, reached, reached_lane) => {
                        const reached_line = line_of_piece.get(reached.entity_number);
                        if (reached_line === undefined || reached_line === line.first) return;
                        if (applied.has(`lane-item:${reached_line}:${reached_lane}`)) return false;
                        empty_reach.add(reached_key);
                        if (read_line_set.has(reached_line)) used_stated_lanes.add(`${line.first}:${l}`);
                    });
                }
            }
        }
    }
    if (empty_reach.size > 0) {
        const has_before = new Set<string>();
        for (const piece of world.pieces) {
            for (const l of PHYSICAL_LANES) {
                for (const [next, next_lane] of nextLanes(world, piece, l)) has_before.add(laneKey(next.entity_number, next_lane));
            }
        }
        const live = new Set<string>();
        for (const piece of world.pieces) {
            const owner = line_of_piece.get(piece.entity_number);
            const tile = world.entity(piece.entity_number)!.tiles[0];
            const is_mouth = (piece.kind === "belt" && piece.shape === "straight" && world.entityAt(stepFrom(tile, piece.direction, -1)) === undefined)
                || (piece.kind === "underground" && ((piece.end === "output" && piece.partner === null)
                    || (piece.end === "input" && piece.partner !== null && world.entityAt(stepFrom(tile, piece.direction, -1)) === undefined)));
            if (!is_mouth) continue;
            for (const l of PHYSICAL_LANES) {
                const k = laneKey(piece.entity_number, l);
                if (has_before.has(k) || (owner !== undefined && applied.has(`lane-item:${owner}:${l}`))) continue;
                walkBeltLane(world, piece, l, live, (_, reached, reached_lane) => {
                    const reached_line = line_of_piece.get(reached.entity_number);
                    if (reached_line !== undefined && reached_line !== owner && applied.has(`lane-item:${reached_line}:${reached_lane}`)) return false;
                });
            }
        }
        for (const k of empty_reach) {
            if (!live.has(k) && !(dropped.get(k)?.size) && !(upstream_stated.get(k)?.size)
                && !unread_fed.has(k) && !wired_reach.has(k) && !drill_reach.has(k)) {
                upstream_empty.add(k);
            }
        }
    }

    const { fills, conflicts, lanes, unread, questions, mixed_lanes, proven_lane_feeds, offered_lane_answers, settled_lanes, settled_outlets } = classifyReadLines(ctx, {
        applied, rejected, lane, dropped, upstream_stated, upstream_empty, possible_drops, proven_feeds, known_feeds, tags,
        unread_fed, drill_reach, fit_ingredients, ingredients, sinkAccepts, handItems, waitsForDrill,
    });
    for (const r of recyclers) if (r.mirrored) unread.push({ code: "mirrored-recycler", entity_number: r.entity_number });
    // a belt whose lane is still asked or waits for a drill, or whose lane with no answer or fill is fed what the flows
    // cannot read (an arm at a wired circuit-recipe machine among them), is not known: a chest it feeds holds no item
    // until it is
    const open_lines = new Set([...questions.filter((q) => q.type === "lane-item").map((q) => q.subject.entity_number),
        ...lanes.filter((row) => row.waiting).map((row) => row.line)]);
    const line_at = line_of_at;
    const unreadAt = (piece: number): boolean => {
        const line = line_at.get(piece);
        if (line === undefined) return false;
        return ([1, 2] as const).some((l) => !applied.has(`lane-item:${line.first}:${l}`) && !filled.has(`lane-item:${line.first}:${l}`)
            && (unread_fed.has(laneKey(piece, l)) || laneReadPieces(line, outlet_of).some((p) => wired_reach.has(laneKey(p, l)))));
    };
    const open = [...latched.keys()].filter((n) => beltArmsInto(n).some((ins) => open_lines.has(line_at.get(ins.source!.entity_number)?.first ?? -1)
        || unreadAt(ins.source!.entity_number)));
    if (open.length > 0) return solve(applied, filled, rejected, new Set([...barred, ...open]), ignored_stated);

    const drills: DrillFlow[] = [];
    const left_out: LeftOutDrill[] = [];
    for (const d of drill_rules) {
        if (d.target === null) {
            left_out.push({ entity_number: d.entity_number, name: d.name, reason: d.left_out!, ...(d.note_reason && { note_reason: d.note_reason }) });
            continue;
        }
        const ore = ore_of.get(d.entity_number) ?? null;
        if (d.target.kind === "belt" && ore && !sameItem(ore.item, itemRef("stone"))) {
            const stated_ore = ore.steps.includes("answered");
            const note_reason = stated_ore ? "left out: it drops onto a belt and has a stated ore. The site takes such a drill only from a drill that mines stone." : undefined;
            left_out.push({ entity_number: d.entity_number, name: d.name, reason: "belt-ore", target: d.target, ...(stated_ore && { note_reason }) });
            continue;
        }
        drills.push({ entity_number: d.entity_number, name: d.name, target: d.target, candidates: sortedOf(d.candidates), ore });
        if (!ore) questions.push({ type: "drill-ore", key: `drill-ore:${d.entity_number}`, subject: { entity_number: d.entity_number }, candidates: sortedOf(d.final.size > 1 ? d.final : d.candidates) });
    }

    const pieces: PieceLane[] = [...lane.entries()]
        .filter(([, set]) => set.size > 0)
        .map(([key, set]) => {
            const [piece, l] = key.split(":").map(Number);
            return { piece, lane: l as 1 | 2, items: sortedOf(set) };
        })
        .sort((a, b) => a.piece - b.piece || a.lane - b.lane);
    const machines: MachineRecipe[] = world.entities
        .filter((e) => e.prototype === "furnace")
        .map((e) => {
            const found = recipe.get(e.entity_number);
            return found
                ? { entity_number: e.entity_number, recipe: found.recipe, how: found.how, ...(found.via !== undefined ? { via: found.via } : {}), ...(found.quality !== undefined && { quality: found.quality }) }
                : { entity_number: e.entity_number, recipe: null, how: null };
        });
    // a belt-fed infinity chest holds its one item, or none: a drill's ore put into one with no item is not its item
    for (const n of belt_chests) {
        const item = latched.get(n);
        if (item === undefined) chest.delete(n);
        else chest.set(n, new ItemSet([item]));
    }
    const drop_hands: DropHand[] = inserters.filter((ins) => ins.sink?.target === "belt")
        .map((ins) => ({ inserter: ins.n, items: sortedOf(beltHand(ins) ?? new ItemSet()) }))
        .sort((a, b) => a.inserter - b.inserter);
    const lane_feeds: LaneFeed[] = drill_rules.flatMap(({ entity_number, target }) => target?.kind !== "belt" ? []
        : [{ piece: target.entity_number, lane: target.lane, item: ore_of.get(entity_number)?.item ?? null }]);
    const hand_of = new Map(drop_hands.map(({ inserter, items }) => [inserter, items]));
    for (const { inserter, piece, line } of geometry.drops) {
        const items = hand_of.get(inserter);
        if (items === undefined || (items.length !== 1 && !counted.has(inserter))) continue;
        // the lines 3 and 4 of a splitter are the lanes 1 and 2 of its right half
        const lanes = line.value === null ? PHYSICAL_LANES : [line.value % 2 === 1 ? 1 : 2] as const;
        for (const lane of lanes) lane_feeds.push({ piece, lane, item: items.length === 1 ? items[0] : null });
    }
    const requester_arms = new Map<number, ItemRef[]>();
    const used_requesters = new Set<number>();
    for (const ins of inserters) {
        if (!requesterPickup(ins) || ins.sink === null) continue;
        const items = handItems(ins);
        if (!items?.size || (ins.sink.target === "belt" && items.size !== 1)) continue;
        requester_arms.set(ins.n, sortedOf(items));
        used_requesters.add(ins.source!.entity_number);
    }
    // A stated chest with an unknown incoming feed behaves as unstated in every respect (including solve order).
    // Drop only the upstreammost unknown-feed chests (all independent ones and any first loop together) and restart
    // with `barred` cleared so downstream chests and infinity chests affected by the dropped statement are re-evaluated.
    // Termination: `ignored_stated` only grows, and between two growths of `ignored_stated`, `barred` only grows.
    // Outside loops this matches clearing the statement; inside a loop of stated chests with an unknown feed, the
    // outcome of this rule is accepted as it is.
    const found_unknown_feed = [...stated_chests].filter(n => hasUnknownFeed(n));
    if (found_unknown_feed.length > 0) {
        const drop = sourceLoopStated(new Set(found_unknown_feed), new Set(), stated_reaches);
        return solve(applied, filled, rejected, new Set(), new Set([...ignored_stated, ...drop]));
    }
    const unknown_feed_chests = ignored_stated;
    const chests: ChestFlow[] = [...chest.entries()].filter(([, set]) => set.size > 0)
        .map(([n, set]) => ({ entity_number: n, items: sortedOf(set) }));
    for (const n of used_requesters) chests.push({ entity_number: n, items: sortedOf(requester_stock.get(n)!), requester: true });
    chests.sort((a, b) => a.entity_number - b.entity_number);

    questions.sort((a, b) => compareText(a.type, b.type) || a.subject.entity_number - b.subject.entity_number || (a.subject.lane ?? 0) - (b.subject.lane ?? 0));
    unread.sort((a, b) => a.entity_number - b.entity_number || compareText(a.code, b.code) || (a.lane ?? 0) - (b.lane ?? 0));
    const outlets = new Map([...outlet_of, ...settled_outlets]);
    const drop_lane_at_outlet = dropLanesAtOutlets(world, geometry, line_of_piece, outlets);
    const flows: BuildFlows = {
        lanes: lanes.sort((a, b) => a.line - b.line || a.lane - b.lane),
        pieces, machines, chests,
        ...(unknown_feed_chests.size > 0 && { unknown_feed_chests }),
        ...(requester_arms.size > 0 && { requester_arms }),
        drills,
        left_out_drills: left_out,
        recyclers,
        circuit_set,
        unread,
        questions,
        no_product: no_product.sort((a, b) => a - b),
        drop_hands,
        ...(drop_lane_at_outlet.size > 0 && { drop_lane_at_outlet }),
    };
    const silo_filter_mismatch = silo_takers.find(ins => {
        const filter = filters.get(ins.n);
        if (!filter?.items.length || filter.blacklist || filter.causes.length > 0) return false;
        const piece = ins.source!.entity_number;
        const feeds = PHYSICAL_LANES.flatMap(lane => [...(proven_feeds.get(laneKey(piece, lane)) ?? [])]);
        const bases = new Set(filter.items.map(item => item.name));
        return feeds.some(item => bases.has(item.name)) && !feeds.some(item => lets(ins, item));
    })?.n;
    const sectionSupplies = (): SectionSupplies => findSectionSupplies(ctx, drop_hands, ingredients);
    const laneDrops = () => laneDropsOf({ ...ctx, outlet_of: outlets }, handItems, products);
    return { flows, fills, conflicts, proven_feeds, proven_lane_feeds, offered_lane_answers, used_stated_lanes, used_drill_ores, internalItems, mixed_lanes, silo_filter_mismatch, sectionSupplies, laneDrops, lane_feeds, settled_lanes,
        settled_outlets: new Map([...settled_outlets].filter(([line]) => !open_lines.has(line) && !flows.lanes.some(row => row.line === line && (row.source === "answered" || row.unsettled)))) };
}
