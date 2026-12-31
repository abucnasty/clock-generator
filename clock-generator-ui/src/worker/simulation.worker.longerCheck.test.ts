import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from 'clock-generator/browser';
import type { FinishedClock } from 'clock-generator/light';
import { core_module } from '../test/coreWasm';
import { belt, build, infinityChest, inserter, machine } from '../test/fixtures';
import { formDataToConfig } from '../utils/configForm/configMapping';
import type { CoreAssets, WorkerRequest, WorkerResponse } from './types';

afterEach(() => { vi.unstubAllGlobals(); });

async function startWorker(given?: CoreAssets) {
    vi.resetModules();
    const posted: WorkerResponse[] = [];
    const port = {
        postMessage: (response: WorkerResponse) => posted.push(structuredClone(response)),
        onmessage: null as ((event: { data: WorkerRequest }) => Promise<void>) | null,
    };
    vi.stubGlobal('self', port);
    await import('./simulation.worker');
    const send = async (data: WorkerRequest) => {
        const from = posted.length;
        await port.onmessage!({
            data: data.type === 'initialize'
                ? { ...structuredClone({ ...data, core: undefined }), ...(data.core && { core: data.core }) }
                : structuredClone(data),
        });
        return posted.slice(from);
    };
    expect(await send({ type: 'initialize', factorioData, ...(given && { core: given }) })).toEqual([{ type: 'initialized' }]);
    return send;
}

describe('independent longer-check worker handler', () => {
    const sample_config: Config = formDataToConfig(build({
        machines: [machine(1)],
        belts: [belt(1)],
        chests: [infinityChest(1)],
        inserters: [
            inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }),
            inserter(2),
        ],
    }));
    const sample_clock: FinishedClock = {
        clock_windows: { 'inserter:1': [{ start: 0, end: 10 }], 'inserter:2': [{ start: 0, end: 10 }] },
        window_cycle_ticks: 60,
        counter: { ticks: 60, scale: 1 },
        expected_output_items: 2,
        swings: {},
        wired_inserters: [1, 2],
        planned: {},
    };

    it('runs runCheckSelectedTask independently without a generation ticket and releases the core backend', async () => {
        const send = await startWorker({ module: core_module });
        const replies = await send({
            type: 'longer-check',
            requestId: 7,
            config: sample_config,
            clock: sample_clock,
        });
        expect(replies).toHaveLength(1);
        expect(replies[0]).toMatchObject({ type: 'longer-check-completed', requestId: 7 });
        const completed = replies[0] as Extract<WorkerResponse, { type: 'longer-check-completed' }>;
        expect(['holds', 'none', 'falls_short']).toContain(completed.check.answer);
        expect((await import('clock-generator/browser')).runBackendCounts()).toBeUndefined();
    }, 60_000);

    it('returns longer-check-failed when simulator assets are unavailable', async () => {
        const send = await startWorker(undefined);
        const replies = await send({
            type: 'longer-check',
            requestId: 9,
            config: sample_config,
            clock: sample_clock,
        });
        expect(replies).toEqual([
            expect.objectContaining({
                type: 'longer-check-failed',
                requestId: 9,
                message: expect.stringContaining('The simulator module was not supplied'),
            }),
        ]);
    }, 60_000);
});
