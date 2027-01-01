// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config, FoundOrbit, OutputTransferSummary, TargetRateMax } from 'clock-generator/browser';
import type { LaneRoleOfLane, LiveCoverage } from '../worker/types';
import { QUERY_LIMIT_MS, QUERY_NO_ANSWER, useDelayedEngineQuery } from './useDelayedEngineQuery';
import { useInserterValidation } from './useInserterValidation';
import { useLaneFacts } from './useLaneFacts';
import { useOutputTransfers } from './useOutputTransfers';
import { useRegionOrbits } from './useRegionOrbits';
import { useTargetRateMax } from './useTargetRateMax';

const askEngine = vi.hoisted(() => vi.fn());
vi.mock('../worker/engineClient', () => ({ askEngine }));

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

const sampleConfig = (rate = 1, copies = 1): Config => ({
    setpoint: { item: { name: 'iron-gear-wheel', quality: 'normal' }, items_per_second: rate, copies },
    machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' }, crafting_speed: 1, productivity: 0 }],
    inserters: [
        { id: 1, source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } },
        { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 } },
    ],
    belts: [{ id: 1, type: 'transport-belt', lanes: [{ ingredient: { name: 'iron-plate', quality: 'normal' }, stack_size: 1 }, { ingredient: null, stack_size: 1 }] }],
    chests: [{ id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
} as Config);

beforeEach(() => {
    vi.useFakeTimers();
    askEngine.mockReset();
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('useDelayedEngineQuery', () => {
    it('debounces asks, restarts on key changes, and reads the latest buildQuery without restarting', async () => {
        const first_config = sampleConfig(1);
        const updated_same_key = sampleConfig(2);
        const second_config = sampleConfig(3);
        const orbits: FoundOrbit[] = [];
        askEngine.mockResolvedValue(orbits);

        const { result, rerender } = renderHook(
            ({ key, config }) => useDelayedEngineQuery({
                key,
                delay_ms: 150,
                enabled: true,
                buildQuery: () => ({ kind: 'region-orbits', config }),
            }),
            { initialProps: { key: 'a', config: first_config } },
        );

        act(() => { vi.advanceTimersByTime(100); });
        expect(askEngine).not.toHaveBeenCalled();

        // Changing only the closure payload keeps the existing timer and asks with the latest config.
        rerender({ key: 'a', config: updated_same_key });
        act(() => { vi.advanceTimersByTime(49); });
        expect(askEngine).not.toHaveBeenCalled();

        // Changing the key resets the wait.
        rerender({ key: 'b', config: second_config });
        act(() => { vi.advanceTimersByTime(149); });
        expect(askEngine).not.toHaveBeenCalled();

        await act(async () => { vi.advanceTimersByTime(1); });
        expect(askEngine).toHaveBeenCalledExactlyOnceWith({ kind: 'region-orbits', config: second_config });
        expect(result.current).toEqual({ answer: orbits, failed: false, late: false, error: null, current: true });
    });

    it('drops a stale answer when the question changes while a reply is in flight', async () => {
        const first = deferred<FoundOrbit[] | null>();
        const second = deferred<FoundOrbit[] | null>();
        const stale_orbits = [{ kind: 'stale' }] as unknown as FoundOrbit[];
        const fresh_orbits = [{ kind: 'fresh' }] as unknown as FoundOrbit[];
        askEngine.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

        const config_a = sampleConfig(1);
        const config_b = sampleConfig(2);
        const { result, rerender } = renderHook(
            ({ key, config }) => useDelayedEngineQuery({
                key,
                delay_ms: 100,
                enabled: true,
                buildQuery: () => ({ kind: 'region-orbits', config }),
            }),
            { initialProps: { key: 'a', config: config_a } },
        );

        act(() => { vi.advanceTimersByTime(100); });
        expect(askEngine).toHaveBeenCalledTimes(1);

        rerender({ key: 'b', config: config_b });
        expect(result.current).toEqual({ answer: null, failed: false, late: false, error: null, current: false });

        // Late reply for key 'a' must never appear for key 'b'.
        await act(async () => { first.resolve(stale_orbits); await Promise.resolve(); });
        expect(result.current).toEqual({ answer: null, failed: false, late: false, error: null, current: false });

        act(() => { vi.advanceTimersByTime(100); });
        expect(askEngine).toHaveBeenCalledTimes(2);
        await act(async () => { second.resolve(fresh_orbits); await Promise.resolve(); });
        expect(result.current).toEqual({ answer: fresh_orbits, failed: false, late: false, error: null, current: true });
    });

    it('retains the last answer across a matching keep_key, drops stale replies, and clears on keep_key change', async () => {
        const max_a = { per_copy: { numerator: 10, denominator: 1 } } as unknown as TargetRateMax;
        const max_b = { per_copy: { numerator: 20, denominator: 1 } } as unknown as TargetRateMax;
        const max_c = { per_copy: { numerator: 30, denominator: 1 } } as unknown as TargetRateMax;
        const second = deferred<TargetRateMax | null>();
        const third = deferred<TargetRateMax | null>();
        askEngine
            .mockResolvedValueOnce(max_a)
            .mockReturnValueOnce(second.promise)
            .mockReturnValueOnce(third.promise);

        const config = sampleConfig();
        const { result, rerender } = renderHook(
            ({ key, keep_key }) => useDelayedEngineQuery({
                key,
                keep_key,
                delay_ms: 200,
                enabled: true,
                buildQuery: () => ({ kind: 'target-rate-max', config }),
            }),
            { initialProps: { key: 'r1', keep_key: 'build-1' } },
        );

        await act(async () => { vi.advanceTimersByTime(200); });
        expect(result.current).toEqual({ answer: max_a, failed: false, late: false, error: null, current: true });

        // Same keep_key retains max_a while waiting for r2.
        rerender({ key: 'r2', keep_key: 'build-1' });
        expect(result.current).toEqual({ answer: max_a, failed: false, late: false, error: null, current: false });
        act(() => { vi.advanceTimersByTime(200); });

        // Change to r3 before r2 resolves; r2's late answer must be ignored.
        rerender({ key: 'r3', keep_key: 'build-1' });
        await act(async () => { second.resolve(max_b); await Promise.resolve(); });
        expect(result.current).toEqual({ answer: max_a, failed: false, late: false, error: null, current: false });

        // Different keep_key immediately drops the retained answer.
        rerender({ key: 'r4', keep_key: 'build-2' });
        expect(result.current).toEqual({ answer: null, failed: false, late: false, error: null, current: false });

        act(() => { vi.advanceTimersByTime(200); });
        await act(async () => { third.resolve(max_c); await Promise.resolve(); });
        expect(result.current).toEqual({ answer: max_c, failed: false, late: false, error: null, current: true });
    });

    it('records errors on the current question and ignores stale rejections', async () => {
        const boom = new Error('worker failed');
        const first = deferred<FoundOrbit[] | null>();
        const second = deferred<FoundOrbit[] | null>();
        askEngine.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

        const config = sampleConfig();
        const { result, rerender } = renderHook(
            ({ key }) => useDelayedEngineQuery({
                key,
                delay_ms: 100,
                enabled: true,
                buildQuery: () => ({ kind: 'region-orbits', config }),
            }),
            { initialProps: { key: 'a' } },
        );

        act(() => { vi.advanceTimersByTime(100); });
        rerender({ key: 'b' });

        await act(async () => { first.reject(new Error('stale error')); await Promise.resolve(); });
        expect(result.current).toEqual({ answer: null, failed: false, late: false, error: null, current: false });

        act(() => { vi.advanceTimersByTime(100); });
        await act(async () => { second.reject(boom); await Promise.resolve(); });
        expect(result.current).toEqual({ answer: null, failed: true, late: false, error: boom, current: true });
    });

    it('keeps existing state and invokes onError when keep_on_error is set, and preserves equal references', async () => {
        const first_answer: LiveCoverage = {
            issues: [], refusal: null, refusal_inserters: [], pickupsNotTested: [],
            laneSharedByCopies: null, laneSharedByCopiesInserters: [], sideLoadedDrops: [],
            lanesExactlyFull: null, lanesExactlyFullInserters: [], copyGapNeeded: null,
            dropRoom: null, machinePrototypes: [],
        };
        const equal_copy: LiveCoverage = { ...first_answer };
        const onError = vi.fn();
        const failure = new Error('transient');
        askEngine
            .mockResolvedValueOnce(first_answer)
            .mockResolvedValueOnce(equal_copy)
            .mockRejectedValueOnce(failure);

        const config = sampleConfig();
        const { result, rerender } = renderHook(
            ({ enabled }) => useDelayedEngineQuery({
                key: 'k1',
                delay_ms: 200,
                enabled,
                buildQuery: () => ({ kind: 'inserter-coverage', config }),
                isEqual: (previous, next) => JSON.stringify(previous) === JSON.stringify(next),
                onError,
                keep_on_error: true,
            }),
            { initialProps: { enabled: true } },
        );

        await act(async () => { vi.advanceTimersByTime(200); });
        expect(result.current.answer).toBe(first_answer);

        // Re-asking the same key with an equal object preserves reference identity.
        rerender({ enabled: false });
        rerender({ enabled: true });
        await act(async () => { vi.advanceTimersByTime(200); });
        expect(result.current.answer).toBe(first_answer);

        // A failed re-ask calls onError and keeps the existing answer.
        rerender({ enabled: false });
        rerender({ enabled: true });
        await act(async () => { vi.advanceTimersByTime(200); });
        expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
        expect(result.current.answer).toBe(first_answer);
        expect(result.current.failed).toBe(false);
    });

    it('cancels pending timers and drops in-flight replies and errors on unmount', async () => {
        const onError = vi.fn();
        const config = sampleConfig();

        // Unmount before the timer fires.
        const early = renderHook(() => useDelayedEngineQuery({
            key: 'early',
            delay_ms: 200,
            enabled: true,
            buildQuery: () => ({ kind: 'region-orbits', config }),
            onError,
        }));
        act(() => { vi.advanceTimersByTime(100); });
        early.unmount();
        act(() => { vi.advanceTimersByTime(200); });
        expect(askEngine).not.toHaveBeenCalled();

        // Unmount while an ask is in flight (both resolve and reject).
        const pending_ok = deferred<FoundOrbit[] | null>();
        const pending_err = deferred<FoundOrbit[] | null>();
        askEngine.mockReturnValueOnce(pending_ok.promise).mockReturnValueOnce(pending_err.promise);

        const resolving = renderHook(() => useDelayedEngineQuery({
            key: 'ok',
            delay_ms: 100,
            enabled: true,
            buildQuery: () => ({ kind: 'region-orbits', config }),
            onError,
        }));
        act(() => { vi.advanceTimersByTime(100); });
        resolving.unmount();
        await act(async () => { pending_ok.resolve([]); await Promise.resolve(); });

        const rejecting = renderHook(() => useDelayedEngineQuery({
            key: 'err',
            delay_ms: 100,
            enabled: true,
            buildQuery: () => ({ kind: 'region-orbits', config }),
            onError,
        }));
        act(() => { vi.advanceTimersByTime(100); });
        rejecting.unmount();
        await act(async () => { pending_err.reject(new Error('late')); await Promise.resolve(); });

        expect(onError).not.toHaveBeenCalled();
    });
});

describe('delayed engine query hooks', () => {
    it('useLaneFacts waits 120 ms and clears roles on error', async () => {
        const roles: LaneRoleOfLane[] = [{ belt_id: 1, lane: 1, role: 'input' }];
        askEngine.mockResolvedValueOnce(roles).mockRejectedValueOnce(new Error('bad'));

        const { result, rerender } = renderHook(({ config }) => useLaneFacts(config, true), {
            initialProps: { config: sampleConfig(1, 1) },
        });
        act(() => { vi.advanceTimersByTime(119); });
        expect(askEngine).not.toHaveBeenCalled();

        await act(async () => { vi.advanceTimersByTime(1); });
        expect(result.current.roles).toEqual(roles);

        rerender({ config: sampleConfig(1, 2) });
        expect(result.current.roles).toBeNull();
        await act(async () => { vi.advanceTimersByTime(120); });
        expect(result.current.roles).toBeNull();
    });

    it('useRegionOrbits waits 180 ms and returns null on error', async () => {
        const orbits = [{ machines: [1] }] as unknown as FoundOrbit[];
        askEngine.mockResolvedValueOnce(orbits).mockRejectedValueOnce(new Error('bad'));

        const { result, rerender } = renderHook(({ config }) => useRegionOrbits(config, true), {
            initialProps: { config: sampleConfig(1) },
        });
        act(() => { vi.advanceTimersByTime(179); });
        expect(askEngine).not.toHaveBeenCalled();

        await act(async () => { vi.advanceTimersByTime(1); });
        expect(result.current).toEqual(orbits);

        rerender({ config: sampleConfig(2) });
        expect(result.current).toBeNull();
        await act(async () => { vi.advanceTimersByTime(180); });
        expect(result.current).toBeNull();
    });

    it('useOutputTransfers waits 180 ms, drops stale replies, and settles with empty transfers and message on error', async () => {
        const transfers = [{ machine_id: 1 }] as unknown as OutputTransferSummary[];
        const stale_transfers = [{ machine_id: 99 }] as unknown as OutputTransferSummary[];
        const in_flight = deferred<{ transfers: OutputTransferSummary[]; generation_issues: [] }>();
        askEngine
            .mockResolvedValueOnce({ transfers, generation_issues: [] })
            .mockReturnValueOnce(in_flight.promise)
            .mockRejectedValueOnce(new Error('route blocked'))
            .mockRejectedValueOnce('non-error');

        const { result, rerender } = renderHook(({ config }) => useOutputTransfers(config, true), {
            initialProps: { config: sampleConfig(1) },
        });
        expect(result.current).toEqual({ transfers: null, generationIssues: [], error: null, updating: true });

        act(() => { vi.advanceTimersByTime(179); });
        expect(askEngine).not.toHaveBeenCalled();
        await act(async () => { vi.advanceTimersByTime(1); });
        expect(result.current).toEqual({ transfers, generationIssues: [], error: null, updating: false });

        // Start a query for rate 2, then switch to rate 3 before rate 2 resolves; rate 2's late reply must be ignored.
        rerender({ config: sampleConfig(2) });
        expect(result.current.updating).toBe(true);
        act(() => { vi.advanceTimersByTime(180); });
        rerender({ config: sampleConfig(3) });
        await act(async () => { in_flight.resolve({ transfers: stale_transfers, generation_issues: [] }); await Promise.resolve(); });
        expect(result.current).toEqual({ transfers: null, generationIssues: [], error: null, updating: true });

        await act(async () => { vi.advanceTimersByTime(180); });
        expect(result.current).toEqual({ transfers: [], generationIssues: [], error: 'route blocked', updating: false });

        rerender({ config: sampleConfig(4) });
        await act(async () => { vi.advanceTimersByTime(180); });
        expect(result.current.error).toBe('Could not check output routes.');
    });

    it('useTargetRateMax waits 200 ms, keeps max across rate edits, drops stale replies across build edits, substitutes 1 for non-positive rate, and clears on error', async () => {
        const max_value = { per_copy: { numerator: 5, denominator: 1 } } as unknown as TargetRateMax;
        const stale_max = { per_copy: { numerator: 99, denominator: 1 } } as unknown as TargetRateMax;
        const in_flight = deferred<TargetRateMax | null>();
        askEngine
            .mockResolvedValueOnce(max_value)
            .mockRejectedValueOnce(new Error('fail'))
            .mockResolvedValueOnce(max_value)
            .mockReturnValueOnce(in_flight.promise);

        const { result, rerender } = renderHook(({ config }) => useTargetRateMax(config, true), {
            initialProps: { config: sampleConfig(0, 1) },
        });
        act(() => { vi.advanceTimersByTime(199); });
        expect(askEngine).not.toHaveBeenCalled();

        await act(async () => { vi.advanceTimersByTime(1); });
        expect(askEngine).toHaveBeenLastCalledWith({
            kind: 'target-rate-max',
            config: expect.objectContaining({ setpoint: expect.objectContaining({ items_per_second: 1 }) }),
        });
        expect(result.current).toEqual({ max: max_value, current: true, failed: false, late: false, error: null });

        // Rate change keeps max with current: false until settled; error clears max and marks current: true.
        rerender({ config: sampleConfig(2, 1) });
        expect(result.current).toEqual({ max: max_value, current: false, failed: false, late: false, error: null });
        await act(async () => { vi.advanceTimersByTime(200); });
        expect(result.current).toEqual({ max: null, current: true, failed: true, late: false, error: expect.any(Error) });

        // Restore an answer, start a rate edit on build 1, then change copies (build 2) before it resolves.
        rerender({ config: sampleConfig(3, 1) });
        await act(async () => { vi.advanceTimersByTime(200); });
        expect(result.current).toEqual({ max: max_value, current: true, failed: false, late: false, error: null });

        rerender({ config: sampleConfig(4, 1) });
        expect(result.current).toEqual({ max: max_value, current: false, failed: false, late: false, error: null });
        act(() => { vi.advanceTimersByTime(200); });

        rerender({ config: sampleConfig(4, 2) });
        expect(result.current).toEqual({ max: null, current: false, failed: false, late: false, error: null });
        await act(async () => { in_flight.resolve(stale_max); await Promise.resolve(); });
        expect(result.current).toEqual({ max: null, current: false, failed: false, late: false, error: null });
    });

    it('useInserterValidation logs active errors and suppresses logging after unmount', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const pending = deferred<LiveCoverage>();
        askEngine.mockRejectedValueOnce(new Error('boom')).mockReturnValueOnce(pending.promise);

        const first = renderHook(() => useInserterValidation(sampleConfig(1), true));
        await act(async () => { vi.advanceTimersByTime(200); });
        expect(first.result.current).toEqual({ coverage: null, settled: true, failed: true, late: false, error: expect.any(Error) });
        expect(errorSpy).toHaveBeenCalledTimes(1);
        first.unmount();

        const second = renderHook(() => useInserterValidation(sampleConfig(2), true));
        act(() => { vi.advanceTimersByTime(200); });
        second.unmount();
        await act(async () => { pending.reject(new Error('late')); await Promise.resolve(); });
        expect(errorSpy).toHaveBeenCalledTimes(1);
    });

    it('keeps waiting with no limit in Form mode and keeps the previous rate max after 30 s', async () => {
        const max_value = { per_copy: { numerator: 5, denominator: 1 } } as unknown as TargetRateMax;
        const hung = deferred<TargetRateMax | null>();
        askEngine.mockResolvedValueOnce(max_value).mockReturnValueOnce(hung.promise);

        const { result, rerender } = renderHook(({ config }) => useTargetRateMax(config, true), {
            initialProps: { config: sampleConfig(1, 1) },
        });
        await act(async () => { vi.advanceTimersByTime(200); });
        expect(result.current).toEqual({ max: max_value, current: true, failed: false, late: false, error: null });

        rerender({ config: sampleConfig(2, 1) });
        await act(async () => { vi.advanceTimersByTime(200 + QUERY_LIMIT_MS + 10_000); });
        expect(result.current).toEqual({ max: max_value, current: false, failed: false, late: false, error: null });
    });

    it('times out a hung query when limit_ms is set, waits again without re-asking, and accepts the late answer', async () => {
        const hung = deferred<LiveCoverage>();
        const onError = vi.fn();
        askEngine.mockReturnValueOnce(hung.promise);
        const { result, rerender } = renderHook(
            ({ wait_again }) => useDelayedEngineQuery({
                key: 'hung', delay_ms: 200, enabled: true, limit_ms: QUERY_LIMIT_MS, wait_again,
                buildQuery: () => ({ kind: 'inserter-coverage', config: sampleConfig(1) }), onError,
            }),
            { initialProps: { wait_again: 0 } },
        );
        await act(async () => { vi.advanceTimersByTime(200 + QUERY_LIMIT_MS - 1); });
        expect(result.current.current).toBe(false);
        await act(async () => { vi.advanceTimersByTime(1); });
        expect(result.current).toMatchObject({ current: true, failed: true, late: true, error: new Error(QUERY_NO_ANSWER) });
        expect(onError).toHaveBeenCalledTimes(1);
        expect(askEngine).toHaveBeenCalledTimes(1);

        // Waiting again restarts the timer without sending a second query
        rerender({ wait_again: 1 });
        expect(result.current).toEqual({ answer: null, current: false, failed: false, late: false, error: null });
        expect(askEngine).toHaveBeenCalledTimes(1);

        const late_answer = { issues: [] } as unknown as LiveCoverage;
        await act(async () => { hung.resolve(late_answer); await Promise.resolve(); });
        expect(result.current).toEqual({ answer: late_answer, current: true, failed: false, late: false, error: null });
        expect(askEngine).toHaveBeenCalledTimes(1);
    });
});
