import { referenceMessage } from '../test/ordinaryReference';
import { withFindExpectations } from '../test/findExpectations';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import chemicalSample from '../../../clock-generator/resources/config-samples/science/chemical/chemical-240-shared-foundry.json?raw';
import electromagneticSample from '../../../clock-generator/resources/config-samples/science/electromagnetic/electromagnetic-330.json?raw';
import utilitySample from '../../../clock-generator/resources/config-samples/science/utility/utility-120.json?raw';
import utilityFoundrySample from '../../../clock-generator/resources/config-samples/science/utility/utility-480-lds-foundry-chain.json?raw';
import militarySample from '../../../clock-generator/resources/config-samples/science/military/military-240.json?raw';
import stoneBrickSample from '../../../clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.json?raw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigSchema, withoutOutsideSupply, type Config } from 'clock-generator/browser';
import { generationReference, versionFree } from '../test/generationReference';
import { generate, planThroughWorker } from '../test/coreGeneration';
import { core_module } from '../test/coreWasm';
import { configToFormData, formDataToConfig } from '../utils/configForm/configMapping';
import { withDeeperSearch } from '../utils/deeperSearch';
import { openCoreJob } from './coreSession';
import type { CoreTaskCounts } from './coreTally';
import type { CoreAssets, PlannedResponse, PrimaryCompletedResponse, TaskCompletedResponse, WorkerRequest, WorkerResponse } from './types';
import type { ClockAlternativeRunView, ClockAlternativeView } from './resultTypes';

const module = core_module;
const core: CoreAssets = { module };

// Resolve the regional cut from the same compiled package as the worker.
const { process } = globalThis as unknown as {
    process: { getBuiltinModule(name: 'node:module'): {
        createRequire(path: string): { (id: string): unknown; resolve(id: string): string };
    } };
};
const { createRequire } = process.getBuiltinModule('node:module');
const fromCore = createRequire(createRequire(import.meta.url).resolve('clock-generator'));
const { regionCutOf } = fromCore('./crafting/region-layer.js') as typeof import('../../../clock-generator/dist/crafting/region-layer');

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

describe('generation through the WebAssembly simulator', () => {
    const utility = example(utilitySample);

    it('plans no region task for the Military Science orbit the maker refuses in either search mode', async () => {
        const ordinary = example(militarySample);
        for (const config of [ordinary, withDeeperSearch(ordinary)]) {
            const { context, tasks } = await planThroughWorker(config, core);
            expect(context.regions?.orbits?.some(result => result.kind === 'orbit')).toBe(true);
            expect(tasks.some(task => task.region_layer)).toBe(false);
        }
    }, 600_000);

    it('sends checked grouped windows from a refused task to the composition worker in order', async () => {
        const requests: Extract<WorkerRequest, { type: 'task' }>[] = [];
        const { results } = await generate(JSON.parse(utilityFoundrySample) as Config, core, 1, undefined, request => requests.push(request));
        const step = (results[0] as WorkerResponse[]).find(response => response.type === 'task-completed' && response.taskId === 'swings-1');
        const staged = { name: 'staged', window_cycle_ticks: 56, windows: expect.objectContaining({ 'inserter:11': [{ start: 6, end: 18 }] }) };
        const compact = { name: 'compact', window_cycle_ticks: 56, windows: expect.objectContaining({ 'inserter:11': [{ start: 32, end: 44 }] }) };
        expect(step).toMatchObject({ type: 'task-completed', run: null,
            notMade: expect.arrayContaining([expect.objectContaining({ id: 'swings-1', reason: expect.stringContaining('planning cycle 0 (1344 ticks)') })]),
            compositionParts: [staged, compact, { name: 'compact with the surplus guard', window_cycle_ticks: 56 }],
        });
        const request = requests.find(it => it.coordinatedSources !== undefined);
        const ways = request?.coordinatedSources?.parts.filter(part => part.window_cycle_ticks === 56 && part.alternative_id === undefined) ?? [];
        expect(ways).toEqual(expect.arrayContaining([expect.objectContaining(staged), expect.objectContaining(compact)]));
        expect(ways.findIndex(part => part.name === 'staged')).toBeLessThan(ways.findIndex(part => part.name === 'compact'));
        expect(ways.every(part => !part.name.endsWith(', per hand'))).toBe(true);
        expect(results[0].at(-1)).toMatchObject({ selected: 'coordinated_sources' });
    }, 600_000);

    it('sends the checked 56-tick ways of the refused 2688-tick Utility region to composition', async () => {
        const config = JSON.parse(utilityFoundrySample) as Config;
        const { context } = await planThroughWorker(config, core);
        expect(context.regions).toBeDefined();
        // Use the cut the region maker would generate on its own, and expose its tasks at the worker boundary.
        const region = regionCutOf(withoutOutsideSupply(config), context.regions!);
        expect(region).not.toBeNull();
        const requests: Extract<WorkerRequest, { type: 'task' }>[] = [];
        const { results } = await generate(region!.cut, core, 1, undefined, request => requests.push(request));
        const step = (results[0] as WorkerResponse[]).find(response => response.type === 'task-completed' && response.taskId === 'swings-1');
        expect(step).toMatchObject({ type: 'task-completed', run: null,
            notMade: expect.arrayContaining([expect.objectContaining({ id: 'swings-1',
                reason: expect.stringContaining('planning cycle 0 (2688 ticks): Utility science pack output dropped 3152 against 3072 items') })]),
        });
        const composition_index = requests.findIndex(it => it.coordinatedSources !== undefined);
        const parent_index = requests.findIndex(it => it.taskId === 'swings-1');
        expect(parent_index).toBeGreaterThanOrEqual(0);
        expect(composition_index).toBeGreaterThan(parent_index);
        const ways = requests[composition_index].coordinatedSources!.parts
            .filter(part => part.window_cycle_ticks === 56 && part.alternative_id === undefined);
        const checked = ['compact', 'compact with the surplus guard'].map(name => expect.objectContaining({
            name, window_cycle_ticks: 56,
            windows: expect.objectContaining({ 'inserter:11': [{ start: 32, end: 44 }] }),
        }));
        // Read the real composition request before checking the new response field so the base fails at this boundary.
        expect(ways, '56-tick ways in the 2688-tick region composition request').toEqual(checked);
        expect(step).toMatchObject({ compositionParts: checked });
    }, 600_000);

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

    // the chemical example's rate is a pair (480/11 a second): its runs ask for an exact window cycle; electromagnetic 330 has the
    // lane check's run of one copy alone and ladder runs read to their end
    it.each([
        ['chemical', chemicalSample],
        ['electromagnetic', electromagneticSample],
    ] as const)('%s: the preserved worker results, with runs the core answered at the seam and at the hooks', async (name, sample) => {
        const config = example(sample);
        const requests: string[] = [];
        const with_core = await generate(config, core, 1, request => requests.push(request));
        expect(versionFree(with_core.results[0].map(referenceMessage))).toEqual(versionFree(withFindExpectations(name, generationReference(name))));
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

    it('reports a refused job without generating a clock', async () => {
        await expect(generate(utility, { module: new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)) })).rejects.toThrow('The simulator job did not open');
    }, 600_000);
});

describe('shortest lower swing counts first parity against Node on the same WebAssembly core', () => {
    const stone_initial_ids = [24, 16, 12, 8, 6, 4, 3, 2, 1].map(count => `swings-${count}`);
    const stone_deferred_ids = [
        100, 96, 92, 88, 84, 80, 76, 74, 72, 70, 68, 66, 64, 62, 60, 58, 56, 54,
        52, 50, 48, 46, 44, 42, 40, 38, 37, 36, 35, 34, 33, 32, 31, 30, 29, 28,
        27, 26, 25, 23, 22, 21, 20, 19, 18, 17, 15, 14, 13, 11, 10, 9, 7, 5,
    ].map(count => `swings-${count}`);
    const stone_expected_listed = [
        'takt_batches_observed',
        'takt_batches_observed_swings_24',
        'takt_batches_observed_swings_16',
        'takt_batches_observed_swings_12',
        'takt_batches_observed_swings_8',
        'takt_batches_observed_swings_6',
        'takt_batches_observed_swings_4',
        'takt_batches_observed_swings_3',
        'takt_batches_observed_swings_2',
        'takt_batches_observed_swings_1',
        'coordinated_sources',
    ];

    const allAlternatives = (run: ClockAlternativeRunView | null): ClockAlternativeView[] =>
        run === null ? [] : [...run.alternatives, ...(run.also ?? []).flatMap(allAlternatives)];

    function selectedClockView(generation: unknown[], selected_id: string): ClockAlternativeView {
        const responses = generation.slice(0, -1) as (PlannedResponse | PrimaryCompletedResponse | TaskCompletedResponse)[];
        const tightened = responses.find(
            (response): response is TaskCompletedResponse => response.type === 'task-completed' && response.taskId === 'tighten-selected',
        )?.run;
        if (tightened?.alternatives[0]) return tightened.alternatives[0];
        return responses
            .flatMap(response => response.type === 'primary-completed' ? allAlternatives(response.primary)
                : response.type === 'task-completed' && response.taskId !== 'tighten-selected' ? allAlternatives(response.run) : [])
            .find(clock => clock.id === selected_id)!;
    }

    function notMadeIdsOf(generation: unknown[]): string[] {
        const responses = generation.slice(0, -1) as (PlannedResponse | PrimaryCompletedResponse | TaskCompletedResponse)[];
        const ids = responses.flatMap(response =>
            response.type === 'primary-completed' || response.type === 'task-completed'
                ? (response.notMade ?? []).map(entry => entry.id)
                : [],
        );
        return [...new Set(ids)].sort();
    }

    async function generateOnNode(config: Config) {
        const engine = await import('clock-generator/browser');
        const job = openCoreJob(core.module, factorioData);
        engine.installRunBackend({ core: job, periodic_stock: true });
        try {
            return engine.generateClockAlternatives(config, { logger: { log() {}, warn() {}, error() {}, debug() {} } });
        } finally {
            engine.installRunBackend(undefined);
            job.close();
        }
    }

    it('matches Node on a long lower-count list (Stone brick half drill belt)', async () => {
        const config = ConfigSchema.parse(JSON.parse(stoneBrickSample));
        const tasks: string[] = [];
        const { results, listed } = await generate(config, core, 1, undefined, request => tasks.push(request.taskId));
        const cli = await generateOnNode(config);
        const summary = results[0].at(-1) as { selected: string | null; order: string[] };
        const cli_selected = cli.alternatives[cli.selected_index];
        const worker_selected = selectedClockView(results[0], summary.selected!);

        expect(summary.selected).toBe(cli_selected.id);
        expect(summary.selected).toBe('coordinated_sources');
        expect(worker_selected.clockWindows).toEqual(cli_selected.result.clock_windows);
        expect(worker_selected.assessment.wake_ups_per_minute).toBe(cli_selected.assessment.wake_ups_per_minute);
        expect(worker_selected.assessment.wake_ups_per_minute).toBe(1.1538461538461537);

        expect(listed[0]).toEqual(cli.alternatives.map(it => it.id));
        expect(listed[0]).toEqual(stone_expected_listed);
        expect(summary.order).toEqual(cli.order.map(index => cli.alternatives[index].id));

        const worker_not_made = notMadeIdsOf(results[0]);
        const cli_not_made = [...new Set(cli.not_made.map(it => it.id))].sort();
        expect(worker_not_made).toEqual(cli_not_made);
        expect(worker_not_made).toEqual(['derived', 'even-hands', 'fractional', 'uneven-output']);
        expect(worker_not_made).not.toContain('swings-20');

        for (const id of stone_initial_ids) expect(tasks).toContain(id);
        for (const id of stone_deferred_ids) expect(tasks).not.toContain(id);
    }, 900_000);

    it('matches Node on a short lower-count list (Military 240) with no deferred lower counts', async () => {
        const config = ConfigSchema.parse(JSON.parse(militarySample));
        const tasks: string[] = [];
        const { results, listed } = await generate(config, core, 1, undefined, request => tasks.push(request.taskId));
        const planned = (results[0] as WorkerResponse[]).find((response): response is PlannedResponse => response.type === 'planned')!;
        expect(planned.tasks.some(task => task.deferred_lower_swings === true)).toBe(false);
        expect(tasks).toContain('swings-1');

        const cli = await generateOnNode(config);
        const summary = results[0].at(-1) as { selected: string | null; order: string[] };
        const cli_selected = cli.alternatives[cli.selected_index];
        const worker_selected = selectedClockView(results[0], summary.selected!);

        expect(summary.selected).toBe(cli_selected.id);
        expect(worker_selected.clockWindows).toEqual(cli_selected.result.clock_windows);
        expect(worker_selected.assessment.wake_ups_per_minute).toBe(cli_selected.assessment.wake_ups_per_minute);
        expect(listed[0]).toEqual(cli.alternatives.map(it => it.id));
        expect(summary.order).toEqual(cli.order.map(index => cli.alternatives[index].id));
    }, 900_000);
});
