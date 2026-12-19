import { afterEach, expect, it, vi } from 'vitest';
import type { OrdinarySelection } from 'clock-generator/browser';
import { keplerClient } from './keplerClient';
import type { KeplerRequest } from './types';
import { digest } from './keplerVersion';

const worker = vi.hoisted(() => ({
    onmessage: vi.fn<(event: { data: unknown }) => void>(),
    onerror: () => {},
    postMessage: vi.fn(),
    terminate: vi.fn(),
}));
vi.mock('./engineClient', () => ({ createSimulationWorker: () => worker, loadFactorioData: async () => '{}' }));
vi.mock('./coreClient', () => ({ generationCore: async () => ({}) }));

const binding = { runId: 1, requestId: 'r', ordinaryRevision: 'a', inputKey: 'k' };
const request = { ...binding, type: 'kepler-compare', config: {} } as KeplerRequest;
const cost = { ...binding, outcome: 'verified', stage: 'comparison', rule: 'kepler_chest_v1',
    attempts: 1, dispatches: 1, batch_members: 0, refused: 0, unknown: 0,
    before: { panics: 0, answered: { seam: 0 } }, after: { panics: 0, answered: { seam: 1 } },
    ledger: { rows: [{ maker: 'kepler_chest_v1', purpose: 'planning', loop: 'prepare_step', stage: 'prepare', runs: 1, ticks: 1 }] } };
function start() {
    const client = keplerClient();
    const controller = new AbortController();
    const result = client.compare(request, controller.signal, binding, {} as OrdinarySelection);
    return { controller, result, client };
}

afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
});

it.each(['opening', 'running', 'timeout', 'error'])('terminates a comparison during %s', async phase => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, 'debug');
    const { controller, result } = start();
    if (phase !== 'opening') worker.onmessage({ data: { type: 'initialized' } });
    if (phase === 'timeout') vi.advanceTimersByTime(120000);
    else if (phase === 'error') worker.onerror();
    else controller.abort();
    await expect(result).rejects.toThrow();
    expect(log).toHaveBeenCalledWith('Kepler', expect.objectContaining({ unknown: 1,
        reason: phase === 'timeout' ? 'timeout' : phase === 'error' ? 'engine' : 'cancelled' }));
    expect(worker.terminate).toHaveBeenCalledOnce();
});

it.each(['blueprint', 'schedule'])('rejects a changed %s and keeps no export', async field => {
    const plain = { blueprint: 'tested', schedule: 'schedule' };
    const export_key = await digest(JSON.stringify([plain.blueprint, plain.schedule]));
    const ref = { ...binding, controlsKey: 'c', rule: 'kepler_chest_v1', variant: 'plain' } as const;
    const { result, client } = start();
    worker.onmessage({ data: { type: 'initialized' } });
    worker.onmessage({ data: { ...binding, type: 'kepler-result', plain: { ...plain, [field]: 'other' },
        cost, outcome: { kind: 'verified', ref, exportKey: export_key, comparison: 'tie',
            periodTicks: 480, delivered: 16, recoveryTicks: 0, wakesPerMinute: 42, signalsPerMinute: 90 } } });
    await expect(result).rejects.toThrow('Invalid comparison export');
    expect(client.exportClock!(ref, export_key)).toBe(false);
    expect(worker.terminate).toHaveBeenCalledOnce();
});

it.each([{ unknown: 1 }, { refused: 1 }, { failure: 'timeout' }, { rule: 'other' }, { stage: 'other' },
    { ledger: undefined }, { ledger: { rows: [] } }, { dispatches: 0 }])('blocks incomplete verification cost %j', async patch => {
    const plain = { blueprint: 'tested', schedule: 'schedule' };
    const key = await digest(JSON.stringify([plain.blueprint, plain.schedule]));
    const ref = { ...binding, controlsKey: 'c', rule: 'kepler_chest_v1', variant: 'plain' } as const;
    const { result, client } = start();
    worker.onmessage({ data: { type: 'initialized' } });
    worker.onmessage({ data: { ...binding, type: 'kepler-result', plain,
        cost: { ...cost, ...patch }, outcome: { kind: 'verified', ref, exportKey: key, comparison: 'tie',
            periodTicks: 480, delivered: 16, recoveryTicks: 0, wakesPerMinute: 42, signalsPerMinute: 90 } } });
    await expect(result).rejects.toThrow();
    expect(client.exportClock!(ref, key)).toBe(false);
});
