import { groupBy, pushTo } from '../common/group-by';
import { ItemMap, ItemSet, isItemRef, sameItem, type ItemQuality, type ItemRef } from '../data/item-ref';
import { soleFuelOf } from './burner-fuels';
import type { BuildGeometry, InserterEnds } from './geometry-paths';
import { ofKind, type BuildEntity } from './build-entity';
import type { LaneFeedConflict, MixedLaneCause } from './outcome';
import type { BeltPiece, BuildWorld, PlacedEntity, Point } from './world';
import { PHYSICAL_LANES, allowsSplitterFeed, compareText, filterLetsThrough, intersect, laneKey, own, soleOutlet, sortedOf, walkBeltLane } from './flows-helpers';
import type { CircuitSet, DrillRule, DropHand, FlowQuestion, FlowsData, FlowsEntry, Found, InserterFilter, LaneFlow, LaneSource, RecyclerFlow, SectionSupplies, Tag, UnreadFlow } from './flows-helpers';

export type FlowInserter = { n: number; pickup: Point; drop: Point; source: InserterEnds["source"]; sink: InserterEnds["sink"]; mirror: boolean };

/**
 * The machines, chests and belt pieces that something at an entity can get to (geometry only, ignoring items: too wide is safe, too narrow is a bug).
 * Follows inserters, output/input loaders, recycler targets, and downstream belt lanes (splitters and side loads via `walkLane`).
 */
export function downstreamOf(
    world: BuildWorld,
    inserters: readonly FlowInserter[],
    recyclers: readonly RecyclerFlow[],
    walkLane: (piece: BeltPiece, lane: number, seen: Set<string>, visit: (key: string, piece: BeltPiece) => void | false) => void,
): (start: number) => ReadonlySet<number> {
    const reaches = new Map<number, Set<number>>();
    const ins_by_source = new Map<number, FlowInserter[]>();
    for (const ins of inserters) {
        if (ins.source !== null) pushTo(ins_by_source, ins.source.entity_number, ins);
    }
    const loaders_by_chest = new Map<number, BeltPiece[]>();
    for (const piece of world.pieces) {
        if (piece.kind === "loader" && piece.end === "output" && piece.loader?.chest != null) {
            pushTo(loaders_by_chest, piece.loader.chest, piece);
        }
    }
    const recycler_target = new Map(recyclers.flatMap(r => r.target === null ? [] : [[r.entity_number, r.target.entity_number] as const]));
    return start => {
        const known = reaches.get(start);
        if (known !== undefined) return known;
        const seen_entities = new Set<number>([start]);
        const seen_lanes = new Set<string>();
        const reached = new Set<number>();
        const pending: number[] = [start];
        const enqueue = (n: number) => {
            if (seen_entities.has(n)) return;
            seen_entities.add(n);
            reached.add(n);
            pending.push(n);
        };
        while (pending.length > 0) {
            const n = pending.pop()!;
            for (const ins of ins_by_source.get(n) ?? []) {
                if (ins.sink !== null) enqueue(ins.sink.entity_number);
            }
            for (const loader of loaders_by_chest.get(n) ?? []) {
                for (const next of world.lineAfter(loader)) enqueue(next.entity_number);
            }
            const target = recycler_target.get(n);
            if (target !== undefined) enqueue(target);
            const piece = world.piece(n);
            if (piece !== undefined) {
                for (const l of PHYSICAL_LANES) {
                    walkLane(piece, l, seen_lanes, (_, down) => {
                        if (down.entity_number !== n) enqueue(down.entity_number);
                        if (down.kind === "loader" && down.end === "input" && down.loader?.chest != null) enqueue(down.loader.chest);
                    });
                }
            }
        }
        reaches.set(start, reached);
        return reached;
    };
}

/**
 * Source strongly connected components of unsettled stated chests: loops with no unsettled stated chest upstream.
 * In a loop the contents at the start decide: settle its members with what has reached them so far; a recipe taken
 * after that stays, and what comes in later still goes on to the takers.
 */
export const sourceLoopStated = (
    stated_chests: ReadonlySet<number>,
    settled_stated: ReadonlySet<number>,
    stated_reaches: ReadonlyMap<number, ReadonlySet<number>>,
): number[] => [...stated_chests].filter(n => !settled_stated.has(n)
    && [...stated_chests].every(u => u === n || settled_stated.has(u)
        || !stated_reaches.get(u)?.has(n) || stated_reaches.get(n)?.has(u)));

export interface FlowsSolveContext {
    editor_loader_items: ReadonlyMap<number, string>;
    world: BuildWorld;
    geometry: BuildGeometry;
    data: FlowsData;
    reads: ReadonlyMap<number, BuildEntity>;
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
    hasStatedContents: (n: number) => boolean;
    statedContents: (n: number) => ItemSet;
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
    machineFuels: (entity_number: number, machine_name: string) => readonly ItemRef[];
    /** Follows a lane downstream: to both outputs of a splitter, or with an item only to those that the splitter's filter lets it to */
    walkLane: (piece: BeltPiece, lane: number, seen: Set<string>, visit: (key: string, piece: BeltPiece, lane: number) => void | false, item?: ItemRef) => void;
    outside_paths: ReadonlySet<string>;
    unproven_lanes: ReadonlySet<string>;
    /** In a section, the only lanes that may be settled without their question */
    may_settle: ReadonlySet<string> | undefined;
    silo_takers: FlowInserter[];
    wired_reach: ReadonlySet<string>;
    wired_reach_other: ReadonlySet<string>;
    belt_chests: number[];
    belt_chest_set: ReadonlySet<number>;
    /** Whether an inserter's items stay in this chest for its takers: no requester and no infinity chest */
    fillsChest: (n: number) => boolean;
    /** The belt pieces that an inserter's drop of this item comes to and that another inserter takes from: of both lanes where its lane is not known */
    dropPieces: (inserter: number, item: ItemRef) => ReadonlySet<number>;
    /** The same, without a lane that has an answer and what follows it */
    dropPiecesToAnswers: (inserter: number, item: ItemRef) => ReadonlySet<number>;
    /** What a furnace makes of an item, a set for each recipe */
    smeltsTo: (machine: string, item: ItemRef) => readonly ItemSet[];
    /** Whether a recipe of a machine makes an item */
    couldMake: (machine: string, item: ItemRef) => boolean;
    downstream: (start: number) => ReadonlySet<number>;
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
    upstream_stated: ReadonlyMap<string, ItemSet>;
    upstream_empty: ReadonlySet<string>;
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
    proven_lane_feeds: ReadonlyMap<string, readonly ItemRef[]>;
    offered_lane_answers: ReadonlyMap<string, readonly ItemRef[]>;
    settled_lanes: ReadonlySet<string>;
    settled_outlets: ReadonlyMap<number, number>;
} {
    const {
        world, reads, whitelist, lets, inserters, read_lines, outlet_of,
        line_takers, fuel_takers, machineFuels, outside_paths, unproven_lanes, may_settle, silo_takers, wired_reach, wired_reach_other,
    } = ctx;
    const {
        applied, rejected, lane, dropped, upstream_stated, upstream_empty, possible_drops, proven_feeds, known_feeds, tags,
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
            return need === null || name === undefined ? null : soleFuelOf(machineFuels(ins.sink.entity_number, name), need);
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
            if (f === null || reads.get(ins.n)?.circuit_set?.filters !== undefined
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
    const proven_lane_feeds = new Map<string, readonly ItemRef[]>();
    const offered_lane_answers = new Map<string, readonly ItemRef[]>();
    const settled_lanes = new Set<string>();
    const settled_outlets = new Map<number, number>();
    const droppedAt = (pieces: readonly number[], l: 1 | 2): ItemSet =>
        new ItemSet(pieces.flatMap(p => [...(dropped.get(laneKey(p, l)) ?? [])]));
    /**
     * The lanes that read clearly once what lies only on belts that load the line from its side is left out, and the
     * pieces that show it: the outlet of a line with no pickup, else every piece from a pickup onward. Such a lane is
     * not asked although several items lie on its number over the whole line.
     */
    const settledLanes = (line: BuildGeometry["lines"][number], outlet: number | undefined): { lanes: (1 | 2)[]; pieces: number[] } => {
        const starts = outlet === undefined ? line.pickups.map(pickup => pickup.piece) : [outlet];
        const members = new Set(line.pieces);
        const onward = new Set<number>();
        // A side load changes the lane's number, so follow both lanes and read each number on every piece they come to.
        for (const l of PHYSICAL_LANES) {
            const seen = new Set<string>();
            for (const start of starts) walkBeltLane(world, world.piece(start)!, l, seen, (_, piece) => {
                if (!members.has(piece.entity_number)) return false;
                onward.add(piece.entity_number);
            });
        }
        const pieces = [...onward];
        const isProven = (l: 1 | 2) => pieces.every(p => {
            const key = laneKey(p, l);
            return !unproven_lanes.has(key) && !unread_fed.has(key) && !wired_reach.has(key) && !drill_reach.has(key);
        });
        const isClear = (l: 1 | 2) => {
            const other = l === 1 ? 2 : 1;
            const items = droppedAt(pieces, l).size;
            // An empty lane needs a readable one beside it: where both stay blank, the belt would take the line's items without their lanes.
            return isProven(l) && (items === 1 || (items === 0 && droppedAt(pieces, other).size > 0 && isProven(other)));
        };
        const lanes = PHYSICAL_LANES.filter(l => {
            const key = `lane-item:${line.first}:${l}`;
            return (may_settle?.has(key) ?? true) && !rejected.has(key)
                && droppedAt(line.pickups.map(pickup => pickup.piece), l).size === 0 && droppedAt(line.pieces, l).size > 1
                && !line.pieces.some(p => wired_reach.has(laneKey(p, l))) && isClear(l);
        });
        return { lanes, pieces };
    };
    for (const line of read_lines) {
        const pickup_pieces = line.pickups.map((p) => p.piece);
        const line_pieces = laneReadPieces(line, outlet_of);
        const outlet = soleOutlet(world, line);
        const settled = line_pieces === line.pieces && !fuel_takers.has(line.first) ? settledLanes(line, outlet) : { lanes: [], pieces: [] };
        const settled_outlet = settled.lanes.length > 0 ? outlet : undefined;
        if (settled_outlet !== undefined) settled_outlets.set(line.first, settled_outlet);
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
        for (const l of [1, 2] as const) {
            const key = `lane-item:${line.first}:${l}`;
            const mixed = new Map<string, { items: ItemSet; pieces: number[] }>();
            for (const piece of line_pieces) {
                const known = proven_feeds.get(laneKey(piece, l));
                if (known === undefined || known.size < 2) continue;
                const by_item = groupBy(known, item => item.name);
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
            // Where one lane is settled at the outlet, the other is read there too, unless it is asked as before.
            const at_outlet = settled_outlet !== undefined && droppedAt(line_pieces, l).size <= 1 && !line_pieces.some(p => wired_reach.has(laneKey(p, l)));
            const is_settled = settled.lanes.includes(l);
            if (is_settled) settled_lanes.add(key);
            const drop_pieces = is_settled || at_outlet ? settled.pieces : line_pieces;
            const read_at: LaneFlow["read_at"] = at_pick.size > 0 ? "pickup-pieces"
                : line_pieces !== line.pieces || at_outlet || (is_settled && outlet !== undefined) ? "outlet" : "whole-line";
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
            const at_pick_dropped = droppedAt(pickup_pieces, l);
            const has_pickup_drop = at_pick_dropped.size > 0;
            const read_drop_at = has_pickup_drop ? pickup_pieces : drop_pieces;
            const found = has_pickup_drop ? at_pick_dropped : droppedAt(read_drop_at, l);
            const proven_pieces = pickup_pieces.length > 0 ? pickup_pieces : outlet !== undefined ? [outlet] : drop_pieces;
            const proven = new ItemSet(proven_pieces.flatMap(p => [...(proven_feeds.get(laneKey(p, l)) ?? [])]));
            if (!unread_drop && proven.size > 0) proven_lane_feeds.set(`${line.first}:${l}`, sortedOf(proven));
            const possible = new ItemSet((pickup_pieces.length > 0 ? pickup_pieces : read_drop_at)
                .flatMap(piece => [...(possible_drops.get(laneKey(piece, l)) ?? [])]));
            const unresolved_feed = read_drop_at.some((p) => {
                const piece_lane = laneKey(p, l);
                return unread_fed.has(piece_lane) || drill_reach.has(piece_lane);
            });
            // A wired drop from another line or sharing this lane with a known drop already needs an answer.
            const ask_wired_feed = drop_pieces.some((p) => wired_reach_other.has(laneKey(p, l))) || (unread_drop && found.size > 0);
            const ask_wired = ask_wired_feed || (unread_drop && pickup_arms.length > 0);
            if (!unread_drop && !ask_wired && fuels.size === 0 && found.size > 1) {
                offered_lane_answers.set(`${line.first}:${l}`, sortedOf(new ItemSet([...found, ...possible])));
            }
            const feeds = (p: number) => known_feeds.get(laneKey(p, l));
            const reached = fuels.size > 0 || conflict !== undefined
                ? new ItemSet(pickup_pieces.flatMap(p => [...(feeds(p)?.keys() ?? [])])) : new ItemSet();
            const reached_item = reached.size === 1 ? [...reached][0] : undefined;
            const all_reached = reached_item !== undefined && [...fuel_pieces].every(p => feeds(p)?.has(reached_item) === true
                && !unread_fed.has(laneKey(p, l)) && !wired_reach.has(laneKey(p, l)) && !drill_reach.has(laneKey(p, l)));
            if (answer !== undefined && fuels.size > 0) {
                const mismatch = pickup_pieces.flatMap(p => [...(feeds(p)?.values() ?? [])]).find(feed => !sameItem(feed.item, answer));
                if (mismatch !== undefined) conflicts.set(key, mismatch);
            }
            const pushUnread = () => {
                if (found.size === 0) return;
                const marks = new Set<Tag>();
                for (const p of read_pieces) for (const t of tags.get(laneKey(p, l)) ?? []) marks.add(t);
                for (const code of [...marks].sort(compareText)) unread.push({ code, entity_number: line.first, lane: l });
            };
            if (answer !== undefined) {
                const drop_agrees = fuels.size > 0
                    ? conflict === undefined && all_reached && sameItem(reached_item, answer)
                    : !ask_wired && !(found.size === 1 && unresolved_feed) && found.size === 1 && sameItem([...found][0], answer);
                const empty_agrees = answer === null && is_settled && !ask_wired && fuels.size === 0 && found.size === 0;
                if (drop_agrees) pushUnread();
                items = new ItemSet(answer === null ? [] : [answer]);
                source = drop_agrees ? "drops" : empty_agrees ? "other-lane" : "answered";
            } else {
                const other_answer = applied.get(`lane-item:${line.first}:${3 - l}`);
                const other_wired = drop_pieces.some((p) => wired_reach.has(laneKey(p, 3 - l)));
                const stated_from_upstream = new ItemSet(proven_pieces.flatMap(p => [...(upstream_stated.get(laneKey(p, l)) ?? [])]));
                const empty_from_upstream = proven_pieces.length > 0 && proven_pieces.every(p => upstream_empty.has(laneKey(p, l)));
                pushUnread();
                if (fuels.size > 0 || conflict !== undefined) {
                    if (all_reached && conflict === undefined) {
                        items = new ItemSet([reached_item]);
                        source = "drops";
                    } else if (conflict === undefined && reached.size === 0 && !ask_wired && empty_from_upstream) {
                        items = new ItemSet();
                        source = "other-lane";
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
                } else if (pickup_pieces.length > 0 && !has_pickup_drop && stated_from_upstream.size > 0) {
                    items = stated_from_upstream;
                    source = "takers";
                    wait = waiting;
                } else if (pickup_pieces.length > 0 && !has_pickup_drop && empty_from_upstream) {
                    items = new ItemSet();
                    source = "other-lane";
                } else if (found.size === 1 && unresolved_feed) {
                    items = new ItemSet();
                    source = "other-lane";
                } else if (found.size > 0) {
                    items = found;
                    source = "drops";
                } else if (stated_from_upstream.size > 0) {
                    items = stated_from_upstream;
                    source = "takers";
                    wait = waiting;
                } else if (empty_from_upstream) {
                    items = new ItemSet();
                    source = "other-lane";
                } else if (!is_settled && takers.size === 0 && outside_paths.has(key)) {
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
                } else if (other_answer !== undefined && !waiting && possible.size === 0 && (takers.size !== 1 || filtered_silo || other_wired) && !(other_answer === null && takers.size === 0)) {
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
            const unsettled = source === "other-lane" && (waiting || drop_pieces.some((p) => unread_fed.has(laneKey(p, l)) || (at_outlet && unproven_lanes.has(laneKey(p, l)))));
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
    const read_line_set = new Set(read_lines.map(line => line.first));
    for (const line of ctx.geometry.lines) {
        if (read_line_set.has(line.first)) continue;
        const outlet = soleOutlet(world, line);
        const proven_at = outlet !== undefined ? [outlet] : line.pieces;
        for (const l of PHYSICAL_LANES) {
            if (line.pieces.some(p => wired_reach.has(laneKey(p, l)))) continue;
            const proven = new ItemSet(proven_at.flatMap(p => [...(proven_feeds.get(laneKey(p, l)) ?? [])]));
            if (proven.size > 0) proven_lane_feeds.set(`${line.first}:${l}`, sortedOf(proven));
        }
    }
    return { fills, conflicts, lanes, unread, questions, mixed_lanes, proven_lane_feeds, offered_lane_answers, settled_lanes, settled_outlets };
}

export function findSectionSupplies(
    ctx: FlowsSolveContext,
    drop_hands: readonly DropHand[],
    ingredients: (n: number) => ItemSet | null,
): SectionSupplies {
    const { world, geometry, reads, answers, filters, incoming, line_of_piece, machineFuels } = ctx;
    const ends = new Map(geometry.ends.map(end => [end.inserter, end]));
    const pickups = new Map<number, InserterEnds[]>();
    for (const end of geometry.ends) {
        if (end.source?.target === "belt") pushTo(pickups, end.source.entity_number, end);
    }
    const mayTake = ({ inserter, sink }: InserterEnds, item: ItemRef): boolean => {
        const filter = filters.get(inserter);
        if (filter?.causes.length || filter?.missing_item) return true;
        if (!filterLetsThrough(filter, item)) return false;
        if (sink?.target !== "machine") return true;
        const need = ingredients(sink.entity_number);
        const fuels = machineFuels(sink.entity_number, sink.name);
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

/** Items made here whose known drops reach a pickup into a machine here. Answers alone are not a drop. */
export function findInternalItems(
    ctx: FlowsSolveContext,
    ingredients: (n: number) => ItemSet | null,
    products: (n: number) => ItemSet | null,
    handItems: (ins: FlowInserter) => ItemSet | null,
): ItemSet {
    const { world, geometry, reads, inserters, lets, machineFuels, walkLane } = ctx;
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
}
