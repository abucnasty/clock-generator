// `npm run refresh:worker-reference`: makes the three examples' worker results and Checks again and refreshes the files of
// worker-reference/ that changed (CONTRIBUTING.md, "The UI's worker references"). It runs in Vitest, as the tests that read
// the files do, through its own configuration (vitest.refresh.config.ts): no other test command runs it.
import { referenceMessage } from './ordinaryReference';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import chemicalSample from 'clock-generator/resources/config-samples/science/chemical/chemical-240-shared-foundry.json?raw';
import electromagneticSample from 'clock-generator/resources/config-samples/science/electromagnetic/electromagnetic-330.json?raw';
import utilitySample from 'clock-generator/resources/config-samples/science/utility/utility-120.json?raw';
import { afterEach, expect, it, vi } from 'vitest';
import type { Config } from 'clock-generator/browser';
import { generate } from './coreGeneration';
import { core_module } from './coreWasm';
import { refreshReferenceFiles, type FreshReference } from './generationReference';
import { configToFormData, formDataToConfig } from '../utils/configForm/configMapping';
import { openCoreJob } from '../worker/coreSession';

const module = core_module;

// the example as the page sends it: read into the form, and the build made from the form
const example = (sample: string) => formDataToConfig(configToFormData(JSON.parse(sample) as Config));

afterEach(() => { vi.unstubAllGlobals(); });

/** The example's Check through the core, as src/worker/coreCheck.test.ts computes it */
async function checkOf(sample: string): Promise<unknown> {
    // eslint-disable-next-line no-restricted-syntax -- this file runs in Node, as the tests do; the page never loads it
    const engine = await import('clock-generator/browser');
    engine.FactorioDataService.initialize(JSON.parse(factorioData));
    const job = openCoreJob(module, factorioData);
    engine.installRunBackend({ core: { run: request => job.run(request) } });
    try {
        return engine.validateConfig(example(sample));
    } finally {
        engine.installRunBackend(undefined);
        job.close();
    }
}

it('refreshes the worker references that changed', async () => {
    const examples = [['utility', utilitySample], ['chemical', chemicalSample], ['electromagnetic', electromagneticSample]] as const;
    const fresh: FreshReference[] = [];
    for (const [name, sample] of examples) {
        const check = await checkOf(sample);
        // as src/worker/core.samples.test.ts and src/worker/coreUtility.samples.test.ts generate and compare it, without the output bindings
        const generation = (await generate(example(sample), { module }, 1)).results[0].map(referenceMessage);
        fresh.push({ name, generation, check });
    }
    const folder = decodeURIComponent(new URL('./worker-reference', import.meta.url).pathname);
    const printed = refreshReferenceFiles(folder, fresh);
    console.log(printed.join('\n'));
    expect(printed.length).toBeGreaterThanOrEqual(6);
}, 1_800_000);
