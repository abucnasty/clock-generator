/**
 * The flows of a pasted blueprint: which items stand on each lane of each belt line, which recipe each furnace and
 * recycler has, which item each buffer chest holds, which ore each mining drill mines and where it and each recycler
 * put what they make, and the questions that the blueprint cannot answer.
 *
 * `flowsOf` reads the world (`worldOf`), the geometry (`geometryOf`), the blueprint's own entities (for a recipe, a
 * filter, a mirror) and a narrow slice of the game data. It is pure and total: the same input gives the same flows,
 * every list is sorted by a stated key, and an entity or name it cannot read is a listed case, never a throw.
 *
 * Tiles, directions and lanes are as in `world.ts`.
 */
import { pushTo } from '../common/group-by';
import { decodedItemRef, slotFilterRowStanding } from '../config/chest-filters';
import { entitiesByNumber, ofKind, type BuildEntity } from './build-entity';
import { effectiveBurnerFuels } from './burner-fuels';
import { ITEM_QUALITIES, ItemSet, isItemRef, itemRef, sameItem, type ItemQuality, type ItemRef } from '../data/item-ref';
import type { BuildGeometry, InserterEnds } from './geometry-paths';
import type { LaneFeedConflict, MixedLaneCause, RequesterBlocker } from './outcome';
import { BuildWorld, PlacedEntity, Point, resultDropOf, tileOf } from './world';
import { DROP_TILE_REACH, SINK_TYPES, reaches } from './inserter-ends';
import { extractableChestContents, siloIngredients } from './chest-offer';
import { PHYSICAL_LANES, allowedBurnerFuels, compareText, directFeedsOf, filterLetsThrough, intersect, laneKey, listOf, memoByItem, mergedOutlet, outsideFeedPaths, own, recipeItems, requestsOf, resolveInserterFilters, sortedOf, splitterLetsThrough, unprovenLanes, walkBeltLane } from './flows-helpers';
import type { BuildFlows, CircuitSet, DrillRule, DrillTargetRef, FlowsData, FlowsEntry, FlowsInputs, Found, LaneFeed, OreStep, RecyclerFlow, SectionSupplies } from './flows-helpers';

import type { DrillBeltTarget } from './drill-belts';
import { editorLoaderItems } from "./ee-loader";
import { solveFlows } from './flows-solve';
import type { LaneDrops } from './shared-lanes';
import { downstreamOf, type FlowInserter, type FlowsSolveContext } from './flows-lanes';

export function flowsOf(
    world: BuildWorld,
    geometry: BuildGeometry,
    entities: readonly BuildEntity[],
    inputs: FlowsInputs,
    data: FlowsData,
    filters = resolveInserterFilters(entities),
): BuildFlows & {
    internal_items: ItemSet;
    requester_blockers: RequesterBlocker[];
    outside_feed_keys: ReadonlySet<string>;
    mixed_lanes: MixedLaneCause[];
    silo_filter_mismatch?: number;
    section_supplies?: SectionSupplies;
    lane_drops: LaneDrops;
    lane_feeds: LaneFeed[];
    proven_lane_feeds: ReadonlyMap<string, readonly ItemRef[]>;
    offered_lane_answers: ReadonlyMap<string, readonly ItemRef[]>;
    used_stated_lanes: ReadonlySet<string>;
    used_drill_ores: ReadonlySet<number>;
    applied_lanes: ReadonlyMap<string, ItemRef | null>;
    rejected_lanes: ReadonlySet<string>;
    settled_lanes: ReadonlySet<string>;
    settled_outlets: ReadonlyMap<number, number>;
} {
    const reads = entitiesByNumber(entities);
    const answers = inputs.answers;
    const setpoint = inputs.setpoint?.item ?? null;

    const protoOf = (n: number): string | null => {
        const placed = world.entity(n);
        return placed ? (placed.prototype ?? own(data.entity_types, placed.name) ?? null) : null;
    };
    const isItem = (entry: FlowsEntry<unknown>) => entry.type === undefined || entry.type === "item";
    const itemsOf = (recipe: string, field: "ingredients" | "results", quality?: ItemQuality): ItemSet => new ItemSet(recipeItems(data, recipe, field, quality));

    // ------------------------------------------------------------ circuits, filters and recipes in the blueprint
    const circuit_set: CircuitSet[] = [];
    for (const { entity_number, circuit_set: set } of [...reads.values()].sort((a, b) => a.entity_number - b.entity_number)) {
        if (set?.recipe) circuit_set.push({ entity_number, sets: "recipe", wired: set.recipe.wired });
        if (set?.filters) circuit_set.push({ entity_number, sets: "filters", wired: set.filters.wired });
    }
    // a machine whose recipe a wired circuit sets: what it makes is the circuit's, which the blueprint cannot show
    const circuit_recipe = new Set(circuit_set.filter((c) => c.sets === "recipe" && c.wired).map((c) => c.entity_number));
    /** An inserter's explicit whitelist, if it has one */
    const whitelist = (n: number): ItemSet | null => {
        const filter = filters.get(n);
        return filter?.items.length && !filter.blacklist ? new ItemSet(filter.items) : null;
    };
    const lets = (ins: { n: number }, item: ItemRef): boolean => filterLetsThrough(filters.get(ins.n), item);
    const infinityFilters = (n: number): ItemSet => new ItemSet((ofKind(reads.get(n), "chest")?.infinity?.filters ?? []).flatMap(f => {
        const key = decodedItemRef(f.item, f.quality);
        return key === undefined ? [] : [key];
    }));
    /**
     * The slot filters of a chest: a wagon's or a car's `inventory.filters` (no `use_filters`) and an infinity chest's.
     * One behind a wagon's red bar is none: its slot takes nothing. The `bar` is the number of slots before the red bar
     */
    const slotFilters = (n: number): ItemSet => {
        const set = infinityFilters(n);
        const inventory = ofKind(reads.get(n), "vehicle")?.inventory;
        const open = protoOf(n) === "cargo-wagon" ? inventory?.bar ?? Infinity : Infinity;
        for (const f of inventory?.filters ?? []) {
            if (f.index > open) continue;
            const standing = slotFilterRowStanding(f);
            if (standing.kind === "counts") set.add(standing.item);
        }
        return set;
    };
    const blueprint_recipes = new Map<number, Found>();
    for (const e of world.entities) {
        if (e.kind !== "machine" && e.prototype !== "rocket-silo") continue;
        const read = ofKind(reads.get(e.entity_number), "machine", "rocket-silo");
        const recipe = read?.recipe;
        if (recipe === undefined || recipe === "" || circuit_recipe.has(e.entity_number)) continue;
        const quality = ITEM_QUALITIES.find(value => value === read?.recipe_quality) ?? "normal";
        blueprint_recipes.set(e.entity_number, { recipe, how: "blueprint", ...(quality !== "normal" && { quality }) });
    }
    const hasStatedContents = (n: number): boolean => {
        const contents = inputs.chest_overrides?.[n]?.contents;
        if (contents === undefined) return false;
        const proto = protoOf(n);
        const is_silo = proto === "rocket-silo";
        return (is_silo || proto === "car" || proto === "cargo-wagon") && contents.every(entry => ("slot" in entry) === !is_silo);
    };
    const statedContents = (n: number): ItemSet => {
        if (!hasStatedContents(n)) return new ItemSet();
        const contents = inputs.chest_overrides![n].contents!;
        if (contents.length === 0) return new ItemSet();
        const is_silo = protoOf(n) === "rocket-silo";
        let ingredients: ItemRef[] = [];
        if (is_silo) {
            const placed = world.entity(n);
            const found = blueprint_recipes.get(n);
            const silo_recipe = found?.recipe ?? (placed === undefined ? undefined : own(data.rocket_silo_recipes ?? {}, placed.name));
            const quality = found?.quality ?? ITEM_QUALITIES.find(value => value === ofKind(reads.get(n), "rocket-silo")?.recipe_quality) ?? "normal";
            ingredients = siloIngredients(data, silo_recipe, quality);
        }
        return new ItemSet(extractableChestContents(contents, ingredients));
    };

    const categoriesOf = (machine: string): Set<string> => new Set(listOf(own(data.crafting_machines, machine)?.crafting_categories));
    /** The recipes of a machine's crafting categories whose one item ingredient is `item` */
    const furnaceRecipes = memoByItem((machine: string, item): string[] => {
        const categories = categoriesOf(machine);
        const found: string[] = [];
        for (const [name, recipe] of Object.entries(data.recipes)) {
            if (!listOf(recipe.categories).some((c) => categories.has(c))) continue;
            const ingredients = listOf(recipe.ingredients).filter(isItem).map((x) => x.name);
            if (ingredients.length === 1 && ingredients[0] === item.name
                && itemsOf(name, "ingredients", item.quality).has(item)) found.push(name);
        }
        return found;
    });
    const smeltsTo = memoByItem((machine: string, item) => furnaceRecipes(machine, item).map(name => itemsOf(name, "results", item.quality)));
    const couldMake = memoByItem((machine: string, item) => {
        const categories = categoriesOf(machine);
        return Object.entries(data.recipes).some(([name, row]) => listOf(row.categories).some(c => categories.has(c)) && itemsOf(name, "results", item.quality).has(item));
    });

    /** A furnace that places its results itself (a recycler) */
    const isRecycler = (name: string) => own(data.crafting_machines, name)?.vector_to_place_result !== undefined;
    const smelters = world.entities.filter((e) => e.kind === "machine" && e.prototype === "furnace" && !isRecycler(e.name));

    // ------------------------------------------------------------ inserters and their ends
    type Inserter = FlowInserter;
    // An arm at a machine whose recipe a wired circuit sets is left out. Its drop can still prompt a question on a line the build uses.
    const atCircuitRecipe = (end: InserterEnds["source"]) => end !== null && end.target === "machine" && circuit_recipe.has(end.entity_number);
    const inserters: Inserter[] = geometry.ends.filter((end) => !atCircuitRecipe(end.source) && !atCircuitRecipe(end.sink)).map((end) => ({
        n: end.inserter,
        pickup: end.pickup,
        drop: end.drop,
        source: end.source,
        sink: end.sink,
        mirror: world.entity(end.inserter)?.mirror ?? false,
    }));
    const drop_basis = new Map(geometry.drops.map((d) => [d.inserter, d.line.basis]));
    const wired_arms = new Set(geometry.ends.filter((end) => atCircuitRecipe(end.source)).map((end) => end.inserter));

    // ------------------------------------------------------------ where a drill and a recycler put what they make
    const sinksAt = (point: Point): { sinks: number[]; belt: number | null } => {
        const tile = tileOf(point);
        const found = new Set<number>();
        const holder = world.entityAt(tile);
        if (holder && holder.placed && holder.prototype !== null && SINK_TYPES.includes(holder.prototype)) found.add(holder.entity_number);
        for (const v of geometry.vehicles) {
            const prototype = protoOf(v.entity_number);
            if (v.box && prototype !== null && SINK_TYPES.includes(prototype) && reaches(v.box, tile, DROP_TILE_REACH)) found.add(v.entity_number);
        }
        return { sinks: [...found].sort((a, b) => a - b), belt: holder?.kind === "belt" ? holder.entity_number : null };
    };
    const targetKindOf = (n: number): "machine" | "chest" => (world.entity(n)?.kind === "machine" ? "machine" : "chest");

    // ------------------------------------------------------------ the drill rule (steps 1 to 4)
    const step1 = (drill: string): ItemSet => {
        const categories = new Set(listOf(own(data.mining_drills, drill)?.resource_categories));
        const out = new ItemSet();
        for (const resource of Object.values(data.resources)) {
            if (!categories.has(resource.category ?? "basic-solid")) continue;
            if (typeof resource.minable?.result === "string") out.add(itemRef(resource.minable.result));
            for (const r of listOf(resource.minable?.results)) if (isItem(r)) out.add(itemRef(r.name));
        }
        return out;
    };
    /** A furnace or recycler: the candidates that are the one item ingredient of a recipe of its categories with an item of `itemset` among its results */
    const furnaceForm = (candidates: ItemSet, machine: string, itemset: ItemSet): ItemSet => {
        const out = new ItemSet();
        if (itemset.size === 0) return out;
        const categories = categoriesOf(machine);
        for (const recipe of Object.values(data.recipes)) {
            if (!listOf(recipe.categories).some((c) => categories.has(c))) continue;
            const ingredients = listOf(recipe.ingredients).filter(isItem).map((x) => x.name);
            if (ingredients.length === 1 && candidates.has(itemRef(ingredients[0])) && listOf(recipe.results).filter(isItem).some((r) => itemset.has(itemRef(r.name)))) out.add(itemRef(ingredients[0]));
        }
        return out;
    };
    const settle = (name: string, target: number): { candidates: ItemSet; final: ItemSet; steps: OreStep[] } => {
        const candidates = step1(name);
        const placed = world.entity(target)!;
        const recipe = blueprint_recipes.get(target);
        if (placed.kind === "machine" && recipe !== undefined) {
            return { candidates, final: intersect(candidates, itemsOf(recipe.recipe, "ingredients", recipe.quality)), steps: ["set-recipe"] };
        }
        const is_furnace = placed.prototype === "furnace";
        if (placed.kind === "machine" && !is_furnace) return { candidates, final: new ItemSet(), steps: [] };
        const next_machine = new ItemSet();
        const filters = new ItemSet();
        for (const ins of inserters) {
            if (ins.source?.entity_number !== target) continue;
            const wl = whitelist(ins.n);
            if (wl) for (const x of wl) filters.add(x);
            const sink = ins.sink;
            const sink_recipe = sink && sink.target === "machine" ? blueprint_recipes.get(sink.entity_number) : undefined;
            if (sink_recipe !== undefined) {
                const ingredients = itemsOf(sink_recipe.recipe, "ingredients", sink_recipe.quality);
                for (const x of wl ? intersect(ingredients, wl) : ingredients) next_machine.add(x);
            }
            if (sink && sink.target === "chest") for (const x of slotFilters(sink.entity_number)) filters.add(x);
        }
        if (placed.kind === "chest") for (const x of slotFilters(target)) filters.add(x);
        const sources: [OreStep, ItemSet][] = [
            ["next-machine", next_machine],
            ["filters", filters],
            ["setpoint", setpoint === null ? new ItemSet() : new ItemSet([setpoint])],
        ];
        const per: [OreStep, ItemSet][] = sources.map(([step, set]) => [step, placed.kind === "machine" ? furnaceForm(candidates, placed.name, set) : intersect(candidates, set)]);
        const given = per.filter(([, set]) => set.size > 0);
        const final = given.length === 0 ? new ItemSet() : given.map(([, set]) => set).reduce((a, b) => intersect(a, b));
        return { candidates, final, steps: given.map(([step]) => step) };
    };

    /** The ore of a drill onto a belt: as if it dropped where the belt's inserter puts the items, past that inserter's filters */
    const settleAtBelt = (name: string, { inserter }: DrillBeltTarget): Pick<DrillRule, "final" | "steps"> => {
        const sink = inserters.find(ins => ins.n === inserter)?.sink;
        const { candidates, final, steps } = sink ? settle(name, sink.entity_number) : { candidates: step1(name), final: new ItemSet(), steps: [] };
        const possible = steps.length > 0 ? final : candidates;
        const let_through = new ItemSet([...possible].filter(item => lets({ n: inserter }, item)));
        if (let_through.size === possible.size) return { final, steps };
        return { final: let_through, steps: steps.includes("filters") ? steps : [...steps, "filters"] };
    };

    const drill_rules: DrillRule[] = [];
    const direct_belt_drops: { entity_number: number; kind: "drill" | "recycler"; piece: number }[] = [];
    /** The lines of the drills onto a belt that are read, or left out for their ore alone: nothing else brings items there */
    const drill_lines = new Set<number>();
    for (const e of world.entities) {
        if (e.prototype !== "mining-drill") continue;
        const row = own(data.mining_drills, e.name);
        const base = { entity_number: e.entity_number, name: e.name, target: null as DrillTargetRef | null, candidates: new ItemSet(), final: new ItemSet(), steps: [] as OreStep[] };
        if (!row) {
            drill_rules.push({ ...base, left_out: "no-data" });
            continue;
        }
        const candidates = step1(e.name);
        if (candidates.size === 0) {
            drill_rules.push({ ...base, left_out: "no-ore-item" });
            continue;
        }
        const drop = resultDropOf(e, row.vector_to_place_result);
        if (!drop) {
            drill_rules.push({ ...base, candidates, left_out: "no-target" });
            continue;
        }
        const { sinks, belt } = sinksAt(drop);
        if (belt !== null) direct_belt_drops.push({ entity_number: e.entity_number, kind: "drill", piece: belt });
        if (sinks.length !== 1) {
            const at_belt = sinks.length === 0 && belt !== null ? inputs.drill_belts?.get(e.entity_number) : undefined;
            if (at_belt?.target) {
                const { piece, lane, line } = at_belt.target;
                drill_lines.add(line);
                drill_rules.push({ ...base, candidates, ...settleAtBelt(e.name, at_belt.target), target: { kind: "belt", entity_number: piece, lane }, left_out: null });
            } else drill_rules.push({
                ...base, candidates, left_out: sinks.length > 1 ? "two-targets" : belt !== null ? at_belt?.reason ?? "onto-belt" : "no-target",
                ...(belt !== null && at_belt?.note_reason !== undefined && { note_reason: at_belt.note_reason }),
            });
            continue;
        }
        const settled = settle(e.name, sinks[0]);
        drill_rules.push({ ...base, candidates, final: settled.final, steps: settled.steps, target: { kind: targetKindOf(sinks[0]), entity_number: sinks[0] }, left_out: null });
    }

    const recyclers: RecyclerFlow[] = [];
    for (const e of world.entities) {
        if (e.prototype !== "furnace") continue;
        const vector = own(data.crafting_machines, e.name)?.vector_to_place_result;
        if (vector === undefined) continue;
        const drop = resultDropOf(e, vector);
        if (!drop) {
            recyclers.push({ entity_number: e.entity_number, mirrored: e.mirror, target: null, reason: "no-data" });
            continue;
        }
        const { sinks, belt } = sinksAt(drop);
        if (belt !== null) direct_belt_drops.push({ entity_number: e.entity_number, kind: "recycler", piece: belt });
        recyclers.push({
            entity_number: e.entity_number,
            mirrored: e.mirror,
            target: sinks.length === 1 ? { kind: targetKindOf(sinks[0]), entity_number: sinks[0] } : null,
            reason: sinks.length === 1 ? null : sinks.length > 1 ? "two-targets" : "no-target",
        });
    }

    // Read inbound topology before filters can erase an incoming item route.
    const incoming = new Set([
        ...geometry.ends.flatMap(end => end.sink?.target === "chest" ? [end.sink.entity_number] : []),
        ...[...drill_rules, ...recyclers].flatMap(row => row.target?.kind === "chest" ? [row.target.entity_number] : []),
        ...world.pieces.flatMap(piece => piece.kind === "loader" && piece.end === "input" && piece.loader?.chest != null ? [piece.loader.chest] : []),
    ]);
    const requester_pickups = new Set(geometry.ends.flatMap(end => end.source?.target === "chest" ? [end.source.entity_number] : []));
    const routed_requesters = new Set(inserters.flatMap(ins => ins.source?.target === "chest" && ins.sink !== null ? [ins.source.entity_number] : []));
    const item_names = new Set(data.items);
    const requester_stock = new Map<number, ItemSet>();
    const requester_blockers: RequesterBlocker[] = [];
    for (const n of [...requester_pickups].sort((a, b) => a - b)) {
        const chest = ofKind(reads.get(n), "chest");
        if (chest?.prototype !== "requester-chest" || protoOf(n) !== "logistic-container") continue;
        const requested = inputs.requester_blockers?.get(n) ?? requestsOf(chest, item_names);
        const has_incoming = incoming.has(n);
        // A requester with no active requests can still act as an ordinary chest on an incoming route.
        if (requested instanceof ItemSet && requested.size === 0 && has_incoming) continue;
        const blocker: RequesterBlocker | undefined = requested instanceof ItemSet
            ? (has_incoming ? { entity_number: n, reason: "incoming" } : undefined)
            : requested;
        if (blocker && routed_requesters.has(n)) requester_blockers.push(blocker);
        requester_stock.set(n, !blocker && requested instanceof ItemSet ? requested : new ItemSet());
    }
    const requesterPickup = (ins: Inserter) => ins.source?.target === "chest" && requester_stock.has(ins.source.entity_number);

    // ------------------------------------------------------------ the lines that inserters touch
    const line_of_piece = new Map<number, number>();
    for (const line of geometry.lines) for (const p of line.pieces) line_of_piece.set(p, line.first);
    const touched = new Set<number>();
    for (const ins of inserters) {
        for (const end of [ins.source, ins.sink]) {
            if (end && end.target === "belt") {
                const line = line_of_piece.get(end.entity_number);
                if (line !== undefined) touched.add(line);
            }
        }
    }
    const read_lines = geometry.lines.filter((l) => touched.has(l.first));
    const outlet_of = new Map(read_lines.map(line => [line.first, inputs.settled_outlets?.get(line.first) ?? mergedOutlet(world, line)]));
    const machineFuels = (entity_number: number, machine_name: string): readonly ItemRef[] =>
        effectiveBurnerFuels(listOf(own(data.crafting_machines, machine_name)?.burner_fuels), inputs.machine_fuels?.[entity_number]);

    const line_takers = new Map<number, Inserter[]>();
    const fuel_takers = new Map<number, { piece: number; fuels: ItemRef[] }[]>();
    for (const ins of inserters) {
        if (ins.source?.target !== "belt") continue;
        const piece = ins.source.entity_number;
        const line = line_of_piece.get(piece);
        if (line === undefined) continue;
        pushTo(line_takers, line, ins);
        if (ins.sink?.target !== "machine") continue;
        const fuels = allowedBurnerFuels(machineFuels(ins.sink.entity_number, ins.sink.name), filters.get(ins.n));
        if (fuels.length === 0) continue;
        pushTo(fuel_takers, line, { piece, fuels });
    }

    const walkLane: FlowsSolveContext["walkLane"] = (piece, lane, seen, visit, item) => walkBeltLane(world, piece, lane, seen, visit,
        item && ((from, next) => splitterLetsThrough(from, reads.get(from.entity_number), next, item)));

    const resultDrop = (entity: PlacedEntity) => {
        const vector = entity.prototype === "mining-drill" ? own(data.mining_drills, entity.name)?.vector_to_place_result
            : entity.prototype === "furnace" ? own(data.crafting_machines, entity.name)?.vector_to_place_result : undefined;
        return resultDropOf(entity, vector);
    };
    // a belt that only its drill supplies gets nothing from outside, whatever the edge of the paste shows
    const outside_paths = new Set([...inputs.outside_feed_keys ?? outsideFeedPaths(world, geometry, reads, read_lines, resultDrop)]
        .filter(key => !drill_lines.has(Number(key.split(":")[1]))));
    const drills_onto_belts = new Set(drill_rules.flatMap(rule => rule.target?.kind === "belt" ? [rule.entity_number] : []));
    const unreadResultDrop = (entity: PlacedEntity) => drills_onto_belts.has(entity.entity_number) ? null : resultDrop(entity);
    const unproven_lanes = unprovenLanes(world, geometry, reads, unreadResultDrop);

    const silo_takers = inserters.filter(ins => ins.source?.target === "belt" && ins.sink?.target === "chest"
        && protoOf(ins.sink.entity_number) === "rocket-silo");
    // A wired recipe leaves the drop's item unknown on every lane it reaches, including on its own line.
    const wired_reach = new Set<string>();
    const wired_reach_other = new Set<string>();
    const unread_feeds: LaneFeed[] = directFeedsOf(world, geometry.ends, reads, unreadResultDrop)
        .flatMap(({ piece, lanes }) => lanes.map(lane => ({ piece: piece.entity_number, lane, item: null })));
    for (const d of geometry.drops) {
        const piece = world.piece(d.piece);
        if (!wired_arms.has(d.inserter) || piece === undefined || d.line.value === null) continue;
        unread_feeds.push({ piece: d.piece, lane: d.line.value % 2 === 1 ? 1 : 2, item: null });
        const from_line = line_of_piece.get(d.piece);
        walkLane(piece, d.line.value, new Set(), (key, reached) => {
            wired_reach.add(key);
            if (line_of_piece.get(reached.entity_number) !== from_line) wired_reach_other.add(key);
        });
    }

    // ------------------------------------------------------------ one run of the fixed point, with the answers given so far
    // an infinity chest with removal off and no filter row that an inserter from a belt drops into: a chest of the one item
    // its feeds bring it, as the engine reads such a chest (config/belt-buffer.ts)
    const belt_chests = world.entities.filter((e) => e.kind === "chest" && protoOf(e.entity_number) === "infinity-container"
        && ofKind(reads.get(e.entity_number), "chest")?.infinity?.remove_unfiltered_items !== true && infinityFilters(e.entity_number).size === 0
        && inserters.some((ins) => ins.sink?.target === "chest" && ins.sink.entity_number === e.entity_number && ins.source !== null && world.piece(ins.source.entity_number) !== undefined))
        .map((e) => e.entity_number);

    const belt_chest_set = new Set(belt_chests);
    const fillsChest = (n: number): boolean => world.entity(n)?.kind === "chest" && !requester_stock.has(n) && protoOf(n) !== "infinity-container";
    const taken_from = new Set(inserters.flatMap(ins => ins.source?.target === "belt" ? [ins.source.entity_number] : []));
    const drops_onto = new Map(inserters.map(ins => [ins.n, ins]));
    const dropPiecesUpTo = (answers: ReadonlyMap<string, ItemRef | null>) => memoByItem((n: number, item) => {
        const { sink, drop, mirror } = drops_onto.get(n)!;
        const piece = sink?.target === "belt" ? world.piece(sink.entity_number) : undefined;
        const reached = new Set<number>();
        if (piece === undefined) return reached;
        const landing = world.laneOfDrop(drop, piece, mirror), seen = new Set<string>();
        for (const l of landing ? [landing.line] : PHYSICAL_LANES) walkLane(piece, l, seen, (_, { entity_number }, lane) => {
            if (answers.has(`lane-item:${line_of_piece.get(entity_number)}:${lane}`)) return false;
            if (taken_from.has(entity_number)) reached.add(entity_number);
        }, item);
        return reached;
    });

    const solve_ctx: Omit<FlowsSolveContext, "dropPiecesToAnswers"> = {
        editor_loader_items: editorLoaderItems(world, geometry, reads),
        world, geometry, data, reads, answers, filters, protoOf, isItem, itemsOf, circuit_set,
        whitelist, lets, infinityFilters, slotFilters, hasStatedContents, statedContents, blueprint_recipes, categoriesOf,
        furnaceRecipes, smelters, inserters, wired_arms, incoming, drill_rules, recyclers,
        requester_stock, requesterPickup, line_of_piece, read_lines, outlet_of,
        drop_basis, line_takers, fuel_takers, machineFuels, walkLane, outside_paths, unproven_lanes, may_settle: inputs.settled_lanes,
        silo_takers, wired_reach, wired_reach_other, belt_chests, belt_chest_set,
        fillsChest, dropPieces: dropPiecesUpTo(new Map()), smeltsTo, couldMake, downstream: downstreamOf(world, inserters, recyclers, walkLane),
    };
    const solve = (applied: ReadonlyMap<string, ItemRef | null>, filled: ReadonlyMap<string, ItemRef>, rejected: ReadonlyMap<string, LaneFeedConflict>) =>
        solveFlows({ ...solve_ctx, dropPiecesToAnswers: dropPiecesUpTo(applied) }, applied, filled, rejected);

    // an answer counts only for a key that is asked; one answer can make another key appear, so this repeats until none is added.
    // A fill is read from the last run and put on its lane in the next, as an answer is, until the fills it reads are the fills it was given.
    const applied = new Map<string, ItemRef | null>(inputs.supply_items);
    const answered_outside = new Set<string>();
    if (inputs.lane_values !== undefined) {
        for (const lane_key of Object.keys(inputs.lane_values).sort(compareText)) {
            const item = inputs.lane_values[lane_key]?.item;
            if (item === undefined) continue;
            const key = `lane-item:${lane_key}`;
            applied.set(key, item);
            if (outside_paths.has(key)) answered_outside.add(key);
        }
    }
    /** The conflict with the two items that both reach the lane, read from a run with no answer: an answer may bring an item by a loop */
    const withProvenItems = (key: string, conflict: LaneFeedConflict): LaneFeedConflict => {
        const { proven_feeds } = solve(new Map(), new Map(), new Map());
        const [first, lane] = key.split(":").slice(1).map(Number);
        const named = [applied.get(key), conflict.item];
        const isNamed = (item: ItemRef) => named.some(it => isItemRef(it) && sameItem(it, item));
        const reaching = (geometry.lines.find(line => line.first === first)?.pickups ?? [])
            .map(({ piece }) => sortedOf(proven_feeds.get(laneKey(piece, lane)) ?? new ItemSet()))
            .filter(items => items.length >= 2)
            .sort((a, b) => b.filter(isNamed).length - a.filter(isNamed).length)[0];
        if (reaching === undefined) return conflict;
        const chosen = new ItemSet([...reaching.filter(isNamed), ...reaching.filter(item => !isNamed(item))].slice(0, 2));
        const [one, other] = sortedOf(chosen);
        return { ...conflict, both_reach: [one, other] };
    };
    const catalog = new Set(data.items);
    const rejected = new Map(inputs.feed_conflicts);
    for (const key of rejected.keys()) applied.delete(key);
    let filled: ReadonlyMap<string, ItemRef> = new Map();
    const seen = new Set<string>();
    for (;;) {
        const solved = solve(applied, filled, rejected);
        if (solved.conflicts.size > 0) {
            for (const [key, conflict] of solved.conflicts) {
                rejected.set(key, withProvenItems(key, conflict));
                applied.delete(key);
            }
            filled = new Map();
            seen.clear();
            continue;
        }
        const outside = new Set(solved.flows.questions.filter(q => q.reason === "outside-feed").map(q => q.key));
        const added = solved.flows.questions.map(q => q.key)
            .filter(key => !applied.has(key) && !rejected.has(key) && (() => {
                    const answer = own(answers, key);
                    if (isItemRef(answer)) return !outside.has(key) || catalog.has(answer.name);
                    return answer === null && key.startsWith("lane-item:");
                })())
            .sort(compareText);
        const settled = solved.fills.size === filled.size && [...solved.fills].every(([key, item]) => sameItem(filled.get(key), item));
        const state = JSON.stringify([
            [...applied].sort((a, b) => compareText(a[0], b[0])),
            [...solved.fills].sort((a, b) => compareText(a[0], b[0])),
            added,
        ]);
        if ((added.length === 0 && settled) || seen.has(state)) {
            return {
                ...solved.flows,
                ...(direct_belt_drops.length > 0 && { direct_belt_drops }),
                internal_items: solved.internalItems(),
                requester_blockers,
                outside_feed_keys: new Set([...answered_outside, ...outside]),
                mixed_lanes: solved.mixed_lanes,
                silo_filter_mismatch: solved.silo_filter_mismatch,
                lane_drops: solved.laneDrops(),
                lane_feeds: [...solved.lane_feeds, ...unread_feeds],
                proven_lane_feeds: solved.proven_lane_feeds,
                offered_lane_answers: solved.offered_lane_answers,
                used_stated_lanes: solved.used_stated_lanes,
                used_drill_ores: solved.used_drill_ores,
                applied_lanes: new Map([...applied].filter(([key]) => key.startsWith("lane-item:")).map(([key, value]) => [key.slice("lane-item:".length), value])),
                rejected_lanes: new Set([...rejected.keys()].filter(key => key.startsWith("lane-item:")).map(key => key.slice("lane-item:".length))),
                settled_lanes: solved.settled_lanes,
                settled_outlets: solved.settled_outlets,
                ...(inputs.find_section_supplies && { section_supplies: solved.sectionSupplies() }),
            };
        }
        seen.add(state);
        for (const key of added) {
            const answer = answers[key];
            if (isItemRef(answer) || answer === null) applied.set(key, answer);
            if (outside.has(key)) answered_outside.add(key);
        }
        filled = solved.fills;
    }
}
