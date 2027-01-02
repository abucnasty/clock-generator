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
import type { FactorioData, FluidPortPrototype } from "../data/factorio-data-types";
import { byNumber, own } from "./assemble-data";
import type { BuildFlows } from "./flows-helpers";
import type { BuildGeometry } from "./geometry-paths";
import type { ImportBuild, ImportUnit, RequesterBlocker } from "./outcome";
import { prototypeVectorOf, tileOf, turnedVector, type BuildWorld, type PlacedEntity, type Point } from "./world";

const FLUID_STORAGE_TYPES = new Set(["pipe", "pipe-to-ground", "storage-tank", "pump", "infinity-pipe"]);

const unitMembers = (unit: ImportUnit): number[] => [...unit.machines, ...unit.drills, ...unit.chests, ...unit.inserters];

interface PlacedFluidPort {
    entity_number: number;
    position: Point;
    direction: number;
    flow: "input" | "output" | "input-output";
    kind: "surface" | "underground";
    categories: readonly string[];
    reach: number;
}

const pointKey = ({ x, y }: Point): string => `${x},${y}`;
const portKey = (position: Point, direction: number): string => `${pointKey(position)}:${direction}`;
const opposite = (direction: number): number => (direction + 8) % 16;
const advance = (from: Point, direction: number, distance = 1): Point => {
    const delta = turnedVector({ x: 0, y: -distance }, direction);
    return { x: from.x + delta.x, y: from.y + delta.y };
};

function placeFluidPort(entity: PlacedEntity, prototype: FluidPortPrototype): PlacedFluidPort | null {
    const { direction, mirror, position } = entity;
    const kind = prototype.connection_type ?? "normal";
    if ((kind !== "normal" && kind !== "underground") || prototype.direction === undefined || !Number.isInteger(prototype.direction)
        || prototype.direction % 4 !== 0 || direction % 4 !== 0) return null;
    const point = prototypeVectorOf(prototype.positions?.[direction / 4] ?? prototype.position);
    if (point === null) return null;
    const turned = prototype.positions ? point : turnedVector({ x: mirror ? -point.x : point.x, y: point.y }, direction);
    if (prototype.positions && mirror) return null;
    return {
        entity_number: entity.entity_number,
        position: { x: position.x + turned.x, y: position.y + turned.y },
        direction: (direction + (mirror ? 16 - prototype.direction : prototype.direction)) % 16,
        flow: prototype.flow_direction ?? "input-output",
        kind: kind === "normal" ? "surface" : "underground",
        categories: typeof prototype.connection_category === "string" ? [prototype.connection_category] : prototype.connection_category ?? ["default"],
        reach: prototype.max_underground_distance ?? 0,
    };
}

/** Forward belt/loader/chest/inserter reachability on the whole paste. */
interface PasteReach {
    unitComponentOf: (start: number) => ReadonlySet<number>;
    reachesKeptByFlow: (starts: Iterable<number>) => boolean;
    reachesKeptByFluid: (component: ReadonlySet<number>) => boolean;
    hasUncertain: (component: ReadonlySet<number>) => boolean;
    kept_set: ReadonlySet<number>;
}

function buildPasteReach({
    kept,
    whole,
    world,
    geometry,
    flows,
    data,
}: {
    kept: readonly ImportUnit[];
    whole: ImportBuild;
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
        const chest = piece.loader?.chest;
        if (chest == null) continue;
        if (piece.end === "output") linkFlow(chest, piece.entity_number);
        else linkFlow(piece.entity_number, chest);
    }

    const dropTargetOf = (entity_number: number, target?: { kind: string; entity_number: number } | null): number | null => {
        if (target !== null && target !== undefined) return target.entity_number;
        const entity = world.entity(entity_number);
        if (entity === undefined) return null;
        const vector = own(data["mining-drill"], entity.name)?.vector_to_place_result
            ?? own(data.crafting_machine, entity.name)?.vector_to_place_result;
        const v = prototypeVectorOf(vector);
        if (v === null || ![0, 4, 8, 12].includes(entity.direction)) return null;
        const offset = turnedVector({ x: entity.mirror ? -v.x : v.x, y: v.y }, entity.direction);
        return world.entityAt(tileOf({ x: entity.position.x + offset.x, y: entity.position.y + offset.y }))?.entity_number ?? null;
    };

    const direct_drops = [...flows.drills, ...flows.left_out_drills, ...flows.recyclers];
    for (const drop of direct_drops) {
        const target = dropTargetOf(drop.entity_number, "target" in drop ? drop.target : null);
        if (target === null) continue;
        linkFlow(drop.entity_number, target);
        if (isUnitNode(drop.entity_number) && isUnitNode(target)) joinUnit(drop.entity_number, target);
    }

    // Belt pieces and lines used by the chosen section: pickups, drops, and downstream output belts.
    const kept_belt_pieces = new Set<number>();
    const kept_belt_lines = new Set<number>();
    const addKeptPiece = (piece: number) => {
        kept_belt_pieces.add(piece);
        const line = line_of_piece.get(piece);
        if (line !== undefined) kept_belt_lines.add(line);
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
        if (arm.source?.target === "belt") addKeptPiece(arm.source.entity_number);
        if (arm.sink?.target === "belt") addKeptDownstream(arm.sink.entity_number);
    }
    for (const drop of direct_drops) {
        if (!kept_set.has(drop.entity_number)) continue;
        const target = dropTargetOf(drop.entity_number, "target" in drop ? drop.target : null);
        if (target !== null && world.piece(target) !== undefined) addKeptDownstream(target);
    }

    const uncertain = new Set<number>([
        ...world.problems.map(p => p.entity_number),
        ...geometry.problems.map(p => p.entity_number),
    ]);
    for (const entity of world.entities) {
        if (entity.prototype === "loader-1x1") uncertain.add(entity.entity_number);
    }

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
            if (kept_set.has(n) || isKeptBelt(n)) return true;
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

    // Fluid port connectivity between fluid-using machines in the chosen section and machines whose recipe is open.
    const fluid_prototypes = data.fluid_prototypes;
    const kept_fluid_machines = new Set<number>(
        (whole.fluid_topology?.machines ?? []).filter(m => kept_set.has(m.entity_number)).map(m => m.entity_number),
    );
    const bad_fluid_placement = new Set<number>(
        world.problems.filter(p => p.code === "off-grid" || p.code === "bad-direction").map(p => p.entity_number),
    );

    const reachesKeptByFluid = (component: ReadonlySet<number>): boolean => {
        if (fluid_prototypes === undefined || kept_fluid_machines.size === 0) return false;
        const candidate_machines: PlacedEntity[] = [];
        for (const n of component) {
            const entity = world.entity(n);
            if (entity === undefined || entity.kind !== "machine") continue;
            const boxes = own(fluid_prototypes.entities, entity.name);
            if (boxes !== undefined && boxes.length > 0) candidate_machines.push(entity);
        }
        if (candidate_machines.length === 0) return false;

        const ports: PlacedFluidPort[] = [];
        const fluid_entities = new Set<number>();
        const addBoxes = (entity: PlacedEntity, box_indexes?: ReadonlySet<number>): boolean => {
            if (!entity.placed || bad_fluid_placement.has(entity.entity_number)) return false;
            const boxes = own(fluid_prototypes.entities, entity.name) ?? [];
            let all_placed = true;
            for (const [index, box] of boxes.entries()) {
                if (box_indexes !== undefined && !box_indexes.has(index + 1)) continue;
                for (const row of box.pipe_connections) {
                    const placed = placeFluidPort(entity, row);
                    if (placed === null) all_placed = false;
                    else ports.push(placed);
                }
            }
            fluid_entities.add(entity.entity_number);
            return all_placed;
        };

        for (const machine of candidate_machines) {
            if (!addBoxes(machine)) return true;
        }
        for (const machine of whole.fluid_topology?.machines ?? []) {
            const entity = world.entity(machine.entity_number);
            if (entity === undefined) continue;
            const active_boxes = new Set(machine.boxes.flatMap(box => box.ports.map(port => port.prototype_box)));
            addBoxes(entity, active_boxes);
        }
        for (const entity of world.entities) {
            if (!FLUID_STORAGE_TYPES.has(entity.prototype ?? "") && !FLUID_STORAGE_TYPES.has(entity.name)) continue;
            addBoxes(entity);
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
        return candidate_machines.some(m => connected.has(m.entity_number) && kept_roots.has(connected.find(m.entity_number)));
    };

    const hasUncertain = (component: ReadonlySet<number>): boolean => {
        for (const n of component) {
            if (uncertain.has(n) || !world.entity(n)?.placed) return true;
        }
        return false;
    };

    return { unitComponentOf, reachesKeptByFlow, reachesKeptByFluid, hasUncertain, kept_set };
}

/**
 * Partitions open wired circuit-recipe machines for a section cut:
 * - `blocking`: wired machines that belong to (or could join/reach) the chosen section.
 * - `removed_entities`: non-blocking wired machines and their exclusive physical component members,
 *   so the cut omits their notes and records their belt ends in `removed_belt_pieces`.
 */
export function partitionCircuitRecipesForCut({
    missing,
    kept,
    whole,
    world,
    geometry,
    flows,
    data,
}: {
    missing: readonly number[];
    kept: readonly ImportUnit[];
    whole: ImportBuild;
    world: BuildWorld;
    geometry: BuildGeometry;
    flows: BuildFlows;
    data: FactorioData;
}): { blocking: number[]; removed_entities: ReadonlySet<number> } {
    if (missing.length === 0) return { blocking: [], removed_entities: new Set() };
    const reach = buildPasteReach({ kept, whole, world, geometry, flows, data });
    const blocking: number[] = [];
    const removed_entities = new Set<number>();
    const blocking_members = new Set<number>();

    for (const entity_number of missing) {
        const component = reach.unitComponentOf(entity_number);
        const belongs = reach.hasUncertain(component)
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
    kept,
    whole,
    world,
    geometry,
    flows,
    data,
}: {
    blockers: readonly RequesterBlocker[];
    kept: readonly ImportUnit[];
    whole: ImportBuild;
    world: BuildWorld;
    geometry: BuildGeometry;
    flows: BuildFlows;
    data: FactorioData;
}): RequesterBlocker[] {
    if (blockers.length === 0) return [];
    const reach = buildPasteReach({ kept, whole, world, geometry, flows, data });
    return blockers.filter(blocker => {
        const component = reach.unitComponentOf(blocker.entity_number);
        return reach.hasUncertain(component) || reach.reachesKeptByFlow([blocker.entity_number]);
    });
}
