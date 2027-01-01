// @vitest-environment happy-dom
import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClockAlternativeContext, ClockAlternativeTask, ConfigValidation } from 'clock-generator/browser';
import { CHECK_SELECTED_MAKER, type RatedClockLoss, type SelectedClockCheck } from 'clock-generator/light';
import { proof } from '@/test/proofFixture';
import {
    answerPlan,
    call,
    config,
    cores,
    finishTask,
    flush,
    generate,
    initialize,
    latest,
    selectionClock,
    workers,
    type WorkerTransport,
} from '@/test/simulationWorkerHarness';
import { CHECK_TEXT, type CheckOutcome } from '@/utils/checkThenGenerate';
import type { CoreTaskCounts } from '@/worker/coreTally';
import { CORE_LOG_PREFIX } from '@/worker/coreTally';
import type { ClockAlternativeView } from '@/worker/resultTypes';

const task = (id: string, extra: Partial<ClockAlternativeTask> = {}): ClockAlternativeTask => ({
    id,
    label: id,
    only_when_needed: false,
    ...extra,
});

const finishedClockOf = (id: string, wake_ups: number, extra: Partial<ClockAlternativeView> = {}): ClockAlternativeView => ({
    ...selectionClock(id, wake_ups),
    finished: {
        clock_windows: { 'inserter:1': [{ start: 0, end: 10 }] },
        window_cycle_ticks: 60,
        counter: { ticks: 60, scale: 1 },
        expected_output_items: 10,
        swings: {},
        wired_inserters: [1],
        planned: { terminal_swing_count: wake_ups },
    },
    ...extra,
});

const proofClockOf = (id: string, wake_ups: number) => {
    const base = selectionClock(id, wake_ups);
    return {
        ...base,
        proofIdentity: { id, clock_sha256: `${id}-sha` },
        assessment: {
            ...base.assessment,
            proof_ledger: [
                { part: 'long_run', status: 'sampled', window_cycles: 4 },
                { part: 'recovery', loss: 'none', plan_index: 0, status: 'sampled', window_cycles: 40 },
            ] as const,
        },
    };
};

const workOf = (steps: number) => ({ steps, unknown: false, calls: 1, members: 1, credits: 0, hits: 0 });

const countsOf = (prepare: number, warm_up: number, judged: number, task_ms: number): CoreTaskCounts => ({
    session: true,
    answered: 1,
    answered_by: { run: 1 },
    panics: 0,
    core_ms: task_ms,
    task_ms,
    open_ms: 5,
    memory_bytes: 16 * 1024 * 1024,
    ticks: { prepare, warm_up, judged },
});

const liveWorkers = () => workers.filter(worker => worker.terminate.mock.calls.length === 0);
const stoppedWorkers = () => workers.filter(worker => worker.terminate.mock.calls.length > 0);
const workerOfTask = (run_id: number, task_id: string): WorkerTransport =>
    workers.find(worker => worker.requests('task').some(request => request.runId === run_id && request.taskId === task_id))!;
const plannerOf = (run_id?: number): WorkerTransport =>
    workers.filter(worker => worker.requests('plan').some(request => run_id === undefined || request.runId === run_id)).at(-1)!;
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

const pass0 = {
    wait: 0,
    limit: { through_count: 1, wait: 10, swing_ticks: 10, placement: 'output' as const },
    remaining: [10],
};

function passContext(output_swing_pass: typeof pass0): ClockAlternativeContext {
    return ({ swings: 6, primary_stable: false, window_cycle_ticks: 100, output_swing_pass }) as unknown as ClockAlternativeContext;
}

beforeEach(() => {
    vi.useFakeTimers();
    cores(7); // workerPoolSize() === 6
});

afterEach(() => {
    vi.useRealTimers();
});

describe('idle worker stopping in long generations', () => {
    it('stops no worker in the first 2 seconds, then stops all idle workers without a new reply while keeping busy ones', async () => {
        await initialize();
        expect(workers).toHaveLength(6);

        generate(config);
        const run_id = answerPlan([task('fast'), task('slow')], { signature: 'primary', alternatives: [selectionClock('primary', 20)] });
        const slow_worker = workerOfTask(run_id, 'slow');

        // Finish `fast` at 1,500 ms so 5 workers are idle and 1 (`slow`) is busy.
        advance(1500);
        finishTask(run_id, 'fast', null);

        // Just before 2,000 ms, no worker has been stopped.
        advance(499);
        expect(stoppedWorkers()).toHaveLength(0);
        expect(liveWorkers()).toHaveLength(6);

        // At 2,000 ms, with no new worker reply arriving, all 5 idle workers stop and `slow` keeps running.
        advance(1);
        expect(stoppedWorkers()).toHaveLength(5);
        expect(liveWorkers()).toEqual([slow_worker]);

        finishTask(run_id, 'slow', null);
        expect(latest().is_running).toBe(false);
        // Only the last live worker receives `core-end` before ending; already-stopped idle workers receive none.
        expect(slow_worker.requests('core-end')).toHaveLength(1);
        for (const worker of workers) {
            if (worker !== slow_worker) expect(worker.requests('core-end')).toEqual([]);
        }
        expect(liveWorkers()).toHaveLength(0);
    });

    it('stops no worker when a generation finishes within 2 seconds and clears its timer', async () => {
        await initialize();
        generate(config);
        const run_id = answerPlan([task('quick')], { signature: 'primary', alternatives: [selectionClock('primary', 10)] });
        advance(1000);
        finishTask(run_id, 'quick', null);
        expect(latest().is_running).toBe(false);

        advance(5000);
        expect(stoppedWorkers()).toHaveLength(0);
        expect(liveWorkers()).toHaveLength(6);
    });

    it('restarts workers for waiting steps, gives a second output pass and the next generation up to six, and never refills after completion', async () => {
        await initialize();
        const unqualifying: ClockAlternativeView = {
            ...selectionClock('unqual', 90),
            verdict: 'unstable',
            judged_output_wait: 10,
            ranking: { ...selectionClock('unqual', 90).ranking, meets_target_rate: false, holds_expected_output: false },
        };

        generate(config);
        const run_id = answerPlan([task('t1')], { signature: 'primary-0', alternatives: [unqualifying] }, {
            context: passContext(pass0),
        });
        const pass1_worker = workerOfTask(run_id, 't1');

        // Pass 1 runs past 2 seconds so the 5 idle workers are stopped.
        advance(2000);
        expect(liveWorkers()).toEqual([pass1_worker]);

        // Pass 1 finishes without qualifying -> triggers pass 2 (`next-pass`).
        finishTask(run_id, 't1', { signature: 't1-0', alternatives: [unqualifying] });
        const pass2_plans = workers.flatMap(worker => worker.requests('plan').filter(request => request.runId === run_id));
        expect(pass2_plans).toHaveLength(2);
        const pass2_planner = workers.find(worker => worker.requests('plan').includes(pass2_plans[1]))!;

        // Pass 2 plans 5 parallel tasks -> waiting steps start 5 workers so all 6 run in parallel.
        const pass2_tasks = [task('p1'), task('p2'), task('p3'), task('p4'), task('p5')];
        pass2_planner.send({
            type: 'planned',
            runId: run_id,
            primarySignature: 'primary-1',
            context: passContext({ ...pass0, wait: 10, remaining: [] }),
            assumptions: { startDependenceRequested: false },
            tasks: pass2_tasks,
        });
        expect(liveWorkers()).toHaveLength(6);
        for (const worker of liveWorkers()) worker.send({ type: 'initialized' });

        pass2_planner.send({ type: 'primary-completed', runId: run_id, primary: { signature: 'primary-1', alternatives: [{ ...selectionClock('good', 5), insights: [], judged_output_wait: 10 }] } });
        for (const item of pass2_tasks) finishTask(run_id, item.id, null);
        expect(latest().is_running).toBe(false);

        // After the long generation finishes, places are not filled up again.
        expect(liveWorkers()).toHaveLength(0);

        // The next generation gets up to six workers again.
        generate(config);
        expect(liveWorkers()).toHaveLength(6);
        for (const worker of liveWorkers()) worker.send({ type: 'initialized' });
        const next_id = answerPlan(
            [task('n1'), task('n2'), task('n3'), task('n4'), task('n5')],
            { signature: 'next-primary', alternatives: [selectionClock('next', 5)] },
            { planner: plannerOf() },
        );
        expect(liveWorkers()).toHaveLength(6);
        for (const id of ['n1', 'n2', 'n3', 'n4', 'n5']) finishTask(next_id, id, null);
        expect(latest().is_running).toBe(false);
    });

    it('stops other workers while the last step runs long and still runs check-selected afterwards', async () => {
        await initialize();
        generate(config);
        const last_task = task('backward', { runs_last: true });
        const run_id = answerPlan([task('early'), last_task], { signature: 'primary', alternatives: [selectionClock('primary', 20)] });

        // Ordinary step finishes quickly, then `backward` (the last step) starts and runs past 2 seconds.
        finishTask(run_id, 'early', null);
        const last_worker = workerOfTask(run_id, 'backward');
        expect(last_worker).toBeDefined();
        advance(2000);
        expect(liveWorkers()).toEqual([last_worker]);

        // `backward` produces a better finished clock -> `check-selected` runs after it and gets a worker.
        finishTask(run_id, 'backward', { signature: 'backward', alternatives: [finishedClockOf('winner', 10)] });
        const check_worker = workers.find(worker => worker.requests('check-selected').some(request => request.runId === run_id));
        expect(check_worker).toBeDefined();
        const req = check_worker!.requests('check-selected').find(request => request.runId === run_id)!;
        check_worker!.send({
            type: 'task-completed',
            runId: run_id,
            taskId: CHECK_SELECTED_MAKER,
            run: null,
            check: { answer: 'holds' } satisfies SelectedClockCheck<RatedClockLoss>,
            ticket: req.ticket,
        });
        expect(latest().is_running).toBe(false);
        const winner = latest().alternatives.find(clock => clock.id === 'winner');
        expect(winner?.longer_check).toEqual({ answer: 'holds' });
    });

    it('starts a new worker for check-selected after the last step when no idle worker is left', async () => {
        await initialize();
        generate(config);
        const last_task = task('backward', { runs_last: true });
        const run_id = answerPlan([last_task], { signature: 'primary', alternatives: [selectionClock('primary', 20)] });
        const last_worker = workerOfTask(run_id, 'backward');
        expect(last_worker).toBeDefined();

        // While `backward` runs past 2 s, all other 5 workers stop.
        advance(2000);
        expect(liveWorkers()).toEqual([last_worker]);

        // `workers[0]` planned and was the most recently released idle worker, so LIFO dispatch gives it `backward`.
        // Holding a build check on `workers[0]` keeps it busy after `backward` ends so no idle worker remains.
        expect(last_worker).toBe(workers[0]);
        const check_promise = call(hook => hook.validate(config));
        expect(last_worker.requests('validate')).toHaveLength(1);
        expect(liveWorkers()).toEqual([last_worker]);

        // When `backward` finishes on `last_worker`, `last_worker` is still busy with `validate`, so NO worker is idle:
        // `check-selected` starts a brand-new worker from a free place.
        const workers_before = workers.length;
        finishTask(run_id, 'backward', { signature: 'backward', alternatives: [finishedClockOf('winner', 10)] });
        expect(workers.length).toBe(workers_before + 1);
        const check_selected_worker = workers.at(-1)!;
        expect(check_selected_worker).not.toBe(last_worker);
        expect(check_selected_worker.requests('check-selected')).toHaveLength(1);
        check_selected_worker.send({ type: 'initialized' });
        const req = check_selected_worker.requests('check-selected')[0];
        check_selected_worker.send({
            type: 'task-completed',
            runId: run_id,
            taskId: CHECK_SELECTED_MAKER,
            run: null,
            check: { answer: 'holds' },
            ticket: req.ticket,
        });
        expect(latest().is_running).toBe(false);
        expect(latest().alternatives.find(clock => clock.id === 'winner')?.longer_check).toEqual({ answer: 'holds' });

        last_worker.send({ type: 'validated', requestId: last_worker.requests('validate')[0].requestId, validation: {} as ConfigValidation });
        expect((await check_promise).kind).toBe('valid');
    });

    it('keeps only workers that own a listed proof candidate during Search deeper, stops other idle workers, and answers the proof', async () => {
        await initialize();
        const primary_clock = proofClockOf('other', 20);
        const best_clock = proofClockOf('best', 10);

        generate(config, true); // Search deeper -> proofRequested === true
        const planner = plannerOf();
        const run_id = answerPlan([task('empty'), task('winner'), task('slow')], { signature: 'primary', alternatives: [primary_clock] }, { planner });
        const empty_worker = workerOfTask(run_id, 'empty');
        const winner_worker = workerOfTask(run_id, 'winner');
        const slow_worker = workerOfTask(run_id, 'slow');

        // `empty` produces no clocks; `winner` produces `best` (on the list); `slow` stays busy past 2 seconds.
        finishTask(run_id, 'empty', null);
        finishTask(run_id, 'winner', { signature: 'best', alternatives: [best_clock] });

        advance(2000);
        // `empty_worker` and the 2 unused idle workers stop; `planner` (owns `other`), `winner_worker` (owns `best`), and `slow_worker` (busy) stay.
        expect(empty_worker.terminate).toHaveBeenCalledOnce();
        expect(liveWorkers().sort((a, b) => workers.indexOf(a) - workers.indexOf(b))).toEqual(
            [planner, winner_worker, slow_worker].sort((a, b) => workers.indexOf(a) - workers.indexOf(b)),
        );

        // `slow` finishes: `best` wins, so `winner_worker` receives `priced-proof` and non-winning `planner` and `slow_worker` stop.
        finishTask(run_id, 'slow', null);
        expect(latest().is_running).toBe(false);
        expect(winner_worker.requests('priced-proof')).toEqual([{ type: 'priced-proof', runId: run_id, identity: best_clock.proofIdentity }]);
        expect(planner.terminate).toHaveBeenCalledOnce();
        expect(slow_worker.terminate).toHaveBeenCalledOnce();
        expect(liveWorkers()).toEqual([winner_worker]);

        winner_worker.send({ type: 'priced-proof-completed', runId: run_id, identity: best_clock.proofIdentity, proof });
        const best_index = latest().alternatives.findIndex(clock => clock.id === 'best');
        expect(latest().alternatives[best_index].assessment.priced_proof).toEqual(proof.priced_proof);
    });

    it('starts a worker on demand for a build check and a manual longer check after a generation stopped all workers', async () => {
        await initialize();
        const clocks = [finishedClockOf('first', 10), finishedClockOf('second', 20)];
        generate(config);
        const run_id = answerPlan([task('slow')], { signature: 'primary', alternatives: clocks });
        advance(2000);
        finishTask(run_id, 'slow', null);
        const check_selected = workers.find(worker => worker.requests('check-selected').some(request => request.runId === run_id))!;
        const req = check_selected.requests('check-selected').find(request => request.runId === run_id)!;
        check_selected.send({ type: 'task-completed', runId: run_id, taskId: CHECK_SELECTED_MAKER, run: null, check: { answer: 'holds' }, ticket: req.ticket });
        expect(latest().is_running).toBe(false);
        expect(liveWorkers()).toHaveLength(0);

        // Build check starts a worker from a free place.
        const check_promise = call(hook => hook.validate(config));
        expect(liveWorkers()).toHaveLength(1);
        const check_worker = liveWorkers()[0];
        check_worker.send({ type: 'initialized' });
        check_worker.send({ type: 'validated', requestId: check_worker.requests('validate')[0].requestId, validation: {} as ConfigValidation });
        expect((await check_promise).kind).toBe('valid');

        // Start a manual longer check after another long generation leaves all places free.
        generate(config);
        for (const worker of liveWorkers()) worker.send({ type: 'initialized' });
        const run2 = answerPlan([task('slow2')], { signature: 'primary', alternatives: clocks }, { planner: plannerOf() });
        advance(2000);
        finishTask(run2, 'slow2', null);
        const cs2 = workers.find(worker => worker.requests('check-selected').some(request => request.runId === run2))!;
        const req2 = cs2.requests('check-selected').find(request => request.runId === run2)!;
        cs2.send({ type: 'task-completed', runId: run2, taskId: CHECK_SELECTED_MAKER, run: null, check: { answer: 'holds' }, ticket: req2.ticket });
        expect(liveWorkers()).toHaveLength(0);

        call(hook => hook.runLongerCheck(1));
        expect(liveWorkers()).toHaveLength(1);
        const longer_worker = liveWorkers()[0];
        expect(latest().longer_check_run).toMatchObject({ status: 'running', clock_id: 'second' });
        longer_worker.send({ type: 'initialized' });
        const longer_req = longer_worker.requests('longer-check')[0];
        longer_worker.send({ type: 'longer-check-completed', requestId: longer_req.requestId, check: { answer: 'holds' } });
        expect(latest().longer_check_run).toBeNull();
        expect(latest().alternatives[1].longer_check).toEqual({ answer: 'holds' });
    });

    it('handles Cancel, a new generation, a check, and failed starts while a worker is starting without endless waits', async () => {
        const engine_client = await import('@/worker/engineClient');
        await initialize();

        // Helper: leave all 6 places free via a >2s generation.
        const emptyPool = () => {
            generate(config);
            for (const worker of liveWorkers()) worker.send({ type: 'initialized' });
            const id = answerPlan([task('s')], { signature: 'p', alternatives: [selectionClock('p', 10)] }, { planner: plannerOf() });
            advance(2000);
            finishTask(id, 's', null);
            expect(liveWorkers()).toHaveLength(0);
        };

        // 1. Cancel while newly started workers are still starting.
        emptyPool();
        generate(config);
        const starting_planner = plannerOf();
        call(hook => hook.cancel());
        expect(latest().is_running).toBe(false);
        expect(starting_planner.terminate).toHaveBeenCalledOnce();
        starting_planner.send({ type: 'initialized' });
        starting_planner.crash();
        expect(latest().error).toBeNull();

        // 2. New generation while a worker started for a waiting step is still starting.
        emptyPool();
        const unqual: ClockAlternativeView = {
            ...selectionClock('u', 90),
            verdict: 'unstable',
            judged_output_wait: 10,
            ranking: { ...selectionClock('u', 90).ranking, meets_target_rate: false, holds_expected_output: false },
        };
        generate(config);
        for (const worker of liveWorkers()) worker.send({ type: 'initialized' });
        const run_a = answerPlan([task('only')], { signature: 'p0', alternatives: [unqual] }, {
            planner: plannerOf(),
            context: passContext(pass0),
        });
        advance(2000);
        finishTask(run_a, 'only', { signature: 'o0', alternatives: [unqual] });
        const pass2_planner = plannerOf(run_a);
        pass2_planner.send({
            type: 'planned',
            runId: run_a,
            primarySignature: 'p1',
            context: passContext({ ...pass0, wait: 10, remaining: [] }),
            assumptions: { startDependenceRequested: false },
            tasks: [task('w1')],
        });
        const starting_task_worker = workerOfTask(run_a, 'w1');
        // Replace with a brand-new generation before `starting_task_worker` finishes initializing.
        generate(config);
        expect(starting_task_worker.terminate).toHaveBeenCalledOnce();
        for (const worker of liveWorkers()) worker.send({ type: 'initialized' });
        const run_b = answerPlan([], { signature: 'fresh', alternatives: [selectionClock('fresh', 5)] }, { planner: plannerOf() });
        expect(run_b).toBeGreaterThan(run_a);
        expect(latest().is_running).toBe(false);
        expect(latest().alternatives.map(c => c.id)).toEqual(['fresh']);

        // 3. Check arriving while a newly started generation worker is still starting.
        emptyPool();
        generate(config);
        const check_promise = call(hook => hook.validate(config));
        const shared_worker = plannerOf();
        expect(shared_worker.requests('validate')).toHaveLength(1);
        for (const worker of liveWorkers()) worker.send({ type: 'initialized' });
        shared_worker.send({ type: 'validated', requestId: shared_worker.requests('validate')[0].requestId, validation: {} as ConfigValidation });
        expect((await check_promise).kind).toBe('valid');
        answerPlan([], { signature: 'done', alternatives: [selectionClock('done', 5)] }, { planner: shared_worker });
        expect(latest().is_running).toBe(false);

        // 4. Failed async start (crash before initialized) on a build check after all workers stopped.
        emptyPool();
        let outcome: CheckOutcome | 'pending' = 'pending';
        void call(hook => hook.validate(config)).then(result => { outcome = result; });
        const broken_check = liveWorkers()[0];
        broken_check.crash();
        await flush();
        expect(outcome).toEqual({ kind: 'invalid', message: CHECK_TEXT.crashText });
        expect(latest().validation).toMatchObject({ status: 'invalid', message: CHECK_TEXT.crashText, crashed: true });
        expect(liveWorkers()).toHaveLength(0);

        // 5. Failed async start (crash before initialized) on a generation worker after all workers stopped.
        generate(config);
        const broken_gen = plannerOf();
        broken_gen.crash();
        await flush();
        expect(latest().is_running).toBe(false);
        expect(latest().error).toBe(CHECK_TEXT.generationCrashed);

        // 6. Synchronous creation failure when all places are free reports the exact error text of today.
        emptyPool();
        vi.mocked(engine_client.createSimulationWorker).mockImplementation(() => {
            throw new Error('worker creation blocked');
        });
        generate(config);
        expect(latest().is_running).toBe(false);
        expect(latest().error).toBe('No simulation worker available');

        const blocked_check = await call(hook => hook.validate(config));
        expect(blocked_check).toEqual({ kind: 'dropped' });
        expect(latest().error).toBe('No simulation worker available');
    });

    it('keeps complete totals of ticks and time when workers were stopped and restarted during a generation', async () => {
        const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
        await initialize();

        generate(config);
        const planner = plannerOf();
        const { runId } = planner.requests('plan').at(-1)!;
        planner.send({
            type: 'planned',
            runId,
            primarySignature: 'primary',
            context: {} as ClockAlternativeContext,
            assumptions: { startDependenceRequested: false },
            tasks: [task('early'), task('long'), task('last', { runs_last: true })],
        });
        planner.send({ type: 'core-counts', runId, counts: countsOf(10, 20, 30, 100), work: workOf(60) });
        planner.send({ type: 'primary-completed', runId, primary: { signature: 'primary', alternatives: [selectionClock('primary', 20)] } });

        const early_worker = workerOfTask(runId, 'early');
        const long_worker = workerOfTask(runId, 'long');
        early_worker.send({ type: 'core-counts', runId, counts: countsOf(100, 200, 300, 250), work: workOf(600) });
        finishTask(runId, 'early', null);

        // Advance past 2 seconds so `planner`, `early_worker`, and other idle workers are stopped.
        advance(2500);
        expect(planner.terminate).toHaveBeenCalledOnce();
        expect(early_worker.terminate).toHaveBeenCalledOnce();
        expect(liveWorkers()).toEqual([long_worker]);

        long_worker.send({ type: 'core-counts', runId, counts: countsOf(1000, 2000, 3000, 2400), work: workOf(6000) });
        finishTask(runId, 'long', null);

        // `last` runs after the other workers were stopped.
        const last_worker = workerOfTask(runId, 'last');
        advance(500);
        last_worker.send({ type: 'core-counts', runId, counts: countsOf(5, 10, 15, 400), work: workOf(30) });
        finishTask(runId, 'last', null);
        expect(latest().is_running).toBe(false);

        const core_line = infoSpy.mock.calls
            .map(([first]) => String(first))
            .find(line => line.startsWith(CORE_LOG_PREFIX));
        expect(core_line).toBeDefined();
        const summary = JSON.parse(core_line!.slice(CORE_LOG_PREFIX.length).trim()) as {
            ticks: number;
            tasks: number;
            task_seconds: number;
            seconds: number;
        };
        // Total ticks = (10+20+30) + (100+200+300) + (1000+2000+3000) + (5+10+15) = 6,690.
        expect(summary.ticks).toBe(6690);
        expect(summary.tasks).toBe(4);
        // Total worker task_ms = 100 + 250 + 2400 + 400 = 3,150 ms -> 3.15 s.
        expect(summary.task_seconds).toBe(3.15);
        expect(summary.seconds).toBeGreaterThanOrEqual(3);
        expect(latest().run_stats?.ticks).toEqual({ prepare: 1115, warm_up: 2230, judged: 3345 });
    });

    it('includes synchronous worker startup in elapsed generation time when starting from an empty pool', async () => {
        const engine_client = await import('@/worker/engineClient');
        const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
        await initialize();

        // Drain all 6 places with a >2 s generation so the next generation starts from an empty pool.
        generate(config);
        const drain_id = answerPlan([task('drain')], { signature: 'drain', alternatives: [selectionClock('drain', 10)] });
        advance(2000);
        finishTask(drain_id, 'drain', null);
        expect(liveWorkers()).toHaveLength(0);
        infoSpy.mockClear();

        // Advance fake time synchronously inside the worker factory (120 ms per worker -> 720 ms for 6 workers).
        const baseFactory = vi.mocked(engine_client.createSimulationWorker).getMockImplementation()!;
        let factory_spawns = 0;
        vi.mocked(engine_client.createSimulationWorker).mockImplementation(() => {
            factory_spawns++;
            vi.advanceTimersByTime(120);
            return baseFactory();
        });

        generate(config);
        expect(factory_spawns).toBe(6);
        for (const worker of liveWorkers()) worker.send({ type: 'initialized' });

        // Complete the generation 200 ms after startup (total elapsed = 720 ms startup + 200 ms run = 920 ms).
        advance(200);
        const planner = plannerOf();
        const { runId } = planner.requests('plan').at(-1)!;
        planner.send({
            type: 'planned',
            runId,
            primarySignature: 'primary',
            context: {} as ClockAlternativeContext,
            assumptions: { startDependenceRequested: false },
            tasks: [],
        });
        planner.send({ type: 'core-counts', runId, counts: countsOf(10, 20, 30, 150), work: workOf(60) });
        planner.send({ type: 'primary-completed', runId, primary: { signature: 'primary', alternatives: [selectionClock('primary', 10)] } });
        expect(latest().is_running).toBe(false);

        const core_line = infoSpy.mock.calls
            .map(([first]) => String(first))
            .find(line => line.startsWith(CORE_LOG_PREFIX));
        expect(core_line).toBeDefined();
        const summary = JSON.parse(core_line!.slice(CORE_LOG_PREFIX.length).trim()) as { seconds: number; ticks: number };
        expect(latest().run_stats?.elapsed_ms).toBeGreaterThanOrEqual(920);
        expect(summary.seconds).toBeGreaterThanOrEqual(0.92);
        expect(summary.ticks).toBe(60);
    });
});
