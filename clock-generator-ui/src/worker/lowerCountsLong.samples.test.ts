import stoneBrickSample from 'clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.json?raw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigSchema } from 'clock-generator/browser';
import { generate } from '../test/coreGeneration';
import { core_assets as core } from '../test/coreWasm';
import { generateOnNode, selectedClockView } from '../test/lowerCounts';
import type { PlannedResponse, PrimaryCompletedResponse, TaskCompletedResponse } from './types';

afterEach(() => { vi.unstubAllGlobals(); });

describe('shortest lower swing counts first parity against Node on the same WebAssembly core', () => {
    const stone_initial_ids = [24, 16, 12, 8, 6, 4, 2, 1].map(count => `swings-${count}`);
    const stone_deferred_ids = [
        100, 96, 92, 88, 84, 80, 76, 74, 72, 70, 68, 66, 64, 62, 60, 58, 56, 54,
        52, 50, 48, 46, 44, 42, 40, 38, 37, 36, 35, 34, 33, 32, 31, 30, 29, 28,
        27, 26, 25, 23, 22, 21, 20, 19, 18, 17, 15, 14, 13, 11, 10, 9, 7,
    ].map(count => `swings-${count}`);
    const stone_expected_listed = [
        'takt_batches_observed',
        'takt_batches_observed_swings_24',
        'takt_batches_observed_swings_16',
        'takt_batches_observed_swings_12',
        'takt_batches_observed_swings_8',
        'takt_batches_observed_swings_6',
        'takt_batches_observed_swings_4',
        'takt_batches_observed_swings_2',
        'takt_batches_observed_swings_1',
        'coordinated_sources',
        'backward_scheduling',
        'backward_scheduling_2',
        'backward_scheduling_3',
        'backward_scheduling_4',
    ];

    function notMadeIdsOf(generation: unknown[]): string[] {
        const responses = generation.slice(0, -1) as (PlannedResponse | PrimaryCompletedResponse | TaskCompletedResponse)[];
        const ids = responses.flatMap(response =>
            response.type === 'primary-completed' || response.type === 'task-completed'
                ? (response.notMade ?? []).map(entry => entry.id)
                : [],
        );
        return [...new Set(ids)].sort();
    }

    it('matches Node on a long lower-count list (Stone brick half drill belt)', async () => {
        const config = ConfigSchema.parse(JSON.parse(stoneBrickSample));
        const tasks: string[] = [];
        const { results, listed, clocks, selections: [selected] } = await generate(config, core, 1, undefined, request => tasks.push(request.taskId));
        const cli = await generateOnNode(() => import('clock-generator/browser'), config);
        const summary = results[0].at(-1) as { selected: string | null; order: string[] };
        const cli_selected = cli.alternatives[cli.selected_index];
        const worker_selected = selectedClockView(results[0], selected);

        expect(summary.selected).toBe(cli_selected.id);
        expect(worker_selected.clockWindows).toEqual(cli_selected.result.clock_windows);
        expect(worker_selected.assessment.wake_ups_per_minute).toBe(cli_selected.assessment.wake_ups_per_minute);
        const composed = selectedClockView(results[0], clocks[0].find(it => it.id === 'coordinated_sources'));
        // half from the machine the ore inserter puts into, half from the belt it waits at
        expect(composed.assessment.wake_ups_per_minute).toBe(2.3076923076923075);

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
});
