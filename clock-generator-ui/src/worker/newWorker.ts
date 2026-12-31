import { generationCore } from './coreClient';
import { createSimulationWorker, loadFactorioData } from './engineClient';
import type { WorkerRequest, WorkerResponse } from './types';

/** Sends a request and waits for the first response that `read` gives a value for. */
type Ask = <T>(request: WorkerRequest, read: (response: WorkerResponse) => T | undefined) => Promise<T>;

interface NewWorkerOptions {
    /** Reason used when `signal` is already aborted or aborts during the call; defaults to `signal.reason`. */
    onAbort?: () => unknown;
    /** Reason used when the worker emits `error`; defaults to `new Error(event.message)`. */
    onCrash?: (event: ErrorEvent) => unknown;
    /** Maps a rejected game-data or core load error before rejecting. */
    mapLoadError?: (error: unknown) => unknown;
}

/** Gives `work` a new worker that has loaded the game data. The worker ends with it, also on abort or crash. */
export async function withNewWorker<T>(signal: AbortSignal, work: (ask: Ask) => Promise<T>, options: NewWorkerOptions = {}): Promise<T> {
    const abortReason = () => (options.onAbort ? options.onAbort() : signal.reason);
    if (signal.aborted) throw abortReason();
    const worker = createSimulationWorker();
    let ended = false;
    let fail!: (reason: unknown) => void;
    const failure = new Promise<never>((_, reject) => {
        fail = reason => {
            if (ended) return;
            ended = true;
            reject(reason);
        };
    });
    const stop = () => fail(abortReason());
    signal.addEventListener('abort', stop, { once: true });
    worker.onerror = event => {
        if (ended) return;
        fail(options.onCrash ? options.onCrash(event) : new Error(event.message));
    };
    const ask: Ask = <R>(request: WorkerRequest, read: (response: WorkerResponse) => R | undefined) => Promise.race([failure, new Promise<R>((resolve, reject) => {
        worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
            if (ended) return;
            try {
                if (data.type === 'error') throw new Error(data.message);
                const value = read(data);
                if (value !== undefined) resolve(value);
            } catch (error) {
                reject(error);
            }
        };
        worker.postMessage(request);
    })]);
    try {
        const [factorio_data, core] = await Promise.race([
            failure,
            Promise.all([loadFactorioData(), generationCore()]).catch(error => {
                if (ended) throw error;
                throw options.mapLoadError ? options.mapLoadError(error) : error;
            }),
        ]);
        await ask({ type: 'initialize', factorioData: factorio_data, core }, response => response.type === 'initialized' || undefined);
        return await work(ask);
    } finally {
        ended = true;
        signal.removeEventListener('abort', stop);
        worker.onmessage = null;
        worker.onerror = null;
        worker.terminate();
    }
}
