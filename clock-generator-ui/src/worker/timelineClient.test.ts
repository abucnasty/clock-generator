import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecordTimelineRequest, TimelineRecording } from 'clock-generator/browser';
import type { WorkerRequest, WorkerResponse } from './types';
import { clearTimelineRecordingCache, requestTimelineRecording } from './timelineClient';
const mocks = vi.hoisted(() => ({ create: vi.fn(), load: vi.fn() }));
vi.mock('./coreClient', () => ({ generationCore: () => Promise.resolve({ module: 'test' }) }));
vi.mock('./engineClient', () => ({ createSimulationWorker: mocks.create, loadFactorioData: mocks.load }));
class Worker {
    onmessage: ((event: { data: WorkerResponse }) => void) | null = null;
    onerror: ((event: { message: string }) => void) | null = null;
    postMessage = vi.fn<(request: WorkerRequest) => void>();
    terminate = vi.fn();
    answer(data: WorkerResponse) { this.onmessage?.({ data }); }
}
const request = { config: {}, mode: 'clock', window_cycle_ticks: 100, terminal_swing_count: 1, windows: {} } as RecordTimelineRequest;
const recording: TimelineRecording = { version: 1, mode: 'clock', start_tick: 0, end_tick: 100, window_cycle_ticks: 100, requested_ticks: 100, ticks_before_recording: 1000, ticks_per_second: 60, copies: 1, truncated: false, entities: [], events: [] };
const flushMicrotasks = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
function trackAbort(controller = new AbortController()) {
    const add = vi.spyOn(controller.signal, 'addEventListener');
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const expectCleaned = () => {
        const added = add.mock.calls.filter(([type]) => type === 'abort');
        const removed = remove.mock.calls.filter(([type]) => type === 'abort');
        expect(added.length).toBeGreaterThan(0);
        expect(removed).toHaveLength(added.length);
        for (const [, listener] of added) expect(removed.some(([, item]) => item === listener)).toBe(true);
    };
    return { controller, signal: controller.signal, expectCleaned };
}
async function readyForQuery(worker: Worker) {
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledWith({ type: 'initialize', factorioData: '{}', core: { module: 'test' } }));
    worker.answer({ type: 'initialized' });
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenLastCalledWith({ type: 'query', requestId: 1, query: { kind: 'timeline-recording', request } }));
}
let workers: Worker[];
beforeEach(() => { workers = []; clearTimelineRecordingCache(); mocks.load.mockResolvedValue('{}'); mocks.create.mockImplementation(() => { const worker = new Worker(); workers.push(worker); return worker; }); });
afterEach(() => vi.clearAllMocks());

describe('on-demand recording worker', () => {
    it('initializes, records, terminates, and reuses identical data for later scrubbing/views', async () => {
        const abort = trackAbort();
        const answer = requestTimelineRecording(request, abort.signal);
        await readyForQuery(workers[0]);
        workers[0].answer({ type: 'answer', requestId: 1, answer: recording });
        expect(await answer).toBe(recording); expect(workers[0].terminate).toHaveBeenCalledOnce();
        abort.expectCleaned();
        expect(await requestTimelineRecording(structuredClone(request), new AbortController().signal)).toBe(recording);
        expect(workers).toHaveLength(1);
    });
    it('aborts a replaced clock with AbortError, ignores late messages and late load, and does not poison the cache', async () => {
        let finish_load!: (data: string) => void;
        mocks.load.mockReturnValueOnce(new Promise<string>(resolve => { finish_load = resolve; }));
        const abort = trackAbort();
        const answer = requestTimelineRecording(request, abort.signal);
        abort.controller.abort('caller reason');
        const reason = await answer.catch((error: unknown) => error);
        expect(reason).toBeInstanceOf(DOMException);
        expect(reason).toMatchObject({ name: 'AbortError', message: 'Recording cancelled' });
        abort.expectCleaned();
        workers[0].answer({ type: 'answer', requestId: 1, answer: recording });
        finish_load('{}');
        await flushMicrotasks();
        expect(workers[0].postMessage).not.toHaveBeenCalled();
        const next_controller = new AbortController();
        const next = requestTimelineRecording(request, next_controller.signal);
        expect(workers).toHaveLength(2);
        next_controller.abort(); await expect(next).rejects.toMatchObject({ name: 'AbortError' });
        expect(workers.every(worker => worker.terminate.mock.calls.length === 1)).toBe(true);
    });
    it('refuses an already aborted signal with AbortError before reading the cache or starting a worker', async () => {
        const seed = requestTimelineRecording(request, new AbortController().signal);
        await readyForQuery(workers[0]);
        workers[0].answer({ type: 'answer', requestId: 1, answer: recording });
        await seed;
        const controller = new AbortController();
        controller.abort('already gone');
        const reason = await requestTimelineRecording(request, controller.signal).catch((error: unknown) => error);
        expect(reason).toBeInstanceOf(DOMException);
        expect(reason).toMatchObject({ name: 'AbortError', message: 'Recording cancelled' });
        expect(workers).toHaveLength(1);
    });
    it('keys the saved build, domain, period, windows and independent fuel clocks', async () => {
        const first = requestTimelineRecording(request, new AbortController().signal);
        await readyForQuery(workers[0]);
        workers[0].answer({ type: 'answer', requestId: 1, answer: recording }); await first;
        for (const change of [{ mode: 'plan' }, { window_cycle_ticks: 90 }, { config: { overrides: { kick_start_items: 3 } } }, { windows: { 'inserter:1': [{ start: 1, end: 8 }] } }, { inserter_clocks: { 'inserter:1': { modulus: 30 } } }]) {
            const controller = new AbortController(); const pending = requestTimelineRecording({ ...request, ...change } as RecordTimelineRequest, controller.signal);
            controller.abort(); await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        }
        expect(workers).toHaveLength(6);
    });
    it('rejects with the worker message or fallback text on crash, cleans up, and does not cache', async () => {
        const first_abort = trackAbort();
        const first = requestTimelineRecording(request, first_abort.signal);
        workers[0].onerror?.({ message: 'worker died' });
        await expect(first).rejects.toThrow('worker died');
        expect(workers[0].terminate).toHaveBeenCalledOnce();
        first_abort.expectCleaned();
        const second_abort = trackAbort();
        const second = requestTimelineRecording(request, second_abort.signal);
        workers[1].onerror?.({ message: '' });
        await expect(second).rejects.toThrow('Timeline recording worker stopped.');
        expect(workers[1].terminate).toHaveBeenCalledOnce();
        second_abort.expectCleaned();
        expect(workers).toHaveLength(2);
    });
    it('terminates on query, worker error, or initialization failure, wraps non-Error loads, and allows a retry', async () => {
        const first_abort = trackAbort();
        const first = requestTimelineRecording(request, first_abort.signal);
        await readyForQuery(workers[0]);
        workers[0].answer({ type: 'query-failed', requestId: 1, message: 'bad build' });
        await expect(first).rejects.toThrow('bad build'); expect(workers[0].terminate).toHaveBeenCalledOnce();
        first_abort.expectCleaned();
        const error_abort = trackAbort();
        const errored = requestTimelineRecording(request, error_abort.signal);
        await readyForQuery(workers[1]);
        workers[1].answer({ type: 'error', runId: 1, message: 'boom' });
        await expect(errored).rejects.toThrow('boom'); expect(workers[1].terminate).toHaveBeenCalledOnce();
        error_abort.expectCleaned();
        mocks.load.mockRejectedValueOnce(new Error('missing data'));
        const next_abort = trackAbort();
        const next = requestTimelineRecording(request, next_abort.signal);
        await expect(next).rejects.toThrow('missing data'); expect(workers[2].terminate).toHaveBeenCalledOnce();
        next_abort.expectCleaned();
        mocks.load.mockRejectedValueOnce('plain load failure');
        const non_error_abort = trackAbort();
        const non_error = requestTimelineRecording(request, non_error_abort.signal);
        const caught = await non_error.catch((error: unknown) => error);
        expect(caught).toBeInstanceOf(Error);
        expect((caught as Error).message).toBe('plain load failure');
        expect(workers[3].terminate).toHaveBeenCalledOnce();
        non_error_abort.expectCleaned();
        // none of the failures poisoned the cache
        const retry = requestTimelineRecording(request, new AbortController().signal);
        expect(workers).toHaveLength(5);
        await readyForQuery(workers[4]);
        workers[4].answer({ type: 'answer', requestId: 1, answer: recording });
        expect(await retry).toBe(recording);
    });
    it('ignores a late load resolution after the worker has ended', async () => {
        let finish_load!: (data: string) => void;
        mocks.load.mockReturnValueOnce(new Promise<string>(resolve => { finish_load = resolve; }));
        const pending = requestTimelineRecording(request, new AbortController().signal);
        workers[0].onerror?.({ message: 'crash before load' });
        await expect(pending).rejects.toThrow('crash before load');
        finish_load('{}');
        await flushMicrotasks();
        expect(workers[0].postMessage).not.toHaveBeenCalled();
    });
});
