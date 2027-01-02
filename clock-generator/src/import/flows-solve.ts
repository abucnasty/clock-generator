import { isItemRef, ItemMap, ItemSet, itemRef, sameItem, type ItemQuality, type ItemRef } from '../data/item-ref';
import { ofKind } from './build-entity';
import { canBurnFuel, soleFuelOf } from './burner-fuels';
import type { BuildGeometry } from './geometry-paths';
import type { LaneFeedConflict } from './outcome';
import type { BeltPiece, PlacedEntity } from './world';
import { PHYSICAL_LANES, compareText, dropLanesAtOutlets, intersect, laneKey, listOf, nextLanes, own, sortedOf, splitterLetsThrough, stepFrom, walkBeltLane } from './flows-helpers';
import type { BuildFlows, ChestFlow, DrillFlow, DropHand, Found, LaneFeed, LeftOutDrill, MachineRecipe, OreStep, PieceLane, SectionSupplies, Solved, Tag } from './flows-helpers';
import { laneDropsOf } from './shared-lanes';
import { classifyReadLines, findSectionSupplies, laneReadPieces, sourceLoopStated, statedChestReaches, type FlowInserter, type FlowsSolveContext } from './flows-lanes';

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
        whitelist, lets, containerSupply, slotFilters, hasStatedContents, statedContents, blueprint_recipes, categoriesOf,
        furnaceRecipes, smelters, inserters, wired_arms, incoming, drill_rules, recyclers,
        requester_stock, requesterPickup, line_of_piece, read_lines, outlet_of,
        drop_basis, fuel_takers, machineFuels, hasStatedFuel, walkLane, silo_takers, wired_reach,
        belt_chests, belt_chest_set,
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
    // A furnace or a stated chest is decided only when no undecided stated chest lies upstream of it.
    const stated_reaches = statedChestReaches(stated_chests, world, inserters, recyclers, walkLane);
    const reachedByUnsettledStated = (target: number, exclude?: number): boolean =>
        [...stated_reaches].some(([start, reached]) => start !== exclude && !settled_stated.has(start) && reached.has(target));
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
    const givesOf = (n: number): ItemSet => { const s = containerSupply(n); return s.kind === "itself" ? s.gives : new ItemSet(); };
    const putIntoChest = (n: number, items: Iterable<ItemRef>) => {
        const supply = containerSupply(n);
        const accepted = supply.kind === "sourced" && !belt_chest_set.has(n) ? [...items].filter(supply.mayEnter) : [];
        if (accepted.length > 0) grow(chestSet(n), accepted);
    };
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
    for (const d of drill_rules) {
        const ore = ore_of.get(d.entity_number);
        if (d.target === null || !ore) continue;
        const target = world.entity(d.target.entity_number)!;
        if (target.prototype === "furnace") {
            const found = furnaceRecipes(target.name, ore.item);
            if (found.length === 1 && !recipe.has(target.entity_number)) recipe.set(target.entity_number, { how: "ore", recipe: found[0], via: ore.item });
        } else if (target.kind === "chest") putIntoChest(target.entity_number, [ore.item]);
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
    const beltItems = (n: number): ItemSet | null => {
        const set = new ItemSet();
        for (const l of [1, 2]) for (const x of lane.get(laneKey(n, l)) ?? []) set.add(x);
        return set.size > 0 ? set : null;
    };
    const sourceItems = (ins: Inserter): ItemSet | null => {
        const src = ins.source;
        if (!src) return null;
        if (src.target === "machine") return products(src.entity_number);
        if (src.target === "chest") {
            const supply = containerSupply(src.entity_number);
            if (supply.kind === "itself") return requester_stock.has(src.entity_number) ? new ItemSet([...supply.gives].filter(item => lets(ins, item))) : supply.gives;
            if (supply.kind === "nothing" || requester_stock.has(src.entity_number)) return new ItemSet();
            if (belt_chest_set.has(src.entity_number)) {
                // a belt-fed one gives its item only to an inserter whose filters let it through
                const item = latched.get(src.entity_number);
                return item === undefined ? null : new ItemSet(lets(ins, item) ? [item] : []);
            }
            const brought = chest.get(src.entity_number);
            if (statedActive(src.entity_number)) return new ItemSet([...statedContents(src.entity_number), ...(brought ?? [])]);
            return brought ?? (incoming.has(src.entity_number) || supply.when_empty === "closed-slots" ? new ItemSet() : null);
        }
        return world.piece(src.entity_number) ? beltItems(src.entity_number) : null;
    };
    /**
     * What an inserter that takes from no belt brings: what its source is known to hold, past its filters. Null where
     * that is not known: its source's items are not known, or its source is a sourced container whose feeds may still be open.
     */
    const feedOf = (ins: Inserter): ItemSet | null => {
        const src = ins.source;
        if (src === null || (src.target === "chest" && containerSupply(src.entity_number).kind === "sourced" && !belt_chest_set.has(src.entity_number))) return null;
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
    /** What an inserter's hand can hold: its whitelist, its source's items and its sink's ingredients met, past a blacklist too */
    const handItems = (ins: Inserter): ItemSet | null => {
        if (waitsOnChest(ins)) return null;
        let candidates: ItemSet | null = null;
        const from_requester = requesterPickup(ins);
        for (const part of [from_requester ? null : whitelist(ins.n), sourceItems(ins), sinkAccepts(ins)]) {
            if (part === null) continue;
            candidates = candidates === null ? new ItemSet(part) : intersect(candidates, part);
        }
        return from_requester || candidates === null ? candidates : new ItemSet([...candidates].filter((x) => lets(ins, x)));
    };
    const unknownFeed = (ins: Inserter): boolean => handItems(ins) === null || (ins.source?.target === "chest"
        && whitelist(ins.n) === null && containerSupply(ins.source.entity_number).kind === "sourced"
        && !belt_chest_set.has(ins.source.entity_number) && !statedActive(ins.source.entity_number) && !(chest.get(ins.source.entity_number)?.size));
    const hasUnknownFeed = (n: number): boolean => inserters.some(ins =>
        ins.sink?.target === "chest" && ins.sink.entity_number === n
        && (wired_arms.has(ins.n) || (!(ins.source !== null && stated_reaches.get(n)?.has(ins.source.entity_number) === true) && unknownFeed(ins))));

    /** Items made here whose known drops reach a pickup into a machine here. Answers alone are not a drop. */
    const internalItems = (): ItemSet => {
        const by_number = new Map(inserters.map(ins => [ins.n, ins]));
        // A known pickup can take from either lane of its piece. The near lane gives the pickup order.
        const accepts_at = new Map<number, ItemSet>();
        for (const pickup of geometry.pickups) {
            const { value: lane, basis } = pickup.near_lane;
            if (lane === null || basis !== "game" || pickup.problem.value !== null) continue;
            const ins = by_number.get(pickup.inserter);
            if (ins?.sink?.target !== "machine") continue;
            const machine = ins.sink.entity_number;
            const need = ingredients(machine);
            const fuels = machineFuels(machine, ins.sink.name);
            const accepted = accepts_at.get(pickup.piece) ?? new ItemSet();
            for (const item of [...(need ?? []), ...fuels]) if (lets(ins, item)) accepted.add(item);
            if (accepted.size > 0) accepts_at.set(pickup.piece, accepted);
        }
        const internal = new ItemSet();
        if (accepts_at.size === 0) return internal;
        for (const drop of geometry.drops) {
            const { value: lane, basis } = drop.line;
            if (lane === null || basis !== "game") continue;
            const ins = by_number.get(drop.inserter);
            const piece = world.piece(drop.piece);
            if (ins?.source?.target !== "machine" || piece === undefined || piece.kind === "splitter") continue;
            const hand = handItems(ins);
            if (hand?.size !== 1) continue;
            const [item] = hand;
            if (internal.has(item) || !products(ins.source.entity_number)?.has(item)) continue;
            walkLane(piece, lane, new Set(), (_, reached) => {
                // The general flow walk follows both outputs. It cannot prove the path through a filtered splitter.
                if (reached.kind === "splitter" && ofKind(reads.get(reached.entity_number), "splitter")?.filter !== undefined) return false;
                if (accepts_at.get(reached.entity_number)?.has(item)) internal.add(item);
                if (internal.has(item)) return false;
            });
        }
        return internal;
    };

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
        walkLane(piece, l, new Set(), (key, reached) => {
            grow(laneSet(key), items);
            let own = dropped.get(key);
            if (!own) dropped.set(key, (own = new ItemSet()));
            grow(own, items);
            const line = line_of_piece.get(reached.entity_number);
            if (line !== undefined && fuel_takers.has(line)) for (const item of items) rememberFeed(key, item, source, entity);
            if (mark) tag(key, mark);
        });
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

    for (;;) {
        const before = changes;
        // drops onto belts: an inserter puts its hand items on the drop lane only when they are one item
        for (const ins of inserters) {
            if (!ins.sink || ins.sink.target !== "belt") continue;
            const piece = world.piece(ins.sink.entity_number);
            if (!piece) continue;
            const hand = handItems(ins);
            if (!hand || hand.size !== 1) continue;
            const landing = world.laneOfDrop(ins.drop, piece, ins.mirror);
            if (!landing) continue;
            const [item] = hand;
            const source = ins.source;
            const proven = source !== null && (source.target === "machine" && products(source.entity_number)?.has(item) === true
                || source.target === "chest" && givesOf(source.entity_number).has(item)
                || source.target === "belt" && PHYSICAL_LANES.some(lane => proven_feeds.get(laneKey(source.entity_number, lane))?.has(item) === true));
            push(piece, landing.line, hand, landing.mark !== null && drop_basis.get(ins.n) === "unread" ? "drop-lane-outside-pin" : null, "inserter", ins.n, proven);
        }
        // loaders taking out of an infinity chest onto a belt: what the chest gives on both lanes of what follows
        for (const piece of world.pieces) {
            if (piece.kind !== "loader" || piece.end !== "output" || !piece.loader || piece.loader.chest === null) continue;
            if (protoOf(piece.loader.chest) !== "infinity-container") continue;
            const f = givesOf(piece.loader.chest);
            if (f.size === 0) continue;
            for (const next of world.lineAfter(piece)) for (const l of PHYSICAL_LANES) push(next, l, f, "infinity-loader", "loader", piece.entity_number, true);
        }
        for (const r of recyclers) if (r.target?.kind === "chest") putIntoChest(r.target.entity_number, products(r.entity_number) ?? []);
        // Read all offers before assigning a furnace recipe, including offers from separate arms.
        const furnace_offers = new Map<number, ItemSet>();
        for (const ins of inserters) {
            const { sink } = ins;
            const hand = handItems(ins);
            if (sink?.target === "chest" && hand && hand.size > 0) putIntoChest(sink.entity_number, hand);
            if (sink && protoOf(sink.entity_number) === "furnace" && !recipe.has(sink.entity_number) && !waitsOnChest(ins)) {
                let give = sourceItems(ins);
                const wl = requesterPickup(ins) ? null : whitelist(ins.n);
                if (wl) give = give === null ? wl : intersect(give, wl);
                if (give !== null) {
                    const fuels = hasStatedFuel(sink.entity_number) ? listOf(own(data.crafting_machines, sink.name)?.burner_fuels) : [];
                    const offered = furnace_offers.get(sink.entity_number) ?? new ItemSet();
                    for (const item of give) {
                        if (!lets(ins, item)) continue;
                        if (fuels.length > 0 && canBurnFuel(fuels, item) && furnaceRecipes(sink.name, item).length === 0) continue;
                        offered.add(item);
                    }
                    if (offered.size > 0) furnace_offers.set(sink.entity_number, offered);
                }
            }
        }
        for (const [number, offered] of furnace_offers) {
            if (reachedByUnsettledStated(number)) continue;
            if (offered.size !== 1) continue;
            const [item] = offered;
            const found = furnaceRecipes(world.entity(number)!.name, item);
            if (found.length !== 1) continue;
            const quality = item.quality;
            recipe.set(number, { how: "input", recipe: found[0], via: item,
                ...(quality !== undefined && quality !== "normal" && { quality }) });
            changes += 1;
        }
        // once nothing that reaches a furnace gives more, the output rule runs before stated chests settle so an upstream
        // furnace decided only by its output still feeds them
        if (changes === before) {
            for (const furnace of smelters) {
                if (recipe.has(furnace.entity_number)) continue;
                if (reachedByUnsettledStated(furnace.entity_number)) continue;
                const offered = furnace_offers.get(furnace.entity_number);
                if (offered !== undefined && offered.size > 1 && [...offered].some(item => item.quality !== "normal")) continue;
                // a furnace fed from a belt-fed infinity chest not yet settled waits for the chest's item
                if (inserters.some((ins) => ins.sink?.entity_number === furnace.entity_number && waitsOnChest(ins))) continue;
                const fits = outputFits(furnace);
                if (fits === null || fits.length !== 1) continue;
                recipe.set(furnace.entity_number, { ...fits[0], how: "output" });
                changes += 1;
            }
        }
        // once the output rule gives no more either, a belt-fed infinity chest whose belts are all known and bring one
        // item holds that item, and its takers then carry it; one that two or more items reach holds none
        if (changes === before) {
            for (const n of belt_chests) {
                if (latched.has(n) || itemless.has(n)) continue;
                const found = beltChestItem(n);
                if (found.kind === "unknown") continue;
                if (found.kind === "item") latched.set(n, found.item);
                else itemless.add(n);
                changes += 1;
            }
        }
        // settle stated chests that no other unsettled stated chest reaches (and no unsettled belt-fed infinity chest feeds)
        if (changes === before && settled_stated.size < stated_chests.size) {
            const ready = [...stated_chests].filter(n => !settled_stated.has(n)
                && !reachedByUnsettledStated(n, n)
                && !inserters.some(ins => ins.sink?.target === "chest" && ins.sink.entity_number === n && waitsOnChest(ins)));
            if (ready.length > 0) {
                for (const n of ready) settled_stated.add(n);
                changes += 1;
            }
        }
        // Break upstream stated-chest loops first and go round again so infinity chests inside or after them can latch;
        // only when no stated chest is left open do unsettled belt-fed infinity chests become itemless.
        if (changes === before) {
            if (settled_stated.size < stated_chests.size) {
                for (const n of sourceLoopStated(stated_chests, settled_stated, stated_reaches)) { settled_stated.add(n); changes += 1; }
            }
            if (changes === before) {
                for (const n of belt_chests) if (!latched.has(n) && !itemless.has(n)) { itemless.add(n); changes += 1; }
            }
        }
        if (changes === before) break;
    }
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

    // The lanes reached by feeds whose items the drop pass could not read. A filter with several candidates can
    // still draw from a chest whose contents are unknown.
    // An inserter whose filters let none of its source's known items through moves nothing, so it is no feed; one whose
    // source's items are not known stays one
    // An inserter whose filters let none of a belt's known items through moves nothing too: a belt is known where each
    // lane of its line is answered or filled, or a known drop feeds the line, and no unread feed, wired drop or drill
    // not yet answered reaches it
    const unread_fed = new Set<string>();
    const empty_drop = new Set<string>();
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
            const hand = handItems(ins);
            if (!piece || (hand && hand.size === 1)) continue;
            const landing = world.laneOfDrop(ins.drop, piece, ins.mirror);
            const drop_lanes = landing ? [landing.line] : PHYSICAL_LANES;
            if (hand?.size === 0) {
                if (ins.source?.target === "chest" && containerSupply(ins.source.entity_number).kind !== "itself") for (const l of drop_lanes) walkLane(piece, l, empty_drop, () => {});
                if (noFeed(ins)) continue;
            }
            counted.add(ins.n);
            grew = true;
            for (const l of drop_lanes) {
                walkLane(piece, l, unread_fed, () => {});
                if (!hand?.size) continue;
                walkLane(piece, l, new Set(), key => {
                    const items = possible_drops.get(key) ?? new ItemSet();
                    for (const item of hand) items.add(item);
                    possible_drops.set(key, items);
                });
            }
        }
    }
    for (const piece of world.pieces) {
        if (piece.kind !== "loader" || piece.end !== "output") continue;
        const read = piece.loader?.chest != null && protoOf(piece.loader.chest) === "infinity-container" && givesOf(piece.loader.chest).size > 0;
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
        unread_fed, empty_drop, drill_reach, fit_ingredients, ingredients, sinkAccepts, handItems, waitsForDrill,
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
        .map((ins) => ({ inserter: ins.n, items: sortedOf(handItems(ins) ?? new ItemSet()) }))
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
