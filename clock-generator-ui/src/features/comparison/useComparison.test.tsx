// @vitest-environment happy-dom
import { answerPlan, config, flush, generate, initialize, latest, selectionClock, workers, type WorkerTransport } from '@/test/simulationWorkerHarness';
import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClockAlternativeContext } from 'clock-generator/browser';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import type { TaskCompletedResponse } from '@/worker/types';
import { CHECK_TEXT } from '@/utils/checkThenGenerate';
import { createSimulationWorker } from '@/worker/engineClient';
import { useComparison } from './useComparison';

let hook: ReturnType<typeof useComparison>;
let now = 0;
/** How many workers were running when each worker was made */
let running_at_start: number[];

function Probe({ onRender }: { onRender: (it: ReturnType<typeof useComparison>) => void }) {
    const comparison = useComparison();
    onRender(comparison);
    return comparison.runner;
}

/** A Stable clock with its wakeups; `patch` changes its ranking, and `more` the rest */
function clock(id: string, wake_ups: number | null, patch: Partial<ClockAlternativeView['ranking']> = {}, more: Partial<ClockAlternativeView> = {}): ClockAlternativeView {
    const base = selectionClock(id, wake_ups ?? 0);
    return { ...base, ranking: { ...base.ranking, wake_ups_per_minute: wake_ups, ...patch },
        assessment: { ...base.assessment, wake_ups_per_minute: wake_ups, signals_per_minute: 12 }, insights: [], ...more } as ClockAlternativeView;
}
const unstable = (id: string) => clock(id, 5, { meets_target_rate: false, rate_off_target: -0.5 }, { verdict: 'unstable' });
/** With what the longer last check reads of it */
const checkable = (id: string, wake_ups: number) => clock(id, wake_ups, {}, { finished: { id } as unknown as ClockAlternativeView['finished'] });

const running = () => workers.filter(it => it.terminate.mock.calls.length === 0);
const last = () => workers.at(-1)!;

async function start() {
    act(() => { void hook.compare(config); });
    await flush();
    last().send({ type: 'initialized' });
    await flush();
}
/** Starts a comparison and lets the check pass, up to the run of the generator. Gives the workers of its pool. */
async function startGenerator(): Promise<WorkerTransport[]> {
    await start();
    const before = workers.length;
    last().send({ type: 'validated', requestId: 1, validation: {} as never });
    await flush();
    const pool = workers.slice(before);
    pool.forEach(it => it.send({ type: 'initialized' }));
    await flush();
    return pool;
}
/** Ends the run of the generator with one clock, and starts Backward Scheduling */
async function startBackwardScheduling(made: ClockAlternativeView, context = {} as ClockAlternativeContext) {
    const pool = await startGenerator();
    now += 1000;
    answerPlan([], { signature: 'own', alternatives: [made] }, { planner: pool[0], context });
    await flush();
    last().send({ type: 'initialized' });
    await flush();
    return last();
}
const send = (clocks: ClockAlternativeView[]) => clocks.forEach(it => {
    now += 100;
    last().send({ type: 'backward-scheduling-clocks', runId: 1, run: { signature: it.id, alternatives: [it] } });
});
async function complete(refusal: string | null = null) {
    last().send({ type: 'backward-scheduling-completed', runId: 1, refusal });
    await flush();
}
async function compareClocks(generator: ClockAlternativeView, backward_scheduling: ClockAlternativeView[], context?: ClockAlternativeContext) {
    await startBackwardScheduling(generator, context);
    send(backward_scheduling);
    await complete();
}
async function answerCheck(check: TaskCompletedResponse['check']) {
    now += 100;
    last().send({ type: 'task-completed', runId: 1, taskId: 'check-selected', run: null, check });
    await flush();
}
const falls_short: TaskCompletedResponse['check'] = { answer: 'falls_short', loss: {
    start: 'judged', clock_tick: 0, output_items_per_window_cycle: 1, expected_output_items: 2, items_per_second: 0.5, rate_off_target: -0.5 } };

beforeEach(() => {
    now = 5000;
    running_at_start = [];
    const create = vi.mocked(createSimulationWorker).getMockImplementation()!;
    vi.mocked(createSimulationWorker).mockImplementation(() => {
        running_at_start.push(running().length);
        return create();
    });
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    render(<Probe onRender={it => { hook = it; }} />);
});

describe('a comparison', () => {
    it('gives the same six figures for both runs, each on new workers that end before the next run', async () => {
        const pool = await startGenerator();
        const [check_worker] = workers;
        expect(check_worker.terminate).toHaveBeenCalled();
        expect(pool.length).toBeGreaterThan(0);
        expect(hook.comparison).toMatchObject({ state: 'running', generator: { state: 'running', started_at: 5000 }, backward_scheduling: { state: 'waiting' } });
        now += 1000;
        // the run of the generator leaves this strategy to the second run
        const last_step = { id: 'backward-scheduling', label: 'Backward Scheduling', only_when_needed: false, runs_last: true as const };
        answerPlan([last_step], { signature: 'own', alternatives: [clock('own', 90)] }, { planner: pool[0] });
        await flush();
        expect(running()).toEqual([last()]);
        expect(pool).not.toContain(last());
        expect(running_at_start.at(-1)).toBe(0);
        now += 70;
        last().send({ type: 'initialized' });
        await flush();
        send([unstable('first'), clock('second', 40), clock('third', 50)]);
        expect(hook.comparison.backward_scheduling).toMatchObject({ state: 'running', first_stable_ms: 200, total_ms: null });
        await complete();

        const best = { status: { kind: 'stable' }, signals_per_minute: 12, recovery: { kind: 'yes' } };
        expect(hook.comparison).toMatchObject({
            state: 'done', better: 'backward_scheduling', error: null,
            generator: { state: 'done', first_stable_ms: 1000, total_ms: 1000, best: { ...best, wake_ups_per_minute: 90 } },
            backward_scheduling: { state: 'done', first_stable_ms: 200, total_ms: 300, reason: null, best: { ...best, wake_ups_per_minute: 40 } },
        });
        expect(running()).toEqual([]);
    });

    it("leaves the page's own results and workers as they are", async () => {
        await initialize();
        const page_workers = running();
        generate();
        answerPlan([], { signature: 'page', alternatives: [clock('page', 70)] }, { planner: page_workers[0] });
        const { alternatives, generated_for, selected_alternative_index } = latest();
        expect(alternatives).toHaveLength(1);
        await compareClocks(clock('own', 90), [clock('second', 40)]);
        expect(hook.comparison.state).toBe('done');
        expect(latest().alternatives).toBe(alternatives);
        expect(latest()).toMatchObject({ generated_for, selected_alternative_index, is_running: false, error: null });
        expect(running()).toEqual(page_workers);
    });

    it('starts no run where the check refuses the build', async () => {
        await start();
        last().send({ type: 'validation-failed', requestId: 1, message: 'Machine 1 has no recipe.' });
        await flush();
        expect(hook.comparison).toMatchObject({ state: 'refused', error: 'Machine 1 has no recipe.', generator: { state: 'waiting' } });
        expect(running()).toEqual([]);
    });
});

describe('the figures and the better clock', () => {
    it('say why Backward Scheduling made no clock', async () => {
        await startBackwardScheduling(clock('own', 90));
        await complete('No period gives whole hands.');
        expect(hook.comparison).toMatchObject({ better: 'generator',
            backward_scheduling: { state: 'done', first_stable_ms: null, best: null, reason: 'No period gives whole hands.' } });
    });

    it('name no better clock where neither is Stable, also with the verdict stable', async () => {
        const over = clock('over', 10, { meets_target_rate: false, stable_above_target: true, rate_off_target: 0.5 });
        expect(over.verdict).toBe('stable');
        await compareClocks(unstable('own'), [over]);
        expect(hook.comparison).toMatchObject({ better: 'none', generator: { first_stable_ms: null },
            backward_scheduling: { first_stable_ms: null, best: { status: { kind: 'overproduces' } } } });
    });

    it('rank a clock whose wakeups were not counted after one with a count', async () => {
        await compareClocks(clock('own', 900), [clock('second', null)]);
        expect(hook.comparison).toMatchObject({ better: 'generator', backward_scheduling: { best: { wake_ups_per_minute: null } } });
    });

    it('call it a tie where the ranking finds no difference', async () => {
        await compareClocks(clock('own', 40), [clock('second', 40)]);
        expect(hook.comparison.better).toBe('tie');
    });

    it('put a clock that keeps to the output wait of the generation first', async () => {
        const context = { output_swing_pass: { wait: 600, limit: { through_count: 4, wait: 600, swing_ticks: 1200, placement: {} } } } as unknown as ClockAlternativeContext;
        const waits = (it: ClockAlternativeView, judged_output_wait: number) => ({ ...it, judged_output_wait });
        await compareClocks(waits(clock('own', 90), 600), [waits(clock('late', 10), 900), waits(clock('in-time', 95), 300)], context);
        expect(hook.comparison).toMatchObject({ better: 'generator', backward_scheduling: { best: { wake_ups_per_minute: 95 } } });
    });
});

describe('the longer last check of the best clock', () => {
    const compareChecked = () => compareClocks(clock('own', 90), [checkable('best', 10), checkable('next', 20)]);
    const checked = () => last().requests('check-selected').map(it => it.clock);

    it.each(['holds', 'none'] as const)('keeps it where the answer is "%s", inside the total time', async answer => {
        await compareChecked();
        expect(hook.comparison.state).toBe('running');
        await answerCheck({ answer });
        expect(checked()).toEqual([{ id: 'best' }]);
        expect(hook.comparison.backward_scheduling).toMatchObject({ state: 'done', first_stable_ms: 100, total_ms: 300, best: { wake_ups_per_minute: 10 } });
    });

    it('goes on to the next clock where it falls short, whose time does not count', async () => {
        await compareChecked();
        await answerCheck(falls_short);
        await answerCheck({ answer: 'holds' });
        expect(checked()).toEqual([{ id: 'best' }, { id: 'next' }]);
        expect(hook.comparison.backward_scheduling).toMatchObject({ state: 'done', first_stable_ms: 200, total_ms: 400, best: { wake_ups_per_minute: 20 } });
    });

    it('leaves no stable clock where all fall short', async () => {
        await compareChecked();
        await answerCheck(falls_short);
        await answerCheck(falls_short);
        expect(checked()).toHaveLength(2);
        expect(hook.comparison).toMatchObject({ state: 'done', better: 'generator',
            backward_scheduling: { first_stable_ms: null, best: { status: { kind: 'underproduces' } } } });
    });
});

describe('a clock with its close windows merged', () => {
    const sendMerged = () => {
        now += 100;
        last().send({ type: 'backward-scheduling-clocks', runId: 1, run: { signature: 'best', alternatives: [checkable('plain', 10)], merged_windows: { 0: checkable('merged', 4) } } });
    };
    const checked = () => last().requests('check-selected').map(it => it.clock);

    it('is checked and compared in the place of the clock it replaces', async () => {
        await startBackwardScheduling(clock('own', 7));
        sendMerged();
        await complete();
        await answerCheck({ answer: 'holds' });
        expect(checked()).toEqual([{ id: 'merged' }]);
        expect(hook.comparison).toMatchObject({ better: 'backward_scheduling', backward_scheduling: { first_stable_ms: 100, best: { wake_ups_per_minute: 4 } } });
    });

    it('gives its place back where it falls short', async () => {
        await startBackwardScheduling(clock('own', 7));
        sendMerged();
        await complete();
        await answerCheck(falls_short);
        await answerCheck({ answer: 'holds' });
        expect(checked()).toEqual([{ id: 'merged' }, { id: 'plain' }]);
        expect(hook.comparison).toMatchObject({ better: 'generator', backward_scheduling: { first_stable_ms: 200, best: { wake_ups_per_minute: 10 } } });
    });
});

describe('the first stable clock of the generator', () => {
    it.each([['another schedule', 'late', 500], ['the same schedule', 'early', 100]])('counts from when it was shown, where a second pass gives its ID to %s', async (_, output_binding, first_stable_ms) => {
        const pool = await startGenerator();
        const made = (binding: string) => ({ signature: binding, alternatives: [clock('own', 10, {}, { output_binding: binding, judged_output_wait: 300 })] });
        const passAt = (wait: number) => ({ output_swing_pass: { wait, limit: { through_count: 4, wait, swing_ticks: 1200, placement: {} } } }) as unknown as ClockAlternativeContext;
        now += 100;
        answerPlan([], made('early'), { planner: pool[0], context: passAt(0) });
        await flush();
        expect(hook.comparison.generator).toMatchObject({ state: 'running', first_stable_ms: 100 });
        now += 400;
        answerPlan([], made(output_binding), { planner: pool.find(it => it.requests('plan').some(request => request.outputSwingWait === 300))!, context: passAt(300) });
        await flush();
        expect(hook.comparison.generator).toMatchObject({ state: 'done', first_stable_ms, total_ms: 500 });
    });
});

describe('a run that does not end', () => {
    it('fails with the error of the generator', async () => {
        const pool = await startGenerator();
        pool[0].send({ type: 'error', runId: pool[0].requests('plan')[0].runId, message: 'The plan broke.' });
        await flush();
        expect(hook.comparison).toMatchObject({ state: 'failed', error: 'The plan broke.', better: null, generator: { state: 'failed', best: null }, backward_scheduling: { state: 'waiting' } });
        expect(running()).toEqual([]);
    });

    it('fails with an error or a crash of Backward Scheduling, not with a reason of the strategy', async () => {
        const failed = { state: 'failed', better: null, generator: { state: 'done' }, backward_scheduling: { state: 'failed', best: null, reason: null } };
        (await startBackwardScheduling(clock('own', 90))).send({ type: 'error', runId: 1, message: 'It broke.' });
        await flush();
        expect(hook.comparison).toMatchObject({ ...failed, error: 'It broke.' });
        (await startBackwardScheduling(clock('own', 90))).crash();
        await flush();
        expect(hook.comparison).toMatchObject({ ...failed, error: CHECK_TEXT.generationCrashed });
        expect(running()).toEqual([]);
    });

    it('is cancelled in the run of the generator and leaves no worker', async () => {
        await startGenerator();
        now += 400;
        act(() => hook.cancel());
        await flush();
        expect(hook.comparison).toMatchObject({ state: 'cancelled', error: null, better: null, generator: { state: 'cancelled', total_ms: 400 }, backward_scheduling: { state: 'waiting' } });
        expect(running()).toEqual([]);
    });

    it('is cancelled in the run of Backward Scheduling, leaves no worker and keeps what is known', async () => {
        const worker = await startBackwardScheduling(clock('own', 90));
        send([clock('second', 40)]);
        now += 400;
        act(() => hook.cancel());
        // a late answer changes nothing
        worker.send({ type: 'backward-scheduling-completed', runId: 1, refusal: null });
        await flush();
        expect(hook.comparison).toMatchObject({ state: 'cancelled', better: null, generator: { state: 'done', total_ms: 1000 },
            backward_scheduling: { state: 'cancelled', first_stable_ms: 100, total_ms: 500, best: null } });
        expect(running()).toEqual([]);
        act(() => hook.clear());
        expect(hook.comparison.state).toBe('ready');
    });
});
