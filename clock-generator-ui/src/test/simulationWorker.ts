import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import type { TightenSelectedInput } from 'clock-generator/light';
import type { Config } from 'clock-generator/browser';
import { expect, vi } from 'vitest';
import { openCoreJob } from '@/worker/coreSession';
import type { ClockAlternativeRunView, ClockAlternativeView } from '@/worker/resultTypes';
import type { PlannedResponse, PrimaryCompletedResponse, TaskCompletedResponse, WorkerRequest, WorkerResponse } from '@/worker/types';
import { generate } from './coreGeneration';
import { core_assets } from './coreWasm';
import { isOfAnotherStrategy, selectedBeforeLastStep } from './lowerCounts';

type Send = (data: WorkerRequest) => Promise<WorkerResponse>;
type Engine = typeof import('clock-generator/browser');

/** Starts a fresh worker through its own entry. Every response goes to `responses`; a request gives the last one posted. */
export async function startWorker(responses: WorkerResponse[], data = factorioData) {
    vi.resetModules();
    const port = { postMessage: (response: WorkerResponse) => responses.push(response), onmessage: null as ((event: { data: WorkerRequest }) => Promise<void>) | null };
    vi.stubGlobal('self', port);
    await import('@/worker/simulation.worker');
    const request = async (data: WorkerRequest) => {
        const previous_count = responses.length;
        await port.onmessage!({ data });
        if (data.type !== 'core-end' && responses.length === previous_count) throw new Error(`No worker response for ${data.type}`);
        return responses.at(-1)!;
    };
    const ready = await request({ type: 'initialize', factorioData: data, core: core_assets });
    if (data === factorioData) expect(ready).toEqual({ type: 'initialized' });
    else {
        expect(ready.type).toBe('error');
        expect(ready).not.toHaveProperty('ticket');
    }
    return request;
}

/** Runs the engine, which only a test file may load, on the simulator that the site loads */
export async function withCoreBackend<T>(loadEngine: () => Promise<Engine>, run: (engine: Engine) => T) {
    const engine = await loadEngine();
    const job = openCoreJob(core_assets.module, factorioData);
    engine.installRunBackend({ core: job, periodic_stock: true });
    try {
        return run(engine);
    } finally {
        engine.installRunBackend(undefined);
        job.close();
    }
}

export async function rebuildSelection(config: Config, input: TightenSelectedInput, request: Send) {
    const response = await request({ type: 'tighten-selected', runId: 27, config, streamLogs: false, input: structuredClone(input) });
    expect(response).toMatchObject({ type: 'task-completed', runId: 27, taskId: 'tighten-selected' });
    return (response as TaskCompletedResponse).run;
}

const alternativesOf = (run: ClockAlternativeRunView | null): ClockAlternativeView[] =>
    run === null ? [] : [...run.alternatives, ...(run.also ?? []).flatMap(alternativesOf)];

// generate strips runId and appends the page's selection after the worker responses.
export function generatedClocks(messages: readonly unknown[], include_tightening = true) {
    type Response = Omit<PlannedResponse, 'runId'> | Omit<PrimaryCompletedResponse, 'runId'> | Omit<TaskCompletedResponse, 'runId'>;
    return (messages.slice(0, -1) as Response[]).flatMap(response => {
        if (response.type === 'primary-completed') return alternativesOf(response.primary);
        if (response.type !== 'task-completed') return [];
        if (!include_tightening && (response.taskId === 'tighten-selected' || response.taskId === 'pre-tighten')) return [];
        return alternativesOf(response.run);
    });
}

/**
 * Generates `config` in one worker and tightens the clock selected before Backward Scheduling in a fresh one: the result is the clock the CLI has then. Tightening
 * saves wake-ups where `tightens`, and else gives no clock.
 */
export async function expectRebuiltSelection(loadEngine: () => Promise<Engine>, config: Config, selected_id: string, tightens: boolean) {
    const { results: [generation] } = await generate(config, core_assets);
    const selected = (generation.at(-1) as { order: string[] }).order.find(id => isOfAnotherStrategy({ id }))!;
    expect(selected).toBe(selected_id);
    const before = generatedClocks(generation, false).find(clock => clock.id === selected)!;
    expect(before.tightenInput).toBeDefined();
    const fresh = await startWorker([]);
    const tightened = await rebuildSelection(config, before.tightenInput!, fresh);
    const tighten_reply = generation.find(message => (message as TaskCompletedResponse).taskId === 'tighten-selected')
        ?? generation.find(message => (message as TaskCompletedResponse).taskId === 'pre-tighten');
    expect(tighten_reply).toMatchObject({ run: tightened });
    const rebuilt = tightened?.alternatives[0] ?? before;
    const expected = await withCoreBackend(loadEngine, engine => {
        return selectedBeforeLastStep(engine.generateClockAlternatives(config, { logger: { log() {}, warn() {}, error() {}, debug() {} } }));
    });
    expect(rebuilt).toMatchObject({ id: expected.id, clockWindows: expected.result.clock_windows,
        assessment: { wake_ups_per_minute: expected.assessment.wake_ups_per_minute } });
    if (tightens) {
        expect(rebuilt.assessment.wake_ups_per_minute!).toBeLessThan(before.assessment.wake_ups_per_minute!);
    } else {
        expect(tightened).toBeNull();
    }
    await fresh({ type: 'core-end' });
}
