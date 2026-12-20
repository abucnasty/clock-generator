import { afterEach, expect, it, vi } from 'vitest';
import type { Config } from 'clock-generator/browser';
import type { WorkerRequest, WorkerResponse } from '../worker/types';
import { generate } from './coreGeneration';

afterEach(() => {
    vi.doUnmock('../worker/simulation.worker');
    vi.unstubAllGlobals();
});

it('ends a failed generation before reporting the worker error, without starting the next plan', async () => {
    const requests: string[] = [];
    vi.doMock('../worker/simulation.worker', () => {
        self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
            requests.push(data.type);
            if (data.type === 'initialize') self.postMessage({ type: 'initialized' } satisfies WorkerResponse);
            if (data.type === 'plan') self.postMessage({ type: 'error', runId: data.runId, message: 'plan failed' } satisfies WorkerResponse);
        };
        return {};
    });
    await expect(generate({} as Config, undefined, 2)).rejects.toThrow('plan failed');
    expect(requests).toEqual(['initialize', 'plan', 'core-end']);
});
