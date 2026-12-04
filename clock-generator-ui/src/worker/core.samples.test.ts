import chemicalSample from '../../../clock-generator/resources/config-samples/science/chemical/chemical-240-shared-foundry.json?raw';
import electromagneticSample from '../../../clock-generator/resources/config-samples/science/electromagnetic/electromagnetic-330.json?raw';
import utilitySample from '../../../clock-generator/resources/config-samples/science/utility/utility-120.json?raw';
import radius from '../../../clock-generator-core/data/pickup-radius.json?raw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from 'clock-generator/browser';
import { generate } from '../test/coreGeneration';
import { coreMissing, coreModule } from '../test/coreWasm';
import { configToFormData, formDataToConfig } from '../utils/configForm/configMapping';
import type { CoreTaskCounts } from './coreTally';
import type { CoreAssets } from './types';

const module = coreModule as WebAssembly.Module;
const core: CoreAssets = { module, radius };

afterEach(() => { vi.unstubAllGlobals(); });

const sum = (counts: CoreTaskCounts[], of: (it: CoreTaskCounts) => number) => counts.reduce((total, it) => total + of(it), 0);

/** The forms of the requests the core was given that the hooks above the run seam and the newer runs ask for */
function formsOf(requests: string[]): Record<string, number> {
    const forms: Record<string, number> = { go_on_at: 0, exact_window_cycle: 0, drops: 0, copies: 0, planning: 0 };
    for (const text of requests) {
        const request = JSON.parse(text) as { options: string; members?: Record<string, boolean>; copies?: string };
        if (request.options.includes('"go_on_at"')) forms.go_on_at++;
        if (request.options.includes('"exact_window_cycle"')) forms.exact_window_cycle++;
        if (request.members?.drops === true) forms.drops++;
        // a planning run asks for the plan it makes
        if (request.members?.output_cycle_plan === true) forms.planning++;
        if (request.copies !== undefined) forms.copies++;
    }
    return forms;
}

// the examples as the page sends them: read into the form, and the build made from the form
const example = (sample: string) => formDataToConfig(configToFormData(JSON.parse(sample) as Config));

describe.skipIf(coreMissing !== undefined)(`the Rust core in a generation worker (?core=on)${coreMissing ? ` (skipped: ${coreMissing})` : ''}`, () => {
    const utility = example(utilitySample);

    it('utility science 120: the same results as TypeScript alone, with runs the core answered, and its job opened again after the generation ends', async () => {
        const typescript = await generate(utility);
        expect(typescript.counts).toEqual([[]]);
        const withCore = await generate(utility, core, 2);
        expect(withCore.results[0]).toEqual(typescript.results[0]);
        expect(withCore.results[1]).toEqual(typescript.results[0]);
        for (const counts of withCore.counts) {
            expect(counts.every(it => it.session && it.error === undefined && it.panics === 0)).toBe(true);
            expect(sum(counts, it => it.answered), JSON.stringify(counts.map(it => it.fallback))).toBeGreaterThan(0);
            // the job is opened by the generation's first plan or task on this worker, and by none after it
            expect(counts[0].open_ms).toBeGreaterThan(0);
            expect(counts.slice(1).every(it => it.open_ms === 0)).toBe(true);
        }
    }, 600_000);

    // the chemical example's rate is a pair (480/11 a second): its runs ask for an exact window cycle; electromagnetic 330 has the
    // lane check's run of one copy alone and ladder runs read to their end
    it.each([
        ['chemical science 240', chemicalSample],
        ['electromagnetic science 330', electromagneticSample],
    ])('%s: the same results as TypeScript alone, with runs the core answered at the seam and at the hooks', async (_name, sample) => {
        const config = example(sample);
        const typescript = await generate(config);
        const requests: string[] = [];
        const withCore = await generate(config, core, 1, request => requests.push(request));
        expect(withCore.results).toEqual(typescript.results);
        const counts = withCore.counts[0];
        const answered_by: Record<string, number> = {};
        for (const it of counts) for (const [where, n] of Object.entries(it.answered_by)) answered_by[where] = (answered_by[where] ?? 0) + n;
        const told = JSON.stringify({ answered_by, forms: formsOf(requests), hooks: counts.map(it => it.hook_fallback) });
        expect(counts.every(it => it.session && it.error === undefined && it.panics === 0 && Object.keys(it.live_reads).length === 0), told).toBe(true);
        expect(answered_by.seam, told).toBeGreaterThan(0);
        expect(answered_by.ladder + answered_by.copies + answered_by.alone + answered_by.span, told).toBeGreaterThan(0);
        expect(formsOf(requests).go_on_at, told).toBeGreaterThan(0);
        expect(formsOf(requests).planning, told).toBeGreaterThan(0);
    }, 900_000);

    it('a job the core cannot open leaves every run to TypeScript, and the results are the same', async () => {
        const typescript = await generate(utility);
        const refused = await generate(utility, { module, radius: 'not a table' });
        expect(refused.results).toEqual(typescript.results);
        expect(refused.counts[0].length).toBeGreaterThan(0);
        expect(refused.counts[0].every(it => !it.session && it.answered === 0 && it.error?.startsWith("the core's job did not open"))).toBe(true);
    }, 600_000);
});
