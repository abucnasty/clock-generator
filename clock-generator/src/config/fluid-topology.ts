import { z } from "zod";

const point = z.object({ x: z.number(), y: z.number() });
const id = z.string().min(1);
const entityNumber = z.number().int();
const capacity = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("known"), volume: z.number().nonnegative(), source: z.literal("prototype") }),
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
const machineBox = z.object({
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
    entity_number: entityNumber.optional(),
    other_entity_number: entityNumber.optional(),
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
        entity_number: entityNumber,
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
        boxes: z.array(machineBox),
    })),
    systems: z.array(z.object({ id, fluid: z.string().nullable(), segments: z.array(id) })),
    segments: z.array(z.object({
        id,
        system: id,
        fluid: z.string().nullable(),
        boxes: z.array(id),
        storage: z.array(z.object({ id, entity_number: entityNumber, prototype: z.string(), quality: z.string(), capacity })),
        capacity,
    })),
    connections: z.array(z.object({ a: id, b: id, kind: z.enum(["surface", "underground"]), segment: id, terrain_unverified: z.literal(true).optional() })),
    pumps: z.array(z.object({
        entity_number: entityNumber,
        system: id.nullable(),
        from: id.nullable(),
        to: id.nullable(),
        control: z.enum(["always-on", "circuit-dependent"]),
        capacity,
    })),
    boundaries: z.array(z.object({
        entity_number: entityNumber,
        kind: z.literal("infinity-pipe"),
        segment: id,
        filter: filter.optional(),
    })),
    diagnostics: z.array(diagnostic),
});

export type FluidTopology = z.infer<typeof FluidTopologySchema>;
