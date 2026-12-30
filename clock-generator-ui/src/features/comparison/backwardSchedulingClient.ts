import type { Config } from 'clock-generator/browser';
import { followChange, rowsOf, withLongerRun } from 'clock-generator/light';
import { CHECK_TEXT } from '@/utils/checkThenGenerate';
import { generationCore } from '@/worker/coreClient';
import { createSimulationWorker, loadFactorioData } from '@/worker/engineClient';
import type { ClockAlternativeRunView, ClockAlternativeView } from '@/worker/resultTypes';
import type { WorkerRequest, WorkerResponse } from '@/worker/types';
import { listClocks, type OutputWait } from './clockOrder';

/** Sends a request and waits for the first response that `read` gives a value for */
type Ask = <T>(request: WorkerRequest, read: (response: WorkerResponse) => T | undefined) => Promise<T>;

// the worker has this one run
const RUN_ID = 1;

/** Gives `work` a new worker that has loaded the game data. The worker ends with it, also when `signal` aborts. */
async function withNewWorker<T>(signal: AbortSignal, work: (ask: Ask) => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    const worker = createSimulationWorker();
    let fail!: (reason: unknown) => void;
    const failure = new Promise<never>((_, reject) => { fail = reject; });
    const stop = () => fail(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    worker.onerror = event => {
        console.error('Simulation worker stopped:', event.message);
        fail(new Error(CHECK_TEXT.generationCrashed));
    };
    const ask: Ask = <T>(request: WorkerRequest, read: (response: WorkerResponse) => T | undefined) => Promise.race([failure, new Promise<T>((resolve, reject) => {
        worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
            if (signal.aborted) return;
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
        const [factorio_data, core] = await Promise.race([failure, Promise.all([loadFactorioData(), generationCore()])]);
        await ask({ type: 'initialize', factorioData: factorio_data, core }, response => response.type === 'initialized' || undefined);
        return await work(ask);
    } finally {
        signal.removeEventListener('abort', stop);
        worker.terminate();
    }
}

/** The page's check of the build: why it refuses the build, or null */
export function checkBuild(config: Config, signal: AbortSignal): Promise<string | null> {
    return withNewWorker(signal, async ask => {
        const { refusal } = await ask({ type: 'validate', requestId: RUN_ID, config }, response => {
            if (response.type === 'validated') return { refusal: null };
            if (response.type !== 'validation-failed') return undefined;
            // the build was not judged
            if (response.internal) throw new Error(response.message);
            return { refusal: response.message };
        });
        return refusal;
    });
}

export interface BackwardSchedulingRun {
    config: Config;
    signal: AbortSignal;
    wait: OutputWait;
    onStart: () => void;
    /** Every clock so far, called when one is added or changed */
    onClocks: (clocks: ClockAlternativeView[]) => void;
}

/** Runs Backward Scheduling alone. The best clock gets the longer last check that the generator gives its selected clock. */
export function runBackwardScheduling({ config, signal, wait, onStart, onClocks }: BackwardSchedulingRun): Promise<{ best: ClockAlternativeView | null; refusal: string | null }> {
    return withNewWorker(signal, async ask => {
        const base = { runId: RUN_ID, config, streamLogs: false };
        let runs: ClockAlternativeRunView[] = [];
        const show = () => onClocks(listClocks(runs, wait).clocks);
        onStart();
        const { refusal } = await ask({ type: 'backward-scheduling', ...base }, response => {
            if (response.type === 'backward-scheduling-clocks') {
                runs = [...runs, response.run];
                show();
            }
            return response.type === 'backward-scheduling-completed' ? response : undefined;
        });
        for (;;) {
            const { best } = listClocks(runs, wait);
            // as the planner does: the check is of a clock that can be selected as one that holds, and each clock gets it once
            if (!best?.finished || !(best.ranking.meets_target_rate || best.verdict === 'stable')) return { best, refusal };
            const check = await ask({ type: 'check-selected', ...base, clock: best.finished },
                response => response.type === 'task-completed' ? response.check : undefined);
            if (check.answer === 'holds') return { best, refusal };
            // a clock that falls short with its close windows merged is listed without the merge again
            const slot = runs.findIndex(run => rowsOf(run).includes(best));
            runs = followChange({ runs }, { kind: 'marked', slot, offset: rowsOf(runs[slot]).indexOf(best), longer_run: check },
                (clock, longer_run) => ({ ...withLongerRun(clock, longer_run), finished: undefined })).runs.filter(run => run !== null);
            show();
        }
    });
}
