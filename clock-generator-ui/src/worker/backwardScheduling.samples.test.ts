import logisticSample from 'clock-generator/resources/config-samples/science/logistic/logistic-240.json?raw';
import { afterEach, expect, it, vi } from 'vitest';
import type { Config } from 'clock-generator/browser';
import { generate, startWorker } from '../test/coreGeneration';
import { core_assets } from '../test/coreWasm';
import { configToFormData, formDataToConfig } from '../utils/configForm/configMapping';
import type { WorkerResponse } from './types';

afterEach(() => { vi.unstubAllGlobals(); });

const logistic = formDataToConfig(configToFormData(JSON.parse(logisticSample) as Config));

/** Backward Scheduling alone on a new worker: its clocks and what the simulator counted for them, without the measured times */
async function runAlone(core = core_assets, onRequest?: Parameters<typeof startWorker>[1]) {
    const send = await startWorker(core, onRequest);
    const responses = await send({ type: 'backward-scheduling', runId: 1, config: logistic, streamLogs: false });
    await send({ type: 'core-end' });
    const of = <T extends WorkerResponse['type']>(type: T) => responses.filter((it): it is Extract<WorkerResponse, { type: T }> => it.type === type);
    return {
        clocks: of('backward-scheduling-clocks').map(it => it.run), end: responses.at(-1),
        work: of('core-counts').map(({ counts: { answered, answered_by, ticks } }) => ({ answered, answered_by, ticks })),
    };
}

it('makes the same clocks with the same counted work before and after a generation on other workers', async () => {
    const before = await runAlone();
    await generate(logistic, core_assets);
    const after = await runAlone();

    expect(before.end).toEqual({ type: 'backward-scheduling-completed', runId: 1, refusal: null });
    expect(before.clocks.length).toBeGreaterThan(1);
    expect(before.work[0].ticks!.judged).toBeGreaterThan(0);
    expect(after).toEqual(before);
}, 600_000);

it('posts an error of the simulator as an error, not as a refusal of the strategy', async () => {
    const { clocks, end } = await runAlone({ module: new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)) });
    expect(clocks).toEqual([]);
    expect(end).toMatchObject({ type: 'error', runId: 1, message: expect.stringContaining('The simulator job did not open') as string });
});

it('posts an error where the simulator is lost in the first planning run, which the strategy takes for a period it cannot plan', async () => {
    let is_lost = false;
    const { clocks, end } = await runAlone(core_assets, (_, closeJob) => { is_lost ||= closeJob(); });
    expect(is_lost).toBe(true);
    expect(clocks).toEqual([]);
    expect(end).toMatchObject({ type: 'error', runId: 1, message: expect.stringContaining('no job ') as string });
});
