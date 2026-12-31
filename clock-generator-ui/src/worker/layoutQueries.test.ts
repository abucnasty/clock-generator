import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import * as engine from 'clock-generator/browser';
import { setEntityAdditions } from 'clock-generator/light';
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
    const build = await ask({ kind: 'layout-of-paste', text: cable.text, inputs: cable.inputs, choices: { items_per_second: 4 } });
    if ('kind' in build) throw new Error(build.problem);
    expect(build).toEqual(cable.build());

    const edited = setEntityAdditions([1], { crafting_speed: 12.5 })(build, await ask({ kind: 'layout-edit-data' }));
    if (edited.kind === 'refused') throw new Error(edited.reason);
    expect(await ask({ kind: 'layout-read', build: edited.build })).toMatchObject({ kind: 'read', config: { machines: [{ id: 1, crafting_speed: 12.5 }] }, numbers: { machines: { 1: 1 } } });
});

it('answers a text that is no blueprint and a value that is no build with the reason', async () => {
    expect(await ask({ kind: 'layout-of-paste', text: 'no blueprint', inputs: cable.inputs, choices: { items_per_second: 4 } })).toMatchObject({ kind: 'problem' });
    expect(await ask({ kind: 'layout-read', build: { format: '3.0' } })).toMatchObject({ kind: 'refused' });
});
