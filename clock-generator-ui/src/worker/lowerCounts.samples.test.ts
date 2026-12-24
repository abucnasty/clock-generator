import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import militarySample from 'clock-generator/resources/config-samples/science/military/military-240.json?raw';
import stoneBrickSample from 'clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.json?raw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigSchema, type Config } from 'clock-generator/browser';
import { generate } from '../test/coreGeneration';
import { core_assets as core } from '../test/coreWasm';
import { openCoreJob } from './coreSession';
import type { PlannedResponse, PrimaryCompletedResponse, TaskCompletedResponse, WorkerResponse } from './types';
import type { ClockAlternativeRunView, ClockAlternativeView } from './resultTypes';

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

    /** The page's tasks check every clock to its end; with `check_every_clock` the engine's generation does so too */
    async function generateOnNode(config: Config, check_every_clock?: true) {
        const engine = await import('clock-generator/browser');
        const job = openCoreJob(core.module, factorioData);
        engine.installRunBackend({ core: job, periodic_stock: true });
        try {
            return engine.generateClockAlternatives(config, { ...(check_every_clock && { check_every_clock }), logger: { log() {}, warn() {}, error() {}, debug() {} } });
        } finally {
            engine.installRunBackend(undefined);
            job.close();
        }
    }

    /** The generation that stops at beaten clocks selects the same clock */
    async function expectSameSelection(config: Config, selected: { id: string; result: { clock_windows: unknown } }) {
        const ordinary = await generateOnNode(config);
        const ordinary_selected = ordinary.alternatives[ordinary.selected_index];
        expect(ordinary_selected.id).toBe(selected.id);
        expect(ordinary_selected.result.clock_windows).toEqual(selected.result.clock_windows);
    }

    it('matches Node on a long lower-count list (Stone brick half drill belt)', async () => {
        const config = ConfigSchema.parse(JSON.parse(stoneBrickSample));
        const tasks: string[] = [];
        const { results, listed } = await generate(config, core, 1, undefined, request => tasks.push(request.taskId));
        const cli = await generateOnNode(config, true);
        const summary = results[0].at(-1) as { selected: string | null; order: string[] };
        const cli_selected = cli.alternatives[cli.selected_index];
        const worker_selected = selectedClockView(results[0], summary.selected!);

        expect(summary.selected).toBe(cli_selected.id);
        expect(summary.selected).toBe('coordinated_sources');
        expect(worker_selected.clockWindows).toEqual(cli_selected.result.clock_windows);
        expect(worker_selected.assessment.wake_ups_per_minute).toBe(cli_selected.assessment.wake_ups_per_minute);
        await expectSameSelection(config, cli_selected);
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

        const cli = await generateOnNode(config, true);
        const summary = results[0].at(-1) as { selected: string | null; order: string[] };
        const cli_selected = cli.alternatives[cli.selected_index];
        const worker_selected = selectedClockView(results[0], summary.selected!);

        expect(summary.selected).toBe(cli_selected.id);
        expect(worker_selected.clockWindows).toEqual(cli_selected.result.clock_windows);
        expect(worker_selected.assessment.wake_ups_per_minute).toBe(cli_selected.assessment.wake_ups_per_minute);
        await expectSameSelection(config, cli_selected);
        expect(listed[0]).toEqual(cli.alternatives.map(it => it.id));
        expect(summary.order).toEqual(cli.order.map(index => cli.alternatives[index].id));
    }, 900_000);
});
