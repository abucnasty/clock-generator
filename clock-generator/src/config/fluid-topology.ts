import { z } from "zod";
import { isRatePair } from "./setpoint-rate";
import type { ItemRef } from "../data/item-ref";
import { pairOf, strictObject } from "./zod-issues";

const point = z.object({ x: z.number(), y: z.number() });
const id = z.string().min(1);
const entity_number = z.number().int();
const capacity = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("known"),
        volume: z.number().nonnegative(),
        source: z.enum(["prototype", "measured"]),
        version: z.string().optional(),
        build: z.number().int().positive().optional(),
        observation: z.string().optional(),
        ticks: pairOf(z.number().int()).optional(),
    }),
    z.object({ kind: z.literal("unresolved"), reason: z.enum(["effective-machine-volume", "storage-volume"]) }),
]);
const filter = z.object({
    name: z.string(),
    mode: z.string().optional(),
    percentage: z.number().nonnegative().optional(),
    temperature: z.number().optional(),
});
const port = z.object({
    id,
    position: point,
    direction: z.number().int(),
    flow: z.enum(["input", "output", "input-output"]),
    kind: z.enum(["surface", "underground"]),
    prototype_box: z.number().int().positive(),
});
const machine_box = z.object({
    id,
    index: z.number().int().positive(),
    role: z.enum(["input", "output"]),
    fluid: z.string(),
    amount: z.number().nullable(),
    multiplier: z.number().positive(),
    prototype_volumes: z.array(z.number().positive().nullable()),
    live_ports: z.number().int().nonnegative(),
    system: id,
    segments: z.array(id),
    ports: z.array(port),
    capacity,
});

const diagnostic = z.object({
    reason: z.enum([
        "missing-geometry", "ambiguous-port", "incompatible-fluid", "unconnected-box", "open-end",
        "selection-cut", "unpaired-underground", "underground-tile-blocked", "underground-tiles-unknown",
        "pipeline-extent", "machine-capacity-unknown", "storage-capacity-unknown", "external-rate-unknown",
        "pump-transfer-unverified", "prototype-version-mismatch",
    ]),
    entity_number: entity_number.optional(),
    other_entity_number: entity_number.optional(),
    port: id.optional(),
    box: id.optional(),
    segment: id.optional(),
});

/** Topology for one copy of the selected blueprint. Recipe boxes are local buffers; segment capacity counts storage only. */
export const FluidTopologySchema = z.object({
    prototype_version: z.string(),
    prototype_build: z.number().int().positive(),
    blueprint_version: z.string().nullable(),
    machines: z.array(z.object({
        entity_number,
        machine_id: z.number().int(),
        prototype: z.string(),
        recipe: z.string(),
        quality: z.string(),
        recipe_quality: z.string(),
        crafting_speed: z.number().positive(),
        productivity: z.number(),
        position: point,
        direction: z.number().int(),
        mirror: z.boolean(),
        boxes: z.array(machine_box),
    })),
    systems: z.array(z.object({ id, fluid: z.string().nullable(), segments: z.array(id) })),
    segments: z.array(z.object({
        id,
        system: id,
        fluid: z.string().nullable(),
        boxes: z.array(id),
        storage: z.array(z.object({ id, entity_number, prototype: z.string(), quality: z.string(), capacity })),
        capacity,
    })),
    connections: z.array(z.object({ a: id, b: id, kind: z.enum(["surface", "underground"]), segment: id, terrain_unverified: z.literal(true).optional() })),
    pumps: z.array(z.object({
        entity_number,
        system: id.nullable(),
        from: id.nullable(),
        to: id.nullable(),
        control: z.enum(["always-on", "circuit-dependent"]),
        capacity,
    })),
    boundaries: z.array(z.object({
        entity_number,
        kind: z.literal("infinity-pipe"),
        segment: id,
        filter: filter.optional(),
    })),
    declared_boundaries: z.array(z.object({
        id,
        pool: id,
        direction: z.enum(["input", "output"]),
        units_per_second: z.union([z.number().nonnegative(), strictObject({
            numerator: z.number().int().positive(),
            denominator: z.number().int().positive(),
        }).refine(isRatePair, "Use a reduced positive fraction.")]),
    })).optional(),
    diagnostics: z.array(diagnostic),
});

export type FluidTopology = z.infer<typeof FluidTopologySchema>;

export interface FluidPeriodBalance {
    pools: {
        id: string;
        capacity: number;
        opening: number;
        closing: number;
        made: number;
        used: number;
        imported: number;
        exported: number;
        draw: number;
        starvation: number | null;
        output_blockage: number | null;
    }[];
    machines: {
        id: string;
        starts: number;
        completions: number;
        ordinary_paid: number;
        bonus_paid: number;
    }[];
    met_quotas: boolean;
}

export interface FluidBalance {
    period_ticks: number;
    verdict: "Steady" | "FiniteBuffering" | "Constrained" | "MachineStateChanged";
    first: FluidPeriodBalance;
    second: FluidPeriodBalance;
    observation?: {
        id: string;
        starts: number;
        completions: number;
        bonus_paid: number;
        craft_phase: [number, number];
        bonus_phase: [number, number];
        opening_items: [ItemRef, number][];
        closing_items: [ItemRef, number][];
    }[];
    exhausted_buffer?: FluidBalance;
    draining_buffer?: FluidBalance;
    settling?: {
        first_repeat_tick: number;
        startup_denied_pickups: number;
        repeat_denied_pickups: number;
    };
}

const MODEL_ISSUES = [
    "InvalidPeriod", "InvalidOpening", "InvalidPort", "StaleTopology", "UnresolvedCapacity", "UnresolvedBoundary",
    "ConflictingVolume", "UnsupportedPath", "UnsupportedRecipe", "InfeasibleQuota", "SharedLanes", "Precision", "Unsolved",
] as const;

const SHARED_LANES_REFUSAL = "Give each copy its own belt lanes and set Sharing to Per copy on them: a fluid setpoint cannot use lanes that copies share.";

export class FluidModelError extends Error {
    static fromRefusal(message: string): FluidModelError | undefined {
        const code = MODEL_ISSUES.find(issue => message === `fluid_topology: ${issue}`);
        return code === undefined ? undefined : new FluidModelError(code);
    }

    constructor(readonly code: typeof MODEL_ISSUES[number]) {
        super(code === "SharedLanes" ? SHARED_LANES_REFUSAL : `fluid_topology: ${code}`);
        this.name = "FluidModelError";
    }
}

/**
 * The connections of the machines that stay, by their own numbers in the build. Each pool that only machines left out use
 * goes with its pipes. Undefined where a machine that stays shares a pool with one that goes: which part is whose is not known.
 */
export function topologyOfKept(topology: FluidTopology, stays: (machine_id: number) => boolean): FluidTopology | undefined {
    const machines = topology.machines.filter(row => stays(row.machine_id));
    if (machines.length === topology.machines.length) return topology;
    const systemsOf = (rows: FluidTopology["machines"]) => new Set(rows.flatMap(row => row.boxes.map(box => box.system)));
    const systems = systemsOf(machines);
    const shared = [...systemsOf(topology.machines.filter(row => !stays(row.machine_id)))].some(id => systems.has(id));
    if (machines.length === 0 || shared) return undefined;
    const segments = topology.segments.filter(row => systems.has(row.system));
    const segment_ids = new Set(segments.map(row => row.id));
    // a pump between two fluids has no system: it goes with the segments at its ends
    const pumps = topology.pumps.filter(row => row.system === null
        ? [row.from, row.to].some(id => id !== null && segment_ids.has(id)) : systems.has(row.system));
    if (pumps.some(row => [row.from, row.to].some(id => id !== null && !segment_ids.has(id)))) return undefined;
    const numbers = new Set([...machines, ...pumps, ...segments.flatMap(row => row.storage)].map(row => row.entity_number));
    return {
        ...topology, machines, segments, pumps,
        systems: topology.systems.filter(row => systems.has(row.id)),
        connections: topology.connections.filter(row => segment_ids.has(row.segment)),
        boundaries: topology.boundaries.filter(row => segment_ids.has(row.segment)),
        ...(topology.declared_boundaries && { declared_boundaries: topology.declared_boundaries.filter(row => systems.has(row.pool)) }),
        diagnostics: topology.diagnostics.filter(row => row.entity_number === undefined || numbers.has(row.entity_number)),
    };
}
