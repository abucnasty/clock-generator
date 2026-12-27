import militarySample from 'clock-generator/resources/config-samples/science/military/military-240.json?raw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigSchema } from 'clock-generator/browser';
import { generate } from '../test/coreGeneration';
import { core_assets as core } from '../test/coreWasm';
import { generateOnNode, selectedClockView } from '../test/lowerCounts';
import type { PlannedResponse, WorkerResponse } from './types';

afterEach(() => { vi.unstubAllGlobals(); });

describe('shortest lower swing counts first parity against Node on the same WebAssembly core', () => {
    it('matches Node on a short lower-count list (Military 240) with no deferred lower counts', async () => {
        const config = ConfigSchema.parse(JSON.parse(militarySample));
        const tasks: string[] = [];
        const { results, listed, taken_neighbours: [taken] } = await generate(config, core, 1, undefined, request => tasks.push(request.taskId));
        const planned = (results[0] as WorkerResponse[]).find((response): response is PlannedResponse => response.type === 'planned')!;
        expect(planned.tasks.some(task => task.deferred_lower_swings === true)).toBe(false);
        expect(tasks).toContain('swings-1');

        const cli = await generateOnNode(() => import('clock-generator/browser'), config);
        const summary = results[0].at(-1) as { selected: string | null; order: string[] };
        const cli_selected = cli.alternatives[cli.selected_index];
        const worker_selected = selectedClockView(results[0], summary.selected!, taken);

        expect(summary.selected).toBe(cli_selected.id);
        expect(worker_selected.clockWindows).toEqual(cli_selected.result.clock_windows);
        expect(worker_selected.assessment.wake_ups_per_minute).toBe(cli_selected.assessment.wake_ups_per_minute);
        expect(listed[0]).toEqual(cli.alternatives.map(it => it.id));
        expect(summary.order).toEqual(cli.order.map(index => cli.alternatives[index].id));
    }, 900_000);
});
