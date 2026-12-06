import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import chemicalSample from '../../../clock-generator/resources/config-samples/science/chemical/chemical-240-shared-foundry.json?raw';
import electromagneticSample from '../../../clock-generator/resources/config-samples/science/electromagnetic/electromagnetic-330.json?raw';
import utilitySample from '../../../clock-generator/resources/config-samples/science/utility/utility-120.json?raw';
import radius from '../../../clock-generator-core/data/pickup-radius.json?raw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from 'clock-generator/browser';
import utilityCheck from '../test/worker-reference/utility-check.json';
import chemicalCheck from '../test/worker-reference/chemical-check.json';
import electromagneticCheck from '../test/worker-reference/electromagnetic-check.json';
import { watchRequests } from '../test/coreGeneration';
import { coreModule } from '../test/coreWasm';
import { configToFormData, formDataToConfig } from '../utils/configForm/configMapping';
import { openCoreJob } from './coreSession';
import type { CoreAssets, WorkerRequest, WorkerResponse } from './types';

const module = coreModule;

// the example as the page sends it: read into the form, and the build made from the form
const example = (sample: string) => formDataToConfig(configToFormData(JSON.parse(sample) as Config));

afterEach(() => { vi.unstubAllGlobals(); });

/** The worker through its own entry, given the core or not; every request its core is given goes to `requests` */
async function workerOf(given: CoreAssets | undefined, requests: string[]) {
    vi.resetModules();
    const posted: WorkerResponse[] = [];
    const port = { postMessage: (response: WorkerResponse) => posted.push(structuredClone(response)), onmessage: null as ((event: { data: WorkerRequest }) => Promise<void>) | null };
    vi.stubGlobal('self', port);
    watchRequests(request => requests.push(request));
    await import('./simulation.worker');
    const send = async (data: WorkerRequest) => {
        const from = posted.length;
        // the module goes by reference, as a postMessage of a WebAssembly.Module shares it
        await port.onmessage!({ data: data.type === 'initialize' ? { ...structuredClone({ ...data, core: undefined }), ...(data.core && { core: data.core }) } : structuredClone(data) });
        return posted.slice(from);
    };
    expect(await send({ type: 'initialize', factorioData, ...(given && { core: given }) })).toEqual([{ type: 'initialized' }]);
    return send;
}

const kindOf = (request: string) => (JSON.parse(request) as { kind?: string }).kind;

describe('Check through the WebAssembly simulator', () => {
    it.each([
        ['utility science 120', utilitySample, utilityCheck],
        ['chemical science 240', chemicalSample, chemicalCheck],
        ['electromagnetic science 330', electromagneticSample, electromagneticCheck],
    ] as const)('%s Check preserves its answer with actual prepare_only requests', async (_name, sample, expected) => {
        const engine = await import('clock-generator/browser');
        engine.FactorioDataService.initialize(JSON.parse(factorioData));
        const config = example(sample);
        const job = openCoreJob(module, factorioData, radius);
        const answers: { kind?: string; ok: boolean }[] = [];
        engine.installRunBackend({ core: { run: request => {
            const answer = job.run(request);
            if (kindOf(request) === 'prepare_only') answers.push(JSON.parse(answer));
            return answer;
        } } });
        try {
            expect(engine.validateConfig(config)).toEqual(expected);
        } finally {
            engine.installRunBackend(undefined);
            job.close();
        }
        expect(answers.length).toBeGreaterThan(0);
        expect(answers.every(it => it.ok && it.kind === 'prepare_only'), JSON.stringify(answers).slice(0, 400)).toBe(true);
    }, 120_000);

    it("the worker's Check: the result from before the cutover, its prepares asked of the core, and no backend left installed", async () => {
        const config = example(utilitySample);
        const expected = [{ type: 'validated', requestId: 1, validation: utilityCheck }];
        const requests: string[] = [];
        const send = await workerOf({ module, radius }, requests);
        expect(await send({ type: 'validate', requestId: 1, config })).toEqual(expected);
        expect(requests.length).toBeGreaterThan(0);
        expect(requests.every(request => kindOf(request) === 'prepare_only')).toBe(true);
        // the next check can open another job
        expect(await send({ type: 'validate', requestId: 1, config })).toEqual(expected);
        expect((await import('clock-generator/browser')).runBackendCounts()).toBeUndefined();
    }, 120_000);

    it('routes an actual lost WASM job to an internal Check error', async () => {
        const requests: string[] = [];
        const send = await workerOf({ module, radius }, requests);
        const session = await import('./coreSession');
        const open = session.openCoreJob;
        const spy = vi.spyOn(session, 'openCoreJob').mockImplementationOnce((...args) => {
            const job = open(...args);
            job.close();
            return job;
        });
        try {
            expect(await send({ type: 'validate', requestId: 3, config: example(utilitySample) })).toMatchObject([
                { type: 'validation-failed', requestId: 3, message: expect.stringContaining('no job '), internal: expect.any(Object) },
            ]);
            expect(requests.map(kindOf)).toEqual(['prepare_only']);
        } finally { spy.mockRestore(); }
    });

    it.each([
        [undefined, 'The simulator module was not supplied'],
        [{ module, radius: 'not a table' }, 'The simulator job did not open'],
    ] as const)('returns an internal error for unavailable assets', async (given, message) => {
        const requests: string[] = [];
        const send = await workerOf(given, requests);
        expect(await send({ type: 'validate', requestId: 2, config: example(utilitySample) })).toMatchObject([
            { type: 'validation-failed', requestId: 2, message: expect.stringContaining(message), internal: expect.any(Object) },
        ]);
        expect(requests).toEqual([]);
    }, 120_000);
});
