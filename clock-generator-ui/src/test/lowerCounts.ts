import type { Config } from 'clock-generator/browser';
import type { ClockAlternativeView } from '../worker/resultTypes';
import { proofClocksOf, type WorkerResponse } from '../worker/types';
import { withCoreBackend } from './simulationWorker';

/** Whether a clock is not one of Backward Scheduling, which runs last: the best of the others is the one selected before that step */
export const isOfAnotherStrategy = ({ id }: { id: string }): boolean => !/^backward_scheduling(_\d+)?$/.test(id);

/** The clock that a generation of the engine selected before Backward Scheduling ran */
export function selectedBeforeLastStep<T extends { id: string }>({ alternatives, order }: { alternatives: T[]; order: number[] }): T {
    return order.map(index => alternatives[index]).find(isOfAnotherStrategy)!;
}

/**
 * The clock of the worker's replies that the planner selected (`selections` of `generate`), known by its blueprint: a clock with close
 * windows merged is not the one it was merged from, and one that the longer check refused is in the replies but not selected.
 */
export function selectedClockView(replies: readonly unknown[], selected: { id: string } & Partial<Pick<ClockAlternativeView, 'blueprintString'>> | undefined): ClockAlternativeView {
    if (selected?.blueprintString === undefined) throw new Error('No selected clock');
    const clocks = (replies as WorkerResponse[]).flatMap(reply => reply.type === 'primary-completed' ? proofClocksOf(reply.primary)
        : reply.type === 'task-completed' ? [reply.run, reply.smallerTimeStudy?.run ?? null, ...(reply.neighbours ?? [])].flatMap(proofClocksOf) : []);
    const clock = clocks.find(it => it.id === selected.id && it.blueprintString === selected.blueprintString);
    if (clock === undefined) throw new Error(`No reply of the worker has the selected clock ${selected.id}`);
    return clock;
}

/** The engine's own generation in Node, on the page's simulator. Only a test file may load the engine. */
export function generateOnNode(loadEngine: Parameters<typeof withCoreBackend>[0], config: Config) {
    return withCoreBackend(loadEngine, engine => engine.generateClockAlternatives(config, { logger: { log() {}, warn() {}, error() {}, debug() {} } }));
}
