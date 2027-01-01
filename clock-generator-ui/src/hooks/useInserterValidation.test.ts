// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from 'clock-generator/browser';
import type { LiveCoverage } from '../worker/types';
import { suppliedBeltConfig } from '../test/suppliedBelt';
import { useInserterValidation } from './useInserterValidation';

const askEngine = vi.hoisted(() => vi.fn());
vi.mock('../worker/engineClient', () => ({ askEngine }));

/** A gear build whose output inserter's filters are a blacklist of iron plates, as Sidecar captures one */
const blacklisting = (fields: object = {}): Config => ({
    setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
    inserters: [
        { id: 1, source: { type: 'belt', id: 1, pickup_length: 1 }, sink: { type: 'machine', id: 1 } },
        { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, filters: [{ name: "iron-plate", quality: "normal" }], filter_mode: 'blacklist', ...fields },
    ],
    belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] }],
    chests: [{ id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
} as Config);
const refused: LiveCoverage = { issues: [], refusal: 'Inserter 2: `filter_mode` "blacklist" is refused', refusal_inserters: [], pickupsNotTested: [], laneSharedByCopies: null, laneSharedByCopiesInserters: [], sideLoadedDrops: [], lanesExactlyFull: null, lanesExactlyFullInserters: [], copyGapNeeded: null, dropRoom: null, machinePrototypes: [] };
const targeting = { ...blacklisting(), machines: [{ ...blacklisting().machines[0], result_target: { type: 'machine', id: 8 } as const }] } as Config;
const wagon = { ...blacklisting(), chests: [{ id: 1, type: 'cargo-wagon', quality: 'normal' }] } as unknown as Config;
const linked = { ...blacklisting(), chests: [{ id: 1, type: 'buffer-chest', storage_size: 16, item_filter: { name: "iron-gear-wheel", quality: "normal" }, prototype: 'linked-chest' }] } as Config;
const silo = { ...blacklisting(), chests: [{ id: 1, type: 'rocket-silo', recipe_quality: 'rare' }] } as Config;
const retarget = (target: Config['machines'][number]['result_target']) => (config: Config) => ({ ...config, machines: [{ ...config.machines[0], result_target: target }] });

/** Renders the hook and lets its debounced engine question go out */
function render(config: Config) {
    const view = renderHook(({ config }) => useInserterValidation(config, true).coverage, { initialProps: { config } });
    act(() => { vi.advanceTimersByTime(200); });
    return view;
}

beforeEach(() => { vi.useFakeTimers(); askEngine.mockReset(); });
afterEach(() => { vi.useRealTimers(); });

async function expectFreshCoverage(change: string, from: Config, edit: (config: Config) => unknown) {
    askEngine.mockResolvedValue(refused);
    const { result, rerender, unmount } = render(from);
    await act(() => vi.runAllTimersAsync());
    expect(result.current).toEqual(refused);

    // the new answer never comes: what is shown meanwhile is under test
    askEngine.mockReturnValue(new Promise(() => {}));
    const edited = edit(from) as Config;
    rerender({ config: edited });
    expect(result.current, change).toBeNull();
    act(() => { vi.advanceTimersByTime(200); });
    expect(askEngine).toHaveBeenLastCalledWith({ kind: 'inserter-coverage', config: edited });
    unmount();
}

describe('the live connection check', () => {
    it('hands on the refusal of an inserter that is out of scope with its coverage', async () => {
        askEngine.mockResolvedValue(refused);
        const { result, rerender } = render(blacklisting());
        expect(result.current).toBeNull();
        expect(askEngine).toHaveBeenCalledExactlyOnceWith({ kind: 'inserter-coverage', config: blacklisting() });
        await act(() => vi.runAllTimersAsync());
        rerender({ config: blacklisting() });
        expect(result.current).toEqual(refused);
    });

    it('checks again after inserter edits', async () => {
        for (const { change, from, edit } of [
            { change: 'the filter mode', from: blacklisting(), edit: () => blacklisting({ filter_mode: undefined }) },
            { change: 'the inserter kind', from: blacklisting(), edit: () => blacklisting({ prototype: 'fast-inserter' }) },
            { change: 'the quality', from: blacklisting(), edit: () => blacklisting({ quality: 'rare' }) },
            { change: 'the hand', from: blacklisting(), edit: () => blacklisting({ stack_size: 8 }) },
        ]) {
            await expectFreshCoverage(change, from, edit);
        }
    });

    it('checks again after belt edits', async () => {
        for (const { change, from, edit } of [
            { change: 'a lane stack size', from: blacklisting(), edit: (config: Config) => ({ ...config, belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 2 }, { ingredient: null, stack_size: 2 }] }] }) },
            { change: 'the belt type', from: blacklisting(), edit: (config: Config) => ({ ...config, belts: [{ ...config.belts[0], type: 'transport-belt' }] }) },
            { change: 'the sharing of an empty lane', from: suppliedBeltConfig(), edit: () => suppliedBeltConfig({ empty_sharing: 'per_copy' }) },
        ]) {
            await expectFreshCoverage(change, from, edit);
        }
    });

    it('checks again when an either-lane drop is added to a belt sink', async () => {
        await expectFreshCoverage('an either-lane drop',
            blacklisting({ sink: { type: 'belt', id: 1 } }),
            () => blacklisting({ sink: { type: 'belt', id: 1, drop: { position: -94 } } }));
    });

    it('checks again after changes to a direct target', async () => {
        for (const { change, from, edit } of [
            { change: 'a direct target being selected', from: blacklisting(), edit: retarget({ type: 'machine', id: 8 }) },
            { change: 'a direct target being cleared', from: targeting, edit: retarget(undefined) },
            { change: 'the direct target kind and ID', from: targeting, edit: retarget({ type: 'chest', id: 9 }) },
        ]) {
            await expectFreshCoverage(change, from, edit);
        }
    });

    it('checks again after receiver edits', async () => {
        for (const { change, from, edit } of [
            { change: 'a buffer chest\'s prototype', from: linked, edit: (config: Config) => ({ ...config, chests: [{ ...config.chests![0], prototype: 'infinity-chest' }] }) },
            { change: 'a buffer chest\'s slots', from: linked, edit: (config: Config) => ({ ...config, chests: [{ ...config.chests![0], storage_size: 0 }] }) },
            { change: 'a cargo wagon quality', from: wagon, edit: (config: Config) => ({ ...config, chests: [{ ...config.chests![0], quality: 'legendary' }] }) },
            { change: 'a rocket silo recipe quality', from: silo, edit: (config: Config) => ({ ...config, chests: [{ ...config.chests![0], recipe_quality: 'normal' }] }) },
        ]) {
            await expectFreshCoverage(change, from, edit);
        }
    });

    it('checks again after rate and production edits', async () => {
        for (const { change, from, edit } of [
            { change: 'the target rate', from: blacklisting(), edit: (config: Config) => ({ ...config, setpoint: { ...config.setpoint, items_per_second: 2 } }) },
            { change: 'the copies', from: blacklisting(), edit: (config: Config) => ({ ...config, setpoint: { ...config.setpoint, copies: 3 } }) },
            { change: 'the productivity', from: blacklisting(), edit: (config: Config) => ({ ...config, machines: [{ ...config.machines[0], productivity: 50 }] }) },
        ]) {
            await expectFreshCoverage(change, from, edit);
        }
    });

    it('reports failed on error and retries cleanly when attempt increments', async () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        askEngine.mockRejectedValueOnce(new Error('coverage failed')).mockResolvedValueOnce(refused);
        const { result, rerender, unmount } = renderHook(
            ({ config, attempt }) => useInserterValidation(config, true, attempt),
            { initialProps: { config: blacklisting(), attempt: 0 } },
        );
        expect(result.current.settled).toBe(false);
        expect(result.current.failed).toBe(false);
        await act(() => vi.runAllTimersAsync());
        expect(result.current.settled).toBe(true);
        expect(result.current.failed).toBe(true);
        expect(result.current.coverage).toBeNull();

        rerender({ config: blacklisting(), attempt: 1 });
        expect(result.current.settled).toBe(false);
        expect(result.current.failed).toBe(false);
        await act(() => vi.runAllTimersAsync());
        expect(result.current.settled).toBe(true);
        expect(result.current.failed).toBe(false);
        expect(result.current.coverage).toEqual(refused);
        err.mockRestore();
        unmount();
    });
});
