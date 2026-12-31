// @vitest-environment happy-dom
import { act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClockAlternativeTask, ConfigValidation } from 'clock-generator/browser';
import { answerPlan, call, config, finishTask, flush, generate, initialize, latest, mount, rendered, selectionClock, storage, workers, WorkerTransport } from '@/test/simulationWorkerHarness';
import type { KeptResults, ResultsStore } from '@/features/results/storage/keptResults';
import { CHECK_TEXT, type CheckOutcome } from '@/utils/checkThenGenerate';
import { configKeyOf } from '@/utils/resultsStaleness';
import { createMemoryResultsStore } from '@/utils/resultsStore';

/** Three builds. The clock made for each has the name of its build */
const builds = { A: config, B: { ...config, setpoint: { ...config.setpoint, copies: 2 } }, C: { ...config, setpoint: { ...config.setpoint, copies: 3 } } };
type Build = keyof typeof builds;
const keys = { A: configKeyOf(builds.A), B: configKeyOf(builds.B), C: configKeyOf(builds.C) };
const clocksOf = (build: Build) => ({ signature: build, alternatives: [selectionClock(build, 1)] });
const task = (id: string): ClockAlternativeTask => ({ id, label: id, only_when_needed: false });

let store: ResultsStore;
/** What sessionStorage holds, and every write of it */
let marker: string | null;
let marker_writes: (string | null)[];
/** What each worker was sent, and when it was terminated, in the order it happened */
let events: { worker: number; what: string }[];
const seenBy = (worker: WorkerTransport) => events.filter(event => event.worker === workers.indexOf(worker)).map(event => event.what);

beforeEach(() => {
    store = createMemoryResultsStore('order');
    marker = null;
    marker_writes = [];
    events = [];
    vi.spyOn(storage, 'open').mockResolvedValue(store);
    vi.spyOn(storage, 'readShownMarker').mockImplementation(() => marker);
    vi.spyOn(storage, 'writeShownMarker').mockImplementation(key => { marker = key; marker_writes.push(key); });
    for (const method of ['get', 'put', 'setPick', 'touch'] as const) vi.spyOn(store, method);
    const post = WorkerTransport.prototype.postMessage;
    vi.spyOn(WorkerTransport.prototype, 'postMessage').mockImplementation(function (this: WorkerTransport, message) {
        events.push({ worker: workers.indexOf(this), what: message.type });
        post.call(this, message);
    });
});

/** From here on, only what happens next is in the lists. A worker replies with `replies` while it is being terminated */
function watch(replies = new Map<WorkerTransport, () => void>()) {
    events = [];
    marker_writes = [];
    for (const method of ['get', 'put', 'setPick', 'touch'] as const) vi.mocked(store[method]).mockClear();
    workers.forEach((worker, index) => worker.terminate.mockImplementation(() => {
        events.push({ worker: index, what: 'terminate' });
        replies.get(worker)?.();
    }));
}
/** The worker that plans and checks: the newest that was sent a plan */
const planner = () => workers.filter(worker => worker.requests('plan').length > 0).at(-1)!;
const workerOf = (run_id: number, task_id: string) =>
    workers.find(worker => worker.requests('task').some(request => request.runId === run_id && request.taskId === task_id))!;
/** A run for this build that has listed its clock and still has these tasks to do */
function startRun(build: Build, ...tasks: string[]) {
    generate(builds[build]);
    return answerPlan(tasks.map(task), clocksOf(build), { planner: planner() });
}
/** Generates these builds to the end, one after the other: all are kept, the last is on screen */
async function keep(...made: Build[]) {
    for (const build of made) startRun(build);
    await store.touch(keys[made.at(-1)!], 1);
    watch();
}
/** The page is loaded again in this tab, with what the store and the marker hold */
async function reload() {
    rendered.unmount();
    await initialize();
    watch();
}
const restore = (build: Build, mode: 'load' | 'replace') => act(() => latest().restoreResultsFor(keys[build], mode));
/** The next read of the store waits until it is released, with these clocks or as a failure */
function holdRead() {
    let release!: (results: KeptResults | null) => void;
    let fail!: (error: Error) => void;
    vi.mocked(store.get).mockImplementationOnce(() => new Promise((resolve, reject) => { release = resolve; fail = reject; }));
    return { release: (results: KeptResults | null) => release(results), fail: () => fail(new Error('read failed')) };
}
/** The store does not open for the next mount until this is called */
function holdOpen() {
    let open!: () => void;
    vi.mocked(storage.open).mockReturnValueOnce(new Promise(resolve => { open = () => resolve(store); }));
    return open;
}
const shown = () => latest().alternatives.map(clock => clock.id);
/** What a user is left with: on screen, for a reload of the tab, and in the store */
const left = () => ({ clocks: shown(), error: latest().error, running: latest().is_running, selected: latest().selected_alternative_index,
    marker, marker_writes: [...marker_writes], entries: store.entries() });

describe('startup', () => {
    it('shows the clocks the marker names when the build has none, and moves the marker when the build has its own', async () => {
        await initialize();
        await keep('A', 'B');
        await reload();
        expect(await restore('C', 'load')).toBe(true);
        expect(left()).toMatchObject({ clocks: ['B'], marker: keys.B });
        expect(await restore('A', 'load')).toBe(true);
        expect(left()).toMatchObject({ clocks: ['A'], marker: keys.A });
    });

    it('leaves a marker whose clocks are not kept, and reads no clocks', async () => {
        await initialize();
        marker = keys.A;
        expect(await restore('A', 'load')).toBe(false);
        expect(left()).toMatchObject({ clocks: [], marker: keys.A, marker_writes: [] });
        expect(store.get).not.toHaveBeenCalled();
    });

    it('shows nothing and leaves the marker while the store is not open, and the clocks once it is', async () => {
        await initialize();
        await keep('A');
        rendered.unmount();
        watch();
        const open = holdOpen();
        mount();
        await flush();
        expect(latest().results_store_ready).toBe(false);
        expect(await restore('A', 'load')).toBe(false);
        expect(left()).toMatchObject({ clocks: [], marker: keys.A, marker_writes: [] });
        await act(async () => open());
        expect(latest().results_store_ready).toBe(true);
        expect(await restore('A', 'load')).toBe(true);
        expect(left()).toMatchObject({ clocks: ['A'], marker: keys.A });
    });

    it('marks clocks finished before the store opens but never keeps them, so a reload shows nothing', async () => {
        const open = holdOpen();
        await initialize();
        startRun('A');
        expect(left()).toMatchObject({ clocks: ['A'], marker: keys.A });
        await act(async () => open());
        expect(store.put).not.toHaveBeenCalled();
        await reload();
        expect(await restore('A', 'load')).toBe(false);
        expect(left()).toMatchObject({ clocks: [], marker: keys.A });
    });

    it('keeps the error of a failed start when a held read brings clocks back after it', async () => {
        await initialize();
        await keep('A');
        const saved = await store.get(keys.A);
        rendered.unmount();
        const old = workers.length;
        mount();
        await flush();
        const read = holdRead();
        const pending = latest().restoreResultsFor(keys.A, 'load');
        await act(async () => {
            const initializing = latest().initialize();
            for (let i = 0; i < 5; i++) await Promise.resolve();
            workers[old].onerror?.({ message: 'module script failed to load' } as ErrorEvent);
            await initializing;
        });
        const { error } = latest();
        expect(error).toContain('while starting the simulator workers');
        read.release(saved);
        expect(await act(() => pending)).toBe(true);
        expect(shown()).toEqual(['A']);
        expect(latest()).toMatchObject({ is_initialized: false, error });
    });
});

describe('later reads', () => {
    it('removes the error of a run when it brings clocks back', async () => {
        await initialize();
        await keep('A');
        const run_id = startRun('B', 'one');
        workerOf(run_id, 'one').send({ type: 'error', runId: run_id, message: 'engine failure' });
        expect(latest().error).toBe('engine failure');
        expect(await restore('A', 'replace')).toBe(true);
        expect(left()).toMatchObject({ clocks: ['A'], error: null });
    });

    it('does not follow the marker to the clocks of another build', async () => {
        await initialize();
        await keep('A');
        await reload();
        expect(await restore('C', 'replace')).toBe(false);
        expect(left()).toMatchObject({ clocks: [], marker: keys.A, marker_writes: [] });
    });

    it('brings back and marks the clocks set aside while the store is not open', async () => {
        holdOpen();
        await initialize();
        startRun('A');
        call(hook => hook.clearResults({ form_key: keys.C }));
        expect(left()).toMatchObject({ clocks: [], marker: null });
        expect(await restore('C', 'replace')).toBe(true);
        expect(left()).toMatchObject({ clocks: ['A'], marker: keys.A });
    });

    it('stops a run before clearing, so its clocks are kept and set aside, no check is sent again and the marker ends removed', async () => {
        await initialize();
        startRun('B', 'one', 'two');
        const check = call(hook => hook.validate(builds.B));
        watch();
        const running = workers.length;
        call(hook => hook.clearResults({ form_key: keys.C }));
        expect(await check).toEqual({ kind: 'dropped' });
        expect(workers.slice(running).flatMap(worker => worker.requests('validate'))).toEqual([]);
        expect(left()).toMatchObject({ clocks: [], running: false, marker_writes: [keys.B, null] });
        await flush();
        expect(store.entries()).toMatchObject([{ key: keys.B, stopped: true }]);
        expect(await restore('C', 'replace')).toBe(true);
        expect(left()).toMatchObject({ clocks: ['B'], marker: keys.B });
        expect(latest().stopped_early).toBe(true);
    });

    it('cannot bring back the clocks set aside once a run has started, even when that run is stopped', async () => {
        await initialize();
        startRun('A');
        call(hook => hook.clearResults({ form_key: keys.C }));
        generate(builds.B);
        call(hook => hook.cancel());
        expect(await restore('C', 'replace')).toBe(false);
        expect(left()).toMatchObject({ clocks: [], marker: null });
    });
});

describe.each(['load', 'replace'] as const)('a read of the store (%s)', mode => {
    /** A and B are kept and B is on screen while a read of A is held */
    async function holdReadOfA() {
        await initialize();
        await keep('A', 'B');
        const saved = await store.get(keys.A);
        const read = holdRead();
        return { pending: latest().restoreResultsFor(keys.A, mode), release: (results = saved) => read.release(results), fail: read.fail };
    }

    it.each(['finds nothing', 'is rejected'])('leaves the clocks, the marker and the store when it %s', async how => {
        const { pending, release, fail } = await holdReadOfA();
        const before = left();
        if (how === 'is rejected') fail();
        else release(null);
        expect(await act(() => pending)).toBe(false);
        expect(left()).toEqual(before);
        expect(before).toMatchObject({ clocks: ['B'], marker: keys.B });
        expect(store.touch).not.toHaveBeenCalled();
    });

    it('is superseded, not a miss, when it is rejected after a new read', async () => {
        const { pending, fail } = await holdReadOfA();
        await restore('B', mode);
        fail();
        expect(await act(() => pending)).toBe('superseded');
    });

    it.each<[string, () => unknown, object]>([
        ['a new read', () => restore('B', mode), { clocks: ['B'], marker: keys.B }],
        ['a run that still goes', () => generate(builds.C), { clocks: [], running: true, marker: keys.B, marker_writes: [] }],
        ['a run that has ended', () => startRun('C'), { clocks: ['C'], marker: keys.C }],
        ['a pick of the recommended clock', () => call(hook => hook.selectRecommended()), { clocks: ['B'], marker: keys.B }],
        ['clearResults', () => call(hook => hook.clearResults()), { clocks: [], marker: null }],
        ['the end of the page', () => rendered.unmount(), { clocks: ['B'], marker: keys.B, marker_writes: [] }],
    ])('changes nothing when it returns after %s', async (_, newer, expected) => {
        const { pending, release } = await holdReadOfA();
        await newer();
        await flush();
        const before = left();
        expect(before).toMatchObject(expected);
        vi.mocked(store.touch).mockClear();
        release();
        expect(await act(() => pending)).toBe('superseded');
        expect(left()).toEqual(before);
        expect(store.touch).not.toHaveBeenCalled();
    });

    it('is superseded when it begins and returns during a run, but replaces the clocks of that run when the run ends first', async () => {
        await initialize();
        await keep('A');
        const saved = await store.get(keys.A);
        const run_id = startRun('B', 'one');
        expect(await restore('A', mode)).toBe('superseded');
        expect(left()).toMatchObject({ clocks: ['B'], running: true, marker_writes: [] });
        const read = holdRead();
        const pending = latest().restoreResultsFor(keys.A, mode);
        finishTask(run_id, 'one', null);
        expect(left()).toMatchObject({ clocks: ['B'], running: false, marker: keys.B });
        read.release(saved);
        expect(await act(() => pending)).toBe(true);
        expect(left()).toMatchObject({ clocks: ['A'], marker: keys.A });
    });
});

describe('the end of the workers', () => {
    it('drops the check and the run before it terminates the workers when the page goes away', async () => {
        await initialize();
        await keep('A');
        const run_id = startRun('B', 'one');
        const check = call(hook => hook.validate(builds.B));
        const { requestId } = planner().requests('validate')[0];
        const answer = () => {
            planner().send({ type: 'validated', requestId, validation: {} as ConfigValidation });
            finishTask(run_id, 'one', null);
        };
        watch(new Map(workers.map(worker => [worker, answer])));
        rendered.unmount();
        answer();
        expect(await check).toEqual({ kind: 'dropped' });
        for (const worker of workers) expect(seenBy(worker)).toEqual(['terminate']);
        expect(store.put).not.toHaveBeenCalled();
        expect(left()).toMatchObject({ marker: keys.A, marker_writes: [] });
    });

    it('leaves the page saying that the run and its check still go after a new start, and Cancel does nothing', async () => {
        await initialize();
        startRun('B', 'one');
        const check = call(hook => hook.validate(builds.B));
        const old = [...workers];
        watch();
        await act(async () => {
            const initializing = latest().initialize();
            for (let i = 0; i < 5; i++) await Promise.resolve();
            workers.forEach(worker => worker.send({ type: 'initialized' }));
            await initializing;
        });
        expect(await check).toEqual({ kind: 'dropped' });
        for (const worker of old) expect(seenBy(worker)).toEqual(['terminate']);
        call(hook => hook.cancel());
        expect(latest()).toMatchObject({ is_running: true, validation: { status: 'running' }, last_stop: null });
        expect(left()).toMatchObject({ clocks: ['B'], marker_writes: [] });
    });
});

describe('the end of a run', () => {
    it.each<[string, Build | null, Build, boolean, string, object]>([
        ['the complete clocks of the same build', 'A', 'A', true, 'previous', { clocks: ['A'], marker_writes: [keys.A] }],
        ['the clocks of another build when it made none', 'A', 'B', false, 'previous', { clocks: ['A'], marker_writes: [keys.A] }],
        ['the clocks it made', 'A', 'B', true, 'partial', { clocks: ['B'], marker_writes: [keys.B] }],
        ['nothing', null, 'B', false, 'none', { clocks: [], marker_writes: [null] }],
    ])('writes the marker once, when Cancel leaves %s', async (_, before, build, lists, kept, expected) => {
        await initialize();
        if (before) await keep(before);
        watch();
        if (lists) startRun(build, 'one');
        else generate(builds[build]);
        expect(marker_writes).toEqual([]);
        call(hook => hook.cancel());
        expect(latest().last_stop?.kept).toBe(kept);
        expect(left()).toMatchObject({ ...expected, running: false });
        expect(vi.mocked(store.put).mock.calls.map(([results]) => [results.generatedFor.key, results.stopped]))
            .toEqual(kept === 'partial' ? [[keys.B, true]] : []);
    });

    it('drops a check without a run on Cancel, and does not send it to the new worker', async () => {
        await initialize();
        await keep('A');
        const check = call(hook => hook.validate(builds.A));
        call(hook => hook.cancel());
        expect(await check).toEqual({ kind: 'dropped' });
        expect(seenBy(workers[0])).toEqual(['validate', 'terminate']);
        expect(workers).toHaveLength(3);
        expect(workers[2].requests('validate')).toEqual([]);
        expect(latest()).toMatchObject({ validation: { status: 'none' }, last_stop: { kept: 'check' } });
        expect(left()).toMatchObject({ clocks: ['A'], marker_writes: [] });
    });

    it('retires the run before it terminates its workers on a new run, and ends their session before the new plan', async () => {
        await initialize();
        await keep('A');
        const run_id = startRun('B', 'one', 'two');
        call(hook => hook.validate(builds.B));
        const old = [...workers];
        const finish = () => { for (const id of ['one', 'two']) finishTask(run_id, id, null); };
        watch(new Map(old.map(worker => [worker, finish])));
        generate(builds.C);
        finish();
        for (const worker of old) expect(seenBy(worker)).toEqual(['terminate']);
        expect(workers[2].requests('validate')).toHaveLength(1);
        // the worker drops a plan that it holds when its session ends
        expect(seenBy(workers[2]).filter(what => what !== 'validate')).toEqual(['core-end', 'plan']);
        expect(left()).toMatchObject({ clocks: [], running: true, marker: keys.A, marker_writes: [] });
        expect(store.put).not.toHaveBeenCalled();
        call(hook => hook.cancel());
        expect(left()).toMatchObject({ clocks: ['A'], marker_writes: [keys.A] });
    });

    it.each([
        ['takes', 'Cancel', ['A', 'B']],
        ['ignores', 'an error', ['B']],
    ])('%s a reply that comes while %s terminates its worker, and ignores every reply after that', async (_, how, clocks) => {
        await initialize();
        const run_id = startRun('B', 'one', 'two');
        const [busy, other] = [workerOf(run_id, 'one'), workerOf(run_id, 'two')];
        watch(new Map([[busy, () => finishTask(run_id, 'one', clocksOf('A'))]]));
        if (how === 'Cancel') call(hook => hook.cancel());
        else other.send({ type: 'error', runId: run_id, message: 'engine failure' });
        expect(seenBy(busy)).toEqual(['terminate']);
        const before = left();
        expect(before).toMatchObject({ running: false });
        expect([...before.clocks].sort()).toEqual(clocks);
        for (const id of ['one', 'two']) finishTask(run_id, id, clocksOf('C'));
        expect(left()).toEqual(before);
    });

    it.each<[string, (worker: WorkerTransport, run_id: number) => void, string, string[]]>([
        ['an error', (worker, run_id) => worker.send({ type: 'error', runId: run_id, message: 'engine failure' }), 'engine failure', ['core-end']],
        ['a crash', worker => worker.crash(), CHECK_TEXT.generationCrashed, ['core-end', 'terminate']],
        ['a worker that never starts', worker => worker.crash(), CHECK_TEXT.generationCrashed, ['terminate']],
    ])('leaves the clocks on screen but keeps none of them after %s, and tells the worker in this order', async (how, end, message, seen) => {
        await initialize();
        await keep('A');
        if (how === 'a worker that never starts') {
            generate();
            call(hook => hook.cancel());
        }
        const run_id = startRun('B', 'one', 'two');
        const broken = how === 'a worker that never starts' ? workers.at(-1)! : workerOf(run_id, 'one');
        const other = [workerOf(run_id, 'one'), workerOf(run_id, 'two')].find(worker => worker !== broken)!;
        const count_before = workers.length;
        watch();
        end(broken, run_id);
        await flush();
        expect(seenBy(broken)).toEqual(seen);
        expect(seenBy(other)).toEqual(['terminate']);
        if (how === 'a worker that never starts') expect(seenBy(workers[count_before])).toEqual(['core-end', 'initialize']);
        expect(left()).toMatchObject({ clocks: ['B'], error: message, running: false, marker_writes: [null] });
        // a pick among them is not kept either, and a Cancel of the next run does not bring them back
        call(hook => hook.selectAlternative(0));
        expect(store.setPick).not.toHaveBeenCalled();
        generate(builds.C);
        call(hook => hook.cancel());
        expect(latest().last_stop?.kept).toBe('none');
        expect(left()).toMatchObject({ clocks: [], marker: null });
        expect(store.put).not.toHaveBeenCalled();
    });

    it('fails the check of a worker that crashes in a run, and does not send it to the new worker', async () => {
        await initialize();
        startRun('B', 'one', 'two');
        const check = call(hook => hook.validate(builds.B));
        planner().crash();
        expect(await check).toEqual({ kind: 'invalid', message: CHECK_TEXT.crashText });
        expect(workers).toHaveLength(4);
        expect(workers.flatMap(worker => worker.requests('validate'))).toHaveLength(1);
    });

    it('replaces a worker that crashes without a run, and leaves the clocks and the marker', async () => {
        await initialize();
        await keep('A');
        workers[0].crash();
        expect(seenBy(workers[0])).toEqual(['terminate']);
        expect(workers).toHaveLength(3);
        expect(left()).toMatchObject({ clocks: ['A'], error: null, marker: keys.A, marker_writes: [] });
    });
});

// The pool ignores a replaced worker before `PendingChecks` compares the owner. So an answer of a replaced worker gets through here
// only when both guards are gone; the test of `PendingChecks` shows the owner alone.
describe('a late answer to a check', () => {
    /** A validation with a mark, to see whose answer was taken */
    const marked = (used_lcm: number) => ({ used_lcm }) as ConfigValidation;
    const answer = (worker: WorkerTransport, request_id: number, mark: number) =>
        worker.send({ type: 'validated', requestId: request_id, validation: marked(mark) });
    const numbersOf = (worker: WorkerTransport) => worker.requests('validate').map(request => request.requestId);
    /** Checks this build; `gave` is what its promise gave so far */
    function startCheck(build: Build) {
        const check: { gave: CheckOutcome | 'pending' } = { gave: 'pending' };
        void call(hook => hook.validate(builds[build])).then(outcome => { check.gave = outcome; });
        return check;
    }
    async function expectRunning(check: ReturnType<typeof startCheck>, build: Build) {
        await flush();
        expect(check.gave).toBe('pending');
        expect(latest().validation).toEqual({ status: 'running', config: builds[build] });
    }
    async function expectPassed(check: ReturnType<typeof startCheck>, build: Build, mark: number) {
        await flush();
        expect(check.gave).toEqual({ kind: 'valid', validation: marked(mark) });
        expect(latest().validation).toEqual({ status: 'valid', config: builds[build], validation: marked(mark) });
    }
    /** Cancel stops a run while a check waits on its busy worker: the check goes to the replacement, with the same number */
    async function cancelRunWithCheck() {
        await initialize();
        generate(builds.B);
        const check = startCheck('B');
        call(hook => hook.cancel());
        expect(workers).toHaveLength(3);
        const [old, , replacement] = workers;
        const [number] = numbersOf(old);
        expect(numbersOf(replacement)).toEqual([number]);
        return { check, old, replacement, number };
    }

    it('takes only the first answer of the replacement once Cancel has moved the check', async () => {
        const { check, old, replacement, number } = await cancelRunWithCheck();
        answer(old, number, 1);
        old.crash();
        await expectRunning(check, 'B');
        expect(workers).toHaveLength(3);
        expect(numbersOf(replacement)).toEqual([number]);
        replacement.send({ type: 'initialized' });
        answer(replacement, number, 2);
        await expectPassed(check, 'B', 2);
        answer(replacement, number, 3);
        await expectPassed(check, 'B', 2);
    });

    it.each(['after', 'before'])('fails the check when the replacement crashes %s it started, and the next check passes', async when => {
        const { check, old, replacement, number } = await cancelRunWithCheck();
        if (when === 'after') replacement.send({ type: 'initialized' });
        replacement.crash();
        for (const late of [null, old, replacement]) {
            if (late) answer(late, number, 1);
            await flush();
            expect(check.gave).toEqual({ kind: 'invalid', message: CHECK_TEXT.crashText });
            expect(latest().validation).toEqual({ status: 'invalid', config: builds.B, message: CHECK_TEXT.crashText, crashed: true });
        }
        const next = startCheck('C');
        expect(workers).toHaveLength(4);
        expect(numbersOf(workers[3])).toEqual([number + 1]);
        workers[3].send({ type: 'initialized' });
        answer(workers[3], number + 1, 2);
        await expectPassed(next, 'C', 2);
    });

    it('does not settle the next check on the same worker', async () => {
        await initialize();
        const first = startCheck('A');
        const second = startCheck('B');
        const [old_number, number] = numbersOf(workers[0]);
        answer(workers[0], old_number, 1);
        await expectRunning(second, 'B');
        expect(first.gave).toEqual({ kind: 'dropped' });
        answer(workers[0], number, 2);
        await expectPassed(second, 'B', 2);
        expect(first.gave).toEqual({ kind: 'dropped' });
    });

    it('does not settle the check after a Cancel, whichever number the old worker gives', async () => {
        await initialize();
        startCheck('A');
        call(hook => hook.cancel());
        const next = startCheck('B');
        const [old, , replacement] = workers;
        const [number] = numbersOf(replacement);
        for (const late of [numbersOf(old)[0], number]) {
            answer(old, late, 1);
            await expectRunning(next, 'B');
        }
        replacement.send({ type: 'initialized' });
        answer(replacement, number, 2);
        await expectPassed(next, 'B', 2);
    });
});
