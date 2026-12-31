import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from 'clock-generator/browser';
import { CHECK_TEXT } from '@/utils/checkThenGenerate';
import type { WorkerRequest, WorkerResponse } from '@/worker/types';
import { checkBuild } from './backwardSchedulingClient';

const mocks = vi.hoisted(() => ({ create: vi.fn(), load: vi.fn() }));
vi.mock('@/worker/coreClient', () => ({ generationCore: () => Promise.resolve({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({ createSimulationWorker: mocks.create, loadFactorioData: mocks.load }));

class FakeWorker {
    onmessage: ((event: { data: WorkerResponse }) => void) | null = null;
    onerror: ((event: { message: string }) => void) | null = null;
    postMessage = vi.fn<(request: WorkerRequest) => void>();
    terminate = vi.fn();
    answer(data: WorkerResponse) { this.onmessage?.({ data }); }
}

const config = {} as Config;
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

let workers: FakeWorker[];
beforeEach(() => {
    workers = [];
    mocks.load.mockResolvedValue('{}');
    mocks.create.mockImplementation(() => {
        const worker = new FakeWorker();
        workers.push(worker);
        return worker;
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

async function startCheck(worker_index: number, signal: AbortSignal) {
    const result = checkBuild(config, signal);
    await vi.waitFor(() => expect(workers[worker_index].postMessage).toHaveBeenCalledWith({ type: 'initialize', factorioData: '{}', core: { module: 'test' } }));
    workers[worker_index].answer({ type: 'initialized' });
    await vi.waitFor(() => expect(workers[worker_index].postMessage).toHaveBeenLastCalledWith({ type: 'validate', requestId: 1, config }));
    return { result };
}

describe('backward scheduling worker lifecycle', () => {
    it('terminates and removes abort listener after an answer', async () => {
        const abort = trackAbort();
        const { result } = await startCheck(0, abort.signal);
        workers[0].answer({ type: 'validated', requestId: 1, validation: {} as never });
        expect(await result).toBeNull();
        expect(workers[0].terminate).toHaveBeenCalledOnce();
        abort.expectCleaned();
    });

    it('rejects on worker error, leaves query-failed to read, and cleans up', async () => {
        const abort = trackAbort();
        const { result: pending } = await startCheck(0, abort.signal);
        workers[0].answer({ type: 'query-failed', requestId: 1, message: 'ignored by ask' });
        workers[0].answer({ type: 'validated', requestId: 1, validation: {} as never });
        expect(await pending).toBeNull();
        abort.expectCleaned();

        const error_abort = trackAbort();
        const failed = checkBuild(config, error_abort.signal);
        await vi.waitFor(() => expect(workers[1].postMessage).toHaveBeenCalledWith({ type: 'initialize', factorioData: '{}', core: { module: 'test' } }));
        workers[1].answer({ type: 'error', runId: 1, message: 'boom' });
        await expect(failed).rejects.toThrow('boom');
        expect(workers[1].terminate).toHaveBeenCalledOnce();
        error_abort.expectCleaned();
    });

    it('logs to console and rejects with CHECK_TEXT.generationCrashed on crash', async () => {
        const abort = trackAbort();
        const { result: pending } = await startCheck(0, abort.signal);
        workers[0].onerror?.({ message: 'worker crashed' });
        await expect(pending).rejects.toThrow(CHECK_TEXT.generationCrashed);
        expect(console.error).toHaveBeenCalledWith('Simulation worker stopped:', 'worker crashed');
        expect(workers[0].terminate).toHaveBeenCalledOnce();
        abort.expectCleaned();
    });

    it('rejects with signal.reason when already aborted or aborted mid-run, and ignores late messages and loads', async () => {
        const already = new AbortController();
        const first_reason = { code: 'already' };
        already.abort(first_reason);
        await expect(checkBuild(config, already.signal)).rejects.toBe(first_reason);
        expect(workers).toHaveLength(0);

        let finish_load!: (data: string) => void;
        mocks.load.mockReturnValueOnce(new Promise<string>(resolve => { finish_load = resolve; }));
        const abort = trackAbort();
        const second_reason = new Error('stopped early');
        const pending = checkBuild(config, abort.signal);
        abort.controller.abort(second_reason);
        await expect(pending).rejects.toBe(second_reason);
        expect(workers[0].terminate).toHaveBeenCalledOnce();
        abort.expectCleaned();
        finish_load('{}');
        await flushMicrotasks();
        expect(workers[0].postMessage).not.toHaveBeenCalled();

        const late_abort = trackAbort();
        const late = checkBuild(config, late_abort.signal);
        await vi.waitFor(() => expect(workers[1].postMessage).toHaveBeenCalledWith({ type: 'initialize', factorioData: '{}', core: { module: 'test' } }));
        workers[1].answer({ type: 'initialized' });
        await vi.waitFor(() => expect(workers[1].postMessage).toHaveBeenLastCalledWith({ type: 'validate', requestId: 1, config }));
        const third_reason = new Error('stopped after validate');
        late_abort.controller.abort(third_reason);
        workers[1].answer({ type: 'validated', requestId: 1, validation: {} as never });
        await expect(late).rejects.toBe(third_reason);
        expect(workers[1].terminate).toHaveBeenCalledOnce();
        late_abort.expectCleaned();
    });

    it('rejects with the original load error, terminates, and removes abort listener', async () => {
        const load_error = 'plain load failure';
        mocks.load.mockRejectedValueOnce(load_error);
        const abort = trackAbort();
        const pending = checkBuild(config, abort.signal);
        await expect(pending).rejects.toBe(load_error);
        expect(workers[0].terminate).toHaveBeenCalledOnce();
        abort.expectCleaned();
    });

    it('does not post initialize if the worker crashes before data finishes loading', async () => {
        let finish_load!: (data: string) => void;
        mocks.load.mockReturnValueOnce(new Promise<string>(resolve => { finish_load = resolve; }));
        const pending = checkBuild(config, new AbortController().signal);
        workers[0].onerror?.({ message: 'early crash' });
        await expect(pending).rejects.toThrow(CHECK_TEXT.generationCrashed);
        finish_load('{}');
        await flushMicrotasks();
        expect(workers[0].postMessage).not.toHaveBeenCalled();
    });
});
