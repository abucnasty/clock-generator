import { referenceMessage } from '../test/ordinaryReference';
import chemicalSample from 'clock-generator/resources/config-samples/science/chemical/chemical-240-shared-foundry.json?raw';
import electromagneticSample from 'clock-generator/resources/config-samples/science/electromagnetic/electromagnetic-330.json?raw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from 'clock-generator/browser';
import { generationReference, versionFree } from '../test/generationReference';
import { generate } from '../test/coreGeneration';
import { core_assets as core } from '../test/coreWasm';
import { configToFormData, formDataToConfig } from '../utils/configForm/configMapping';

afterEach(() => { vi.unstubAllGlobals(); });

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

describe('generation through the WebAssembly simulator', () => {
    // the chemical example's rate is a pair (480/11 a second): its runs ask for an exact window cycle; electromagnetic 330 has the
    // lane check's run of one copy alone and ladder runs read to their end
    it.each([
        ['chemical', chemicalSample],
        ['electromagnetic', electromagneticSample],
    ] as const)('%s: the preserved worker results, with runs the core answered at the seam and at the hooks', async (name, sample) => {
        const config = example(sample);
        const requests: string[] = [];
        const with_core = await generate(config, core, 1, request => requests.push(request));
        expect(versionFree(with_core.results[0].map(referenceMessage))).toEqual(versionFree(generationReference(name)));
        const counts = with_core.counts[0];
        const answered_by: Record<string, number> = {};
        for (const it of counts) for (const [where, n] of Object.entries(it.answered_by)) answered_by[where] = (answered_by[where] ?? 0) + n;
        const told = JSON.stringify({ answered_by, forms: formsOf(requests) });
        expect(counts.every(it => it.session && it.error === undefined && it.panics === 0), told).toBe(true);
        expect(answered_by.seam, told).toBeGreaterThan(0);
        expect(answered_by.ladder + answered_by.copies + answered_by.alone + answered_by.span, told).toBeGreaterThan(0);
        expect(formsOf(requests).go_on_at, told).toBeGreaterThan(0);
        expect(formsOf(requests).planning, told).toBeGreaterThan(0);
    }, 900_000);
});
