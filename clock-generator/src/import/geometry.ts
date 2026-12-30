/**
 * The geometry of a pasted blueprint: what each inserter takes from and drops into, how it stands at a belt it takes
 * from, where a drop lands, how each belt line ends and which way its items move, where the next copy stands, and
 * whether the copies share a lane.
 *
 * `geometryOf` reads the world of the blueprint (`worldOf`), the blueprint's own entities (for a recipe, a quality, a
 * vehicle's orientation and an infinity chest's settings) and the prototype rows of the game data, with the game's
 * property names. It is pure and total: the same input gives the same geometry, every list is sorted by a stated key,
 * and an entity it cannot read is a listed problem, never a throw.
 *
 * Every value but a vehicle's box carries a basis: `game` where a kept read of the game agrees on its case,
 * `blueprint` where the pasted layout proves it, `unread` where the value remains unverified, and `default` where
 * the blueprint cannot show the value (a lane's sharing with one copy). The box is computed from the data and the
 * blueprint alone.
 *
 * Frames, tiles, directions and lanes are as in `world.ts`.
 */
import { BELT_PROTOTYPES } from '../entities/belt/belt-speed';
import type { BlueprintEntityRead } from './blueprint-entities';
import { directFeedsOf, resultDropOf } from './flows-helpers';
import { stocksItems } from './front-end-supply';
import { BeltPiece, BuildWorld, PlacedEntity, Point, prototypeVectorOf, tileOf, turnedVector } from './world';
import { CARDINAL, READ_PICKUP_CASES, VEHICLE_TYPES, beltPathOf, beltPiece, bendLayout, byNumber, collisionBox, containsPoint, dropCase, dropRead, isNumber, laneEnds, lineAfter, nearLane, onGrid, overlapsTile, pickupLayout, pickupLength, pickupProblem, pickupWay, quarterTurned, sideLoadTiles, splitterDropRead, splitterLine, supplyProblem, targetOf } from './geometry-paths';
import type { Arm, Based, Basis, BeltDrop, BeltLine, BeltPickup, BuildGeometry, Corners, EndEntity, GeometryData, Landing, GeometryProblem, GeometryProblemCode, GeometryRow, InserterEnds, LinePickupPiece, Sharing, VehicleBox } from './geometry-paths';

// ---------------------------------------------------------------- copies

const fixed = (value: number) => (value + 0).toFixed(4).replace(/^-(0\.0000)$/, "$1");


type Taker = { inserter: number; x: number; y: number; like: string; piece: number };


const spot = (x: number, y: number, like: string) => `${fixed(x)},${fixed(y)},${like}`;


/** Whether the takers split into runs B, B + step, ... of one length of at least 2, each of alike takers */
function splits(takers: readonly Taker[], step: Point): boolean {
    const at = new Set<string>();
    for (const t of takers) {
        const key = spot(t.x, t.y, t.like);
        if (at.has(key)) return false;
        at.add(key);
    }
    let length: number | null = null;
    let runs = 0;
    for (const t of takers) {
        if (at.has(spot(t.x - step.x, t.y - step.y, t.like))) continue;
        let count = 0;
        while (at.has(spot(t.x + count * step.x, t.y + count * step.y, t.like))) count += 1;
        if (length === null) length = count;
        else if (length !== count) return false;
        runs += 1;
    }
    return length !== null && length >= 2 && runs * length === takers.length;
}


/**
 * Where the next copy stands, from the inserters that take from belt pieces: the shortest step that every belt line with
 * two or more takers gives (from its first taker to one alike further along) and by which all takers split into runs.
 */
function copyOffset(world: BuildWorld, takers: readonly Taker[]): Point | null {
    const starts = new Map<number, BeltPiece>();
    for (const t of takers) {
        const piece = world.piece(t.piece);
        if (beltPiece(piece)) starts.set(piece.entity_number, piece);
    }
    const lines = [...starts.values()].sort((a, b) => a.entity_number - b.entity_number).map((p) => ({ start: p.entity_number, along: lineAfter(world, p).along }));
    let common: Map<string, Point> | null = null;
    for (const line of lines) {
        if (lines.some((other) => other.start !== line.start && other.along.has(line.start))) continue;
        const on_line = takers.filter((t) => line.along.has(t.piece)).sort((a, b) => line.along.get(a.piece)! - line.along.get(b.piece)! || a.x - b.x || a.y - b.y);
        if (on_line.length < 2) continue;
        const steps = new Map<string, Point>();
        const head = on_line[0];
        for (const t of on_line.slice(1)) {
            const step = { x: t.x - head.x, y: t.y - head.y };
            if (t.like === head.like && splits(on_line, step)) steps.set(spot(step.x, step.y, ""), step);
        }
        if (common === null) common = steps;
        else for (const key of [...common.keys()]) if (!steps.has(key)) common.delete(key);
    }
    let best: Point | null = null;
    for (const step of (common ?? new Map<string, Point>()).values()) {
        const size = Math.abs(step.x) + Math.abs(step.y);
        const best_size = best ? Math.abs(best.x) + Math.abs(best.y) : Infinity;
        if (splits(takers, step) && (best === null || size < best_size || (size === best_size && (step.x < best.x || (step.x === best.x && step.y < best.y))))) best = step;
    }
    return best ? { x: best.x + 0, y: best.y + 0 } : null;
}


const COPY_RECEIVERS = ["assembling-machine", "furnace", "mining-drill", "rocket-silo"];

const COPY_CONTAINERS = ["container", "logistic-container", "linked-container", "infinity-container", ...VEHICLE_TYPES];

const COPY_CORE = [...COPY_RECEIVERS, "lab", ...COPY_CONTAINERS.filter((type) => type !== "infinity-container")];


const sortedTuples = (rows: unknown[][]): string[] => rows.map((row) => JSON.stringify(row)).sort();

const copyRequests = (r: BlueprintEntityRead) => sortedTuples(r.requests.map((f) => [f.inventory, f.item, f.quality, f.count ?? 1]));


/** Unit contents include infinity chests connected to a machine or container and exclude external belt feeders and sinks. */
function copyUnit(world: BuildWorld, ends: readonly InserterEnds[]): PlacedEntity[] {
    const core = world.entities.filter((e) => COPY_CORE.includes(e.prototype ?? ""));
    const infinity = new Set(world.entities.filter((e) => e.prototype === "infinity-container").map((e) => e.entity_number));
    const neighbors = new Map<number, number[]>();
    for (const { source, sink } of ends) {
        if (source === null || sink === null) continue;
        for (const [from, to] of [[source, sink], [sink, source]]) {
            if (!infinity.has(to.entity_number)) continue;
            const list = neighbors.get(from.entity_number) ?? [];
            list.push(to.entity_number);
            neighbors.set(from.entity_number, list);
        }
    }
    const attached = new Set<number>();
    const pending = core.map((e) => e.entity_number);
    for (const id of pending) {
        for (const neighbor of neighbors.get(id) ?? []) {
            if (attached.has(neighbor)) continue;
            attached.add(neighbor);
            pending.push(neighbor);
        }
    }
    const external = (end: EndEntity | null) => end !== null && infinity.has(end.entity_number) && !attached.has(end.entity_number);
    const feeders = new Set(ends.filter(({ basis, source, sink }) => basis === "game"
        && ((external(source) && sink?.target === "belt") || (external(sink) && source?.target === "belt")))
        .map((end) => end.inserter));
    return [...core, ...world.entities.filter((e) => attached.has(e.entity_number)
        || (e.prototype === "inserter" && !feeders.has(e.entity_number)))];
}


function copyEnd(world: BuildWorld, end: EndEntity | null, from: Point): unknown[] | null {
    if (end === null) return ["none"];
    const target = world.entity(end.entity_number);
    if (!target) return null;
    const relative = [fixed(target.position.x - from.x), fixed(target.position.y - from.y)];
    if (end.target !== "belt") return ["entity", target.name, ...relative];
    const piece = world.piece(end.entity_number);
    return piece ? ["belt", piece.name, piece.direction, piece.end, piece.shape, ...relative] : null;
}


function copyContainer(r: BlueprintEntityRead): unknown[] {
    const inventory = r.inventory && [r.inventory.bar, sortedTuples(r.inventory.filters.map((f) => [f.index, f.item ?? "", f.quality, f.comparator ?? "="]))];
    const logistics = r.request_filters && [r.request_filters.trash_not_requested, sortedTuples(r.request_filters.sections.map((s) => [
        s.index, s.active, s.group, s.multiplier, sortedTuples(s.filters.map((f) => [
            f.index, f.type, f.item, f.quality, f.comparator, f.count, f.max_count, f.import_from, f.minimum_delivery_count, f.request_from,
        ])),
    ]))];
    const infinity = r.infinity && [r.infinity.remove_unfiltered_items, sortedTuples(r.infinity.filters.map((f) => [f.index, f.item, f.quality, f.count, f.mode]))];
    const set_requests = r.control_behavior?.set_requests === true;
    return [r.bar ?? null, r.orientation === undefined ? "" : fixed(r.orientation), inventory, logistics, set_requests, set_requests && r.wired === true, infinity];
}


function copySignature(world: BuildWorld, e: PlacedEntity, r: BlueprintEntityRead, end: InserterEnds | undefined): string | null {
    const base = [e.name, e.direction, e.mirror, r.quality, r.recipe ?? "", r.recipe === undefined ? "" : r.recipe_quality ?? "normal", copyRequests(r)];
    if (e.prototype === "inserter") {
        if (!end || end.basis !== "game" || (end.source === null && end.source_candidates.length > 0)
            || (end.sink === null && end.sink_candidates.length > 0)) return null;
        const source = copyEnd(world, end.source, e.position);
        const sink = copyEnd(world, end.sink, e.position);
        if (source === null || sink === null) return null;
        const filters = sortedTuples(r.filters.map((f) => [f.item ?? "", f.quality, f.comparator ?? "="]));
        // The generated clock replaces the inserter's enable condition.
        return JSON.stringify([...base, r.use_filters, r.filter_mode ?? "whitelist", filters, r.override_stack_size ?? null,
            r.spoil_priority ?? "", r.control_behavior?.circuit_set_filters === true, source, sink]);
    }
    if (COPY_CONTAINERS.includes(e.prototype ?? "")) return JSON.stringify([...base, ...copyContainer(r)]);
    const set_recipe = r.control_behavior?.set_recipe === true;
    return JSON.stringify([...base, set_recipe, set_recipe && r.wired === true]);
}


/** The relative beacons that reach each receiver, using the same tile overlap as the speed calculation. */
function copyBeacons(
    world: BuildWorld, read: ReadonlyMap<number, BlueprintEntityRead>, data: GeometryData, bad: ReadonlySet<number>, unit: readonly PlacedEntity[],
): Map<number, string> | null {
    const receivers = new Set(unit.filter((e) => COPY_RECEIVERS.includes(e.prototype ?? "")).map((e) => e.entity_number));
    const reached = new Map<number, unknown[][]>();
    if (receivers.size === 0) return new Map();
    for (const b of world.entities) {
        if (b.prototype !== "beacon") continue;
        const r = read.get(b.entity_number);
        const row = data[b.name];
        const distance = row?.supply_area_distance;
        if (!r || !b.placed || b.tiles.length === 0 || bad.has(b.entity_number)
            || distance === undefined || !Number.isFinite(distance) || distance < 0 || row.quality_affects_supply_area_distance === true) return null;
        const xs = new Set(b.tiles.map((t) => t.x));
        const ys = new Set(b.tiles.map((t) => t.y));
        if (xs.size !== ys.size) return null;
        const left = Math.min(...xs);
        const top = Math.min(...ys);
        const size = xs.size;
        const signature = [b.name, b.direction, b.mirror, r.quality, copyRequests(r)];
        const seen = new Set<number>();
        for (let x = left - distance; x < left + size + distance; x += 1) {
            for (let y = top - distance; y < top + size + distance; y += 1) {
                const m = world.entityAt({ x, y });
                if (!m || !receivers.has(m.entity_number) || seen.has(m.entity_number)) continue;
                seen.add(m.entity_number);
                const list = reached.get(m.entity_number) ?? [];
                list.push([fixed(b.position.x - m.position.x), fixed(b.position.y - m.position.y), signature]);
                reached.set(m.entity_number, list);
            }
        }
    }
    return new Map([...reached].map(([id, list]) => [id, JSON.stringify(sortedTuples(list))]));
}


/** Every unit entity must repeat for the full taker run, with the same inserter ends and reaching beacons. */
function proveCopyOffset(
    world: BuildWorld, read: ReadonlyMap<number, BlueprintEntityRead>, ends: readonly InserterEnds[], takers: readonly Taker[],
    data: GeometryData, problems: readonly GeometryProblem[], offset: Point,
): boolean {
    // copyOffset already checked that all taker runs have the same length.
    const taker_spots = new Set(takers.map((t) => spot(t.x, t.y, t.like)));
    const head = takers.find((t) => !taker_spots.has(spot(t.x - offset.x, t.y - offset.y, t.like)));
    if (!head) return false;
    let length = 0;
    while (taker_spots.has(spot(head.x + length * offset.x, head.y + length * offset.y, head.like))) length += 1;

    const bad_world = new Set<number>();
    for (const p of world.problems) {
        bad_world.add(p.entity_number);
        if (p.code === "overlap" && p.other !== undefined) bad_world.add(p.other);
    }
    const bad_geometry = new Set(problems.map((p) => p.entity_number));
    const hasProblem = (id: number) => bad_world.has(id) || bad_geometry.has(id);
    if (takers.some((t) => hasProblem(t.inserter))) return false;
    const unit = copyUnit(world, ends);
    if (unit.length === 0) return false;
    const end_of = new Map(ends.map((end) => [end.inserter, end]));
    const at = new Map<string, PlacedEntity>();
    const entries: { entity: PlacedEntity; signature: string }[] = [];
    for (const entity of unit) {
        const r = read.get(entity.entity_number);
        if (!r || hasProblem(entity.entity_number) || (!entity.placed && !VEHICLE_TYPES.includes(entity.prototype ?? ""))) return false;
        const signature = copySignature(world, entity, r, end_of.get(entity.entity_number));
        if (signature === null) return false;
        const key = spot(entity.position.x, entity.position.y, signature);
        if (at.has(key)) return false;
        at.set(key, entity);
        entries.push({ entity, signature });
    }
    const beacons = copyBeacons(world, read, data, bad_world, unit);
    if (beacons === null) return false;
    let runs = 0;
    for (const { entity, signature } of entries) {
        const { x, y } = entity.position;
        const nth = (n: number) => at.get(spot(x + n * offset.x, y + n * offset.y, signature));
        if (nth(-1)) continue;
        const expected_beacons = beacons.get(entity.entity_number);
        let count = 0;
        for (let next = nth(count); next; next = nth(count)) {
            if (beacons.get(next.entity_number) !== expected_beacons) return false;
            count += 1;
        }
        if (count !== length) return false;
        runs += 1;
    }
    return runs * length === unit.length;
}


/** The way a copy spacing points, where it lies along one axis */
function wayOf(step: Point): number | null {
    if (step.y === 0) return step.x > 0 ? 4 : 12;
    if (step.x === 0) return step.y > 0 ? 8 : 0;
    return null;
}


// ---------------------------------------------------------------- belt type

const BELT_OF: Readonly<Record<string, string>> = {
    "underground-belt": "transport-belt",
    "fast-underground-belt": "fast-transport-belt",
    "express-underground-belt": "express-transport-belt",
    "turbo-underground-belt": "turbo-transport-belt",
    splitter: "transport-belt",
    "fast-splitter": "fast-transport-belt",
    "express-splitter": "express-transport-belt",
    "turbo-splitter": "turbo-transport-belt",
    loader: "transport-belt",
    "loader-1x1": "transport-belt",
    "fast-loader": "fast-transport-belt",
    "express-loader": "express-transport-belt",
    "turbo-loader": "turbo-transport-belt",
};

const beltOf = (name: string) => (Object.prototype.hasOwnProperty.call(BELT_OF, name) ? BELT_OF[name] : name);

/**
 * The slowest of some belts; one that is not a belt of the game comes first. A pickup in front of a belt's last tile was
 * recorded on turbo belts only, so one slower tile must show in the type of its line, whatever its entity number.
 */
const slowestBeltOf = (belts: readonly string[]): string =>
    belts.reduce((slowest, belt) => (BELT_PROTOTYPES.indexOf(belt) < BELT_PROTOTYPES.indexOf(slowest) ? belt : slowest));


// ---------------------------------------------------------------- the geometry

/** Runs meet at splits, merges and side loads. Each run can be walked separately. */
function beltRunsOf(world: BuildWorld) {
    const run_parent = new Map<number, number>();
    const runRoot = (n: number): number => {
        let r = n;
        while (run_parent.get(r) !== r) r = run_parent.get(r)!;
        run_parent.set(n, r);
        return r;
    };
    const joinRun = (a: number, b: number) => {
        const ra = runRoot(a), rb = runRoot(b);
        if (ra !== rb) run_parent.set(Math.max(ra, rb), Math.min(ra, rb));
    };
    for (const p of world.pieces) run_parent.set(p.entity_number, p.entity_number);
    for (const p of world.pieces) {
        if (p.kind === "splitter") continue;
        for (const q of p.outputs) {
            const next = world.piece(q);
            if (next && next.kind !== "splitter" && p.outputs.length === 1 && next.inputs.length === 1
                && !p.side_loads.some(load => load.receiver === q)
                && !(next.kind === "underground" && next.end === "output" && next.partner !== null)) joinRun(p.entity_number, q);
        }
        if (p.kind === "underground" && p.end === "input" && p.partner !== null) {
            const exit = world.piece(p.partner);
            if (exit && exit.inputs.length === 0) joinRun(p.entity_number, exit.entity_number);
        }
    }
    const run_pieces = new Map<number, number[]>();
    for (const { entity_number: number } of world.pieces) {
        const root = runRoot(number);
        const members = run_pieces.get(root);
        if (members) members.push(number);
        else run_pieces.set(root, [number]);
    }
    return { runRoot, runPieces: run_pieces };
}


const SHARING_PATH = { allow_tail_side_load: true, reject_splitter_output: true };

const dropLaneOf = (line: number): 1 | 2 => line % 2 === 1 ? 1 : 2;


/** Prove sharing on default lanes by counting the arms on each uninterrupted run. */
export function pathSharingOf(
    world: BuildWorld,
    geometry: BuildGeometry,
    line: BeltLine,
    excluded_inserters?: ReadonlySet<number>,
): [Based<Sharing> | null, Based<Sharing> | null] {
    if (line.sharing.every(s => s.basis !== "default")) return [null, null];
    const { runRoot, runPieces } = beltRunsOf(world);
    const runs = new Set(line.pieces.map(runRoot));
    const feeders = new Set(geometry.ends.filter(e => e.source && world.entity(e.source.entity_number)?.prototype === "infinity-container")
        .map(e => e.inserter));
    const pickups = geometry.pickups.filter(p => !excluded_inserters?.has(p.inserter));
    const drops = geometry.drops.filter(d => !excluded_inserters?.has(d.inserter) && !feeders.has(d.inserter));

    const sharingOf = (lane: 1 | 2): Based<Sharing> | null => {
        if (line.sharing[lane - 1].basis !== "default") return null;
        const values = new Set<Sharing>();
        for (const run of runs) {
            const takers = pickups.filter(p => runRoot(p.piece) === run);
            const droppers = drops.filter(d => d.line.value !== null && dropLaneOf(d.line.value) === lane && runRoot(d.piece) === run);
            const count = Math.max(takers.length, droppers.length);
            if (count === 0) continue;
            if (droppers.some(d => d.line.basis !== "game") || beltPathOf(world, runPieces.get(run)!, SHARING_PATH) === null) return null;
            values.add(count >= 2 ? "shared" : "per_copy");
        }
        return values.size === 1 ? { value: [...values][0], basis: "blueprint" } : null;
    };
    return [sharingOf(1), sharingOf(2)];
}


/**
 * The geometry of a blueprint: `entities` are the decoded entities the world was made of, `data` the prototype rows by name.
 * A section has the `whole_landings` of the paste it was cut from: what the cut removed still puts its items on the belts
 */
export function geometryOf(world: BuildWorld, entities: readonly BlueprintEntityRead[], data: GeometryData, whole_landings: readonly Landing[] = []): BuildGeometry {
    const read = new Map<number, BlueprintEntityRead>();
    for (const e of entities) if (!read.has(e.entity_number)) read.set(e.entity_number, e);
    const rowOf = (name: string): GeometryRow | undefined => (Object.prototype.hasOwnProperty.call(data, name) ? data[name] : undefined);
    const problems: GeometryProblem[] = [];
    const problem = (code: GeometryProblemCode, e: PlacedEntity) => problems.push({ code, entity_number: e.entity_number, name: e.name });

    // the vehicles and their boxes
    const vehicles: VehicleBox[] = [];
    for (const e of world.entities) {
        if (e.prototype === null || !VEHICLE_TYPES.includes(e.prototype)) continue;
        const orientation = read.get(e.entity_number)?.orientation;
        if (orientation !== undefined && !isNumber(orientation)) problem("bad-orientation", e);
        const box = collisionBox(e.position, rowOf(e.name)?.collision_box, orientation ?? 0);
        if (box === null) problem("no-box", e);
        vehicles.push({ entity_number: e.entity_number, name: e.name, box });
    }

    const endAt = (point: Point, self: number, side: "pickup" | "drop") => {
        const tile = tileOf(point);
        const found: { entity: PlacedEntity; box: Corners | null }[] = [];
        const holder = world.entityAt(tile);
        if (holder && holder.entity_number !== self && targetOf(holder.prototype)) found.push({ entity: holder, box: null });
        for (const v of vehicles) {
            if (v.box && v.entity_number !== self && overlapsTile(v.box, tile)) found.push({ entity: world.entity(v.entity_number)!, box: v.box });
        }
        found.sort((a, b) => a.entity.entity_number - b.entity.entity_number);
        let one = found.length === 1 ? found[0] : null;
        if (side === "pickup" && found.length === 2 && holder?.prototype === "assembling-machine") {
            const car = found.find((candidate) => candidate.entity.prototype === "car");
            const machine_box = collisionBox(holder.position, rowOf(holder.name)?.collision_box, holder.direction / 16);
            // 2026-12-row75-recording-001 measured a biochamber with a parked car.
            // The machine's box contains the pickup point, and the car's box only overlaps the tile.
            if (car?.box && machine_box && containsPoint(machine_box, point) && !containsPoint(car.box, point)) {
                one = { entity: holder, box: null };
            }
        }
        const end: EndEntity | null = one ? { entity_number: one.entity.entity_number, name: one.entity.name, target: targetOf(one.entity.prototype)!, vehicle: one.box !== null } : null;
        return { end, candidates: found.map((f) => f.entity.entity_number) };
    };

    // the ends of every inserter
    const ends: InserterEnds[] = [];
    const arm_of = new Map<number, Arm>();
    for (const e of world.entities) {
        if (e.prototype !== "inserter") continue;
        const row = rowOf(e.name);
        const pick = prototypeVectorOf(row?.pickup_position), put = prototypeVectorOf(row?.insert_position);
        if (!pick || !put) {
            problem("no-vectors", e);
            continue;
        }
        if (!CARDINAL.includes(e.direction)) {
            problem("bad-direction", e);
            continue;
        }
        const arm: Arm = { name: e.name, quality: read.get(e.entity_number)?.quality ?? "normal", position: e.position, direction: e.direction, mirror: e.mirror };
        arm_of.set(e.entity_number, arm);
        const at = (v: Point): Point => {
            const t = turnedVector(v, e.direction);
            return { x: e.position.x + onGrid(t.x), y: e.position.y + onGrid(t.y) };
        };
        const pickup = at(pick), drop = at(put);
        const source = endAt(pickup, e.entity_number, "pickup"), sink = endAt(drop, e.entity_number, "drop");
        const vehicleRead = (end: EndEntity | null) => !end || !end.vehicle || quarterTurned(read.get(end.entity_number));
        ends.push({
            inserter: e.entity_number,
            pickup,
            drop,
            source: source.end,
            sink: sink.end,
            source_candidates: source.candidates,
            sink_candidates: sink.candidates,
            basis: vehicleRead(source.end) && vehicleRead(sink.end) ? "game" : "unread",
        });
    }

    // pickups
    const pickups: BeltPickup[] = [];
    for (const end of ends) {
        if (!end.source || end.source.target !== "belt") continue;
        const arm = arm_of.get(end.inserter)!;
        const piece = world.piece(end.source.entity_number);
        const bend = piece ? bendLayout(world, arm, piece) : null;
        const near = bend ? 1 : piece ? nearLane(world, arm, piece) : null;
        const length = bend ? 1 : piece ? pickupLength(world, piece, near) : null;
        const layout = bend ?? (piece ? pickupLayout(world, arm, piece, near) : null);
        const problem_value = pickupProblem(piece, near, length);
        const supply = problem_value === null && piece ? supplyProblem(world, piece) : null;
        const case_name = layout ?? problem_value ?? "none";
        const basis: Basis = (READ_PICKUP_CASES.includes(case_name) || layout?.startsWith("bend-")) ? "game" : "unread";
        pickups.push({
            inserter: end.inserter,
            piece: end.source.entity_number,
            near_lane: { value: near, basis },
            pickup_length: { value: length, basis },
            pickup_layout: { value: layout, basis },
            problem: { value: problem_value, basis },
            supply_problem: { value: supply, basis: problem_value === null ? "game" : basis },
        });
    }

    // drops
    const drops: BeltDrop[] = [];
    for (const end of ends) {
        if (!end.sink || end.sink.target !== "belt") continue;
        const piece = world.piece(end.sink.entity_number);
        if (!piece) continue;
        const arm = arm_of.get(end.inserter)!;
        const c = dropCase(arm, piece, end.drop);
        let line: number | null = null;
        let read_line = false;
        if (piece.kind === "splitter") {
            line = splitterLine(piece, end.drop, arm.mirror);
            read_line = splitterDropRead(c, line);
        } else if (beltPiece(piece)) {
            line = world.laneOfDrop(end.drop, piece, arm.mirror)?.line ?? null;
            read_line = dropRead(c);
        }
        const merge = beltPiece(piece) ? sideLoadTiles(world, piece) : { tiles: null, read: true };
        drops.push({
            inserter: end.inserter,
            piece: piece.entity_number,
            line: { value: line, basis: read_line ? "game" : "unread" },
            belt_direction: { value: piece.direction, basis: "game" },
            side_load_tiles: { value: merge.tiles, basis: merge.read ? "game" : "unread" },
        });
    }

    // copies
    const takers: Taker[] = [];
    const likeness = (e: PlacedEntity, end: EndEntity | null, at: Point) => {
        if (!end) return "none";
        const target = world.entity(end.entity_number)!;
        const recipe = target.prototype === "assembling-machine" || target.prototype === "furnace" ? read.get(end.entity_number)?.recipe ?? "" : "";
        return `${target.name}/${recipe}/${fixed(target.position.x - at.x)}/${fixed(target.position.y - at.y)}`;
    };
    for (const end of ends) {
        if (!end.source || !world.piece(end.source.entity_number)) continue;
        const e = world.entity(end.inserter)!;
        const like = `${e.name}|${read.get(e.entity_number)?.quality ?? ""}|${e.direction}|${likeness(e, end.source, e.position)}|${likeness(e, end.sink, e.position)}`;
        takers.push({ inserter: end.inserter, x: e.position.x, y: e.position.y, like, piece: end.source.entity_number });
    }
    const offset = copyOffset(world, takers);
    const copy_offset: Based<Point | null> = {
        value: offset,
        basis: offset ? (proveCopyOffset(world, read, ends, takers, data, problems, offset) ? "blueprint" : "unread") : "default",
    };

    // the copy of each inserter: how many steps back an inserter of its kind stands at each step
    const copy_of = new Map<number, number>();
    if (offset) {
        const kinds = new Map<string, number>();
        const kindOf = (e: PlacedEntity) => `${e.name}|${e.direction}|${e.mirror}`;
        for (const n of arm_of.keys()) {
            const e = world.entity(n)!;
            kinds.set(spot(e.position.x, e.position.y, kindOf(e)), n);
        }
        for (const n of arm_of.keys()) {
            const e = world.entity(n)!;
            let k = 0;
            while (kinds.has(spot(e.position.x - (k + 1) * offset.x, e.position.y - (k + 1) * offset.y, kindOf(e)))) k += 1;
            const after = kinds.has(spot(e.position.x + offset.x, e.position.y + offset.y, kindOf(e)));
            if (k > 0 || after) copy_of.set(n, k);
        }
    }

    // physical lines: pieces joined through their inputs, outputs and underground partners; a splitter joins no piece,
    // so it is a line alone and the belts at its sides are lines of their own
    const parent = new Map<number, number>();
    const find = (n: number): number => {
        let r = n;
        while (parent.get(r) !== r) r = parent.get(r)!;
        parent.set(n, r);
        return r;
    };
    const join = (a: number, b: number) => {
        if (!parent.has(a) || !parent.has(b)) return;
        if (world.piece(a)!.kind === "splitter" || world.piece(b)!.kind === "splitter") return;
        const ra = find(a), rb = find(b);
        if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
    };
    for (const p of world.pieces) parent.set(p.entity_number, p.entity_number);
    for (const p of world.pieces) {
        for (const q of [...p.inputs, ...p.outputs]) join(p.entity_number, q);
        if (p.partner !== null) join(p.entity_number, p.partner);
    }
    const groups = new Map<number, number[]>();
    for (const p of world.pieces) {
        const r = find(p.entity_number);
        groups.set(r, [...(groups.get(r) ?? []), p.entity_number]);
    }
    const pickup_pieces = new Set(pickups.map((p) => p.piece));
    const front_pieces = new Set(pickups.filter((p) => p.pickup_layout.value === "front-straight-end").map((p) => p.piece));
    const line_of_piece = new Map<number, number>();
    for (const [root, members] of groups) for (const m of members) line_of_piece.set(m, root);

    const { runRoot, runPieces } = beltRunsOf(world);

    // which copies touch each run and lane (lane 0: a pickup, which reaches both lanes)
    const touch = new Map<string, Set<number>>();
    const unread_drops = new Set<string>();
    const touched = (run: number, lane: 1 | 2 | 0, copy: number) => {
        const key = `${run}:${lane}`;
        touch.set(key, (touch.get(key) ?? new Set()).add(copy));
    };
    const runs_of_line = new Map<number, Set<number>>();
    const onRun = (piece: number) => {
        const run = runRoot(piece);
        const line = line_of_piece.get(piece)!;
        runs_of_line.set(line, (runs_of_line.get(line) ?? new Set()).add(run));
        return run;
    };
    for (const p of pickups) {
        const copy = copy_of.get(p.inserter);
        if (copy === undefined) continue;
        touched(onRun(p.piece), 0, copy);
    }
    for (const d of drops) {
        const copy = copy_of.get(d.inserter);
        if (copy === undefined || d.line.value === null) continue;
        const run = onRun(d.piece);
        const lane = dropLaneOf(d.line.value);
        touched(run, lane, copy);
        if (d.line.basis !== "game") unread_drops.add(`${run}:${lane}`);
    }

    const walked = new Map<number, boolean>();
    const provesRun = (run: number) => {
        const cached = walked.get(run);
        if (cached !== undefined) return cached;
        const proven = beltPathOf(world, runPieces.get(run)!, SHARING_PATH) !== null;
        walked.set(run, proven);
        return proven;
    };

    const feeds = directFeedsOf(world, ends, read, entity => resultDropOf(entity, rowOf(entity.name)?.vector_to_place_result));
    const source_of = new Map(ends.map(({ inserter, source }) => [inserter, source?.entity_number]));
    const landings: Landing[] = [
        ...drops.map(({ inserter, piece, line }) => ({ piece, line: line.value, from_stock: stocksItems(world, source_of.get(inserter), read) })),
        ...feeds.flatMap(({ piece, lanes, source }) => {
            const from_stock = stocksItems(world, source, read);
            return lanes.map(line => ({ piece: piece.entity_number, line, from_stock }));
        }),
        ...whole_landings,
    ];
    const dropped_onto = new Set(landings.map(({ piece }) => piece));
    const lines: BeltLine[] = [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([root, members]) => {
        members.sort(byNumber);
        const pieces = members.map((n) => world.piece(n)!);
        const belt_types = pieces.filter((p) => p.kind === "belt" || p.kind === "underground" || p.kind === "splitter").map((p) => beltOf(p.name));
        const belt_type = members.some((n) => front_pieces.has(n)) ? slowestBeltOf(belt_types) : belt_types[0] ?? beltOf(pieces[0].name);
        const line_pickups: LinePickupPiece[] = pieces
            .filter((p) => pickup_pieces.has(p.entity_number))
            .map((p) => {
                const ended = laneEnds(world, read, data, p, dropped_onto);
                const way = pickupWay(world, p);
                return {
                    piece: p.entity_number,
                    lane_ends: [{ value: ended.ends[0], basis: ended.bases[0] }, { value: ended.ends[1], basis: ended.bases[1] }],
                    pickup_way: { value: way, basis: "game" },
                };
            });
        let flow: Based<number | null> | null = null;
        if (line_pickups.length > 0) {
            const ways = [...new Set(line_pickups.map((p) => p.pickup_way.value))];
            const common = ways.length === 1 && ways[0] !== false ? ways[0] : null;
            const value = offset ? wayOf(offset) : common;
            flow = { value, basis: value === null ? "default" : value === common ? "game" : "unread" };
        }
        // per run that copies touch on the lane: shared where two or more copies touch it, per copy where one does;
        // runs of one line that disagree give shared with basis default
        const sharingOf = (lane: 1 | 2): Based<Sharing> => {
            if (!offset) return { value: "shared", basis: "default" };
            const values = new Set<Sharing>();
            let proven = true;
            for (const run of runs_of_line.get(root) ?? []) {
                const key = `${run}:${lane}`;
                const copies = new Set([...(touch.get(key) ?? []), ...(touch.get(`${run}:0`) ?? [])]);
                if (copies.size === 0) continue;
                values.add(copies.size >= 2 ? "shared" : "per_copy");
                proven = proven && !unread_drops.has(key) && provesRun(run);
            }
            if (values.size !== 1) return { value: "shared", basis: "default" };
            return { value: [...values][0], basis: proven ? "blueprint" : "unread" };
        };
        return {
            first: root,
            pieces: members,
            belt_type: { value: belt_type, basis: "game" },
            pickups: line_pickups,
            flow_direction: flow,
            sharing: [sharingOf(1), sharingOf(2)],
        };
    });

    problems.sort((a, b) => a.entity_number - b.entity_number || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
    return {
        ends,
        pickups,
        drops, landings,
        lines,
        copy_offset,
        vehicles,
        problems,
    };
}
