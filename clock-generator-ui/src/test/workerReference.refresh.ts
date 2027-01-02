// `npm run refresh:worker-reference`: makes the three examples' worker results and Checks again and refreshes the files of
// worker-reference/ that changed (CONTRIBUTING.md, "The UI's worker references"). It runs in Vitest, as the tests that read
// the files do, through its own configuration (vitest.refresh.config.ts): no other test command runs it.
import { referenceMessage } from './ordinaryReference';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import { afterEach, expect, it, vi } from 'vitest';
import { generate } from './coreGeneration';
import { core_module } from './coreWasm';
import { refreshReferenceFiles, type FreshReference } from './generationReference';
import { workerReferenceExample, type WorkerReferenceExample } from './workerReferenceExample';
import { openCoreJob } from '../worker/coreSession';

const module = core_module;

afterEach(() => { vi.unstubAllGlobals(); });

/** The example's Check through the core, as src/worker/coreCheck.test.ts computes it */
async function checkOf(name: WorkerReferenceExample): Promise<unknown> {
    // eslint-disable-next-line no-restricted-syntax -- this file runs in Node, as the tests do; the page never loads it
    const engine = await import('clock-generator/browser');
    engine.FactorioDataService.initialize(JSON.parse(factorioData));
    const job = openCoreJob(module, factorioData);
    engine.installRunBackend({ core: { run: request => job.run(request) } });
    try {
        return engine.validateConfig(workerReferenceExample(name));
    } finally {
        engine.installRunBackend(undefined);
        job.close();
    }
}

it('refreshes the worker references that changed', async () => {
    const examples: readonly WorkerReferenceExample[] = ['utility', 'chemical', 'electromagnetic'];
    const fresh: FreshReference[] = [];
    for (const name of examples) {
        const check = await checkOf(name);
        // as src/worker/core.samples.test.ts and src/worker/coreUtility.samples.test.ts generate and compare it, without the output bindings
        const generation = (await generate(workerReferenceExample(name), { module }, 1)).results[0].map(referenceMessage);
        fresh.push({ name, generation, check });
    }
    const folder = decodeURIComponent(new URL('./worker-reference', import.meta.url).pathname);
    const printed = refreshReferenceFiles(folder, fresh);
    console.log(printed.join('\n'));
    expect(printed.length).toBeGreaterThanOrEqual(6);
}, 1_800_000);
