import { ItemSet, type ItemRef } from "../data/item-ref";
import { canBurnFuel } from "./burner-fuels";
import { PHYSICAL_LANES, laneKey, listOf, own, splitterLetsThrough, walkBeltLane } from "./flows-helpers";
import type { Found } from "./flows-helpers";
import type { FlowInserter, FlowsSolveContext } from "./flows-lanes";
import type { BeltPiece } from "./world";

export interface MayArriveState {
    recipe: ReadonlyMap<number, Found>;
    applied: ReadonlyMap<string, ItemRef | null>;
    filled: ReadonlyMap<string, ItemRef>;
    ore_of: ReadonlyMap<number, { item: ItemRef }>;
    products: (n: number) => ItemSet | null;
    sinkAccepts: (ins: FlowInserter) => ItemSet | null;
    requester_stock: ReadonlyMap<number, ItemSet>;
    belt_chest_set: ReadonlySet<number>;
    latched: ReadonlyMap<number, ItemRef>;
    itemless: ReadonlySet<number>;
    statedActive: (n: number) => boolean;
}

/**
 * Container supply seam for the reachability analysis: what a container gives on its own, which incoming items
 * it accepts, and what an output loader reads from it. Replacing this policy changes container supply rules
 * without touching the reachability walk or decision guards.
 */
export interface ContainerReachPolicy {
    /** Items a container holds without incoming feeds, and whether an unread source reaches it. */
    seed: (entity_number: number) => { items?: Iterable<ItemRef>; unknown?: boolean };
    /** Incoming items accepted by the container, or `null` when it accepts nothing. */
    accepts: (entity_number: number, items: readonly ItemRef[]) => readonly ItemRef[] | null;
    /** Whether an unknown or undecided incoming feed may enter the container. */
    acceptsUnknown: (entity_number: number) => boolean;
    /** Items an output loader reads from this container, or `null` when unknown. */
    loaderItems: (entity_number: number) => ItemSet | null;
    /** Whether recycler drops into containers propagate known outputs instead of marking unknown. */
    propagate_recyclers: boolean;
}

export interface MayArriveAnalysis {
    /** Whether `ins` may commit a one-item drop of `item` onto a belt lane. */
    canDrop: (ins: FlowInserter, item: ItemRef) => boolean;
    /** Whether `furnace` may commit a recipe from `item`. Direct drill feeds pass `ignore_unstated_fuel = true`. */
    canCommitFurnace: (furnace: number, item: ItemRef, ignore_unstated_fuel?: boolean) => boolean;
    /**
     * Narrows a whitelist standing in for an unknown source, or returns `null` to hold back while undecided
     * upstream furnaces can still change what arrives.
     */
    narrowWhitelist: (ins: FlowInserter, wl: ItemSet) => ItemSet | null;
    /** Clears cached reachability snapshots after a solver decision shrinks what may arrive. */
    invalidate: () => void;
}

interface ReachResult {
    items: ItemSet;
    unknown: boolean;
    undecided: boolean;
}

interface ReachSnapshot {
    furnace_in: Map<number, ItemSet>;
    furnace_unstated_fuel: Set<number>;
    furnace_unknown: Set<number>;
    wl_active: ReadonlySet<number>;
    sourceOf: (ins: FlowInserter) => ReachResult;
    handOf: (ins: FlowInserter) => ReachResult;
}

const EMPTY_ITEMS = new ItemSet();

function isUnstatedBurnerFuel(
    ctx: Pick<FlowsSolveContext, "data" | "hasStatedFuel">,
    furnace_number: number,
    furnace_name: string,
    item: ItemRef,
): boolean {
    return !ctx.hasStatedFuel(furnace_number)
        && canBurnFuel(listOf(own(ctx.data.crafting_machines, furnace_name)?.burner_fuels), item);
}

/**
 * Whether an arriving item counts as an input offer for a furnace: it has a smelting recipe in the furnace's
 * categories, or it is a valid burner fuel when no fuel is stated for that furnace.
 */
export function countsForFurnace(
    ctx: Pick<FlowsSolveContext, "data" | "furnaceRecipes" | "hasStatedFuel">,
    furnace_number: number,
    furnace_name: string,
    item: ItemRef,
): boolean {
    return ctx.furnaceRecipes(furnace_name, item).length > 0 || isUnstatedBurnerFuel(ctx, furnace_number, furnace_name, item);
}

function defaultContainerPolicy(ctx: FlowsSolveContext, state: MayArriveState): ContainerReachPolicy {
    const { world, geometry, protoOf, infinityFilters, slotFilters, statedContents, incoming, wired_arms, recyclers } = ctx;
    const { requester_stock, belt_chest_set, latched, itemless, statedActive } = state;
    const unknown_feeds = new Set<number>([
        ...world.pieces.flatMap(p => p.kind === "loader" && p.end === "input" && p.loader?.chest != null ? [p.loader.chest] : []),
        ...geometry.ends.flatMap(e => wired_arms.has(e.inserter) && e.sink?.target === "chest" ? [e.sink.entity_number] : []),
        ...recyclers.flatMap(r => r.target?.kind === "chest" ? [r.target.entity_number] : []),
    ]);
    const canAccept = (n: number): boolean => {
        if (requester_stock.has(n)) return false;
        if (protoOf(n) === "infinity-container") return belt_chest_set.has(n) && !latched.has(n) && !itemless.has(n);
        return statedActive(n) || slotFilters(n).size === 0;
    };
    return {
        seed: (n) => {
            const req = requester_stock.get(n);
            if (req !== undefined) return { items: req };
            if (protoOf(n) === "infinity-container") {
                const f = infinityFilters(n);
                if (f.size > 0) return { items: f };
                if (belt_chest_set.has(n)) {
                    const item = latched.get(n);
                    return item !== undefined ? { items: [item] } : { unknown: itemless.has(n) || unknown_feeds.has(n) };
                }
                return { unknown: true };
            }
            if (statedActive(n)) return { items: statedContents(n), unknown: unknown_feeds.has(n) };
            if (slotFilters(n).size > 0) return { items: slotFilters(n) };
            return { unknown: !incoming.has(n) || unknown_feeds.has(n) };
        },
        accepts: (n, items) => (canAccept(n) ? items : null),
        acceptsUnknown: canAccept,
        loaderItems: (n) => (protoOf(n) === "infinity-container" ? infinityFilters(n) : null),
        propagate_recyclers: false,
    };
}

/**
 * Grow-only reachability analysis for one `solveFlows` run.
 * Invariant: it only holds back an early decision while another item can still arrive; it never supplies an item as a fact.
 */
export function createMayArrive(
    ctx: FlowsSolveContext,
    state: MayArriveState,
    containers: ContainerReachPolicy = defaultContainerPolicy(ctx, state),
): MayArriveAnalysis {
    const {
        world, geometry, reads, protoOf, itemsOf, whitelist, lets, furnaceRecipes,
        smelters, inserters, drill_rules, recyclers, requesterPickup,
        line_of_piece, fuel_takers, walkLane, outside_paths, wired_reach,
    } = ctx;
    const { recipe, applied, filled, ore_of, products, sinkAccepts } = state;

    // Static belt lane seeds that stay fixed across all recomputations within one solveFlows run.
    const base_unknown_lane = new Set<string>(wired_reach);
    for (const line of geometry.lines) {
        for (const l of PHYSICAL_LANES) {
            const key = `lane-item:${line.first}:${l}`;
            if (!outside_paths.has(key) || applied.has(key) || filled.has(key)) continue;
            for (const n of line.pieces) {
                const piece = world.piece(n);
                if (piece) walkLane(piece, l, base_unknown_lane, () => {});
            }
        }
    }
    for (const end of geometry.ends) {
        if (end.sink !== null) continue;
        for (const n of end.sink_candidates) {
            const piece = world.piece(n);
            if (piece) for (const l of PHYSICAL_LANES) walkLane(piece, l, base_unknown_lane, () => {});
        }
    }
    // A belt line with no in-paste feeder on either lane (closed mouth included) has unknown items unless answered or filled.
    const fed_belt_pieces = new Set<number>();
    const markFedBelt = (piece: BeltPiece, l: number) => {
        walkLane(piece, l, new Set(), (_, reached) => { fed_belt_pieces.add(reached.entity_number); });
    };
    for (const ins of inserters) {
        if (ins.sink?.target !== "belt") continue;
        const piece = world.piece(ins.sink.entity_number);
        if (!piece) continue;
        const landing = world.laneOfDrop(ins.drop, piece, ins.mirror);
        for (const l of landing ? [landing.line] : PHYSICAL_LANES) markFedBelt(piece, l);
    }
    for (const piece of world.pieces) {
        if (piece.kind === "loader" && piece.end === "output") {
            for (const next of world.lineAfter(piece)) for (const l of PHYSICAL_LANES) markFedBelt(next, l);
        }
    }
    for (const d of drill_rules) {
        if (d.target?.kind === "belt") {
            const piece = world.piece(d.target.entity_number);
            if (piece) markFedBelt(piece, d.target.lane);
        }
    }
    for (const line of geometry.lines) {
        for (const l of PHYSICAL_LANES) {
            const key = `lane-item:${line.first}:${l}`;
            if (applied.has(key) || filled.has(key)) continue;
            for (const p of line.pieces) {
                if (!fed_belt_pieces.has(p)) base_unknown_lane.add(laneKey(p, l));
            }
        }
    }

    const base_lane_items = new Map<string, ItemSet>();
    const seedLane = (key: string, items: Iterable<ItemRef>) => {
        let set = base_lane_items.get(key);
        for (const x of items) {
            if (!set) { set = new ItemSet(); base_lane_items.set(key, set); }
            set.add(x);
        }
    };
    for (const line of geometry.lines) {
        for (const l of PHYSICAL_LANES) {
            const key = `lane-item:${line.first}:${l}`;
            const answer = applied.has(key) ? applied.get(key) : filled.get(key);
            if (answer === undefined || answer === null) continue;
            const at = line.pickups.length > 0 ? line.pickups.map(p => p.piece) : line.pieces;
            for (const p of at) seedLane(laneKey(p, l), [answer]);
            if (!applied.has(key)) continue;
            const seen = new Set<string>();
            for (const n of line.pieces) {
                const piece = world.piece(n);
                if (!piece) continue;
                walkBeltLane(world, piece, l, seen, (reached_key, reached, reached_lane) => {
                    const reached_line = line_of_piece.get(reached.entity_number);
                    if (reached_line === undefined || reached_line === line.first) return;
                    if (!fuel_takers.has(reached_line) && applied.has(`lane-item:${reached_line}:${reached_lane}`)) return false;
                    seedLane(reached_key, [answer]);
                }, (from, next) => splitterLetsThrough(from, reads.get(from.entity_number), next, answer));
            }
        }
    }
    for (const piece of world.pieces) {
        if (piece.kind !== "loader" || piece.end !== "output") continue;
        const chest_id = piece.loader?.chest;
        const f = chest_id != null ? containers.loaderItems(chest_id) : null;
        for (const next of world.lineAfter(piece)) for (const l of PHYSICAL_LANES) {
            walkLane(next, l, new Set(), key => {
                if (f && f.size > 0) seedLane(key, f);
                else base_unknown_lane.add(key);
            });
        }
    }
    for (const d of drill_rules) {
        if (d.target?.kind !== "belt") continue;
        const piece = world.piece(d.target.entity_number);
        if (!piece) continue;
        const ore = ore_of.get(d.entity_number);
        walkLane(piece, d.target.lane, new Set(), key => {
            if (ore) seedLane(key, [ore.item]);
            else base_unknown_lane.add(key);
        });
    }

    const smelter_set = new Set(smelters.map(s => s.entity_number));
    const machine_entities = world.entities.filter(e => e.kind === "machine" || e.prototype === "rocket-silo");
    const chest_entities = world.entities.filter(e => e.kind === "chest");

    // Static adjacency for selecting upstream-most whitelist arms when several stand on empty unknown sources.
    const arms_from_belt = new Map<number, FlowInserter[]>();
    const arms_from_chest = new Map<number, FlowInserter[]>();
    const arms_from_machine = new Map<number, FlowInserter[]>();
    for (const ins of inserters) {
        const src = ins.source;
        if (!src) continue;
        const map = src.target === "belt" ? arms_from_belt : src.target === "chest" ? arms_from_chest : arms_from_machine;
        const list = map.get(src.entity_number) ?? [];
        list.push(ins);
        map.set(src.entity_number, list);
    }
    const output_loaders_of = new Map<number, BeltPiece[]>();
    for (const piece of world.pieces) {
        if (piece.kind !== "loader" || piece.end !== "output" || piece.loader?.chest == null) continue;
        const list = output_loaders_of.get(piece.loader.chest) ?? [];
        list.push(piece);
        output_loaders_of.set(piece.loader.chest, list);
    }

    const reachesSource = (start: FlowInserter, targets: readonly FlowInserter[]): Set<number> => {
        const belts = new Set<number>();
        const chests = new Set<number>();
        const machines = new Set<number>();
        const queue: Array<["belt" | "chest" | "machine", number]> = [];
        const addBelt = (piece: BeltPiece, lane: number) => {
            walkLane(piece, lane, new Set(), (_, reached) => {
                if (!belts.has(reached.entity_number)) {
                    belts.add(reached.entity_number);
                    queue.push(["belt", reached.entity_number]);
                }
            });
        };
        const stepSink = (ins: FlowInserter) => {
            if (!ins.sink) return;
            if (ins.sink.target === "belt") {
                const piece = world.piece(ins.sink.entity_number);
                if (!piece) return;
                const landing = world.laneOfDrop(ins.drop, piece, ins.mirror);
                for (const l of landing ? [landing.line] : PHYSICAL_LANES) addBelt(piece, l);
            } else if (ins.sink.target === "chest") {
                if (containers.acceptsUnknown(ins.sink.entity_number) && !chests.has(ins.sink.entity_number)) {
                    chests.add(ins.sink.entity_number);
                    queue.push(["chest", ins.sink.entity_number]);
                }
            } else if (!machines.has(ins.sink.entity_number)) {
                machines.add(ins.sink.entity_number);
                queue.push(["machine", ins.sink.entity_number]);
            }
        };
        stepSink(start);
        for (let i = 0; i < queue.length; i++) {
            const [kind, id] = queue[i];
            if (kind === "belt") {
                for (const ins of arms_from_belt.get(id) ?? []) stepSink(ins);
            } else if (kind === "chest") {
                for (const ins of arms_from_chest.get(id) ?? []) stepSink(ins);
                for (const loader of output_loaders_of.get(id) ?? []) {
                    for (const next of world.lineAfter(loader)) for (const l of PHYSICAL_LANES) addBelt(next, l);
                }
            } else {
                for (const ins of arms_from_machine.get(id) ?? []) stepSink(ins);
                if (containers.propagate_recyclers) {
                    for (const r of recyclers) {
                        if (r.entity_number === id && r.target?.kind === "chest" && containers.acceptsUnknown(r.target.entity_number) && !chests.has(r.target.entity_number)) {
                            chests.add(r.target.entity_number);
                            queue.push(["chest", r.target.entity_number]);
                        }
                    }
                }
            }
        }
        const hit = new Set<number>();
        for (const t of targets) {
            const src = t.source;
            if (!src) continue;
            if ((src.target === "belt" && belts.has(src.entity_number))
                || (src.target === "chest" && chests.has(src.entity_number))
                || (src.target === "machine" && machines.has(src.entity_number))) hit.add(t.n);
        }
        return hit;
    };

    const computeRaw = (silent: number | "all" | undefined, wl_active: ReadonlySet<number>): ReachSnapshot => {
        const track_undecided = silent !== "all";
        const lane_items = new Map([...base_lane_items].map(([k, v]) => [k, new ItemSet(v)]));
        const lane_unknown = new Set(base_unknown_lane);
        const lane_undecided = new Set<string>();
        const chest_items = new Map<number, ItemSet>();
        const chest_unknown = new Set<number>();
        const chest_undecided = new Set<number>();
        const furnace_in = new Map<number, ItemSet>();
        const furnace_unstated_fuel = new Set<number>();
        const furnace_unknown = new Set<number>();
        const machine_out = new Map<number, ItemSet>();
        const machine_unknown = new Set<number>();
        const machine_undecided = new Set<number>();
        let changes = 0;

        const addItems = <K>(map: Map<K, ItemSet>, key: K, items: Iterable<ItemRef>) => {
            let set = map.get(key);
            for (const x of items) {
                if (!set) { set = new ItemSet(); map.set(key, set); }
                if (!set.has(x)) { set.add(x); changes += 1; }
            }
        };
        const addFlag = <K>(set: Set<K>, key: K) => {
            if (!set.has(key)) { set.add(key); changes += 1; }
        };
        const addFurnaceInput = (n: number, name: string, item: ItemRef) => {
            if (furnaceRecipes(name, item).length > 0) addItems(furnace_in, n, [item]);
            else if (isUnstatedBurnerFuel(ctx, n, name, item)) addFlag(furnace_unstated_fuel, n);
        };
        const pushLane = (piece: BeltPiece, l: number, items: Iterable<ItemRef>, unknown: boolean, undecided: boolean) => {
            const list = [...items];
            if (list.length === 0 && !unknown && !undecided) return;
            walkLane(piece, l, new Set(), key => {
                if (list.length > 0) addItems(lane_items, key, list);
                if (unknown) addFlag(lane_unknown, key);
                if (undecided) addFlag(lane_undecided, key);
            });
        };
        const putChest = (n: number, items: Iterable<ItemRef>, unknown: boolean, undecided: boolean) => {
            const accepted = containers.accepts(n, [...items]);
            if (accepted !== null && accepted.length > 0) addItems(chest_items, n, accepted);
            if ((unknown || undecided) && containers.acceptsUnknown(n)) {
                if (unknown) addFlag(chest_unknown, n);
                if (undecided) addFlag(chest_undecided, n);
            }
        };

        for (const e of machine_entities) {
            const n = e.entity_number;
            const prods = products(n);
            if (prods !== null) addItems(machine_out, n, prods);
            else if (!smelter_set.has(n)) addFlag(machine_unknown, n);
            else if (track_undecided && n !== silent) machine_undecided.add(n);
        }
        for (const e of chest_entities) {
            const n = e.entity_number;
            const seed = containers.seed(n);
            if (seed.items) addItems(chest_items, n, seed.items);
            if (seed.unknown) addFlag(chest_unknown, n);
        }
        for (const d of drill_rules) {
            if (!d.target || d.target.kind === "belt") continue;
            const ore = ore_of.get(d.entity_number);
            if (d.target.kind === "chest") putChest(d.target.entity_number, ore ? [ore.item] : [], !ore, false);
            else if (protoOf(d.target.entity_number) === "furnace" && !recipe.has(d.target.entity_number)) {
                const name = world.entity(d.target.entity_number)!.name;
                if (ore) addFurnaceInput(d.target.entity_number, name, ore.item);
                else addFlag(furnace_unknown, d.target.entity_number);
            }
        }

        const sourceOf = (ins: FlowInserter): ReachResult => {
            const src = ins.source;
            if (!src) return { items: EMPTY_ITEMS, unknown: true, undecided: false };
            if (src.target === "machine") return {
                items: machine_out.get(src.entity_number) ?? EMPTY_ITEMS,
                unknown: machine_unknown.has(src.entity_number),
                undecided: machine_undecided.has(src.entity_number),
            };
            if (src.target === "chest") return {
                items: chest_items.get(src.entity_number) ?? EMPTY_ITEMS,
                unknown: chest_unknown.has(src.entity_number),
                undecided: chest_undecided.has(src.entity_number),
            };
            if (world.piece(src.entity_number)) {
                const k1 = laneKey(src.entity_number, 1), k2 = laneKey(src.entity_number, 2);
                const s1 = lane_items.get(k1), s2 = lane_items.get(k2);
                const items = s1 && s2 ? new ItemSet([...s1, ...s2]) : (s1 ?? s2 ?? EMPTY_ITEMS);
                return {
                    items,
                    unknown: lane_unknown.has(k1) || lane_unknown.has(k2),
                    undecided: lane_undecided.has(k1) || lane_undecided.has(k2),
                };
            }
            return { items: EMPTY_ITEMS, unknown: true, undecided: false };
        };
        const handOf = (ins: FlowInserter): ReachResult => {
            const src = sourceOf(ins);
            const from_requester = requesterPickup(ins);
            const wl = from_requester ? null : whitelist(ins.n);
            const accepts = sinkAccepts(ins);
            const items = new ItemSet();
            if (wl && wl_active.has(ins.n)) {
                for (const x of wl) {
                    if (!lets(ins, x)) continue;
                    if (accepts !== null && !accepts.has(x)) continue;
                    items.add(x);
                }
                return { items, unknown: false, undecided: false };
            }
            for (const x of src.items) {
                if (wl && !wl.has(x)) continue;
                if (!lets(ins, x)) continue;
                if (accepts !== null && !accepts.has(x)) continue;
                items.add(x);
            }
            const blocks_all = accepts !== null && accepts.size === 0;
            return { items, unknown: src.unknown && !blocks_all, undecided: src.undecided && !blocks_all };
        };

        for (;;) {
            const before = changes;
            for (const ins of inserters) {
                if (!ins.sink) continue;
                const { items, unknown, undecided } = handOf(ins);
                if (items.size === 0 && !unknown && !undecided) continue;
                if (ins.sink.target === "belt") {
                    const piece = world.piece(ins.sink.entity_number);
                    if (!piece) continue;
                    const landing = world.laneOfDrop(ins.drop, piece, ins.mirror);
                    for (const l of landing ? [landing.line] : PHYSICAL_LANES) pushLane(piece, l, items, unknown, undecided);
                } else if (ins.sink.target === "chest") {
                    putChest(ins.sink.entity_number, items, unknown, undecided);
                } else if (ins.sink.target === "machine" && protoOf(ins.sink.entity_number) === "furnace" && !recipe.has(ins.sink.entity_number)) {
                    for (const item of items) addFurnaceInput(ins.sink.entity_number, ins.sink.name, item);
                    if (unknown) addFlag(furnace_unknown, ins.sink.entity_number);
                }
            }
            if (containers.propagate_recyclers) {
                for (const r of recyclers) {
                    if (r.target?.kind === "chest") {
                        putChest(r.target.entity_number, machine_out.get(r.entity_number) ?? EMPTY_ITEMS, machine_unknown.has(r.entity_number), false);
                    }
                }
            }
            if (silent !== "all") {
                for (const furnace of smelters) {
                    const n = furnace.entity_number;
                    if (recipe.has(n) || n === silent) continue;
                    if (furnace_unknown.has(n)) addFlag(machine_unknown, n);
                    const ins_items = furnace_in.get(n);
                    if (!ins_items) continue;
                    for (const item of ins_items) {
                        for (const rec of furnaceRecipes(furnace.name, item)) addItems(machine_out, n, itemsOf(rec, "results", item.quality));
                    }
                }
            }
            if (changes === before) break;
        }
        return { furnace_in, furnace_unstated_fuel, furnace_unknown, wl_active, sourceOf, handOf };
    };

    const computeUpper = (): ReachSnapshot => {
        const wl_active = new Set<number>();
        let snap = computeRaw(undefined, wl_active);
        for (;;) {
            const eligible = inserters.filter(ins => {
                if (wl_active.has(ins.n) || requesterPickup(ins) || whitelist(ins.n) === null) return false;
                if (ins.sink?.target === "chest" && (protoOf(ins.sink.entity_number) === "infinity-container" || state.requester_stock.has(ins.sink.entity_number))) return false;
                const src = snap.sourceOf(ins);
                return src.items.size === 0 && src.unknown && !src.undecided;
            });
            if (eligible.length === 0) break;
            const batch = eligible.length === 1 ? eligible : (() => {
                const reach = new Map(eligible.map(a => [a.n, reachesSource(a, eligible)] as const));
                return eligible.filter(b => !eligible.some(a => a.n !== b.n && reach.get(a.n)!.has(b.n) && !reach.get(b.n)!.has(a.n)));
            })();
            for (const ins of batch) wl_active.add(ins.n);
            snap = computeRaw(undefined, wl_active);
        }
        return snap;
    };

    let upper_cached: ReachSnapshot | null = null;
    let lower_cached: ReachSnapshot | null = null;
    const upper = (): ReachSnapshot => (upper_cached ??= computeUpper());
    const lower = (): ReachSnapshot => (lower_cached ??= computeRaw("all", upper().wl_active));

    const allowsOne = (items: ItemSet, unknown: boolean, item: ItemRef): boolean => {
        if (items.size >= 2) return false;
        if (unknown) return true;
        return items.size === 1 && items.has(item);
    };

    return {
        invalidate: () => { upper_cached = null; lower_cached = null; },
        canDrop: (ins, item) => {
            const { items, unknown } = upper().handOf(ins);
            return allowsOne(items, unknown, item);
        },
        canCommitFurnace: (furnace, item, ignore_unstated_fuel = false) => {
            let snap = upper();
            let items = snap.furnace_in.get(furnace) ?? EMPTY_ITEMS;
            let fuel_blocks = !ignore_unstated_fuel && snap.furnace_unstated_fuel.has(furnace);
            if (items.size >= 2 || fuel_blocks) {
                snap = computeRaw(furnace, snap.wl_active);
                items = snap.furnace_in.get(furnace) ?? EMPTY_ITEMS;
                fuel_blocks = !ignore_unstated_fuel && snap.furnace_unstated_fuel.has(furnace);
            }
            if (fuel_blocks) return false;
            return allowsOne(items, snap.furnace_unknown.has(furnace), item);
        },
        narrowWhitelist: (ins, wl) => {
            const up = upper();
            if (up.wl_active.has(ins.n)) return wl;
            const hi = up.sourceOf(ins);
            const lo = lower().sourceOf(ins);
            if (hi.items.size !== lo.items.size) return null;
            if (hi.items.size === 0) {
                if (hi.undecided) return null;
                return hi.unknown ? wl : EMPTY_ITEMS;
            }
            return new ItemSet([...hi.items].filter(x => wl.has(x) && lets(ins, x)));
        },
    };
}
