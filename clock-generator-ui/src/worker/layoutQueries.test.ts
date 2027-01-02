import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import * as engine from 'clock-generator/browser';
import { beltRateHintsOf, setEntityAdditions } from 'clock-generator/light';
import { cableLayout } from '@/test/layoutBuild';
import { startWorker } from '@/test/simulationWorker';
import type { EngineAnswers, EngineQuery, WorkerRequest, WorkerResponse } from './types';

const cable = cableLayout(engine);
let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
beforeAll(async () => { worker = await startWorker([]); });
afterAll(() => { vi.unstubAllGlobals(); });

/** Asks the real worker, both ways as the browser copies a message */
async function ask<K extends EngineQuery['kind']>(query: Extract<EngineQuery, { kind: K }>): Promise<EngineAnswers[K]> {
    const response = structuredClone(await worker({ type: 'query', requestId: 1, query: structuredClone(query) }));
    if (response.type !== 'answer') throw new Error(JSON.stringify(response));
    return response.answer as EngineAnswers[K];
}

it('makes the build of a paste, edits it with the data for the edits, and reads it', async () => {
    const pasted = await ask({ kind: 'layout-paste', text: cable.text, research: cable.inputs.research });
    if (pasted.kind !== 'pasted') throw new Error(pasted.problem);
    const build = { ...pasted.build, setpoint: { ...pasted.build.setpoint, items_per_second: 4 } };
    expect(build).toEqual(cable.build());

    const edited = setEntityAdditions([1], { crafting_speed: 12.5 })(build, await ask({ kind: 'layout-edit-data' }));
    if (edited.kind === 'refused') throw new Error(edited.reason);
    expect(await ask({ kind: 'layout-read', build: edited.build })).toMatchObject({ kind: 'read', config: { machines: [{ id: 1, crafting_speed: 12.5 }] }, numbers: { machines: { 1: 1 } } });
});

it('answers a text that is no blueprint and a value that is no build with the reason', async () => {
    expect(await ask({ kind: 'layout-paste', text: 'no blueprint', research: cable.inputs.research })).toMatchObject({ kind: 'problem' });
    expect(await ask({ kind: 'layout-read', build: { format: '3.0' } })).toMatchObject({ kind: 'refused' });
});

it('answers layout-setpoint-limits over the worker boundary', async () => {
    const read = await ask({ kind: 'layout-read', build: cable.build() });
    if (read.kind !== 'read' || !('config' in read)) throw new Error(JSON.stringify(read));
    expect(await ask({ kind: 'layout-setpoint-limits', config: read.config })).toEqual({
        limited: [],
        pools: [],
        highest_setpoint: null,
        free_share_highest_setpoint: null,
        uneven_shares_can_hold: true,
    });
    const high = { ...read.config, setpoint: { ...read.config.setpoint, items_per_second: 1000 } };
    const over = await ask({ kind: 'layout-setpoint-limits', config: high });
    expect(over.limited.map(({ kind, id }) => `${kind}:${id}`)).toEqual(['machine:1']);
});

it('answers layout-belt-target-rates over the worker boundary', async () => {
    const read = await ask({ kind: 'layout-read', build: cable.build() });
    if (read.kind !== 'read' || !('config' in read)) throw new Error(JSON.stringify(read));
    // Without hints, every belt defaults to a dash (null).
    const no_hints = await ask({ kind: 'layout-belt-target-rates', config: read.config });
    expect(no_hints.length).toBeGreaterThan(0);
    expect(no_hints[0].belt_id).toBe(1);
    expect(no_hints[0].lanes).toEqual([null, null]);
    expect(no_hints[0].total).toBeNull();
    // With picture hints from the read, complete belts report their at-target rates.
    const rates = await ask({ kind: 'layout-belt-target-rates', config: read.config, hints: beltRateHintsOf(read.build) });
    expect(rates.length).toBeGreaterThan(0);
    expect(rates[0].belt_id).toBe(1);
    expect(rates[0].total !== null || rates[0].lanes.some(rate => rate !== null)).toBe(true);
});
