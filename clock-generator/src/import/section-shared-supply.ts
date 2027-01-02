/**
 * Finds input belts of the chosen section that left-out machines directly take from or feed (one inserter or loader
 * between machine and belt; nothing over a chest). Reuses `walkBeltLane` and stops at filtered splitters like
 * `laneDropsOf` in `shared-lanes.ts`. Anything not shown for certain gives no note; only an open-recipe taker gets `possible: true`.
 */
import { pushTo } from "../common/group-by";
import { inserterFilterRowStanding } from "../config/chest-filters";
import type { FactorioData } from "../data/factorio-data-types";
import { isItemQuality, isItemRef, ItemSet, itemRef, type ItemQuality, type ItemRef } from "../data/item-ref";
import { recipeWithItemQuality } from "../entities/machine/recipe/recipe-metadata";
import { byNumber, own } from "./assemble-data";
import { endTypeOf, entitiesByNumber, ofKind, type BuildEntity } from "./build-entity";
import { burnerFuelsOf } from "./burner-fuels";
import {
    CARDINAL, PHYSICAL_LANES, filterLetsThrough, laneKey, loaderEndsOf, loaderFeed, stepFrom, walkBeltLane,
    type BuildFlows, type InserterFilter,
} from "./flows-helpers";
import type { BuildGeometry } from "./geometry-paths";
import type { ImportBuild, ImportUnit, SharedSupply } from "./outcome";
import type { BeltPiece, BuildWorld } from "./world";

export function sharedSupplyForCut({
    kept, removed, whole, entities, world, geometry, flows, inserter_filters, data,
}: {
    kept: readonly ImportUnit[];
    removed: ReadonlySet<number>;
    whole: ImportBuild;
    entities: readonly BuildEntity[];
    world: BuildWorld;
    geometry: BuildGeometry;
    flows: BuildFlows;
    inserter_filters: ReadonlyMap<number, InserterFilter>;
    data: FactorioData;
}): SharedSupply[] {
    const left_out = new Set(world.entities.filter(e => e.kind === "machine" && removed.has(e.entity_number)).map(e => e.entity_number));
    if (left_out.size === 0) return [];

    const kept_set = new Set(kept.flatMap(u => [...u.machines, ...u.drills, ...u.chests, ...u.inserters]));
    const reads = entitiesByNumber(entities);
    const line_of_piece = new Map(geometry.lines.flatMap(line => line.pieces.map(p => [p, line.first] as const)));
    const place_of_line = new Map(whole.layout.lines.map(line => [line.first, line.place] as const));
    const wired_recipes = new Set(flows.circuit_set.filter(c => c.sets === "recipe" && c.wired).map(c => c.entity_number));
    const furnace_flows = new Map(flows.machines.map(m => [m.entity_number, m] as const));

    const certainFilterAllows = (mover: number, item: ItemRef): boolean => {
        const read = reads.get(mover);
        if (read?.circuit_set?.filters?.wired) return false;
        if (read?.kind === "loader") {
            const rows = new ItemSet();
            for (const row of read.filters) {
                const standing = inserterFilterRowStanding(row);
                if (standing.kind !== "counts") return false;
                rows.add(standing.item);
            }
            return rows.size === 0 || rows.has(item) !== (read.filter_mode === "blacklist");
        }
        const filter = inserter_filters.get(mover);
        return (filter === undefined || (filter.causes.length === 0 && !filter.missing_item)) && filterLetsThrough(filter, item);
    };

    const recipe_cache = new Map<number, { products: ItemSet; ingredients: ItemSet | "open" }>();
    const recipeOf = (machine: number): { products: ItemSet; ingredients: ItemSet | "open" } => {
        const cached = recipe_cache.get(machine);
        if (cached !== undefined) return cached;
        if (wired_recipes.has(machine)) {
            const open = { products: new ItemSet(), ingredients: "open" as const };
            recipe_cache.set(machine, open);
            return open;
        }
        const products = new ItemSet();
        const ingredients = new ItemSet();
        const read = ofKind(reads.get(machine), "machine");
        const flow = furnace_flows.get(machine);
        const recipe_name = read?.recipe ?? flow?.recipe ?? undefined;
        const recipe = recipe_name === undefined ? undefined : own(data.recipe, recipe_name);
        const raw_quality = flow?.quality ?? read?.recipe_quality;
        if (recipe !== undefined && (raw_quality === undefined || isItemQuality(raw_quality))) {
            const quality: ItemQuality = raw_quality !== undefined && recipe.allow_quality !== false ? raw_quality : "normal";
            try {
                const qualified = recipeWithItemQuality(recipe, quality);
                const addAll = (entries: readonly { type?: string; name: string | ItemRef }[], out: ItemSet) => {
                    for (const e of entries) if (e.type !== "fluid") out.add(isItemRef(e.name) ? e.name : itemRef(e.name, quality));
                };
                addAll(qualified.results, products);
                addAll(qualified.ingredients, ingredients);
            } catch { /* unsupported quality override stays silent */ }
        }
        const proto = world.entity(machine)?.name;
        if (proto !== undefined) for (const fuel of burnerFuelsOf(data, proto)) ingredients.add(fuel);
        const entry = { products, ingredients };
        recipe_cache.set(machine, entry);
        return entry;
    };

    // Known items on each belt lane from whole-paste flows and answered lanes.
    const lane_items = new Map<string, ItemSet>();
    const addLaneItem = (line: number, lane: 1 | 2, item: ItemRef) => {
        const key = laneKey(line, lane);
        const set = lane_items.get(key) ?? new ItemSet();
        set.add(item);
        lane_items.set(key, set);
    };
    for (const flow of flows.lanes) if (!flow.waiting && !flow.unread_drop) for (const item of flow.items) addLaneItem(flow.line, flow.lane, item);
    for (const line of whole.layout.lines) {
        const belt = whole.belts.find(b => b.id === line.belt);
        for (const [index, lane] of (belt?.lanes ?? []).entries()) {
            const number = line.lane_lines?.[index];
            if (number !== undefined && lane.ingredient !== null) addLaneItem(line.first, number, lane.ingredient);
        }
    }

    // Collect direct 1-step pickups (kept & left-out) and direct 1-step left-out feeders from inserters and loaders.
    type Pickup = { line: number; piece: number; mover: number; machine: number };
    type Feeder = { machine: number; mover: number; piece: BeltPiece; lanes: readonly (1 | 2)[] };
    const kept_pickups: Pickup[] = [];
    const left_out_takers: Pickup[] = [];
    const left_out_feeders: Feeder[] = [];

    for (const arm of geometry.ends) {
        if (arm.basis !== "game") continue;
        if (arm.source?.target === "belt" && arm.sink?.target === "machine") {
            const line = line_of_piece.get(arm.source.entity_number);
            if (line === undefined) continue;
            const pickup = { line, piece: arm.source.entity_number, mover: arm.inserter, machine: arm.sink.entity_number };
            if (kept_set.has(arm.inserter) && kept_set.has(arm.sink.entity_number)) kept_pickups.push(pickup);
            else if (removed.has(arm.inserter) && left_out.has(arm.sink.entity_number)) left_out_takers.push(pickup);
        } else if (arm.source?.target === "machine" && arm.sink?.target === "belt" && left_out.has(arm.source.entity_number)) {
            const piece = world.piece(arm.sink.entity_number);
            const landing = piece && world.laneOfDrop(arm.drop, piece, world.entity(arm.inserter)?.mirror ?? false);
            if (piece && landing) left_out_feeders.push({ machine: arm.source.entity_number, mover: arm.inserter, piece, lanes: [landing.line] });
        }
    }

    for (const entity of world.entities) {
        if ((entity.prototype !== "loader" && entity.prototype !== "loader-1x1") || !entity.placed || !CARDINAL.includes(entity.direction)) continue;
        const piece = world.piece(entity.entity_number);
        const raw_type = endTypeOf(reads.get(entity.entity_number));
        const ends = loaderEndsOf(world, entity);
        if (ends === null) continue;
        if ((piece?.end ?? raw_type) === "output") {
            const feed = loaderFeed(world, entity, raw_type);
            if (feed !== null && feed.lanes.length > 0 && feed.source !== undefined && left_out.has(feed.source)) {
                left_out_feeders.push({ machine: feed.source, mover: entity.entity_number, piece: feed.piece, lanes: feed.lanes });
            }
            continue;
        }
        const target = world.entityAt(stepFrom(ends.front, entity.direction))?.entity_number;
        if (target === undefined || world.entity(target)?.kind !== "machine") continue;
        const back = world.piece(world.entityAt(stepFrom(ends.back, entity.direction, -1))?.entity_number ?? 0);
        const feeder_pieces = piece !== undefined ? piece.inputs
            : back !== undefined && back.direction === entity.direction
                && (back.kind === "belt" || back.kind === "splitter" || (back.kind === "underground" && back.end === "output"))
                ? [back.entity_number] : [];
        for (const p of feeder_pieces) {
            const line = line_of_piece.get(p);
            if (line === undefined) continue;
            const pickup = { line, piece: p, mover: entity.entity_number, machine: target };
            if (kept_set.has(target)) kept_pickups.push(pickup);
            else if (left_out.has(target)) left_out_takers.push(pickup);
        }
    }
    if (kept_pickups.length === 0) return [];

    // Index what the section takes at each pickup piece and on each input belt line.
    const pickups_at_piece = new Map<number, { line: number; mover: number; needs: ItemSet }[]>();
    const section_items_on_line = new Map<number, ItemSet>();
    for (const { line, piece, mover, machine } of kept_pickups) {
        const needs = recipeOf(machine).ingredients;
        if (needs === "open" || needs.size === 0) continue;
        pushTo(pickups_at_piece, piece, { line, mover, needs });
        for (const lane of PHYSICAL_LANES) {
            for (const item of lane_items.get(laneKey(line, lane)) ?? []) {
                if (!needs.has(item) || !certainFilterAllows(mover, item)) continue;
                const set = section_items_on_line.get(line) ?? new ItemSet();
                set.add(item);
                section_items_on_line.set(line, set);
            }
        }
    }

    const line_entries = new Map<number, { feeders: Set<number>; takers: Set<number>; open_takers: Set<number> }>();
    const entryOf = (line: number) => {
        let entry = line_entries.get(line);
        if (entry === undefined) { entry = { feeders: new Set(), takers: new Set(), open_takers: new Set() }; line_entries.set(line, entry); }
        return entry;
    };

    // 1. Takes: left-out machine directly on a section input belt (upstream or downstream).
    for (const { line, mover, machine } of left_out_takers) {
        const taken = section_items_on_line.get(line);
        if (taken === undefined || taken.size === 0) continue;
        const needs = recipeOf(machine).ingredients;
        if (needs === "open") {
            if ([...taken].some(item => certainFilterAllows(mover, item))) entryOf(line).open_takers.add(machine);
        } else if ([...taken].some(item => needs.has(item) && certainFilterAllows(mover, item))) {
            entryOf(line).takers.add(machine);
        }
    }

    // 2. Feeds: walk forward along belt lanes from each direct feeder to any section pickup, stopping at filtered splitters.
    for (const { machine, mover, piece: start_piece, lanes } of left_out_feeders) {
        const dropped = new ItemSet([...recipeOf(machine).products].filter(item => certainFilterAllows(mover, item)));
        if (dropped.size === 0) continue;
        for (const start_lane of lanes) {
            walkBeltLane(world, start_piece, start_lane, new Set(), (_, piece) => {
                if (piece.kind === "splitter" && (ofKind(reads.get(piece.entity_number), "splitter")?.filter !== undefined
                    || reads.get(piece.entity_number)?.circuit_set?.filter?.wired)) return false;
                for (const { line, mover: kept_mover, needs } of pickups_at_piece.get(piece.entity_number) ?? []) {
                    if ([...dropped].some(item => needs.has(item) && certainFilterAllows(kept_mover, item))) entryOf(line).feeders.add(machine);
                }
            });
        }
    }

    const out: SharedSupply[] = [];
    for (const [line, { feeders, takers, open_takers }] of line_entries) {
        const place = place_of_line.get(line);
        if (place === undefined) continue;
        const all_takers = new Set([...takers, ...open_takers]);
        const machines = [...new Set([...feeders, ...all_takers])].sort(byNumber);
        if (machines.length === 0) continue;
        const way: SharedSupply["way"] = feeders.size > 0 && all_takers.size > 0 ? "both" : feeders.size > 0 ? "feeds" : "takes";
        out.push({ line, place, way, machines, ...(open_takers.size > 0 && { possible: true as const }) });
    }
    return out.sort((a, b) => a.place - b.place || a.line - b.line);
}
