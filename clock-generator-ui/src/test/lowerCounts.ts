import type { Config } from 'clock-generator/browser';
import type { ClockAlternativeView } from '../worker/resultTypes';
import type { TaskCompletedResponse } from '../worker/types';
import { generatedClocks, withCoreBackend } from './simulationWorker';

/** The clock a worker's generation selects: the one next to Coordinated Sources that was taken, else as its tightening left it when that made one */
export function selectedClockView(generation: readonly unknown[], selected_id: string): ClockAlternativeView {
    const madeBy = (task_id: string) => (generation as TaskCompletedResponse[])
        .find(response => response.type === 'task-completed' && response.taskId === task_id)?.run?.alternatives[0];
    return madeBy('neighbour-clocks') ?? madeBy('tighten-selected') ?? generatedClocks(generation, false).find(clock => clock.id === selected_id)!;
}

/** The engine's own generation in Node, on the page's simulator. Only a test file may load the engine. */
export function generateOnNode(loadEngine: Parameters<typeof withCoreBackend>[0], config: Config) {
    return withCoreBackend(loadEngine, engine => engine.generateClockAlternatives(config, { logger: { log() {}, warn() {}, error() {}, debug() {} } }));
}
