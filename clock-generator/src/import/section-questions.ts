/**
 * Decides which open circuit-recipe questions (and belt-feeding requester blockers) belong to a chosen section.
 *
 * One rule: an open question belongs to a chosen section if its subject is in the section or any possible answer
 * could reach or join the section along physical connections of the whole paste (inserters including uncertain ends,
 * non-infinity and belt-buffer chests, drills, recyclers, shared output belt lines, forward belt/loader/chest flow
 * into any belt line or entity of the section, fluid port networks, or uncertain placement).
 */
import { ConnectedComponents } from "../common/connected-components";
import { groupBy, pushTo } from "../common/group-by";
import { isBeltBuffer } from "../config/belt-buffer";
import type { FactorioData } from "../data/factorio-data-types";
import { ItemSet } from "../data/item-ref";
import { byNumber, own } from "./assemble-data";
import { endTypeOf, entitiesByNumber, ofKind, type BuildEntity } from "./build-entity";
import { placeFluidPort, type PlacedFluidPort } from "./fluid-topology";
import { loaderEndsOf, loaderFeed, requestsOf, type BuildFlows } from "./flows-helpers";
import type { BuildGeometry } from "./geometry-paths";
import type { ImportBuild, ImportUnit, RequesterBlocker, SharedSupply } from "./outcome";
import { OFF_GRID_TYPES, prototypeVectorOf, tileOf, turnedVector, type BuildWorld, type PlacedEntity, type Point } from "./world";

const FLUID_STORAGE_TYPES = new Set(["pipe", "pipe-to-ground", "storage-tank", "pump", "infinity-pipe"]);
const PROVIDER_LOGISTIC_CHESTS = new Set(["passive-provider-chest", "active-provider-chest", "storage-chest", "buffer-chest"]);
const RECEIVER_LOGISTIC_CHESTS = new Set(["requester-chest", "buffer-chest", "storage-chest"]);
const CARDINAL = new Set([0, 4, 8, 12]);

const unitMembers = (unit: ImportUnit): number[] => [...unit.machines, ...unit.drills, ...unit.chests, ...unit.inserters];

type EntityFluidPort = PlacedFluidPort & { entity_number: number };

const pointKey = ({ x, y }: Point): string => `${x},${y}`;
const portKey = (position: Point, direction: number): string => `${pointKey(position)}:${direction}`;
const opposite = (direction: number): number => (direction + 8) % 16;
const advance = (from: Point, direction: number, distance = 1): Point => {
    const delta = turnedVector({ x: 0, y: -distance }, direction);
    return { x: from.x + delta.x, y: from.y + delta.y };
};

/** Forward belt/loader/chest/inserter reachability on the whole paste, built once per section cut. */
export interface PasteReach {
    unitComponentOf: (start: number) => ReadonlySet<number>;
    reachesKeptByFlow: (starts: Iterable<number>) => boolean;
    reachesKeptByFluid: (component: ReadonlySet<number>) => boolean;
    hasUncertain: (component: ReadonlySet<number>) => boolean;
    isPassThroughChest: (n: number) => boolean;
    kept_set: ReadonlySet<number>;
    kept_input_lines: ReadonlySet<number>;
    kept_supply_chests: ReadonlySet<number>;
    flow_next: ReadonlyMap<number, ReadonlySet<number>>;
    belt_next: ReadonlyMap<number, readonly number[]>;
    line_of_piece: ReadonlyMap<number, number>;
    reads: ReadonlyMap<number, BuildEntity>;
}

export function buildPasteReach({
    kept,
    whole,
    entities,
    world,
    geometry,
    flows,
    data,
}: {
    kept: readonly ImportUnit[];
    whole: ImportBuild;
    entities: readonly BuildEntity[];
    world: BuildWorld;
    geometry: BuildGeometry;
    flows: BuildFlows;
    data: FactorioData;
}): PasteReach {
    const kept_set = new Set(kept.flatMap(unitMembers));
    const number_of_chest = new Map<number, number>(
        whole.entities.flatMap(e => e.row?.list === "chests" ? [[e.row.id, e.entity_number] as const] : []),
    );
    const belt_buffers = new Set<number>(
        whole.chests.filter(c => c.type === "infinity-chest" && isBeltBuffer(whole, c))
            .flatMap(c => {
                const n = number_of_chest.get(c.id);
                return n === undefined ? [] : [n];
            }),
    );
    const modeled_infinity = new Set<number>(
        whole.chests.filter(c => c.type === "infinity-chest" && !isBeltBuffer(whole, c))
            .flatMap(c => {
                const n = number_of_chest.get(c.id);
                return n === undefined ? [] : [n];
            }),
    );
    const isUnitNode = (n: number): boolean => {
        const entity = world.entity(n);
        if (entity === undefined) return false;
        if (entity.kind === "machine" || entity.prototype === "mining-drill") return true;
        if (entity.kind === "chest") return belt_buffers.has(n) || (entity.prototype !== "infinity-container" && !modeled_infinity.has(n));
        return false;
    };
    const isPassThroughChest = (n: number): boolean => {
        const entity = world.entity(n);
        if (entity?.kind !== "chest") return false;
        return belt_buffers.has(n) || (entity.prototype !== "infinity-container" && !modeled_infinity.has(n));
    };

    const unit_adj = new Map<number, Set<number>>();
    const joinUnit = (a: number, b: number) => {
        let sa = unit_adj.get(a);
        if (sa === undefined) { sa = new Set(); unit_adj.set(a, sa); }
        sa.add(b);
        let sb = unit_adj.get(b);
        if (sb === undefined) { sb = new Set(); unit_adj.set(b, sb); }
        sb.add(a);
    };

    const flow_next = new Map<number, Set<number>>();
    const linkFlow = (from: number, to: number) => {
        let s = flow_next.get(from);
        if (s === undefined) { s = new Set(); flow_next.set(from, s); }
        s.add(to);
    };

    for (const arm of geometry.ends) {
        const sources = arm.source !== null && arm.basis === "game" ? [arm.source.entity_number] : arm.source_candidates;
        const sinks = arm.sink !== null && arm.basis === "game" ? [arm.sink.entity_number] : arm.sink_candidates;
        for (const source of sources) {
            linkFlow(source, arm.inserter);
            if (isUnitNode(source)) joinUnit(source, arm.inserter);
        }
        for (const sink of sinks) {
            linkFlow(arm.inserter, sink);
            if (isUnitNode(sink)) joinUnit(arm.inserter, sink);
        }
    }

    const uncertain = new Set<number>([
        ...world.problems.map(p => p.entity_number),
        ...geometry.problems.map(p => p.entity_number),
    ]);

    const line_of_piece = new Map<number, number>(geometry.lines.flatMap(line => line.pieces.map(piece => [piece, line.first] as const)));
    const belt_next = new Map<number, number[]>();
    for (const piece of world.pieces) {
        for (const receiving of world.lineAfter(piece)) {
            linkFlow(piece.entity_number, receiving.entity_number);
            pushTo(belt_next, piece.entity_number, receiving.entity_number);
        }
        for (const side of piece.side_loads) {
            linkFlow(piece.entity_number, side.receiver);
            pushTo(belt_next, piece.entity_number, side.receiver);
        }
    }

    // Two-tile and one-tile loaders: output loaders feed behind-back -> loader -> front belt; input loaders feed back belt -> loader -> front entity.
    const reads = entitiesByNumber(entities);
    let has_unreadable_loader = false;
    const output_loader_kept_belts: number[] = [];
    const input_loader_kept_belts: number[] = [];
    for (const entity of world.entities) {
        if (entity.prototype !== "loader" && entity.prototype !== "loader-1x1") continue;
        const piece = world.piece(entity.entity_number);
        const raw_type = endTypeOf(reads.get(entity.entity_number));
        const valid_type = raw_type === undefined || raw_type === "input" || raw_type === "output";
        const ends = entity.placed && CARDINAL.has(entity.direction) ? loaderEndsOf(world, entity) : null;
        if (ends === null || !valid_type || uncertain.has(entity.entity_number)) {
            has_unreadable_loader = true;
            continue;
        }
        const end = piece?.end ?? (raw_type === "output" ? "output" : "input");
        if (end === "output") {
            const feed = loaderFeed(world, entity, raw_type);
            if (feed === null || feed.lanes.length === 0) continue;
            if (feed.source !== undefined) {
                linkFlow(feed.source, entity.entity_number);
                if (kept_set.has(feed.source)) output_loader_kept_belts.push(feed.piece.entity_number);
            }
            linkFlow(entity.entity_number, feed.piece.entity_number);
            pushTo(belt_next, entity.entity_number, feed.piece.entity_number);
        } else {
            const back_entity = world.entityAt(advance(ends.back, entity.direction, -1))?.entity_number;
            const front_entity = world.entityAt(advance(ends.front, entity.direction, 1))?.entity_number;
            let feeders: readonly number[] = [];
            if (piece !== undefined) {
                feeders = piece.inputs;
            } else if (back_entity !== undefined) {
                const back_piece = world.piece(back_entity);
                if (back_piece !== undefined && back_piece.direction === entity.direction
                    && (back_piece.kind === "belt" || back_piece.kind === "splitter"
                        || (back_piece.kind === "underground" && back_piece.end === "output"))) {
                    linkFlow(back_piece.entity_number, entity.entity_number);
                    pushTo(belt_next, back_piece.entity_number, entity.entity_number);
                    feeders = [back_piece.entity_number];
                }
            }
            if (front_entity !== undefined) {
                linkFlow(entity.entity_number, front_entity);
                if (kept_set.has(front_entity)) {
                    for (const feeder of feeders) input_loader_kept_belts.push(feeder);
                }
            }
        }
    }

    const dropTargetOf = (entity_number: number, target?: { kind: string; entity_number: number } | null): number | null => {
        if (target !== null && target !== undefined) return target.entity_number;
        const entity = world.entity(entity_number);
        if (entity === undefined) return null;
        const vector = own(data["mining-drill"], entity.name)?.vector_to_place_result
            ?? own(data.crafting_machine, entity.name)?.vector_to_place_result;
        const v = prototypeVectorOf(vector);
        if (v === null || !CARDINAL.has(entity.direction)) return null;
        const offset = turnedVector({ x: entity.mirror ? -v.x : v.x, y: v.y }, entity.direction);
        return world.entityAt(tileOf({ x: entity.position.x + offset.x, y: entity.position.y + offset.y }))?.entity_number ?? null;
    };

    const direct_drops = [...flows.drills, ...flows.left_out_drills, ...flows.recyclers];
    for (const drop of direct_drops) {
        if ("reason" in drop && (drop.reason === "two-targets" || drop.reason === "no-data")) {
            uncertain.add(drop.entity_number);
        }
        const target = dropTargetOf(drop.entity_number, "target" in drop ? drop.target : null);
        if (target === null) continue;
        linkFlow(drop.entity_number, target);
        if (isUnitNode(drop.entity_number) && isUnitNode(target)) joinUnit(drop.entity_number, target);
    }

    // Belt pieces and lines used by the chosen section: pickups, drops, loaders, and downstream output belts.
    // Input lines and direct supply chests are kept apart so output-only belts and chests get no shared-supply note.
    const kept_belt_pieces = new Set<number>();
    const kept_belt_lines = new Set<number>();
    const kept_input_lines = new Set<number>();
    const kept_supply_chests = new Set<number>();
    const addKeptPiece = (piece: number) => {
        kept_belt_pieces.add(piece);
        const line = line_of_piece.get(piece);
        if (line !== undefined) kept_belt_lines.add(line);
    };
    const addKeptInputPiece = (piece: number) => {
        addKeptPiece(piece);
        const line = line_of_piece.get(piece);
        if (line !== undefined) kept_input_lines.add(line);
    };
    const addKeptDownstream = (start: number) => {
        const stack = [start];
        while (stack.length > 0) {
            const current = stack.pop()!;
            if (kept_belt_pieces.has(current)) continue;
            addKeptPiece(current);
            for (const next of belt_next.get(current) ?? []) {
                if (!kept_belt_pieces.has(next)) stack.push(next);
            }
        }
    };
    for (const arm of geometry.ends) {
        if (!kept_set.has(arm.inserter)) continue;
        if (arm.source?.target === "belt") addKeptInputPiece(arm.source.entity_number);
        if (arm.source?.target === "chest") {
            const chest = world.entity(arm.source.entity_number);
            if (chest?.prototype === "linked-container"
                || (chest?.prototype === "logistic-container" && RECEIVER_LOGISTIC_CHESTS.has(chest.name))) {
                kept_supply_chests.add(arm.source.entity_number);
            }
        }
        if (arm.sink?.target === "belt") addKeptDownstream(arm.sink.entity_number);
    }
    for (const drop of direct_drops) {
        if (!kept_set.has(drop.entity_number)) continue;
        const target = dropTargetOf(drop.entity_number, "target" in drop ? drop.target : null);
        if (target !== null && world.piece(target) !== undefined) addKeptDownstream(target);
    }
    for (const piece of input_loader_kept_belts) addKeptInputPiece(piece);
    for (const piece of output_loader_kept_belts) addKeptDownstream(piece);

    const unit_cache = new Map<number, ReadonlySet<number>>();
    const unitComponentOf = (start: number): ReadonlySet<number> => {
        const cached = unit_cache.get(start);
        if (cached !== undefined) return cached;
        const seen = new Set<number>([start]);
        const stack = [start];
        while (stack.length > 0) {
            const n = stack.pop()!;
            for (const neighbor of unit_adj.get(n) ?? []) {
                if (!seen.has(neighbor)) {
                    seen.add(neighbor);
                    stack.push(neighbor);
                }
            }
        }
        for (const member of seen) unit_cache.set(member, seen);
        return seen;
    };

    const isKeptBelt = (n: number): boolean => {
        if (kept_belt_pieces.has(n)) return true;
        const line = line_of_piece.get(n);
        return line !== undefined && kept_belt_lines.has(line);
    };

    const reachesKeptByFlow = (starts: Iterable<number>): boolean => {
        const seen = new Set<number>();
        const stack: number[] = [];
        for (const s of starts) {
            if (seen.has(s)) continue;
            seen.add(s);
            stack.push(s);
        }
        while (stack.length > 0) {
            const n = stack.pop()!;
            if (kept_set.has(n) || isKeptBelt(n) || uncertain.has(n)) return true;
            const entity = world.entity(n);
            // Do not forward through supply-only or voiding infinity chests; plain/buffer chests and belts forward items.
            if (entity?.kind === "chest" && !isPassThroughChest(n)) continue;
            for (const next of flow_next.get(n) ?? []) {
                if (seen.has(next)) continue;
                seen.add(next);
                stack.push(next);
            }
        }
        return false;
    };

    // Fluid port connectivity between fluid-using machines in the chosen section and machines whose recipe is open (built once per section).
    const fluid_prototypes = data.fluid_prototypes;
    const kept_fluid_machines = new Set<number>(
        (whole.fluid_topology?.machines ?? []).filter(m => kept_set.has(m.entity_number)).map(m => m.entity_number),
    );
    const bad_fluid_placement = new Set<number>(
        world.problems.filter(p => p.code === "off-grid" || p.code === "bad-direction").map(p => p.entity_number),
    );
    type FluidGraph = { connected: ConnectedComponents<number>; kept_roots: ReadonlySet<number>; bad: ReadonlySet<number> };
    let fluid_graph: FluidGraph | null | undefined;
    const getFluidGraph = (): FluidGraph | null => {
        if (fluid_graph !== undefined) return fluid_graph;
        if (fluid_prototypes === undefined || kept_fluid_machines.size === 0) {
            fluid_graph = null;
            return null;
        }
        const ports: EntityFluidPort[] = [];
        const fluid_entities = new Set<number>();
        const bad = new Set<number>();
        const addBoxes = (entity: PlacedEntity, box_indexes?: ReadonlySet<number>): boolean => {
            if (!entity.placed || bad_fluid_placement.has(entity.entity_number)) return false;
            const boxes = own(fluid_prototypes.entities, entity.name) ?? [];
            let all_placed = true;
            for (const [index, box] of boxes.entries()) {
                if (box_indexes !== undefined && !box_indexes.has(index + 1)) continue;
                for (const row of box.pipe_connections) {
                    const placed = placeFluidPort(entity, row);
                    if (placed === null) all_placed = false;
                    else ports.push({ ...placed, entity_number: entity.entity_number });
                }
            }
            fluid_entities.add(entity.entity_number);
            return all_placed;
        };

        const topology_machines = new Set<number>();
        for (const machine of whole.fluid_topology?.machines ?? []) {
            topology_machines.add(machine.entity_number);
            const entity = world.entity(machine.entity_number);
            if (entity === undefined) continue;
            const active_boxes = new Set(machine.boxes.flatMap(box => box.ports.map(port => port.prototype_box)));
            addBoxes(entity, active_boxes);
        }
        for (const entity of world.entities) {
            if (FLUID_STORAGE_TYPES.has(entity.prototype ?? "") || FLUID_STORAGE_TYPES.has(entity.name)) {
                addBoxes(entity);
            } else if (entity.kind === "machine" && !topology_machines.has(entity.entity_number)) {
                const boxes = own(fluid_prototypes.entities, entity.name);
                if (boxes !== undefined && boxes.length > 0 && !addBoxes(entity)) bad.add(entity.entity_number);
            }
        }

        const by_key = groupBy(ports, port => portKey(port.position, port.direction));
        const connected = new ConnectedComponents(fluid_entities);
        const shareCategory = (a: PlacedFluidPort, b: PlacedFluidPort) => a.categories.some(c => b.categories.includes(c));
        for (const port of ports) {
            for (let distance = 1; distance <= (port.kind === "surface" ? 1 : port.reach); distance++) {
                const target = advance(port.position, port.direction, distance);
                const candidates = (by_key.get(portKey(target, opposite(port.direction))) ?? []).filter(other =>
                    other.entity_number !== port.entity_number && other.kind === port.kind && shareCategory(port, other)
                    && (other.kind !== "underground" || distance <= other.reach)
                    && (port.flow === "input-output" || other.flow === "input-output" || port.flow !== other.flow));
                if (candidates.length === 0) continue;
                for (const other of candidates) connected.join(port.entity_number, other.entity_number);
                break;
            }
        }
        const kept_roots = new Set<number>();
        for (const n of kept_fluid_machines) {
            if (connected.has(n)) kept_roots.add(connected.find(n));
        }
        fluid_graph = { connected, kept_roots, bad };
        return fluid_graph;
    };

    const reachesKeptByFluid = (component: ReadonlySet<number>): boolean => {
        if (fluid_prototypes === undefined || kept_fluid_machines.size === 0) return false;
        let has_candidate = false;
        for (const n of component) {
            const entity = world.entity(n);
            if (entity === undefined || entity.kind !== "machine") continue;
            const boxes = own(fluid_prototypes.entities, entity.name);
            if (boxes !== undefined && boxes.length > 0) { has_candidate = true; break; }
        }
        if (!has_candidate) return false;
        const graph = getFluidGraph();
        if (graph === null) return false;
        for (const n of component) {
            if (graph.bad.has(n)) return true;
            if (graph.connected.has(n) && graph.kept_roots.has(graph.connected.find(n))) return true;
        }
        return false;
    };

    const hasUncertain = (component: ReadonlySet<number>): boolean => {
        if (has_unreadable_loader) return true;
        for (const n of component) {
            const entity = world.entity(n);
            // Parked vehicles are intentionally unplaced off-grid; geometry reports bad-orientation/no-box separately.
            if (uncertain.has(n) || entity === undefined || (!entity.placed && !OFF_GRID_TYPES.includes(entity.prototype ?? ""))) return true;
        }
        return false;
    };

    return {
        unitComponentOf,
        reachesKeptByFlow,
        reachesKeptByFluid,
        hasUncertain,
        isPassThroughChest,
        kept_set,
        kept_input_lines,
        kept_supply_chests,
        flow_next,
        belt_next,
        line_of_piece,
        reads,
    };
}

const overlapsRequested = (component: ReadonlySet<number>, requested?: ReadonlySet<number>): boolean => {
    if (requested === undefined || requested.size === 0) return false;
    for (const member of component) {
        if (requested.has(member)) return true;
    }
    return false;
};

/**
 * Partitions open wired circuit-recipe machines for a section cut:
 * - `blocking`: wired machines that belong to (or could join/reach) the chosen section.
 * - `removed_entities`: non-blocking wired machines and their exclusive physical component members,
 *   so the cut omits their notes and records their belt ends in `removed_belt_pieces`.
 */
export function partitionCircuitRecipesForCut({
    missing,
    requested,
    reach,
}: {
    missing: readonly number[];
    requested?: ReadonlySet<number>;
    reach: PasteReach;
}): { blocking: number[]; removed_entities: ReadonlySet<number> } {
    if (missing.length === 0) return { blocking: [], removed_entities: new Set() };
    const blocking: number[] = [];
    const removed_entities = new Set<number>();
    const blocking_members = new Set<number>();

    for (const entity_number of missing) {
        const component = reach.unitComponentOf(entity_number);
        const belongs = overlapsRequested(component, requested)
            || reach.hasUncertain(component)
            || reach.reachesKeptByFlow(component)
            || reach.reachesKeptByFluid(component);
        if (belongs) {
            blocking.push(entity_number);
            for (const member of component) blocking_members.add(member);
        } else {
            for (const member of component) {
                if (!reach.kept_set.has(member)) removed_entities.add(member);
            }
        }
    }
    for (const member of blocking_members) removed_entities.delete(member);
    return { blocking: blocking.sort(byNumber), removed_entities };
}

/** Filters requester blockers of a cut so a belt-feeding requester chest that cannot reach the chosen section does not block it. */
export function requesterBlockersForCut({
    blockers,
    requested,
    reach,
}: {
    blockers: readonly RequesterBlocker[];
    requested?: ReadonlySet<number>;
    reach: PasteReach;
}): RequesterBlocker[] {
    if (blockers.length === 0) return [];
    return blockers.filter(blocker => {
        const component = reach.unitComponentOf(blocker.entity_number);
        return overlapsRequested(component, requested) || reach.hasUncertain(component) || reach.reachesKeptByFlow([blocker.entity_number]);
    });
}

/**
 * Finds the supply belts and supply chests of the chosen section that left-out machines touch (take from, feed, or reach
 * through logistic or linked chests). Reuses `reach` from `buildPasteReach` without a second paste walk per machine.
 */
export function sharedSupplyForCut({
    reach,
    removed,
    whole,
    world,
    geometry,
    flows,
    data,
}: {
    reach: PasteReach;
    removed: ReadonlySet<number>;
    whole: ImportBuild;
    world: BuildWorld;
    geometry: BuildGeometry;
    flows: BuildFlows;
    data: FactorioData;
}): SharedSupply[] {
    if (reach.kept_input_lines.size === 0 && reach.kept_supply_chests.size === 0) return [];
    const left_out_machines = new Set<number>();
    for (const entity of world.entities) {
        if (entity.kind === "machine" && removed.has(entity.entity_number)) left_out_machines.add(entity.entity_number);
    }
    if (left_out_machines.size === 0) return [];

    // Reverse flow adjacency built once per cut: O(V + E).
    const flow_prev = new Map<number, number[]>();
    for (const [from, targets] of reach.flow_next) {
        for (const to of targets) pushTo(flow_prev, to, from);
    }

    const isBeltOrLoader = (n: number): boolean =>
        world.piece(n) !== undefined || world.entity(n)?.prototype === "loader-1x1";

    // Memoized forward walk from non-belt removed nodes (inserters, input loaders, pass-through chests) to left-out machines.
    const taker_memo = new Map<number, readonly number[]>();
    const downstreamRemovedMachines = (start: number): readonly number[] => {
        const cached = taker_memo.get(start);
        if (cached !== undefined) return cached;
        const found = new Set<number>();
        const seen = new Set<number>([start]);
        const stack = [start];
        while (stack.length > 0) {
            const n = stack.pop()!;
            if (left_out_machines.has(n)) {
                found.add(n);
                continue;
            }
            const entity = world.entity(n);
            if (entity?.kind === "machine") continue;
            if (entity?.kind === "chest" && !reach.isPassThroughChest(n)) continue;
            for (const next of reach.flow_next.get(n) ?? []) {
                if (seen.has(next) || reach.kept_set.has(next)) continue;
                if (isBeltOrLoader(next)) continue;
                seen.add(next);
                stack.push(next);
            }
        }
        const list = [...found];
        taker_memo.set(start, list);
        return list;
    };

    const takersOffBeltPiece = (piece: number, out: Set<number>) => {
        for (const next of reach.flow_next.get(piece) ?? []) {
            if (reach.kept_set.has(next)) continue;
            const next_entity = world.entity(next);
            const is_input_loader = (next_entity?.prototype === "loader" || next_entity?.prototype === "loader-1x1")
                && (world.piece(next)?.end ?? endTypeOf(reach.reads.get(next)) ?? "input") !== "output";
            if (!is_input_loader && isBeltOrLoader(next)) continue;
            if (!is_input_loader && !removed.has(next)) continue;
            for (const machine of downstreamRemovedMachines(next)) out.add(machine);
        }
    };

    // Backward walk along flow_prev from any set of starts, stopping at machines and non-buffer infinity chests.
    const backwardFeeders = (starts: Iterable<number>): {
        feeders: Set<number>;
        belt_pieces: Set<number>;
        receivers: Set<number>;
        reached_linked: boolean;
    } => {
        const feeders = new Set<number>();
        const belt_pieces = new Set<number>();
        const receivers = new Set<number>();
        let reached_linked = false;
        const seen = new Set<number>();
        const stack: number[] = [];
        for (const start of starts) {
            if (seen.has(start)) continue;
            seen.add(start);
            stack.push(start);
        }
        while (stack.length > 0) {
            const n = stack.pop()!;
            if (left_out_machines.has(n)) {
                feeders.add(n);
                continue;
            }
            const entity = world.entity(n);
            if (entity?.kind === "machine") continue;
            if (world.piece(n) !== undefined) belt_pieces.add(n);
            if (entity?.kind === "chest") {
                if (entity.prototype === "linked-container") reached_linked = true;
                else if (entity.prototype === "logistic-container" && RECEIVER_LOGISTIC_CHESTS.has(entity.name)) receivers.add(n);
                if (!reach.isPassThroughChest(n)) continue;
            }
            for (const prev of flow_prev.get(n) ?? []) {
                if (seen.has(prev)) continue;
                seen.add(prev);
                stack.push(prev);
            }
        }
        return { feeders, belt_pieces, receivers, reached_linked };
    };

    // Precompute logistic-provider feeders and linked-chest touchers once per cut.
    const provider_chests: number[] = [];
    const linked_chests: number[] = [];
    for (const entity of world.entities) {
        if (entity.prototype === "logistic-container" && PROVIDER_LOGISTIC_CHESTS.has(entity.name) && !reach.kept_set.has(entity.entity_number)) {
            provider_chests.push(entity.entity_number);
        } else if (entity.prototype === "linked-container") {
            linked_chests.push(entity.entity_number);
        }
    }
    const provider_feeders = provider_chests.length === 0 ? new Set<number>() : backwardFeeders(provider_chests).feeders;
    const linked_feeders = linked_chests.length === 0 ? new Set<number>() : backwardFeeders(linked_chests).feeders;
    const linked_takers = new Set<number>();
    for (const chest of linked_chests) {
        for (const next of reach.flow_next.get(chest) ?? []) {
            if (reach.kept_set.has(next) || isBeltOrLoader(next) || !removed.has(next)) continue;
            for (const machine of downstreamRemovedMachines(next)) linked_takers.add(machine);
        }
    }

    const wired_recipes = new Set(flows.circuit_set.filter(c => c.sets === "recipe" && c.wired).map(c => c.entity_number));
    const furnace_recipes = new Map(flows.machines.flatMap(m => m.recipe ? [[m.entity_number, m.recipe] as const] : []));
    const product_names_cache = new Map<number, ReadonlySet<string> | null>();
    const machineProductNames = (machine: number): ReadonlySet<string> | null => {
        const cached = product_names_cache.get(machine);
        if (cached !== undefined) return cached;
        if (wired_recipes.has(machine)) {
            product_names_cache.set(machine, null);
            return null;
        }
        const recipe_name = ofKind(reach.reads.get(machine), "machine")?.recipe ?? furnace_recipes.get(machine);
        const recipe = recipe_name === undefined ? undefined : own(data.recipe, recipe_name);
        if (recipe === undefined) {
            product_names_cache.set(machine, null);
            return null;
        }
        const names = new Set(recipe.results.filter(entry => entry.type !== "fluid").map(entry => entry.name));
        product_names_cache.set(machine, names);
        return names;
    };

    const item_names = new Set(Object.keys(data.item));
    const receiver_names_cache = new Map<number, ReadonlySet<string> | null>();
    const receiverRequestedNames = (chest_number: number): ReadonlySet<string> | null => {
        const cached = receiver_names_cache.get(chest_number);
        if (cached !== undefined) return cached;
        const entity = world.entity(chest_number);
        const read = ofKind(reach.reads.get(chest_number), "chest");
        if (entity === undefined || read === undefined || entity.name === "storage-chest" || read.circuit_set?.requests?.wired) {
            receiver_names_cache.set(chest_number, null);
            return null;
        }
        const requested = requestsOf(read, item_names);
        const names = requested instanceof ItemSet && requested.size > 0
            ? new Set([...requested].map(item => item.name))
            : null;
        receiver_names_cache.set(chest_number, names);
        return names;
    };

    const matchingLogisticFeeders = (receiver: number): number[] => {
        if (provider_feeders.size === 0) return [];
        const wanted = receiverRequestedNames(receiver);
        const matched: number[] = [];
        for (const machine of provider_feeders) {
            const produces = machineProductNames(machine);
            if (wanted === null || produces === null || [...produces].some(name => wanted.has(name))) matched.push(machine);
        }
        return matched;
    };

    const pieces_of_line = new Map<number, readonly number[]>(geometry.lines.map(line => [line.first, line.pieces]));
    const place_of_line = new Map<number, number>(whole.layout.lines.map(line => [line.first, line.place]));
    const belt_entries: Extract<SharedSupply, { kind: "belt" }>[] = [];

    for (const line of [...reach.kept_input_lines].sort(byNumber)) {
        const place = place_of_line.get(line);
        const line_pieces = pieces_of_line.get(line);
        if (place === undefined || line_pieces === undefined) continue;
        const { feeders, belt_pieces, receivers, reached_linked } = backwardFeeders(line_pieces);
        const takers = new Set<number>();

        // Include downstream belt branches of any upstream splitter feeding this belt.
        const taker_pieces = new Set<number>(belt_pieces);
        const splitter_stack: number[] = [];
        for (const piece of belt_pieces) {
            if (world.piece(piece)?.kind === "splitter") splitter_stack.push(piece);
        }
        while (splitter_stack.length > 0) {
            const cur = splitter_stack.pop()!;
            for (const next of reach.belt_next.get(cur) ?? []) {
                if (taker_pieces.has(next) || reach.kept_set.has(next)) continue;
                taker_pieces.add(next);
                splitter_stack.push(next);
            }
        }
        for (const piece of taker_pieces) takersOffBeltPiece(piece, takers);

        for (const receiver of receivers) {
            for (const machine of matchingLogisticFeeders(receiver)) feeders.add(machine);
        }
        if (reached_linked) {
            for (const machine of linked_feeders) feeders.add(machine);
            for (const machine of linked_takers) takers.add(machine);
        }

        if (feeders.size === 0 && takers.size === 0) continue;
        const machines = [...new Set([...feeders, ...takers])].sort(byNumber);
        const way = feeders.size > 0 && takers.size > 0 ? "both" : feeders.size > 0 ? "feeds" : "takes";
        belt_entries.push({ kind: "belt", line, place, way, machines });
    }
    belt_entries.sort((a, b) => a.place - b.place || a.line - b.line);

    const chest_entries: Extract<SharedSupply, { kind: "chest" }>[] = [];
    for (const chest of [...reach.kept_supply_chests].sort(byNumber)) {
        const entity = world.entity(chest);
        if (entity === undefined) continue;
        if (entity.prototype === "linked-container") {
            const machines = [...new Set([...linked_feeders, ...linked_takers])].sort(byNumber);
            if (machines.length > 0) chest_entries.push({ kind: "chest", entity_number: chest, way: "linked", machines });
        } else if (entity.prototype === "logistic-container") {
            const machines = matchingLogisticFeeders(chest).sort(byNumber);
            if (machines.length > 0) chest_entries.push({ kind: "chest", entity_number: chest, way: "logistic", machines });
        }
    }

    return [...belt_entries, ...chest_entries];
}
