import voiderSample from 'clock-generator/resources/config-samples/recycling/iron-ore/iron-ore-voider-400-overbeaconed.json?raw';
import directSample from 'clock-generator/resources/config-samples/science/logistic/logistic-240-direct-insert.json?raw';
import unitSample from 'clock-generator/resources/config-samples/intermediates/processing-unit/processing-unit-80-circuit-export.json?raw';
import { afterEach, expect, it, vi } from 'vitest';
import { ConfigSchema } from 'clock-generator/browser';
import { generate } from '@/test/coreGeneration';
import { core_assets } from '@/test/coreWasm';
import { selectedClockView } from '@/test/lowerCounts';
import { withCoreBackend } from '@/test/simulationWorker';
import type { TaskCompletedResponse } from './types';

afterEach(() => { vi.unstubAllGlobals(); });

// The search of Coordinated Sources ends in one worker request and its clocks are shortened in another
it.each([['another strategy', voiderSample], ['Coordinated Sources', directSample],
    // its clock is made with the metered takers, which the first request has to hand on
    ['Coordinated Sources with metered takers', unitSample]])(
    'the page and the command line select the same clock next to Coordinated Sources where %s had the selected one', async (_, sample) => {
        const config = ConfigSchema.parse(JSON.parse(sample));
        const { results: [messages], selections: [page], taken_neighbours: [taken] } = await generate(config, core_assets);
        const reply = (messages as TaskCompletedResponse[]).find(message => message.taskId === 'neighbour-clocks')!;
        // the worker posts every clock of the step and leaves the choice to the planner
        expect(reply.run).toBeNull();
        const posted = selectedClockView([{ ...reply, neighbours: [reply.neighbours![taken!]] }], page);
        const cli = await withCoreBackend(() => import('clock-generator/browser'), engine => {
            const { alternatives, selected_index } = engine.generateClockAlternatives(config, { logger: { log() {}, warn() {}, error() {}, debug() {} } });
            const clock = alternatives[selected_index];
            return { listed: { id: clock.id, label: clock.label, verdict: clock.verdict, ranking: clock.ranking,
                blueprintString: engine.encodeBlueprintFileBrowser(engine.blueprintFileFor(clock.result)) }, windows: clock.result.clock_windows };
        });
        expect(page).toMatchObject(cli.listed);
        expect(posted).toMatchObject({ id: 'coordinated_sources', clockWindows: cli.windows });
    }, 240_000);
