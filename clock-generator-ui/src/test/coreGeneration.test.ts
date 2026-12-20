import { afterEach, expect, it, vi } from 'vitest';
import type { Config } from 'clock-generator/browser';
import type { WorkerRequest, WorkerResponse } from '../worker/types';
import { generate } from './coreGeneration';

afterEach(() => {
    vi.doUnmock('../worker/simulation.worker');
    vi.unstubAllGlobals();
});

function mockPlanning(plan: (run_id: number) => void) {
    const requests: string[] = [];
    vi.doMock('../worker/simulation.worker', () => {
        self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
            requests.push(data.type);
            if (data.type === 'initialize') self.postMessage({ type: 'initialized' } satisfies WorkerResponse);
            if (data.type === 'plan') plan(data.runId);
        };
        return {};
    });
    return requests;
}

it('ends a failed generation before reporting the worker error, without starting the next plan', async () => {
    const requests = mockPlanning(run_id => {
        self.postMessage({ type: 'error', runId: run_id, message: 'plan failed' } satisfies WorkerResponse);
    });
    await expect(generate({} as Config, undefined, 2)).rejects.toThrow('plan failed');
    expect(requests).toEqual(['initialize', 'plan', 'core-end']);
});

it('rejects a duplicate primary even when both replies contain no clock', async () => {
    mockPlanning(run_id => {
        self.postMessage({ type: 'planned', runId: run_id, context: { window_cycle_ticks: 60 }, tasks: [] });
        const reply = { type: 'primary-completed', runId: run_id, primary: null } satisfies WorkerResponse;
        self.postMessage(reply);
        self.postMessage(reply);
    });
    await expect(generate({ setpoint: { counts: 'destroyed' } } as Config)).rejects.toThrow('Unexpected primary response');
});
