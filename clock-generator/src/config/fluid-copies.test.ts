import { describe, expect, it } from 'vitest';
import { fluidRateHandConfig } from '../test-data/fluid-rate-hand-config';
import { modeledFluidProducts } from './setpoint-refusal';
import { planRepeatedUnitConversion } from './repeated-unit-conversion';
import type { Config } from './schema';

const one = fluidRateHandConfig('iron', 1);
const melter = one.fluid_topology.machines[0];
const seg = (k: number) => `segment:${20 + 100 * k}:1`;
const ent = (k: number) => 10 + 100 * k;

/**
 * The iron melter of the fluid fixture, with its two ore and calcite inserters, duplicated 20 tiles to the right with its own
 * numbers, pipe and pool. Each melter gives 25 molten iron a second to a declared output of its pool. When `shared`, both
 * melters take the same pipe, so one pool joins them.
 */
function twoMelters(shared = false, second: 'melter' | 'caster' = 'melter'): Config {
    const copies = [0, 1].map(k => {
        const e = ent(k), pipe = 20 + 100 * k, box = `${e}:1`;
        const caster = k === 1 && second === 'caster';
        const source = caster ? one.fluid_topology.machines[1] : melter;
        const system = shared ? 'system:10:1' : `system:${e}:1`;
        const segment = shared ? seg(0) : seg(k);
        return {
            machine: caster ? { ...one.machines[1], id: 2, position: { x: 20 + one.machines[1].position.x, y: one.machines[1].position.y } }
                : { ...one.machines[0], id: k + 1, position: { x: 0.5 + 20 * k, y: 0.5 } },
            inserters: [0, 1].map(i => ({ ...one.inserters[i], id: 2 * k + i + 1, source: { type: 'chest' as const, id: 2 * k + i + 1 },
                sink: { type: 'machine' as const, id: k + 1 } })),
            chests: [0, 1].map(i => ({ ...one.chests[i], id: 2 * k + i + 1, position: { x: one.chests[i].position.x + 20 * k, y: 4.5 } })),
            topology: {
                machine: { ...source, entity_number: e, machine_id: caster ? 2 : k + 1, position: caster ? { x: 20 + source.position.x, y: source.position.y } : { x: 0.5 + 20 * k, y: 0.5 },
                    boxes: source.boxes.map(b => ({ ...b, id: box, system, segments: [segment],
                        ports: b.ports.map((p, i) => ({ ...p, id: `${e}:1:${i + 3}:1`, position: { x: p.position.x + 20 * k, y: p.position.y } })) })) },
                storage: { id: `${pipe}:1`, entity_number: pipe, prototype: 'pipe', quality: 'normal', capacity: { kind: 'known' as const, source: 'prototype' as const, volume: 100 } },
                connection: caster ? { a: `${pipe}:1:1:1`, b: `${e}:1:3:1`, kind: 'surface' as const, segment }
                    : { a: `${e}:1:3:1`, b: `${pipe}:1:1:3`, kind: 'surface' as const, segment },
                box,
                declared: { id: `boundary:${k}`, pool: system, direction: 'output' as const, units_per_second: 25 },
            },
        };
    });
    const segments = shared ? [{ id: seg(0), system: 'system:10:1', fluid: 'molten-iron', boxes: copies.map(c => c.topology.box),
        storage: copies.map(c => c.topology.storage), capacity: { kind: 'known' as const, source: 'prototype' as const, volume: 200 } }]
        : copies.map(c => ({ id: c.topology.connection.segment, system: `system:${ent(copies.indexOf(c))}:1`, fluid: 'molten-iron', boxes: [c.topology.box],
            storage: [c.topology.storage], capacity: { kind: 'known' as const, source: 'prototype' as const, volume: 100 } }));
    const systems = shared ? [{ id: 'system:10:1', fluid: 'molten-iron', segments: [seg(0)] }]
        : copies.map((c, k) => ({ id: `system:${ent(k)}:1`, fluid: 'molten-iron', segments: [seg(k)] }));
    return {
        setpoint: { item: { name: 'molten-iron', quality: 'normal' }, items_per_second: 50, copies: 1 },
        machines: copies.map(c => c.machine),
        inserters: copies.flatMap(c => c.inserters),
        chests: copies.flatMap(c => c.chests),
        belts: [],
        fluid_topology: { ...one.fluid_topology, machines: copies.map(c => c.topology.machine), systems, segments,
            connections: copies.map(c => c.topology.connection), declared_boundaries: copies.map(c => c.topology.declared) },
    } as unknown as Config;
}

/** The same build with the first copy only, which is what the kept copy is made of */
function oneMelter(): Config {
    const full = twoMelters();
    const topology = full.fluid_topology!;
    return { ...full, machines: full.machines.slice(0, 1), inserters: full.inserters.slice(0, 2), chests: full.chests!.slice(0, 2),
        setpoint: { ...full.setpoint, items_per_second: 25 },
        fluid_topology: { ...topology, machines: topology.machines.slice(0, 1), systems: topology.systems.slice(0, 1),
            segments: topology.segments.slice(0, 1), connections: topology.connections.slice(0, 1), declared_boundaries: topology.declared_boundaries!.slice(0, 1) } };
}

describe('fluid connections of the copy that stays', () => {
    it('drop the connections of two melters on one shared pipe, and molten iron stays available', () => {
        const plan = planRepeatedUnitConversion(twoMelters(true), { split: 2 });
        expect(plan.kind).toBe('available');
        if (plan.kind !== 'available') return;
        expect(plan.copies).toBe(2);
        expect(plan.candidate).not.toHaveProperty('fluid_topology');
    });

    it('refuse a melter and a caster on one shared pipe: they are no repeated copies', () => {
        // written down: the planner finds no repeated copy here (not-repeated), before any check of the schema
        expect(planRepeatedUnitConversion(twoMelters(true, 'caster'), { split: 2 })).toEqual({
            kind: 'unavailable', reason: { code: 'not-repeated', message: expect.any(String) },
        });
    });

    it('keep exactly the connections of the first copy after a split of 2', () => {
        const plan = planRepeatedUnitConversion(twoMelters(), { split: 2 });
        expect(plan.kind).toBe('available');
        if (plan.kind !== 'available') return;
        const kept = plan.candidate.fluid_topology;
        expect(kept).toBeDefined();
        expect(kept).toEqual(oneMelter().fluid_topology);
        expect(modeledFluidProducts(kept).map(item => item.name)).toContain('molten-iron');
    });

    it('keep both copies after a split of 1', () => {
        const plan = planRepeatedUnitConversion(twoMelters(), { split: 1 });
        expect(plan.kind).toBe('available');
        if (plan.kind !== 'available') return;
        expect(plan.candidate.fluid_topology?.machines.map(row => row.machine_id)).toEqual([1, 2]);
        expect(plan.candidate.fluid_topology?.declared_boundaries?.map(row => row.pool)).toEqual(['system:10:1', 'system:110:1']);
    });
});
