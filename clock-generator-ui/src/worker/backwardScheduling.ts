import type { ClockAlternativeRun, Config, GenerateClockOptions } from 'clock-generator/browser';
import type { ClockAlternativeRunView } from './resultTypes';
import type { BackwardSchedulingRequest, WorkerResponse } from './types';
import type { WorkerClockGenerator } from './workerViews';

interface Deps {
    clock_generator: WorkerClockGenerator;
    toRunView: (run: ClockAlternativeRun, config: Config) => ClockAlternativeRunView | null;
    screenText: (text: string) => string;
    postResponse: (response: WorkerResponse) => void;
}

/** Runs Backward Scheduling alone and posts each clock when it is checked. An error that is no refusal of the strategy goes on to the caller. */
export function backwardSchedulingAnswer({ runId }: BackwardSchedulingRequest, given: Config, options: GenerateClockOptions,
    { clock_generator, toRunView, screenText, postResponse }: Deps): WorkerResponse {
    const config = clock_generator.withoutOutsideSupply(given);
    const refusal = clock_generator.runBackwardSchedulingAlone(given, options, run =>
        postResponse({ type: 'backward-scheduling-clocks', runId, run: toRunView(run, config)! }));
    return { type: 'backward-scheduling-completed', runId, refusal: refusal === null ? null : screenText(clock_generator.withEntityNames(refusal, config.chests)) };
}
