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
import { byNumber, own } from "./assemble-data";
import { endTypeOf, entitiesByNumber, type BuildEntity } from "./build-entity";
import { placeFluidPort, type PlacedFluidPort } from "./fluid-topology";
import { loaderEndsOf, loaderFeed, type BuildFlows } from "./flows-helpers";
import type { BuildGeometry } from "./geometry-paths";
import type { ImportBuild, ImportUnit, RequesterBlocker } from "./outcome";
import { OFF_GRID_TYPES, prototypeVectorOf, tileOf, turnedVector, type BuildWorld, type PlacedEntity, type Point } from "./world";

const FLUID_STORAGE_TYPES = new Set(["pipe", "pipe-to-ground", "storage-tank", "pump", "infinity-pipe"]);
export const PROVIDER_LOGISTIC_CHESTS = new Set(["passive-provider-chest", "active-provider-chest", "storage-chest", "buffer-chest"]);
export const RECEIVER_LOGISTIC_CHESTS = new Set(["requester-chest", "buffer-chest", "storage-chest"]);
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
