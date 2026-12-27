import type { Config } from 'clock-generator/browser';
import type { ClockAlternativeView } from '../worker/resultTypes';
import type { TaskCompletedResponse } from '../worker/types';
import { generatedClocks, withCoreBackend } from './simulationWorker';

/** The clock a worker's generation selects: the one next to Coordinated Sources that was taken (`taken`: its place in that reply), else as its tightening left it when that made one */
export function selectedClockView(generation: readonly unknown[], selected_id: string, taken: number | undefined): ClockAlternativeView {
    const replyOf = (task_id: string) => (generation as TaskCompletedResponse[]).find(response => response.type === 'task-completed' && response.taskId === task_id);
    if (taken !== undefined) return replyOf('neighbour-clocks')!.neighbours![taken].alternatives[0];
    return replyOf('tighten-selected')?.run?.alternatives[0] ?? generatedClocks(generation, false).find(clock => clock.id === selected_id)!;
}

/** The engine's own generation in Node, on the page's simulator. Only a test file may load the engine. */
export function generateOnNode(loadEngine: Parameters<typeof withCoreBackend>[0], config: Config) {
    return withCoreBackend(loadEngine, engine => engine.generateClockAlternatives(config, { logger: { log() {}, warn() {}, error() {}, debug() {} } }));
}
