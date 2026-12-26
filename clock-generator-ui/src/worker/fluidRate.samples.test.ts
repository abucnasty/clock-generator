import { describe, expect, it, vi } from 'vitest';
import { encodeBlueprintFileBrowser, importBlueprint, parseConfigFromJson, withConfigFormat, type FactorioData } from 'clock-generator/browser';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import molten from 'clock-generator/test-data/import/fluid-setpoint-mock.json';
import ironFluidChain from 'clock-generator/test-data/import/fluid-rate/iron.json';
import copperFluidChain from 'clock-generator/test-data/import/fluid-rate/copper.json';
import { fluidRateBeltConfig, fluidRateHandConfig } from 'clock-generator/test-data';
import { core_assets } from '../test/coreWasm';
import type { WorkerRequest, WorkerResponse } from './types';

// Generation of the molten metal fixtures through the WebAssembly worker. A plan of these builds takes 3 to 4 s on CI,
// too close to the 5 s budget of the unit tests, so the plans run here; ConfigImportExport.test.tsx keeps the paste
// and Check cases.
const data = JSON.parse(factorioData) as FactorioData;
let worker_port: { postMessage: (response: WorkerResponse) => void; onmessage: ((event: { data: WorkerRequest }) => Promise<void>) | null } | undefined;
let worker_response: WorkerResponse;

async function answerWithRealWorker() {
    const browser_self = globalThis.self;
    if (!worker_port) {
        worker_port = { postMessage: response => { worker_response = response; }, onmessage: null };
        vi.stubGlobal('self', worker_port);
        try { await import('./simulation.worker'); } finally { vi.stubGlobal('self', browser_self); }
    }
    const send = async (request: WorkerRequest) => {
        vi.stubGlobal('self', worker_port);
        try { await worker_port!.onmessage!({ data: request }); return worker_response; }
        finally { vi.stubGlobal('self', browser_self); }
    };
    expect(await send({ type: 'initialize', factorioData, core: core_assets })).toEqual({ type: 'initialized' });
    return send;
}

const pooled_fixtures = [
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
    it.each(pooled_fixtures)('generates the reloaded pooled %s fluid setpoint with the WASM worker', async (metal, fixture) => {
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

    const oreBelt = (...lanes: Parameters<typeof fluidRateBeltConfig>[0]) =>
        parseConfigFromJson(JSON.stringify(withConfigFormat(fluidRateBeltConfig(lanes))));

    it('gives copies with an empty belt lane the clock of the build that states the lane per copy', async () => {
        const send = await answerWithRealWorker();
        const windowsOf = async (config: ReturnType<typeof oreBelt>) => {
            expect(await send({ type: 'validate', requestId: 109, config })).toMatchObject({ type: 'validated', validation: { fluid_balance: { verdict: 'Steady' } } });
            const planned = await send({ type: 'plan', runId: 110, config, streamLogs: false });
            expect(planned).toMatchObject(pooledVerdict(50));
            return planned.type === 'primary-completed' && planned.primary?.alternatives.map(clock => clock.clockWindows);
        };
        const control = await windowsOf(oreBelt({ ore: true, sharing: 'per_copy' }, { ore: false, sharing: 'per_copy' }));
        expect(await windowsOf(oreBelt({ ore: true, sharing: 'per_copy' }, { ore: false }))).toEqual(control);
    }, 60_000);

    it('refuses an ore lane that the copies share, in Check and in Generate', async () => {
        const send = await answerWithRealWorker();
        const config = oreBelt({ ore: true, sharing: 'shared' }, { ore: false });
        const message = 'Give each copy its own belt lanes and set Sharing to Per copy on them: a fluid setpoint cannot use lanes that copies share.';
        expect(await send({ type: 'validate', requestId: 111, config })).toMatchObject({
            type: 'validation-failed', message, diagnostics: [{ kind: 'field', path: ['fluid_topology'], message }],
        });
        expect(await send({ type: 'plan', runId: 112, config, streamLogs: false })).toMatchObject({ type: 'error', message });
    });
});
