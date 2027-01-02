/**
 * Finds input belts of the chosen section that left-out machines directly take from or feed (one inserter or loader
 * between machine and belt; nothing over a chest). Uses the cut's own supplied `takes` lanes as the single source of
 * what the section takes, and reuses `walkBeltLane` stopping at filtered splitters like `laneDropsOf` in `shared-lanes.ts`.
 */
import { inserterFilterRowStanding } from "../config/chest-filters";
import type { FactorioData } from "../data/factorio-data-types";
import { isItemQuality, isItemRef, ItemSet, itemRef, type ItemQuality, type ItemRef } from "../data/item-ref";
import { recipeWithItemQuality } from "../entities/machine/recipe/recipe-metadata";
import { byNumber, own } from "./assemble-data";
import { endTypeOf, entitiesByNumber, ofKind, type BuildEntity } from "./build-entity";
import { burnerFuelsOf } from "./burner-fuels";
import {
    CARDINAL, filterLetsThrough, laneKey, loaderEndsOf, loaderFeed, stepFrom, walkBeltLane,
    type BuildFlows, type InserterFilter,
} from "./flows-helpers";
import type { BuildGeometry } from "./geometry-paths";
import type { ImportCutLane, ImportUnit, SharedSupply } from "./outcome";
import type { BeltPiece, BuildWorld } from "./world";

export function sharedSupplyForCut({
    kept, removed, cut_lanes, entities, world, geometry, flows, inserter_filters, data,
}: {
    kept: readonly ImportUnit[];
    removed: ReadonlySet<number>;
    cut_lanes: readonly ImportCutLane[];
    entities: readonly BuildEntity[];
    world: BuildWorld;
    geometry: BuildGeometry;
    flows: BuildFlows;
    inserter_filters: ReadonlyMap<number, InserterFilter>;
    data: FactorioData;
}): SharedSupply[] {
    const left_out = new Set(world.entities.filter(e => e.kind === "machine" && removed.has(e.entity_number)).map(e => e.entity_number));
    if (left_out.size === 0) return [];

    // Single source for what the section takes: cut lanes with role "takes" and a supply_key.
    const taken_by_lane = new Map<string, ItemRef>();
    const taken_by_line = new Map<number, ItemSet>();
    const place_of_line = new Map<number, number>();
    for (const lane of cut_lanes) {
        if (lane.role !== "takes" || lane.supply_key === undefined || lane.item === null) continue;
        taken_by_lane.set(laneKey(lane.line, lane.lane), lane.item);
        const set = taken_by_line.get(lane.line) ?? new ItemSet();
        set.add(lane.item);
        taken_by_line.set(lane.line, set);
        place_of_line.set(lane.line, lane.place);
    }
    if (taken_by_lane.size === 0) return [];

    const kept_set = new Set(kept.flatMap(u => [...u.machines, ...u.drills, ...u.chests, ...u.inserters]));
    const reads = entitiesByNumber(entities);
    const line_of_piece = new Map(geometry.lines.flatMap(line => line.pieces.map(p => [p, line.first] as const)));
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

    // Collect kept pickup pieces (where feeds count) and direct 1-step left-out takers and feeders.
    type Taker = { line: number; mover: number; machine: number };
    type Feeder = { machine: number; mover: number; piece: BeltPiece; lanes: readonly (1 | 2)[] };
    const kept_pickup_line = new Map<number, number>();
    const left_out_takers: Taker[] = [];
    const left_out_feeders: Feeder[] = [];

    for (const arm of geometry.ends) {
        if (arm.basis !== "game") continue;
        if (arm.source?.target === "belt" && arm.sink?.target === "machine") {
            const line = line_of_piece.get(arm.source.entity_number);
            if (line === undefined) continue;
            if (kept_set.has(arm.inserter) && kept_set.has(arm.sink.entity_number)) {
                kept_pickup_line.set(arm.source.entity_number, line);
            } else if (removed.has(arm.inserter) && left_out.has(arm.sink.entity_number)) {
                left_out_takers.push({ line, mover: arm.inserter, machine: arm.sink.entity_number });
            }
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
            if (kept_set.has(target)) kept_pickup_line.set(p, line);
            else if (left_out.has(target)) left_out_takers.push({ line, mover: entity.entity_number, machine: target });
        }
    }

    const line_entries = new Map<number, { feeders: Set<number>; takers: Set<number>; open_takers: Set<number> }>();
    const entryOf = (line: number) => {
        let entry = line_entries.get(line);
        if (entry === undefined) { entry = { feeders: new Set(), takers: new Set(), open_takers: new Set() }; line_entries.set(line, entry); }
        return entry;
    };

    // 1. Takes: left-out machine directly on a belt line with a supplied takes lane.
    for (const { line, mover, machine } of left_out_takers) {
        const taken = taken_by_line.get(line);
        if (taken === undefined) continue;
        const needs = recipeOf(machine).ingredients;
        if (needs === "open") {
            if ([...taken].some(item => certainFilterAllows(mover, item))) entryOf(line).open_takers.add(machine);
        } else if ([...taken].some(item => needs.has(item) && certainFilterAllows(mover, item))) {
            entryOf(line).takers.add(machine);
        }
    }

    // 2. Feeds: walk forward along belt lanes from each direct feeder to a section pickup matching line, lane, and item.
    for (const { machine, mover, piece: start_piece, lanes } of left_out_feeders) {
        const dropped = new ItemSet([...recipeOf(machine).products].filter(item => certainFilterAllows(mover, item)));
        if (dropped.size === 0) continue;
        for (const start_lane of lanes) {
            walkBeltLane(world, start_piece, start_lane, new Set(), (_, piece, at_lane) => {
                if (piece.kind === "splitter" && (ofKind(reads.get(piece.entity_number), "splitter")?.filter !== undefined
                    || reads.get(piece.entity_number)?.circuit_set?.filter?.wired)) return false;
                const line = kept_pickup_line.get(piece.entity_number);
                if (line === undefined || (at_lane !== 1 && at_lane !== 2)) return;
                const wanted = taken_by_lane.get(laneKey(line, at_lane));
                if (wanted !== undefined && dropped.has(wanted)) entryOf(line).feeders.add(machine);
            });
        }
    }

    const out: SharedSupply[] = [];
    for (const [line, { feeders, takers, open_takers }] of line_entries) {
        const place = place_of_line.get(line);
        if (place === undefined) continue;
        if (feeders.size === 0 && takers.size === 0 && open_takers.size === 0) continue;
        out.push({
            line,
            place,
            feeders: [...feeders].sort(byNumber),
            takers: [...takers].sort(byNumber),
            open_takers: [...open_takers].sort(byNumber),
        });
    }
    return out.sort((a, b) => a.place - b.place || a.line - b.line);
}
