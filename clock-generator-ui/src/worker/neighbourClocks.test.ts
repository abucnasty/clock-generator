import voiderSample from 'clock-generator/resources/config-samples/recycling/iron-ore/iron-ore-voider-400-overbeaconed.json?raw';
import chemicalSample from 'clock-generator/resources/config-samples/science/chemical/chemical-240-shared-foundry.json?raw';
import directSample from 'clock-generator/resources/config-samples/science/logistic/logistic-240-direct-insert.json?raw';
import militarySample from 'clock-generator/resources/config-samples/science/military/military-240.json?raw';
import { afterEach, expect, it, vi } from 'vitest';
import { ConfigSchema, type Config } from 'clock-generator/browser';
import { generate } from '@/test/coreGeneration';
import { core_assets } from '@/test/coreWasm';
import { selectedClockView } from '@/test/lowerCounts';
import { withCoreBackend } from '@/test/simulationWorker';
import type { TaskCompletedResponse } from './types';

afterEach(() => { vi.unstubAllGlobals(); });

function selectedOnCommandLine(config: Config) {
    return withCoreBackend(() => import('clock-generator/browser'), engine => {
        const { alternatives, selected_index } = engine.generateClockAlternatives(config, { logger: { log() {}, warn() {}, error() {}, debug() {} } });
        const clock = alternatives[selected_index];
        return { listed: { id: clock.id, label: clock.label, verdict: clock.verdict, ranking: clock.ranking,
            blueprintString: engine.encodeBlueprintFileBrowser(engine.blueprintFileFor(clock.result)) }, windows: clock.result.clock_windows };
    });
}

// The search of Coordinated Sources ends in one worker request and its clocks are shortened in another
it.each([['another strategy', voiderSample], ['Coordinated Sources', directSample], ['Coordinated Sources on another build', militarySample]])(
    'the page and the command line select the same clock and have the same one next to Coordinated Sources where %s had the best one before', async (_, sample) => {
        const config = ConfigSchema.parse(JSON.parse(sample));
        const { results: [messages], selections: [page], clocks: [listed], taken_neighbours: [taken] } = await generate(config, core_assets);
        const reply = (messages as TaskCompletedResponse[]).find(message => message.taskId === 'neighbour-clocks')!;
        // the worker posts every clock of the step and leaves the choice to the planner
        expect(reply.run).toBeNull();
        const isComposed = ({ id }: { id: string }) => id === 'coordinated_sources';
        const posted = selectedClockView([{ ...reply, neighbours: [reply.neighbours![taken!]] }], listed.find(isComposed));
        const cli = await withCoreBackend(() => import('clock-generator/browser'), engine => {
            const { alternatives, selected_index } = engine.generateClockAlternatives(config, { logger: { log() {}, warn() {}, error() {}, debug() {} } });
            const clock = alternatives[selected_index];
            return { listed: { id: clock.id, label: clock.label, verdict: clock.verdict, ranking: clock.ranking,
                blueprintString: engine.encodeBlueprintFileBrowser(engine.blueprintFileFor(clock.result)) }, windows: alternatives.find(isComposed)!.result.clock_windows };
        });
        expect(page).toMatchObject(cli.listed);
        expect(posted).toMatchObject({ id: 'coordinated_sources', clockWindows: cli.windows });
    }, 240_000);

it('the page and the command line select the same pre-shortened 0-wakeup clock and defer Coordinated Sources', async () => {
    const config = ConfigSchema.parse(JSON.parse(chemicalSample));
    const { results: [messages], selections: [page] } = await generate(config, core_assets);
    const task_replies = (messages as TaskCompletedResponse[]).filter(message => message.type === 'task-completed');
    expect(task_replies.some(message => message.taskId === 'per-branch')).toBe(false);
    const posted = selectedClockView(task_replies.filter(message => message.taskId === 'pre-tighten'), page);
    const cli = await selectedOnCommandLine(config);
    expect(page).toMatchObject(cli.listed);
    expect(posted).toMatchObject({ id: 'time_study_windows', clockWindows: cli.windows });
}, 240_000);
