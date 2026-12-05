import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import chemicalSample from '../../../clock-generator/resources/config-samples/science/chemical/chemical-240-shared-foundry.json?raw';
import electromagneticSample from '../../../clock-generator/resources/config-samples/science/electromagnetic/electromagnetic-330.json?raw';
import utilitySample from '../../../clock-generator/resources/config-samples/science/utility/utility-120.json?raw';
import radius from '../../../clock-generator-core/data/pickup-radius.json?raw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from 'clock-generator/browser';
import { watchRequests } from '../test/coreGeneration';
import { coreMissing, coreModule } from '../test/coreWasm';
import { configToFormData, formDataToConfig } from '../utils/configForm/configMapping';
import { openCoreJob } from './coreSession';
import type { CoreAssets, WorkerRequest, WorkerResponse } from './types';

const module = coreModule as WebAssembly.Module;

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

describe.skipIf(coreMissing !== undefined)(`the Check with the Rust core as WebAssembly (?core=on)${coreMissing ? ` (skipped: ${coreMissing})` : ''}`, () => {
    it.each([
        ['utility science 120', utilitySample],
        ['chemical science 240', chemicalSample],
        ['electromagnetic science 330', electromagneticSample],
    ])('%s: the same check as TypeScript alone, its prepares answered by prepare_only requests', async (_name, sample) => {
        const engine = await import('clock-generator/browser');
        engine.FactorioDataService.initialize(JSON.parse(factorioData));
        const config = example(sample);
        const typescript = engine.validateConfig(config);
        const job = openCoreJob(module, factorioData, radius);
        const answers: { kind?: string; ok: boolean }[] = [];
        engine.installRunBackend({ mode: 'core', log: () => {}, core: { run: request => {
            const answer = job.run(request);
            if (kindOf(request) === 'prepare_only') answers.push(JSON.parse(answer));
            return answer;
        } } });
        try {
            expect(engine.validateConfig(config)).toEqual(typescript);
        } finally {
            engine.installRunBackend(undefined);
            job.close();
        }
        expect(answers.length).toBeGreaterThan(0);
        expect(answers.every(it => it.ok && it.kind === 'prepare_only'), JSON.stringify(answers).slice(0, 400)).toBe(true);
    }, 120_000);

    it("the worker's Check: the same answer as a worker without the core, its prepares asked of the core, and no backend left installed", async () => {
        const config = example(utilitySample);
        const none: string[] = [];
        const typescript = await (await workerOf(undefined, none))({ type: 'validate', requestId: 1, config });
        expect(none).toEqual([]);
        const requests: string[] = [];
        const send = await workerOf({ module, radius }, requests);
        expect(await send({ type: 'validate', requestId: 1, config })).toEqual(typescript);
        expect(requests.length).toBeGreaterThan(0);
        expect(requests.every(request => kindOf(request) === 'prepare_only')).toBe(true);
        // a second check asks the job the first opened
        expect(await send({ type: 'validate', requestId: 1, config })).toEqual(typescript);
        expect((await import('clock-generator/browser')).runBackendCounts()).toBeUndefined();
    }, 120_000);

    it("the worker's Check where the core's job cannot open: on TypeScript, the same answer", async () => {
        const config = example(utilitySample);
        const typescript = await (await workerOf(undefined, []))({ type: 'validate', requestId: 2, config });
        const requests: string[] = [];
        const send = await workerOf({ module, radius: 'not a table' }, requests);
        expect(await send({ type: 'validate', requestId: 2, config })).toEqual(typescript);
        expect(requests).toEqual([]);
    }, 120_000);
});
