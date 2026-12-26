import { describe, expect, it } from 'vitest';
import { topologyOfKept, type FluidTopology } from './fluid-topology';
import { fluidRateHandConfig } from '../test-data/fluid-rate-hand-config';

const base = fluidRateHandConfig('iron', 1).fluid_topology as FluidTopology;

/** Two melters, machine 1 on pool 10 and machine 3 on pool 110: the melter of the fixture copied to a second pool */
function twoPools(): FluidTopology {
    const melter = base.machines[0];
    return {
        ...base,
        machines: [melter, { ...melter, entity_number: 110, machine_id: 3,
            boxes: melter.boxes.map(b => ({ ...b, id: '110:1', system: 'system:110:1', segments: ['segment:120:1'] })) }],
        systems: [base.systems[0], { id: 'system:110:1', fluid: 'molten-iron', segments: ['segment:120:1'] }],
        segments: [{ ...base.segments[0], boxes: ['10:1'], storage: [base.segments[0].storage[0]] },
            { ...base.segments[0], id: 'segment:120:1', system: 'system:110:1', boxes: ['110:1'], storage: [] }],
        connections: base.connections.filter(row => row.segment === 'segment:20:1' && row.a === '10:1:3:1'),
        pumps: [],
    };
}

describe('topologyOfKept', () => {
    it('gives undefined where a pump joins a pool that stays to a pool that goes', () => {
        const topology = { ...twoPools(), pumps: [{ entity_number: 50, system: null, from: 'segment:20:1', to: 'segment:120:1', control: 'always-on' as const,
            capacity: base.segments[0].capacity }] };
        expect(topologyOfKept(topology, id => id !== 3)).toBeUndefined();
    });

    it('keeps the pipes and the declared flow of the pool that stays', () => {
        const topology = { ...twoPools(), declared_boundaries: [
            { id: 'b:1', pool: 'system:10:1', direction: 'output' as const, units_per_second: 25 },
            { id: 'b:2', pool: 'system:110:1', direction: 'output' as const, units_per_second: 25 },
        ] };
        const kept = topologyOfKept(topology, id => id === 1);
        expect(kept?.machines.map(row => row.machine_id)).toEqual([1]);
        expect(kept?.segments.map(row => row.id)).toEqual(['segment:20:1']);
        expect(kept?.declared_boundaries).toEqual([{ id: 'b:1', pool: 'system:10:1', direction: 'output', units_per_second: 25 }]);
    });

    it('keeps a diagnostic that names no entity, and drops one of a machine that goes', () => {
        const topology = { ...twoPools(), diagnostics: [{ reason: 'external-rate-unknown' as const }, { reason: 'open-end' as const, entity_number: 110 }] };
        expect(topologyOfKept(topology, () => true)).toBe(topology);
        expect(topologyOfKept(topology, id => id === 1)?.diagnostics).toEqual([{ reason: 'external-rate-unknown' }]);
    });
});
