import { referenceMessage } from '../test/ordinaryReference';
import utilitySample from 'clock-generator/resources/config-samples/science/utility/utility-120.json?raw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from 'clock-generator/browser';
import { generationReference, versionFree } from '../test/generationReference';
import { generate } from '../test/coreGeneration';
import { core_assets as core } from '../test/coreWasm';
import { configToFormData, formDataToConfig } from '../utils/configForm/configMapping';
import type { CoreTaskCounts } from './coreTally';

afterEach(() => { vi.unstubAllGlobals(); });

const sum = (counts: CoreTaskCounts[], of: (it: CoreTaskCounts) => number) => counts.reduce((total, it) => total + of(it), 0);

describe('generation through the WebAssembly simulator', () => {
    // the example as the page sends it: read into the form, and the build made from the form
    const utility = formDataToConfig(configToFormData(JSON.parse(utilitySample) as Config));

    it('utility science 120: the preserved worker results, with runs the core answered, and its job opened again after the generation ends', async () => {
        const expected = versionFree(generationReference('utility'));
        const with_core = await generate(utility, core, 2);
        expect(versionFree(with_core.results[0].map(referenceMessage))).toEqual(expected);
        expect(versionFree(with_core.results[1].map(referenceMessage))).toEqual(expected);
        for (const counts of with_core.counts) {
            expect(counts.every(it => it.session && it.error === undefined && it.panics === 0)).toBe(true);
            expect(sum(counts, it => it.answered), JSON.stringify(counts.map(it => it.answered_by))).toBeGreaterThan(0);
            // the job is opened by the generation's first plan or task on this worker, and by none after it
            expect(counts[0].open_ms).toBeGreaterThan(0);
            expect(counts.slice(1).every(it => it.open_ms === 0)).toBe(true);
        }
    }, 600_000);

    it('reports a refused job without generating a clock', async () => {
        await expect(generate(utility, { module: new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)) })).rejects.toThrow('The simulator job did not open');
    }, 600_000);
});
