import type { Config } from 'clock-generator/browser';
import { followChange, rowsOf, withLongerRun } from 'clock-generator/light';
import { CHECK_TEXT } from '@/utils/checkThenGenerate';
import { withNewWorker } from '@/worker/newWorker';
import type { ClockAlternativeRunView, ClockAlternativeView } from '@/worker/resultTypes';
import { listClocks, type OutputWait } from './clockOrder';

// the worker has this one run
const RUN_ID = 1;

const worker_options = {
    onCrash: (event: ErrorEvent) => {
        console.error('Simulation worker stopped:', event.message);
        return new Error(CHECK_TEXT.generationCrashed);
    },
};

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
    }, worker_options);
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
    }, worker_options);
}
