import type { FluidTopology } from "../config/fluid-topology";
import type { MachineConfiguration } from "../config";
import type { FactorioData, FluidBoxPrototype, FluidPortPrototype, FluidPrototypes, Ingredient } from "../data/factorio-data-types";
import { buildEntitiesOf, ofKind, type BuildEntity, type EntityInput } from "./build-entity";
import type { BlueprintTile, GameVersion } from "./decode";
import { prototypeVectorOf, tileOf, turnedVector, type BuildWorld, type PlacedEntity, type Point } from "./world";

type Machine = FluidTopology["machines"][number];
type MachineBox = Machine["boxes"][number];
type PortLayout = MachineBox["ports"][number];
type Diagnostic = FluidTopology["diagnostics"][number];
type Segment = FluidTopology["segments"][number];
type Capacity = Segment["capacity"];
type Node = {
    id: string;
    entity: PlacedEntity;
    kind: "storage" | "machine" | "pump";
    fluid: string | null;
    quality: string;
    capacity: Capacity;
    extent: number;
    ports: Port[];
};
type Port = PortLayout & { node: Node; categories: string[]; reach: number; layers: string[] };
type Edge = { a: Port; b: Port; terrain_unverified?: true };
type Pump = { entity: BuildEntity; input: Node; output: Node };
type Report = (reason: Diagnostic["reason"], node?: Node, port?: Port, other?: Port) => void;

const own = <T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined =>
    record && Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
const pointKey = ({ x, y }: Point) => `${x},${y}`;
const portKey = (position: Point, direction: number) => `${pointKey(position)}:${direction}`;
const opposite = (direction: number) => (direction + 8) % 16;
const advance = (from: Point, direction: number, distance = 1) => {
    const delta = turnedVector({ x: 0, y: -distance }, direction);
    return { x: from.x + delta.x, y: from.y + delta.y };
};
const storageCapacity = (volume?: number): Capacity => volume !== undefined && Number.isFinite(volume) && volume > 0
    ? { kind: "known", volume, source: "prototype" }
    : { kind: "unresolved", reason: "storage-volume" };
const machine_capacity = { kind: "unresolved", reason: "effective-machine-volume" } as const;

function placePort(node: Node, prototype: FluidPortPrototype, box: number, local_index: number): Port | null {
    const { direction, mirror, position } = node.entity;
    const kind = prototype.connection_type ?? "normal";
    if ((kind !== "normal" && kind !== "underground") || prototype.direction === undefined || !Number.isInteger(prototype.direction)
        || prototype.direction % 4 !== 0 || direction % 4 !== 0) return null;
    const point = prototypeVectorOf(prototype.positions?.[direction / 4] ?? prototype.position);
    if (point === null) return null;
    const turned = prototype.positions ? point : turnedVector({ x: mirror ? -point.x : point.x, y: point.y }, direction);
    if (prototype.positions && mirror) return null;
    return {
        id: `${node.id}:${box}:${local_index + 1}`,
        position: { x: position.x + turned.x, y: position.y + turned.y },
        direction: (direction + (mirror ? 16 - prototype.direction : prototype.direction)) % 16,
        flow: prototype.flow_direction ?? "input-output",
        kind: kind === "normal" ? "surface" : "underground",
        prototype_box: box,
        node,
        categories: typeof prototype.connection_category === "string" ? [prototype.connection_category] : prototype.connection_category ?? ["default"],
        reach: prototype.max_underground_distance ?? 0,
        layers: prototype.underground_layers ?? [],
    };
}

function boxesForRole(entries: Ingredient[], prototypes: FluidBoxPrototype[], role: MachineBox["role"]) {
    const fluids = entries.filter(entry => entry.type === "fluid");
    const available = prototypes.flatMap((box, i) => box.production_type === role ? [{ box, index: i + 1 }] : []);
    const indexes = (fluid: Ingredient) => [fluid.fluidbox_index ?? 0, ...(fluid.optional_fluidbox_indexes ?? [])].filter(index => index > 0);
    const reserved = new Set(fluids.flatMap(indexes));
    const claimed = new Set<number>();
    return fluids.map(fluid => {
        const explicit = indexes(fluid);
        const eligible = (box: FluidBoxPrototype) => box.filter === undefined || box.filter === fluid.name;
        const candidates = available.filter(({ box }, i) => eligible(box) && (explicit.length > 0
            ? explicit.includes(i + 1) : !reserved.has(i + 1) && !claimed.has(i + 1)));
        const boxes = explicit.length > 0 || fluids.length === 1 ? candidates : candidates.slice(0, 1);
        for (const box of boxes) claimed.add(available.indexOf(box) + 1);
        const unresolved = boxes.length === 0 || (explicit.length > 0 && !boxes.includes(available[explicit[0] - 1]))
            || (explicit.length === 0 && reserved.size === 0 && fluids.length > 1 && available.length > fluids.length);
        return { fluid, role, boxes, unresolved };
    });
}

function components(nodes: readonly Node[]) {
    const parent = new Map<Node, Node>();
    const order = new Map(nodes.map((node, index) => [node, index]));
    const root = (node: Node): Node => {
        let end = node;
        while (parent.has(end)) end = parent.get(end)!;
        while (parent.has(node)) {
            const next = parent.get(node)!;
            parent.set(node, end);
            node = next;
        }
        return end;
    };
    return { root, join(a: Node, b: Node) {
        const left = root(a), right = root(b);
        if (left === right) return;
        if (order.get(left)! < order.get(right)!) parent.set(right, left);
        else parent.set(left, right);
    } };
}

function connect(ports: Port[], tiles: readonly BlueprintTile[], data: FluidPrototypes, report: Report): Edge[] {
    const by_key = new Map<string, Port[]>();
    for (const port of ports) {
        const key = portKey(port.position, port.direction);
        const group = by_key.get(key) ?? [];
        group.push(port);
        by_key.set(key, group);
    }
    const mates = new Map<Port, Port>();
    const tile_at = new Map(tiles.map(tile => [pointKey(tile.position), tile.name]));
    const known_tiles = new Set(data.tiles);
    const blocked_tiles = new Map(Object.entries(data.tile_obstructions).map(([layer, names]) => [layer, new Set(names)]));
    const shareCategory = (a: Port, b: Port) => a.categories.some(category => b.categories.includes(category));
    for (const port of ports) {
        for (let distance = 1; distance <= (port.kind === "surface" ? 1 : port.reach); distance++) {
            const position = advance(port.position, port.direction, distance);
            const candidates = (by_key.get(portKey(position, opposite(port.direction))) ?? []).filter(other =>
                other.node.entity !== port.node.entity && other.kind === port.kind && shareCategory(port, other)
                && (other.kind !== "underground" || distance <= other.reach)
                && (port.flow === "input-output" || other.flow === "input-output" || port.flow !== other.flow));
            if (candidates.length === 0) continue;
            if (candidates.length === 1) mates.set(port, candidates[0]);
            else report("ambiguous-port", port.node, port);
            break;
        }
    }
    const edges: Edge[] = [];
    for (const a of ports) {
        const b = mates.get(a);
        if (b === undefined || mates.get(b) !== a) {
            if (a.kind === "underground") report("unpaired-underground", a.node, a);
            continue;
        }
        if (a.id > b.id) continue;
        if (a.kind === "surface") {
            edges.push({ a, b });
            continue;
        }
        const distance = Math.abs(a.position.x - b.position.x) + Math.abs(a.position.y - b.position.y);
        const layers = [...new Set([...a.layers, ...b.layers])];
        let unknown = false, blocked = false;
        for (let step = 1; layers.length > 0 && step < distance; step++) {
            const tile = tile_at.get(pointKey(tileOf(advance(a.position, a.direction, step))));
            if (tile === undefined || !known_tiles.has(tile)) unknown = true;
            else if (layers.some(layer => blocked_tiles.get(layer)?.has(tile))) blocked = true;
        }
        if (blocked) report("underground-tile-blocked", a.node, a, b);
        else {
            if (unknown) report("underground-tiles-unknown", a.node, a, b);
            edges.push({ a, b, ...(unknown && { terrain_unverified: true }) });
        }
    }
    return edges;
}

/** An untyped pipe group can acquire a fluid from a compatible endpoint, never from an arbitrary first endpoint. */
function compatibleEdges(nodes: Node[], edges: Edge[], report: Report): Edge[] {
    const storage = components(nodes);
    for (const { a, b } of edges) if (a.node.kind === "storage" && b.node.kind === "storage") storage.join(a.node, b.node);
    const fluids = new Map<Node, Set<string>>();
    const add = (node: Node, fluid: string | null) => {
        if (node.kind !== "storage" || fluid === null) return;
        const root = storage.root(node);
        const group = fluids.get(root) ?? new Set<string>();
        group.add(fluid);
        fluids.set(root, group);
    };
    for (const node of nodes) add(node, node.fluid);
    for (const { a, b } of edges) {
        add(a.node, b.node.fluid);
        add(b.node, a.node.fluid);
    }
    return edges.filter(({ a, b }) => {
        const incompatible = (a.node.fluid !== null && b.node.fluid !== null && a.node.fluid !== b.node.fluid)
            || ((fluids.get(storage.root(a.node))?.size ?? 0) > 1 && b.node.fluid !== null)
            || ((fluids.get(storage.root(b.node))?.size ?? 0) > 1 && a.node.fluid !== null);
        if (incompatible) report("incompatible-fluid", a.node, a, b);
        return !incompatible;
    });
}

function buildSegments(nodes: Node[], edges: Edge[], diagnostics: Diagnostic[]) {
    const storage = components(nodes);
    for (const { a, b } of edges) if (a.node.kind === "storage" && b.node.kind === "storage") storage.join(a.node, b.node);
    const segments = new Map<string, { members: Set<Node>; storage: Node[]; edges: Edge[] }>();
    const entry = (key: string) => {
        const found = segments.get(key) ?? { members: new Set<Node>(), storage: [], edges: [] };
        segments.set(key, found);
        return found;
    };
    const memberships = new Map<Node, string[]>();
    const live = new Set<Port>();
    for (const node of nodes) if (node.kind === "storage") {
        const row = entry(`segment:${storage.root(node).id}`);
        row.members.add(node);
        row.storage.push(node);
    }
    for (const edge of edges) {
        const { a, b } = edge;
        const pool = a.node.kind === "storage" ? a.node : b.node.kind === "storage" ? b.node : null;
        const key = pool ? storage.root(pool).id : [a.node.id, b.node.id].sort().join("~");
        const row = entry(`segment:${key}`);
        row.edges.push(edge);
        row.members.add(a.node);
        row.members.add(b.node);
        live.add(a);
        live.add(b);
    }
    const firstFluid = (members: Iterable<Node>) => {
        for (const node of members) if (node.fluid !== null) return node.fluid;
        return null;
    };
    for (const [id, row] of segments) {
        for (const node of row.members) {
            const current = memberships.get(node) ?? [];
            current.push(id);
            memberships.set(node, current);
        }
        if (row.storage.length === 0) continue;
        let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity, limit = Infinity;
        for (const node of row.storage) {
            for (const { x, y } of node.entity.tiles) {
                left = Math.min(left, x); right = Math.max(right, x);
                top = Math.min(top, y); bottom = Math.max(bottom, y);
            }
            limit = Math.min(limit, node.extent);
        }
        if (Math.max(right - left + 1, bottom - top + 1) > limit) diagnostics.push({ reason: "pipeline-extent", segment: id });
    }
    return { segments, memberships, live, firstFluid };
}

type PastedFluidInput = {
    world: BuildWorld;
    entities: readonly EntityInput[];
    machines: readonly { entity_number: number; config: MachineConfiguration }[];
    version: GameVersion | null;
    tiles?: readonly BlueprintTile[];
    data: FactorioData;
    cut?: { removed: ReadonlySet<number>; whole?: FluidTopology };
};

export function fluidTopologyOf({ world, entities, machines, version, tiles = [], data, cut }: PastedFluidInput): FluidTopology | undefined {
    const prototypes = data.fluid_prototypes;
    if (prototypes === undefined) return undefined;
    const sources = buildEntitiesOf(world, entities);
    const configured = new Map(machines.map(machine => [machine.entity_number, machine.config]));
    const bad_placement = new Set(world.problems.filter(problem => problem.code === "off-grid" || problem.code === "bad-direction").map(problem => problem.entity_number));
    const nodes: Node[] = [];
    const placed_machines: { profile: Omit<Machine, "boxes">; boxes: { node: Node; profile: Pick<MachineBox, "index" | "role" | "amount" | "multiplier" | "prototype_volumes"> }[] }[] = [];
    const pump_nodes: Pump[] = [];
    const diagnostics: Diagnostic[] = [];
    const report: Report = (reason, node, port, other) => diagnostics.push({
        reason, ...(node && { entity_number: node.entity.entity_number, box: node.id }),
        ...(port && { port: port.id }), ...(other && { other_entity_number: other.node.entity.entity_number }),
    });

    for (const entity of world.entities) {
        const number = entity.entity_number;
        const source = sources.get(number)!;
        const rows = own(prototypes.entities, entity.name) ?? [];
        const config = configured.get(number);
        const addNode = (kind: Node["kind"], index: number | string, fluid: string | null, capacity: Capacity) => {
            const node: Node = { id: `${number}:${index}`, entity, kind, fluid, quality: source.quality, capacity, ports: [], extent: prototypes.default_pipeline_extent };
            nodes.push(node);
            return node;
        };
        const addPorts = (node: Node, box: FluidBoxPrototype, index: number, use: (port: FluidPortPrototype) => boolean) => {
            if (!entity.placed || bad_placement.has(number)) {
                report("missing-geometry", node);
                return;
            }
            node.extent = Math.min(node.extent, box.max_pipeline_extent ?? prototypes.default_pipeline_extent);
            for (const [local, row] of box.pipe_connections.entries()) if (use(row)) {
                const port = placePort(node, row, index, local);
                if (port === null) report("missing-geometry", node);
                else node.ports.push(port);
            }
        };
        if (config !== undefined) {
            const recipe = own(data.recipe, config.recipe.name);
            const active = [
                ...boxesForRole(Array.isArray(recipe?.ingredients) ? recipe.ingredients : [], rows, "input"),
                ...boxesForRole(Array.isArray(recipe?.results) ? recipe.results : [], rows, "output"),
            ];
            if (active.length === 0) continue;
            const boxes = active.map(({ fluid, role, boxes, unresolved }, i) => {
                const index = i + 1;
                const node = addNode("machine", index, fluid.name, machine_capacity);
                report("machine-capacity-unknown", node);
                if (unresolved) report("missing-geometry", node);
                else for (const row of boxes) addPorts(node, row.box, row.index, () => true);
                return { node, profile: { index, role, amount: fluid.amount ?? null, multiplier: fluid.fluidbox_multiplier ?? 3,
                    prototype_volumes: boxes.map(({ box }) => box.volume ?? null) } };
            });
            placed_machines.push({ boxes, profile: { entity_number: number, machine_id: config.id, prototype: entity.name,
                recipe: config.recipe.name, quality: source.quality, recipe_quality: config.recipe.quality,
                crafting_speed: config.crafting_speed, productivity: config.productivity, position: entity.position,
                direction: entity.direction, mirror: entity.mirror } });
        } else if (["pipe", "pipe-to-ground", "storage-tank", "pump", "infinity-pipe"].includes(entity.prototype ?? "")
            || ["pipe", "pipe-to-ground", "storage-tank", "pump", "infinity-pipe"].includes(entity.name)) {
            const box = rows[0];
            const infinity = source.prototype === "infinity-pipe" || entity.prototype === "infinity-pipe";
            const capacity = storageCapacity(infinity ? undefined : box?.volume);
            const fluid = ofKind(source, "fluid")?.infinity_fluid?.name ?? box?.filter ?? null;
            if (entity.prototype === "pump" || entity.name === "pump") {
                const input = addNode("pump", "in", fluid, capacity);
                const output = addNode("pump", "out", fluid, capacity);
                if (box !== undefined) {
                    addPorts(input, box, 1, port => port.flow_direction === "input");
                    addPorts(output, box, 1, port => port.flow_direction === "output");
                } else report("missing-geometry", input);
                pump_nodes.push({ entity: source, input, output });
                report("pump-transfer-unverified", input);
            } else {
                const node = addNode("storage", 1, fluid, capacity);
                if (box !== undefined) addPorts(node, box, 1, () => true);
                else report("missing-geometry", node);
                if (infinity) report("external-rate-unknown", node);
            }
            if (capacity.kind === "unresolved") diagnostics.push({ reason: "storage-capacity-unknown", entity_number: number });
        }
    }
    if (nodes.length === 0) return undefined;
    const blueprint_version = version && `${version.major}.${version.minor}.${version.patch}`;
    if (blueprint_version !== null && blueprint_version !== prototypes.version) diagnostics.push({ reason: "prototype-version-mismatch" });

    const ports = nodes.flatMap(node => node.ports);
    const edges = compatibleEdges(nodes, connect(ports, tiles, prototypes, report), report);
    const { segments, memberships, live, firstFluid } = buildSegments(nodes, edges, diagnostics);
    const systems = components(nodes);
    for (const { a, b } of edges) systems.join(a.node, b.node);
    const system_fluid = new Map<Node, string>();
    for (const node of nodes) if (node.fluid !== null) system_fluid.set(systems.root(node), node.fluid);
    for (const { input, output } of pump_nodes) {
        const left = system_fluid.get(systems.root(input));
        const right = system_fluid.get(systems.root(output));
        if (left !== undefined && right !== undefined && left !== right) {
            diagnostics.push({ reason: "incompatible-fluid", entity_number: input.entity.entity_number });
            continue;
        }
        systems.join(input, output);
        const fluid = left ?? right;
        if (fluid !== undefined) system_fluid.set(systems.root(input), fluid);
    }
    const systemId = (node: Node) => `system:${systems.root(node).id}`;
    const segment_rows: FluidTopology["segments"] = [];
    const connections: FluidTopology["connections"] = [];
    const system_rows = new Map<Node, FluidTopology["systems"][number]>();
    for (const node of nodes) if (systems.root(node) === node) {
        system_rows.set(node, { id: systemId(node), fluid: system_fluid.get(node) ?? null, segments: [] });
    }
    for (const [id, row] of segments) {
        const root = systems.root(row.members.values().next().value!);
        const system = system_rows.get(root)!;
        system.segments.push(id);
        const volume = row.storage.reduce((sum, node) => sum + (node.capacity.kind === "known" ? node.capacity.volume : 0), 0);
        segment_rows.push({
            id, system: system.id, fluid: firstFluid(row.members) ?? system.fluid, capacity: row.storage.some(node => node.capacity.kind === "unresolved")
                ? { kind: "unresolved", reason: "storage-volume" } : { kind: "known", volume, source: "prototype" },
            boxes: nodes.filter(node => node.kind === "machine" && row.members.has(node)).map(node => node.id),
            storage: row.storage.map(node => ({ id: node.id, entity_number: node.entity.entity_number,
                prototype: node.entity.name, quality: node.quality, capacity: node.capacity })),
        });
        connections.push(...row.edges.map(({ a, b, terrain_unverified }) => ({
            a: a.id, b: b.id, kind: a.kind, segment: id, ...(terrain_unverified && { terrain_unverified }),
        })));
    }
    for (const node of nodes) {
        const live_ports = node.ports.filter(port => live.has(port));
        if (node.kind === "machine" && live_ports.length === 0) report("unconnected-box", node);
        if (node.kind === "storage" && node.entity.prototype === "pipe" && live_ports.length <= 1) report("open-end", node);
    }
    const current_ports = new Map(ports.map(port => [port.id, port]));
    for (const { a, b } of cut?.whole?.connections ?? []) for (const [kept, other] of [[a, b], [b, a]]) {
        const port = current_ports.get(kept);
        const other_number = Number(other.split(":")[0]);
        if (port !== undefined && cut?.removed.has(other_number)) diagnostics.push({ reason: "selection-cut",
            entity_number: port.node.entity.entity_number, other_entity_number: other_number, port: kept, box: port.node.id });
    }
    return {
        prototype_version: prototypes.version, prototype_build: prototypes.build,
        blueprint_version: blueprint_version === null ? null : `${blueprint_version}.${version!.build}`,
        machines: placed_machines.map(({ profile, boxes }) => ({ ...profile, boxes: boxes.map(({ node, profile: box }) => ({
            ...box, id: node.id, fluid: node.fluid!, capacity: node.capacity, system: systemId(node),
            segments: memberships.get(node) ?? [], live_ports: node.ports.filter(port => live.has(port)).length,
            ports: node.ports.map(({ id, position, direction, flow, kind, prototype_box }) => ({ id, position, direction, flow, kind, prototype_box })),
        })) })),
        systems: [...system_rows.values()], segments: segment_rows, connections,
        pumps: pump_nodes.map(({ entity, input, output }) => ({
            entity_number: entity.entity_number, system: systemId(input) === systemId(output) ? systemId(input) : null,
            from: memberships.get(input)?.[0] ?? null, to: memberships.get(output)?.[0] ?? null,
            control: ofKind(entity, "fluid")?.circuit_set?.enabled?.wired ? "circuit-dependent" : "always-on",
            capacity: input.capacity,
        })),
        boundaries: nodes.filter(node => node.kind === "storage" && (node.entity.prototype === "infinity-pipe" || node.entity.name === "infinity-pipe")).map(node => ({
            entity_number: node.entity.entity_number, kind: "infinity-pipe", segment: memberships.get(node)![0],
            filter: ofKind(sources.get(node.entity.entity_number), "fluid")?.infinity_fluid,
        })),
        diagnostics,
    };
}
