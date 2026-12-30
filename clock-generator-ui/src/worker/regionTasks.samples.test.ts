import utilityFoundrySample from 'clock-generator/resources/config-samples/science/utility/utility-480-lds-foundry-chain.json?raw';
import automationSample from 'clock-generator/resources/config-samples/science/automation/automation-240.json?raw';
import militarySample from 'clock-generator/resources/config-samples/science/military/military-240.json?raw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { regionCutOf, withoutOutsideSupply, type Config } from 'clock-generator/browser';
import { generate, planThroughWorker } from '../test/coreGeneration';
import { core_assets as core } from '../test/coreWasm';
import { configToFormData, formDataToConfig } from '../utils/configForm/configMapping';
import { withDeeperSearch } from '../utils/deeperSearch';
import type { WorkerRequest, WorkerResponse } from './types';

afterEach(() => { vi.unstubAllGlobals(); });

// the examples as the page sends them: read into the form, and the build made from the form
const example = (sample: string) => formDataToConfig(configToFormData(JSON.parse(sample) as Config));

describe('generation through the WebAssembly simulator', () => {
    it('plans no region task for the Military Science orbit the maker refuses in either search mode', async () => {
        const ordinary = example(militarySample);
        for (const config of [ordinary, withDeeperSearch(ordinary)]) {
            const { context, tasks } = await planThroughWorker(config, core);
            expect(context.regions?.orbits?.some(result => result.kind === 'orbit')).toBe(true);
            expect(tasks.some(task => task.region_layer)).toBe(false);
        }
    }, 600_000);

    it('plans the copies step for two machines written out one by one, and none where the build states copies', async () => {
        const sample = example(automationSample);
        const own = sample.inserters.filter(({ source, sink }) => source.type === 'machine' || sink.type === 'machine');
        const second = structuredClone(own).map(({ source, sink, ...rest }) => ({ ...rest,
            source: source.type === 'machine' ? { ...source, id: 2 } : source, sink: sink.type === 'machine' ? { ...sink, id: 2 } : sink }));
        const written = { ...sample, setpoint: { ...sample.setpoint, items_per_second: 48, copies: 1 }, chests: [],
            machines: [...sample.machines, { ...structuredClone(sample.machines[0]), id: 2 }],
            inserters: [...own, ...second].map((inserter, index) => ({ ...inserter, id: index + 1 })) } as Config;
        delete written.setpoint.copy_offset;
        delete written.output_belt;
        for (const [config, planned] of [[written, true], [sample, false]] as const) {
            const { context, tasks } = await planThroughWorker(config, core);
            expect(context.regions?.equal_copies).toBe(planned ? 2 : undefined);
            expect(tasks.some(task => task.copies_layer)).toBe(planned);
        }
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
                reason: expect.stringContaining('planning period 0 (2688 ticks): Utility science pack output dropped 3152 against 3072 items') })]),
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
});
