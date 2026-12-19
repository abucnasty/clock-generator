// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { Config } from 'clock-generator/browser';
import type { KeplerRequest, KeplerReply } from '../worker/types';
import { runKepler } from '../worker/kepler';
import { useKepler } from './useKepler';

const config = {} as Config;
const ordinary = { rate: 2, periodTicks: 960, wakesPerMinute: 60, signalsPerMinute: 67.5, recoveryTicks: 960 };
const request: KeplerRequest = { type: 'kepler-compare', config, runId: 1, requestId: 'r', ordinaryRevision: 'a', inputKey: 'k' };
function verified({ runId, requestId, ordinaryRevision, inputKey }: KeplerRequest): KeplerReply {
    const binding = { runId, requestId, ordinaryRevision, inputKey };
    return { ...binding, type: 'kepler-result', outcome: { kind: 'verified',
        ref: { ...binding, rule: 'kepler_chest_v1', controlsKey: 'c', variant: 'plain' },
        periodTicks: 480, delivered: 16, recoveryTicks: 480, wakesPerMinute: 45,
        signalsPerMinute: 60, comparison: 'better', exportKey: 'e' } };
}

it('checks the worker publication, independently computed input and verified reference', async () => {
    const verify = vi.fn(async () => verified(request));
    for (const change of [{ runId: 2 }, { requestId: 's' }, { ordinaryRevision: 'b' }, { inputKey: 'x' }]) {
        expect((await runKepler({ ...request, ...change }, request, () => 'k', verify)).outcome.kind).toBe('error');
    }
    expect((await runKepler(request, request, () => 'wrong', verify)).outcome.kind).toBe('error');
    expect(verify).not.toHaveBeenCalled();
    const stale = verified(request);
    if (stale.outcome.kind === 'verified') stale.outcome.ref.ordinaryRevision = 'b';
    expect((await runKepler(request, request, () => 'k', async () => stale)).outcome.kind).toBe('error');
    expect(await runKepler(request, request, () => 'k', verify)).toEqual(verified(request));
});

function setup() {
    const compare = vi.fn<(request: KeplerRequest, signal: AbortSignal) => Promise<KeplerReply>>(request => Promise.resolve(verified(request)));
    const transport = { inputKey: () => 'k', compare };
    const { result, unmount } = renderHook(() => useKepler(true, transport));
    const publish = () => act(() => result.current.complete(1, config, ordinary));
    publish();
    expect(compare).not.toHaveBeenCalled();
    return { result, compare, publish, unmount };
}

it('ignores duplicate clicks and late replies after cancel, edit, republication or disposal', async () => {
    const { result, compare, publish, unmount } = setup();
    const card = () => result.current.kepler!;
    act(() => { card().compare(); card().compare(); });
    expect(compare).toHaveBeenCalledTimes(1);
    expect(card().status).toBe('pending');
    act(() => card().cancel());
    expect(compare.mock.calls[0][1].aborted).toBe(true);
    await act(async () => { card().compare(); result.current.invalidate(); });
    expect(result.current.kepler).toBeNull();
    publish();
    act(() => { card().compare(); });
    publish();
    await act(async () => {});
    expect(card().status).toBe('ready');
    expect(compare.mock.calls[2][0].ordinaryRevision).not.toBe(compare.mock.calls[0][0].ordinaryRevision);
    await act(async () => card().compare());
    expect(card().status).toBe('verified');
    publish();
    act(() => { card().compare(); });
    unmount();
    expect(compare.mock.calls.at(-1)![1].aborted).toBe(true);
});

it.each(['runId', 'requestId', 'ordinaryRevision', 'inputKey'] as const)('rejects stale %s on reply or ref', async field => {
    const { result, compare } = setup();
    for (const nested of [false, true]) {
        compare.mockImplementationOnce(async req => {
            const reply = verified(req);
            if (reply.outcome.kind === 'verified') Object.assign(nested ? reply.outcome.ref : reply, { [field]: 'wrong' });
            return reply;
        });
        await act(async () => result.current.kepler!.compare());
        expect(result.current.kepler?.status).toBe('stale');
    }
});

it('expires the verified export action on edit and never reuses an old resolver', async () => {
    const exportClock = vi.fn(() => true);
    const transport = { inputKey: () => 'k', compare: async (req: KeplerRequest) => verified(req), exportClock };
    const { result } = renderHook(() => useKepler(true, transport));
    act(() => result.current.complete(1, config, ordinary));
    await act(async () => result.current.kepler!.compare());
    const card = result.current.kepler!;
    if (card.status !== 'verified') throw Error('expected verification');
    act(() => { card.exportClock!(); });
    expect(exportClock).toHaveBeenCalledWith(card.result.ref, 'e');
    act(() => result.current.invalidate());
    act(() => { card.exportClock!(); });
    expect(exportClock).toHaveBeenCalledTimes(1);
});

it('aborts on disable and cannot resurrect a publication after re-enable', async () => {
    const compare = vi.fn(async (request: KeplerRequest, signal: AbortSignal) => {
        signal.throwIfAborted();
        return verified(request);
    });
    const transport = { inputKey: () => 'k', compare };
    const { result, rerender } = renderHook(enabled => useKepler(enabled, transport), { initialProps: true });
    act(() => result.current.complete(1, config, ordinary));
    const old = result.current.kepler!;
    act(() => { old.compare(); });
    rerender(false);
    await act(async () => {});
    expect(compare.mock.calls[0][1].aborted).toBe(true);
    rerender(true);
    await act(async () => old.compare());
    expect(compare).toHaveBeenCalledTimes(1);
    expect(result.current.kepler).toBeNull();
});

it.each([{ requestId: '' }, { ordinaryRevision: '' }, { inputKey: '' }, { runId: NaN }])('rejects empty bindings %o', async change => {
    const bad = { ...request, ...change };
    const verify = vi.fn(async () => verified(bad));
    await runKepler(bad, bad, () => bad.inputKey, verify);
    expect(verify).not.toHaveBeenCalled();
});

it.each([{ periodTicks: 0 }, { delivered: NaN }, { signalsPerMinute: Infinity }, { recoveryTicks: -1 },
    { wakesPerMinute: -1 }, { comparison: 'unknown' }, { kind: 'error', reason: 'verified' }])('fails closed on malformed outcomes %o', async change => {
    const { compare, result } = setup();
    compare.mockImplementationOnce(async req => {
        const reply = verified(req);
        Object.assign(reply.outcome, change);
        return reply;
    });
    await act(async () => result.current.kepler!.compare());
    expect(result.current.kepler?.status).toBe('stale');
});

it.each(['disable', 'edit', 'unmount'])('clears retained verified bytes on %s', async action => {
    const clear = vi.fn();
    const transport = { inputKey: () => 'k', compare: async (req: KeplerRequest) => verified(req), clear, exportClock: vi.fn(() => true) };
    const { result, rerender, unmount } = renderHook(enabled => useKepler(enabled, transport), { initialProps: true });
    act(() => result.current.complete(1, config, ordinary));
    await act(async () => result.current.kepler!.compare());
    const old = result.current.kepler!;
    if (old.status !== 'verified') throw Error('expected verification');
    if (action === 'disable') { rerender(false); rerender(true); }
    else if (action === 'edit') act(() => result.current.invalidate());
    else unmount();
    old.exportClock!();
    expect(clear).toHaveBeenCalledOnce();
    expect(transport.exportClock).not.toHaveBeenCalled();
});

it.each([{ rate: NaN }, { periodTicks: 0 }, { recoveryTicks: -2 }, { wakesPerMinute: Infinity },
    { signalsPerMinute: -1 }])('withdraws invalid ordinary metrics %o', change => {
    const { result } = setup();
    act(() => result.current.complete(2, config, { ...ordinary, ...change }));
    expect(result.current.kepler).toBeNull();
});
