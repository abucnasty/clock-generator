import { describe, expect, it, vi } from 'vitest';
import { encodeBlueprintFileBrowser, importBlueprint, parseConfigFromJson, withConfigFormat, type FactorioData } from 'clock-generator/browser';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import molten from '../../../clock-generator/src/import/fixtures/fluid-setpoint-mock.json';
import ironFluidChain from '../../../clock-generator/src/import/fixtures/fluid-rate/iron.json';
import copperFluidChain from '../../../clock-generator/src/import/fixtures/fluid-rate/copper.json';
import { fluidRateHandConfig } from '../../../clock-generator/tests/fixtures/fluid-rate-hand-config';
import { coreAssets } from '../test/coreWasm';
import type { WorkerRequest, WorkerResponse } from './types';

// Generation of the molten metal fixtures through the WebAssembly worker. A plan of these builds takes 3 to 4 s on CI,
// too close to the 5 s budget of the unit tests, so the plans run here; ConfigImportExport.test.tsx keeps the paste
// and Check cases.
const data = JSON.parse(factorioData) as FactorioData;
let workerPort: { postMessage: (response: WorkerResponse) => void; onmessage: ((event: { data: WorkerRequest }) => Promise<void>) | null } | undefined;
let workerResponse: WorkerResponse;

async function answerWithRealWorker() {
    const browserSelf = globalThis.self;
    if (!workerPort) {
        workerPort = { postMessage: response => { workerResponse = response; }, onmessage: null };
        vi.stubGlobal('self', workerPort);
        try { await import('./simulation.worker'); } finally { vi.stubGlobal('self', browserSelf); }
    }
    const send = async (request: WorkerRequest) => {
        vi.stubGlobal('self', workerPort);
        try { await workerPort!.onmessage!({ data: request }); return workerResponse; }
        finally { vi.stubGlobal('self', browserSelf); }
    };
    expect(await send({ type: 'initialize', factorioData, core: coreAssets })).toEqual({ type: 'initialized' });
    return send;
}

const pooledFixtures = [
    ['iron', ironFluidChain],
    ['copper', copperFluidChain],
] as const;
const handFluidConfig = (metal: 'iron' | 'copper', copies = 1) =>
    parseConfigFromJson(JSON.stringify(withConfigFormat(fluidRateHandConfig(metal, copies))));
const pooledVerdict = (rate: number) => ({
    type: 'primary-completed',
    primary: { alternatives: [expect.objectContaining({
        assessment: expect.objectContaining({ holds: true, product_kind: 'fluid', items_per_second: rate }),
    })] },
});

describe('molten metal generation through the WebAssembly worker', () => {
    it.each(pooledFixtures)('generates the reloaded pooled %s fluid setpoint with the WASM worker', async (metal, fixture) => {
        const send = await answerWithRealWorker();
        const hand = handFluidConfig(metal);
        const imported = importBlueprint(encodeBlueprintFileBrowser(fixture as never),
            { research: molten.research, answers: {}, setpoint: hand.setpoint }, data);
        if (imported.kind !== 'build') throw new Error(imported.problem);
        const reloaded = parseConfigFromJson(JSON.stringify(withConfigFormat({ ...hand, fluid_topology: imported.fluid_topology })));
        expect(await send({ type: 'plan', runId: 104, config: reloaded, streamLogs: false })).toMatchObject(pooledVerdict(25));
    }, 60_000);

    it.each([['iron', 1], ['copper', 1], ['iron', 2], ['copper', 2]] as const)(
        'generates the hand-written %s fluid setpoint across %i copies with the WASM worker', async (metal, copies) => {
            const send = await answerWithRealWorker();
            const config = handFluidConfig(metal, copies);
            expect(await send({ type: 'validate', requestId: 107, config })).toMatchObject({
                type: 'validated', validation: { fluid_balance: { verdict: 'Steady', first: { pools: [{ draw: 3000 }] } } },
            });
            expect(await send({ type: 'plan', runId: 108, config, streamLogs: false })).toMatchObject(pooledVerdict(25 * copies));
        }, 60_000,
    );
});
