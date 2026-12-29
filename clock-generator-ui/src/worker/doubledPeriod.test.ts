import { afterEach, expect, it, vi } from 'vitest';
import { wagonOfTwoItems } from 'clock-generator/test-data';
import { generate } from '@/test/coreGeneration';
import { core_assets } from '@/test/coreWasm';
import { selectedClockView } from '@/test/lowerCounts';
import { withCoreBackend } from '@/test/simulationWorker';
import type { TaskCompletedResponse } from './types';

afterEach(() => { vi.unstubAllGlobals(); });

// One worker request makes the clock, and another one shortens it with only what the first posted
it('the page and the command line select the same shortened clock on twice the period, in the same list', async () => {
    const config = wagonOfTwoItems();
    const { results: [messages], selections: [page], listed: [listed], taken_neighbours: [taken] } = await generate(config, core_assets);
    const cli = await withCoreBackend(() => import('clock-generator/browser'), engine => {
        const { alternatives, selected_index } = engine.generateClockAlternatives(config, { logger: { log() {}, warn() {}, error() {}, debug() {} } });
        const clock = alternatives[selected_index];
        return { listed: { id: clock.id, label: clock.label, verdict: clock.verdict, ranking: clock.ranking,
            blueprintString: engine.encodeBlueprintFileBrowser(engine.blueprintFileFor(clock.result)) },
            windows: clock.result.clock_windows, description: clock.description, ids: alternatives.map(it => it.id) };
    });
    expect(cli.listed.ranking.wake_ups_per_minute).toBeCloseTo(1.924, 3);
    expect(page).toMatchObject(cli.listed);
    expect(listed).toEqual(cli.ids);
    const reply = (messages as TaskCompletedResponse[]).find(message => message.taskId === 'neighbour-clocks')!;
    const posted = selectedClockView([{ ...reply, neighbours: [reply.neighbours![taken!]] }], page);
    expect(posted).toMatchObject({ clockWindows: cli.windows, description: cli.description });
}, 240_000);
