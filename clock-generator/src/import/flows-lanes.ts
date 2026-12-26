import type { BlueprintEntityRead } from './blueprint-entities';
import { ItemMap, ItemSet, isItemRef, sameItem, type ItemQuality, type ItemRef } from '../data/item-ref';
import { soleFuelOf } from './burner-fuels';
import type { BuildGeometry, InserterEnds } from './geometry-paths';
import type { LaneFeedConflict, MixedLaneCause } from './outcome';
import type { BeltPiece, BuildWorld, PlacedEntity, Point } from './world';
import { PHYSICAL_LANES, allowsSplitterFeed, compareText, filterLetsThrough, intersect, laneKey, listOf, own, soleOutlet, sortedOf, walkBeltLane } from './flows-helpers';
import type { CircuitSet, DrillRule, DropHand, FlowQuestion, FlowsData, FlowsEntry, Found, InserterFilter, LaneFlow, LaneSource, RecyclerFlow, SectionSupplies, Tag, UnreadFlow } from './flows-helpers';

export type FlowInserter = { n: number; pickup: Point; drop: Point; source: InserterEnds["source"]; sink: InserterEnds["sink"]; mirror: boolean };

export interface FlowsSolveContext {
    editor_loader_items: ReadonlyMap<number, string>;
    world: BuildWorld;
    geometry: BuildGeometry;
    data: FlowsData;
    reads: ReadonlyMap<number, BlueprintEntityRead>;
    answers: Record<string, unknown>;
    filters: ReadonlyMap<number, InserterFilter>;
    protoOf: (n: number) => string | null;
    isItem: (entry: FlowsEntry<unknown>) => boolean;
    itemsOf: (recipe: string, field: "ingredients" | "results", quality?: ItemQuality) => ItemSet;
    circuit_set: CircuitSet[];
    whitelist: (n: number) => ItemSet | null;
    lets: (ins: { n: number }, item: ItemRef) => boolean;
    infinityFilters: (n: number) => ItemSet;
    slotFilters: (n: number) => ItemSet;
    blueprint_recipes: ReadonlyMap<number, Found>;
    categoriesOf: (machine: string) => Set<string>;
    furnaceRecipes: (machine: string, item: ItemRef) => string[];
    smelters: PlacedEntity[];
    inserters: FlowInserter[];
    wired_arms: ReadonlySet<number>;
    incoming: ReadonlySet<number>;
    drill_rules: DrillRule[];
    recyclers: RecyclerFlow[];
    requester_stock: ReadonlyMap<number, ItemSet>;
    requesterPickup: (ins: FlowInserter) => boolean;
    line_of_piece: ReadonlyMap<number, number>;
    read_lines: BuildGeometry["lines"];
    /** By line, the piece where both sides of a merge are read */
    outlet_of: ReadonlyMap<number, number | undefined>;
    drop_basis: ReadonlyMap<number, BuildGeometry["drops"][number]["line"]["basis"]>;
    line_takers: ReadonlyMap<number, FlowInserter[]>;
    fuel_takers: ReadonlyMap<number, { piece: number; fuels: ItemRef[] }[]>;
    walkLane: (piece: BeltPiece, lane: number, seen: Set<string>, visit: (key: string, piece: BeltPiece) => void | false) => void;
    outside_paths: ReadonlySet<string>;
    unproven_lanes: ReadonlySet<string>;
    /** In a section, the only lanes that may be settled without their question */
    may_settle: ReadonlySet<string> | undefined;
    silo_takers: FlowInserter[];
    wired_reach: ReadonlySet<string>;
    wired_reach_other: ReadonlySet<string>;
    belt_chests: number[];
    belt_chest_set: ReadonlySet<number>;
}

/** The pieces at which a line's lanes are read where no pickup says it */
export const laneReadPieces = (line: BuildGeometry["lines"][number], outlet_of: FlowsSolveContext["outlet_of"]): readonly number[] => {
    const outlet = outlet_of.get(line.first);
    return outlet === undefined ? line.pieces : [outlet];
};

export interface ClassifyReadLinesState {
    applied: ReadonlyMap<string, ItemRef | null>;
    rejected: ReadonlyMap<string, LaneFeedConflict>;
    lane: ReadonlyMap<string, ItemSet>;
    dropped: ReadonlyMap<string, ItemSet>;
    possible_drops: ReadonlyMap<string, ItemSet>;
    proven_feeds: ReadonlyMap<string, ItemSet>;
    known_feeds: ReadonlyMap<string, ItemMap<LaneFeedConflict>>;
    tags: ReadonlyMap<string, Set<Tag>>;
    unread_fed: ReadonlySet<string>;
    drill_reach: ReadonlySet<string>;
    fit_ingredients: ReadonlyMap<number, ItemSet>;
    ingredients: (n: number) => ItemSet | null;
    sinkAccepts: (ins: FlowInserter) => ItemSet | null;
    handItems: (ins: FlowInserter) => ItemSet | null;
    waitsForDrill: (line: BuildGeometry["lines"][number]) => boolean;
}

export function classifyReadLines(ctx: FlowsSolveContext, state: ClassifyReadLinesState): {
    fills: Map<string, ItemRef>;
    conflicts: Map<string, LaneFeedConflict>;
    lanes: LaneFlow[];
    unread: UnreadFlow[];
    questions: FlowQuestion[];
    mixed_lanes: MixedLaneCause[];
    settled_lanes: ReadonlySet<string>;
    settled_outlets: ReadonlyMap<number, number>;
} {
    const {
        world, data, reads, whitelist, lets, inserters, read_lines, outlet_of,
        line_takers, fuel_takers, outside_paths, unproven_lanes, may_settle, silo_takers, wired_reach, wired_reach_other,
    } = ctx;
    const {
        applied, rejected, lane, dropped, possible_drops, proven_feeds, known_feeds, tags,
        unread_fed, drill_reach, fit_ingredients, ingredients, sinkAccepts, handItems, waitsForDrill,
    } = state;
    type Inserter = FlowInserter;
    /**
     * The fuel rule: the one fuel of the machines that the inserters from a fed line take nothing to from its dropped
     * lane, for the empty lane `l` beside it; null where the rule does not hold. An
     * inserter's hand on the line is its whitelist, else its machine's ingredients, met with what the other lane holds at
     * the inserter's own pickup piece (an inserter above the drop meets nothing there). A fuel taker is an inserter into a machine whose recipe takes an item and whose burner
     * burns exactly one item that is no ingredient (`soleFuelOf`). The rule holds
     * when every fuel taker's hand on the line is empty, at least one inserter's is, every inserter with an empty hand
     * is a fuel taker of the same fuel that its filters let through, each of their machines gets every item ingredient
     * by an inserter from elsewhere, and no feed the flows cannot read reaches lane `l`.
     */
    const suggestedFuel = (line: BuildGeometry["lines"][number], l: 1 | 2): ItemRef | null => {
        const pieces = new Set(line.pieces);
        const fromLine = (ins: Inserter) => ins.source?.target === "belt" && pieces.has(ins.source.entity_number);
        const fuelOf = (ins: Inserter): ItemRef | null => {
            if (ins.sink?.target !== "machine") return null;
            const need = ingredients(ins.sink.entity_number);
            const name = world.entity(ins.sink.entity_number)?.name;
            return need === null || name === undefined ? null : soleFuelOf(listOf(own(data.crafting_machines, name)?.burner_fuels), need);
        };
        let fuel: ItemRef | null = null;
        const takers: Inserter[] = [];
        for (const ins of line_takers.get(line.first) ?? []) {
            const other = lane.get(laneKey(ins.source!.entity_number, 3 - l)) ?? new ItemSet();
            const wants = whitelist(ins.n) ?? sinkAccepts(ins);
            const empty = (wants === null ? other : intersect(wants, other)).size === 0;
            const f = fuelOf(ins);
            if (!empty && f !== null) return null;
            if (!empty) continue;
            if (f === null || reads.get(ins.n)?.control_behavior?.circuit_set_filters === true
                || !lets(ins, f) || (fuel !== null && !sameItem(f, fuel))) return null;
            fuel = f;
            takers.push(ins);
        }
        if (fuel === null) return null;
        for (const taker of takers) {
            const machine = taker.sink!.entity_number;
            const brought = new ItemSet();
            for (const ins of inserters) {
                if (ins.sink?.target !== "machine" || ins.sink.entity_number !== machine || ins.source === null || fromLine(ins)) continue;
                for (const x of handItems(ins) ?? []) brought.add(x);
            }
            if ([...(ingredients(machine) ?? [])].some((x) => !brought.has(x))) return null;
        }
        return line.pieces.some((p) => unread_fed.has(laneKey(p, l)) || wired_reach.has(laneKey(p, l))) ? null : fuel;
    };

    const fills = new Map<string, ItemRef>();
    const conflicts = new Map<string, LaneFeedConflict>();
    const lanes: LaneFlow[] = [];
    const unread: UnreadFlow[] = [];
    const questions: FlowQuestion[] = [];
    const mixed_lanes: MixedLaneCause[] = [];
    const settled_lanes = new Set<string>();
    const settled_outlets = new Map<number, number>();
    /**
     * What is dropped onto a lane where the line is taken from or leaves, and after that, without what lies only on
     * a belt that loads the line from its side. Null where something else can reach the lane, or where the line shows no such place.
     */
    const droppedPastSideLoads = (line: BuildGeometry["lines"][number], l: 1 | 2): ItemSet | null => {
        const outlet = soleOutlet(world, line);
        const starts = outlet === undefined ? line.pickups.map(pickup => pickup.piece) : [outlet];
        if (starts.length === 0) return null;
        const members = new Set(line.pieces);
        const items = new ItemSet();
        const seen = new Set<string>();
        let proven = true;
        for (const start of starts) walkBeltLane(world, world.piece(start)!, l, seen, (key, piece, at) => {
            if (at !== l || !members.has(piece.entity_number)) return false;
            for (const item of dropped.get(key) ?? []) items.add(item);
            proven &&= !unproven_lanes.has(key) && !unread_fed.has(key) && !wired_reach.has(key) && !drill_reach.has(key);
        });
        return proven ? items : null;
    };
    for (const line of read_lines) {
        const pickup_pieces = line.pickups.map((p) => p.piece);
        const drop_pieces = laneReadPieces(line, outlet_of);
        const drop_read_at = drop_pieces === line.pieces ? "whole-line" : "outlet";
        const waiting = waitsForDrill(line);
        const pickup_arms = line_takers.get(line.first) ?? [];
        const takers = new ItemSet();
        for (const ins of pickup_arms) {
            const c = whitelist(ins.n) ?? sinkAccepts(ins) ?? (ins.sink ? fit_ingredients.get(ins.sink.entity_number) : undefined);
            if (c) for (const x of c) if (lets(ins, x)) takers.add(x);
        }
        const loader_name = ctx.editor_loader_items.get(line.first);
        const loader_item = loader_name && !waiting && !line.pieces.some(p => PHYSICAL_LANES.some(l => {
            const k = laneKey(p, l);
            return wired_reach.has(k) || unread_fed.has(k) || drill_reach.has(k) || possible_drops.has(k);
        })) ? [...takers].find(item => item.name === loader_name && item.quality === "normal") : undefined;
        const filtered_silo = pickup_arms.some(ins => silo_takers.includes(ins) && [...(whitelist(ins.n) ?? [])].some(item => item.quality !== "normal"));
        const fuel = fuel_takers.get(line.first) ?? [];
        const fuels = new ItemSet(fuel.flatMap(taker => taker.fuels));
        const fuel_pieces = new Set(fuel.map(taker => taker.piece));
        // fed by a drop or a loader: an answer or a fill on a lane feeds nothing
        const fed = line.pieces.some((p) => [1, 2].some((l) => (dropped.get(laneKey(p, l))?.size ?? 0) > 0));
        const past_side_loads = PHYSICAL_LANES.map(l => droppedPastSideLoads(line, l));
        for (const l of [1, 2] as const) {
            const key = `lane-item:${line.first}:${l}`;
            const mixed = new Map<string, { items: ItemSet; pieces: number[] }>();
            for (const piece of drop_pieces) {
                const known = proven_feeds.get(laneKey(piece, l));
                if (known === undefined || known.size < 2) continue;
                const by_item = new Map<string, ItemRef[]>();
                for (const item of known) {
                    const group = by_item.get(item.name) ?? [];
                    group.push(item);
                    by_item.set(item.name, group);
                }
                for (const [name, items] of by_item) {
                    if (items.length < 2) continue;
                    const cause = mixed.get(name) ?? { items: new ItemSet(), pieces: [] };
                    for (const item of items) cause.items.add(item);
                    cause.pieces.push(piece);
                    mixed.set(name, cause);
                }
            }
            for (const { items, pieces } of mixed.values()) {
                mixed_lanes.push({ code: "mixed-quality-lane", entity_number: line.first, lane: l, items: sortedOf(items), pieces });
            }
            const answer = applied.get(key);
            const union = (pieces: readonly number[]) => {
                const set = new ItemSet();
                for (const p of pieces) for (const x of lane.get(laneKey(p, l)) ?? []) set.add(x);
                return set;
            };
            const at_pick = union(pickup_pieces);
            let read_at: LaneFlow["read_at"] = at_pick.size > 0 ? "pickup-pieces" : drop_read_at;
            const droppedAt = (pieces: readonly number[]) => {
                const set = new ItemSet();
                for (const p of pieces) for (const x of dropped.get(laneKey(p, l)) ?? []) set.add(x);
                return set;
            };
            const read_pieces = at_pick.size > 0 ? pickup_pieces : drop_pieces;
            const unread_drop = drop_pieces.some((p) => wired_reach.has(laneKey(p, l)));
            let items: ItemSet;
            let source: LaneSource;
            let wait = false;
            let outside_feed = false;
            let fuel_question = false;
            let suggestion: ItemRef | null = null;
            let filled_lane = false;
            const conflict = rejected.get(key);
            const at_pick_dropped = droppedAt(pickup_pieces);
            const has_pickup_drop = at_pick_dropped.size > 0;
            const read_drop_at = has_pickup_drop ? pickup_pieces : drop_pieces;
            const found = has_pickup_drop ? at_pick_dropped : droppedAt(read_drop_at);
            // Read over the whole line, belts that load it from the side bring items that lie on another lane past the load.
            const past_load = found.size > 1 && !has_pickup_drop && drop_read_at === "whole-line" && (may_settle?.has(key) ?? true) ? past_side_loads[l - 1] : null;
            const possible = new ItemSet((pickup_pieces.length > 0 ? pickup_pieces : read_drop_at)
                .flatMap(piece => [...(possible_drops.get(laneKey(piece, l)) ?? [])]));
            const unresolved_feed = read_drop_at.some((p) => {
                const piece_lane = laneKey(p, l);
                return unread_fed.has(piece_lane) || drill_reach.has(piece_lane);
            });
            // A wired drop from another line or sharing this lane with a known drop already needs an answer.
            const ask_wired_feed = drop_pieces.some((p) => wired_reach_other.has(laneKey(p, l))) || (unread_drop && found.size > 0);
            const ask_wired = ask_wired_feed || (unread_drop && pickup_arms.length > 0);
            const feeds = (p: number) => known_feeds.get(laneKey(p, l));
            if (answer !== undefined && fuels.size > 0) {
                const mismatch = pickup_pieces.flatMap(p => [...(feeds(p)?.values() ?? [])]).find(feed => !sameItem(feed.item, answer));
                if (mismatch !== undefined) conflicts.set(key, mismatch);
            }
            if (answer !== undefined) {
                items = new ItemSet(answer === null ? [] : [answer]);
                source = "answered";
            } else {
                const other_answer = applied.get(`lane-item:${line.first}:${3 - l}`);
                if (found.size > 0) {
                    const marks = new Set<Tag>();
                    for (const p of read_pieces) for (const t of tags.get(laneKey(p, l)) ?? []) marks.add(t);
                    for (const code of [...marks].sort(compareText)) unread.push({ code, entity_number: line.first, lane: l });
                }
                if (fuels.size > 0 || conflict !== undefined) {
                    const reached = new ItemSet(pickup_pieces.flatMap(p => [...(feeds(p)?.keys() ?? [])]));
                    const item = reached.size === 1 ? [...reached][0] : undefined;
                    const all_reached = item !== undefined && [...fuel_pieces].every(p => feeds(p)?.has(item) === true
                        && !unread_fed.has(laneKey(p, l)) && !wired_reach.has(laneKey(p, l)) && !drill_reach.has(laneKey(p, l)));
                    if (all_reached && conflict === undefined) {
                        items = new ItemSet([item]);
                        source = "drops";
                    } else {
                        items = new ItemSet([...takers, ...fuels, ...found, ...reached]);
                        if (conflict !== undefined) items.add(conflict.item);
                        source = "takers";
                        wait = waiting && conflict === undefined;
                        fuel_question = true;
                        if (!wait && fed && found.size === 0 && reached.size === 0 && !ask_wired_feed) suggestion = suggestedFuel(line, l);
                    }
                } else if (ask_wired) {
                    // Ask even with one candidate, after any drill question for this line.
                    items = new ItemSet([...found, ...takers]);
                    source = "takers";
                    wait = waiting;
                } else if (found.size === 1 && unresolved_feed) {
                    items = new ItemSet();
                    source = "other-lane";
                } else if (past_load?.size === 1 || (past_load?.size === 0 && (past_side_loads[2 - l]?.size ?? 0) > 0)) {
                    items = past_load;
                    source = past_load.size === 1 ? "drops" : "other-lane";
                    settled_lanes.add(key);
                    const outlet = soleOutlet(world, line);
                    if (outlet !== undefined) {
                        settled_outlets.set(line.first, outlet);
                        read_at = "outlet";
                    }
                } else if (found.size > 0) {
                    items = found;
                    source = "drops";
                } else if (takers.size === 0 && outside_paths.has(key)) {
                    items = takers;
                    source = "takers";
                    outside_feed = true;
                } else if (fed) {
                    items = new ItemSet();
                    source = "other-lane";
                } else if (loader_item && !filtered_silo && other_answer === undefined) {
                    items = new ItemSet([loader_item]);
                    source = "takers";
                    fills.set(key, loader_item);
                } else if (other_answer !== undefined && !waiting && !(other_answer === null && takers.size === 0)) {
                    // Nothing drops onto the line and the other lane is answered. One item left fills this lane, none leaves it
                    // empty; with more left it is asked with every item, as both lanes can hold the same one. An empty other
                    // lane of a line with no candidates says nothing of this one: it stays asked.
                    const left = [...takers].filter((x) => !sameItem(x, other_answer));
                    items = left.length > 1 ? takers : new ItemSet(left);
                    if (left.length === 0) source = "other-lane";
                    else {
                        source = "takers";
                        if (left.length === 1) {
                            fills.set(key, left[0]);
                            filled_lane = true;
                        }
                    }
                } else {
                    items = takers;
                    source = "takers";
                    wait = waiting;
                }
            }
            const unsettled = source === "other-lane" && (waiting || drop_pieces.some((p) => unread_fed.has(laneKey(p, l))));
            const awaits_drill_ore = drop_pieces.some((p) => drill_reach.has(laneKey(p, l)));
            const row: LaneFlow = { line: line.first, lane: l, items: sortedOf(items), source, waiting: wait, read_at, ...(unread_drop && { unread_drop: true as const }),
                ...(unsettled && { unsettled: true as const }), ...(awaits_drill_ore && { awaits_drill_ore: true as const }),
                ...(filled_lane && { filled: true as const }) };
            lanes.push(row);
            const needs_silo_lane = filtered_silo && !fed && !applied.has(`lane-item:${line.first}:${3 - l}`);
            const ask_item = unread_drop ? ask_wired : items.size !== 1 || needs_silo_lane;
            if (source !== "answered" && source !== "other-lane" && !wait && (fuel_question || ask_item)) {
                questions.push({ type: "lane-item", key, subject: { entity_number: line.first, lane: l }, candidates: sortedOf(new ItemSet([...items, ...possible])),
                    ...(fuel_question ? { reason: "fuel" } : outside_feed ? { reason: "outside-feed" } : {}),
                    ...(suggestion !== null && { suggested_fuel: suggestion }),
                    ...(conflict !== undefined && { feed_conflict: conflict }) });
            }
        }
    }
    return { fills, conflicts, lanes, unread, questions, mixed_lanes, settled_lanes, settled_outlets };
}

export function findSectionSupplies(
    ctx: FlowsSolveContext,
    drop_hands: readonly DropHand[],
    ingredients: (n: number) => ItemSet | null,
): SectionSupplies {
    const { world, geometry, data, reads, answers, filters, incoming, line_of_piece } = ctx;
    const ends = new Map(geometry.ends.map(end => [end.inserter, end]));
    const pickups = new Map<number, InserterEnds[]>();
    for (const end of geometry.ends) {
        if (end.source?.target !== "belt") continue;
        const piece = end.source.entity_number;
        const at = pickups.get(piece) ?? [];
        at.push(end);
        pickups.set(piece, at);
    }
    const mayTake = ({ inserter, sink }: InserterEnds, item: ItemRef): boolean => {
        const filter = filters.get(inserter);
        if (filter?.causes.length || filter?.missing_item) return true;
        if (!filterLetsThrough(filter, item)) return false;
        if (sink?.target !== "machine") return true;
        const need = ingredients(sink.entity_number);
        const fuels = listOf(own(data.crafting_machines, sink.name)?.burner_fuels);
        return need === null || need.has(item) || fuels.some(fuel => sameItem(fuel, item));
    };
    const reachesTaker = (start: BeltPiece, lane: number, item: ItemRef, through_unsupported_splitters: boolean): boolean => {
        let reached = false;
        walkBeltLane(world, start, lane, new Set(), (_, piece, physical_lane) => {
            if (reached || (!through_unsupported_splitters && !allowsSplitterFeed(piece, reads.get(piece.entity_number)))) return false;
            const line = line_of_piece.get(piece.entity_number);
            const answer = line === undefined ? undefined : own(answers, `lane-export:${line}:${physical_lane}`);
            const rate = isItemRef(answer) ? NaN : Number(answer);
            reached ||= piece.kind === "loader" || (Number.isFinite(rate) && rate > 0)
                || (pickups.get(piece.entity_number) ?? []).some(pickup => mayTake(pickup, item));
            if (reached) return false;
        });
        return reached;
    };
    const items_of_drop = new Map(drop_hands.map(hand => [hand.inserter, hand.items]));
    const unused: number[] = [];
    const unlinked: number[] = [];
    for (const drop of geometry.drops) {
        const end = ends.get(drop.inserter);
        const source = end?.source;
        const start = world.piece(drop.piece);
        const items = items_of_drop.get(drop.inserter);
        const { value: lane, basis } = drop.line;
        // A chest filled in the build can carry a product. Only trim external supplies with a known item.
        if (end?.basis !== "game" || source?.target !== "chest" || incoming.has(source.entity_number)
            || start === undefined || start.splitter !== null || items?.length !== 1) continue;
        const possible_lanes = basis === "game" && lane !== null ? [lane] : PHYSICAL_LANES;
        if (possible_lanes.some(lane => reachesTaker(start, lane, items[0], false))) continue;
        // A possible taker beyond an unsupported splitter needs a different omission note.
        if (possible_lanes.some(lane => reachesTaker(start, lane, items[0], true))) unlinked.push(drop.inserter);
        else unused.push(drop.inserter);
    }
    return { unused, unlinked };
}
