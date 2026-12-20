// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { answerPlan, call, config, generate, initialize, latest, selectionClock, workers } from '../test/simulationWorkerHarness';
import { outputIdentity } from '../utils/resultsView';
import * as state from './simulationWorkerState';
import { useAppClockCopy } from './useAppClockCopy';

vi.mock('./useMessages', () => ({ useAnnounce: () => vi.fn(), useNotify: () => vi.fn(), useDismissMessage: () => vi.fn() }));
afterEach(cleanup);

async function setup() {
    const { createMemoryResultsStore } = await vi.importActual<typeof import('../utils/resultsStore')>('../utils/resultsStore');
    const store = createMemoryResultsStore('host');
    vi.spyOn(state, 'resultsStore').mockResolvedValue(store);
    await initialize();
    return store;
}

const row = (route: string) => ({
    ...selectionClock('same', 1), blueprintString: 'file', output_binding: JSON.stringify({ route }),
});

it('saves the second occurrence and restores it independently of the recommendation', async () => {
    const store = await setup();
    generate();
    answerPlan([], { signature: 'primary', alternatives: [row('left'), row('right')] });
    call(hook => hook.selectAlternative(1));
    const selected = latest().alternatives[1];
    const recommendation = latest().recommendation;
    await store.touch(latest().generated_for!.key, 1);
    const [entry] = store.entries();
    expect(entry.pick).toMatchObject({ output: outputIdentity(selected), planner: 'ordinary' });
    expect(await store.get(entry.key)).toMatchObject({ planner: 'ordinary' });
    call(hook => hook.clearResults());
    expect(await act(() => latest().restoreResultsFor(entry.key, 'load'))).toBe(true);
    expect(latest().selected_alternative_index).toBe(1);
    expect(latest().alternatives[1]).toMatchObject({ planner: 'ordinary', output_binding: row('right').output_binding });
    expect(latest().recommendation).toBe(recommendation);
});

it('rejects a nonordinary record even when the store returns it for an ordinary key', async () => {
    const store = await setup();
    generate();
    answerPlan([], { signature: 'primary', alternatives: [row('left')] });
    await store.touch(latest().generated_for!.key, 1);
    const [entry] = store.entries();
    const saved = (await store.get(entry.key))!;
    call(hook => hook.clearResults());
    vi.spyOn(store, 'get').mockResolvedValueOnce({ ...saved, planner: 'experimental' });
    expect(await act(() => latest().restoreResultsFor(entry.key, 'load'))).toBe(false);
    expect(latest().alternatives).toHaveLength(0);
});

it('rebinds a manual pick after pricing but retires a clipboard write for the sampled output', async () => {
    const store = await setup();
    const identity = { id: 'same', clock_sha256: 'proof' };
    generate(config, true);
    const run_id = answerPlan([], { signature: 'primary', alternatives: [{ ...row('left'), proofIdentity: identity }] });
    call(hook => hook.selectAlternative(0));
    await store.touch(latest().generated_for!.key, 1);
    const before = store.entries()[0].pick!;
    let finish!: () => void;
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    const copy = renderHook(() => {
        const view = latest();
        return useAppClockCopy({
            build_id: 'build', input_key: 'form', alternatives: view.alternatives, selected_alternative_index: 0,
            recommended_index: view.recommended_index, is_running: view.is_running, blueprint_string: 'file',
            generated_for: view.generated_for, results_are_stale: false, stale_for: null, validation: view.validation,
            check_status: 'none', selectAlternative: view.selectAlternative,
        });
    });
    act(() => copy.result.current.copy.request());
    expect(write).toHaveBeenCalledExactlyOnceWith('file');
    workers[0].send({ type: 'priced-proof-completed', runId: run_id, identity: { ...identity },
        proof: { proof_ledger: [], priced_proof: { pilot: 'proved', rerun_ticks: 1, fork_ticks: 2 } } });
    copy.rerender();
    await act(async () => { finish(); await Promise.resolve(); });
    await store.touch(latest().generated_for!.key, 1);
    expect(copy.result.current.copy.copied).toBe(false);
    const [entry] = store.entries();
    expect(entry.pick?.output).not.toBe(before.output);
    expect(entry.pick).toEqual({ ...before, output: outputIdentity(latest().alternatives[0]) });
    expect(entry.pick?.planner).toBe('ordinary');
    call(hook => hook.clearResults({ form_key: entry.key }));
    expect(await act(() => latest().restoreResultsFor(entry.key, 'replace'))).toBe(true);
    expect(latest().alternatives[0].assessment.priced_proof?.pilot).toBe('proved');
    expect(store.entries()[0].pick).toEqual(entry.pick);
});

it('keeps a newer manual selection when an earlier restore finishes late', async () => {
    const store = await setup();
    generate();
    answerPlan([], { signature: 'primary', alternatives: [row('left'), row('right')] });
    await store.touch(latest().generated_for!.key, 1);
    const [entry] = store.entries();
    const saved = await store.get(entry.key);
    let release!: () => void;
    vi.spyOn(store, 'get').mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(saved); }));
    const pending = latest().restoreResultsFor(entry.key, 'load');
    call(hook => hook.selectAlternative(1));
    release();
    expect(await act(() => pending)).toBe('superseded');
    expect(latest().selected_alternative_index).toBe(1);
});

it('does not mark an unreadable generation shown when Undo restores an earlier clock instead', async () => {
    const store = await setup();
    generate();
    answerPlan([], { signature: 'primary', alternatives: [row('current')] });
    const current = latest().generated_for!.key;
    generate({ ...config, setpoint: { ...config.setpoint, copies: 2 } });
    answerPlan([], { signature: 'primary', alternatives: [row('left'), row('right')] });
    call(hook => hook.selectAlternative(1));
    const earlier = latest().generated_for!.key;
    expect(earlier).not.toBe(current);
    await store.touch(current, 1);

    // The form was edited back to one copy while the two-copy clock was still on screen.
    call(hook => hook.clearResults({ form_key: current }));
    const saved = await store.get(current);
    let release!: () => void;
    vi.spyOn(store, 'get').mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(saved); }))
        .mockResolvedValueOnce(null);
    const touch = vi.spyOn(store, 'touch');
    const pending = latest().restoreResultsFor(current, 'replace');
    expect(await act(() => latest().restoreResultsFor(current, 'replace'))).toBe(true);
    release();
    expect(await act(() => pending)).toBe('superseded');
    expect(latest().generated_for?.key).toBe(earlier);
    expect(latest().selected_alternative_index).toBe(1);
    expect(touch).not.toHaveBeenCalledWith(current, expect.any(Number));

    call(hook => hook.clearResults('undo'));
    vi.mocked(store.get).mockRejectedValueOnce(new Error('read failed'));
    expect(await act(() => latest().restoreResultsFor(current, 'replace'))).toBe(true);
    expect(latest().generated_for?.key).toBe(earlier);
    expect(latest().selected_alternative_index).toBe(1);
    expect(latest().alternatives[1]).toMatchObject({ output_binding: row('right').output_binding });
    expect(touch).not.toHaveBeenCalledWith(current, expect.any(Number));

    expect(await act(() => latest().restoreResultsFor(current, 'replace'))).toBe(true);
    expect(latest().generated_for?.key).toBe(current);
    expect(touch).toHaveBeenCalledWith(current, expect.any(Number));
});

it('rejects a foreign worker clock before publishing or saving it', async () => {
    const store = await setup();
    generate();
    const foreign = { ...row('foreign'), planner: 'experimental' as const };
    answerPlan([], { signature: 'primary', alternatives: [foreign] });
    expect(latest().alternatives).toEqual([]);
    expect(latest().is_running).toBe(false);
    expect(latest().error).toMatch(/ordinary/);
    expect(store.entries()).toEqual([]);
});

it('cannot revive the expired Undo clock after a held read fails or the form is edited back', async () => {
    const store = await setup();
    generate();
    answerPlan([], { signature: 'primary', alternatives: [row('current')] });
    const key = latest().generated_for!.key;
    generate({ ...config, setpoint: { ...config.setpoint, copies: 2 } });
    answerPlan([], { signature: 'primary', alternatives: [row('earlier')] });
    await store.touch(key, 1);
    call(hook => hook.clearResults({ form_key: key }));
    let fail!: () => void;
    vi.spyOn(store, 'get').mockImplementationOnce(() => new Promise((_, reject) => {
        fail = () => reject(new Error('read failed'));
    })).mockResolvedValueOnce(null);
    const pending = latest().restoreResultsFor(key, 'replace');
    call(hook => hook.discardDroppedResults());
    fail();
    expect(await act(() => pending)).toBe(false);
    expect(await act(() => latest().restoreResultsFor(key, 'replace'))).toBe(false);
    expect(latest().alternatives).toEqual([]);
});
