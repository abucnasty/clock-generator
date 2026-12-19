// @vitest-environment happy-dom
import { act } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ClockAlternativeContext } from 'clock-generator/browser';
import { answerPlan, call, config, cores, finishTask, generate, initialize, latest, selectionClock, workers } from '../test/simulationWorkerHarness';
import type { KeplerTransport } from '../worker/kepler';
import * as client from '../worker/keplerClient';
import * as recommendations from '../utils/recommendedClock';
import type { KeplerBinding, KeplerReply } from '../worker/types';

function verified(binding: KeplerBinding): KeplerReply {
    return { ...binding, type: 'kepler-result', outcome: { kind: 'verified',
        ref: { ...binding, rule: 'kepler_chest_v1', controlsKey: 'c', variant: 'plain' },
        periodTicks: 480, delivered: 16, recoveryTicks: 480, wakesPerMinute: 45,
        signalsPerMinute: 60, comparison: 'better', exportKey: 'e' } };
}

afterEach(() => vi.unstubAllEnvs());

it.each(['pending', 'verified'])('retires a %s Find comparison on same-key resume and compares the new winner', async status => {
    vi.stubEnv('VITE_KEPLER_COMPARE', '1');
    let resolve!: (reply: KeplerReply) => void;
    const first = new Promise<KeplerReply>(done => { resolve = done; });
    const compare = vi.fn<KeplerTransport['compare']>().mockReturnValueOnce(first)
        .mockImplementation(async (_, _signal, binding) => verified(binding));
    const exportClock = vi.fn(() => true);
    vi.spyOn(client, 'keplerClient').mockReturnValue({ inputKey: () => 'same', compare, exportClock });
    cores(2);
    await initialize(true);
    generate();
    const tasks = ['early', 'later'].map(id => ({ id, label: id, only_when_needed: false }));
    const run = answerPlan(tasks, null, { context: { window_cycle_ticks: 1200 } as ClockAlternativeContext });
    finishTask(run, 'early', { signature: 'early', alternatives: [selectionClock('found', 10)] });
    expect(latest().find_note?.slot.id).toBe('early');
    call(hook => hook.kepler!.compare());
    const [, signal, binding, selected] = compare.mock.calls[0];
    expect(selected?.id).toBe('found');
    const deliver = () => act(async () => { resolve(verified(binding)); });
    if (status === 'verified') await deliver();
    const previous = latest().kepler!;
    expect(previous.status).toBe(status);

    generate(config, true);
    expect(latest().kepler).toBeNull();
    if (status === 'pending') expect(signal.aborted).toBe(true);
    if (previous.status === 'verified') expect(previous.exportClock!()).toBe(false);
    expect(workers[0].requests('plan')).toHaveLength(1);
    const resumed = workers[0].requests('task').at(-1)!;
    expect(resumed.taskId).toBe('later');
    finishTask(resumed.runId, 'later', { signature: 'later', alternatives: [selectionClock('improved', 3)] });
    const witness = workers.find(worker => worker.requests('takt-witness').some(r => r.runId === resumed.runId));
    witness?.send({ type: 'task-completed', runId: resumed.runId, taskId: 'takt-witness', run: null });
    expect(latest().alternatives[latest().selected_alternative_index].id).toBe('improved');
    if (status === 'pending') await deliver();
    expect(latest().kepler?.status).toBe('ready');
    expect(latest().kepler?.ordinary.wakesPerMinute).toBe(3);
    await act(async () => latest().kepler!.compare());
    expect(compare).toHaveBeenCalledTimes(2);
    const [, , next, winner] = compare.mock.calls[1];
    expect(next.inputKey).toBe(binding.inputKey);
    expect(next.ordinaryRevision).not.toBe(binding.ordinaryRevision);
    expect(next.runId).toBe(resumed.runId);
    expect(winner?.id).toBe('improved');
    expect(latest().kepler?.status).toBe('verified');
    if (previous.status === 'verified') expect(previous.exportClock!()).toBe(false);
    expect(exportClock).not.toHaveBeenCalled();
});

it.each([undefined, false, true])('restores the original deeper override (%s) on a fresh plan', async flag => {
    vi.stubEnv('VITE_KEPLER_COMPARE', '1');
    const compare = vi.fn<KeplerTransport['compare']>().mockImplementation(async (_, _signal, binding) => verified(binding));
    vi.spyOn(client, 'keplerClient').mockReturnValue({ inputKey: () => 'key', compare });
    await initialize();
    const overrides = flag === undefined ? undefined : { search_for_fewer_wake_ups: flag, lcm: 2 };
    generate({ ...config, overrides }, true);
    answerPlan([], { signature: 'primary', alternatives: [selectionClock('winner', 3)] });
    await act(async () => latest().kepler!.compare());
    expect(compare.mock.calls[0][0].config.overrides).toEqual(overrides);
    expect(workers[0].requests('plan')[0].config.overrides?.search_for_fewer_wake_ups).toBe(true);
});

it.each(['unparsed', 'failed clause', 'unstable', 'output wait', 'maker'])('withholds comparison for %s', async reason => {
    vi.stubEnv('VITE_KEPLER_COMPARE', '1');
    await initialize();
    generate();
    const clock = selectionClock(reason === 'maker' ? 'short_period' : 'winner', 3);
    if (reason === 'failed clause') clock.qualification = { qualifies: true, failed_clause: 'output_wait', labels: [] };
    if (reason === 'unstable') clock.verdict = 'unstable';
    if (reason === 'output wait') clock.outputSwingQualified = false;
    answerPlan([], { signature: 'primary', alternatives: [clock] }, { parsed: reason !== 'unparsed' });
    expect(latest().is_running).toBe(false);
    expect(latest().kepler).toBeNull();
});

it('leaves the ordinary selection alone when it differs from the merged recommendation', async () => {
    vi.stubEnv('VITE_KEPLER_COMPARE', '1');
    await initialize();
    vi.spyOn(recommendations, 'recommendedIndexOf').mockReturnValue(1);
    generate();
    answerPlan([], { signature: 'primary', alternatives: [selectionClock('best', 3), selectionClock('picked', 10)] });
    expect(latest().recommendation).toBe(0);
    expect(latest().selected_alternative_index).toBe(1);
    expect(latest().kepler).toBeNull();
});

it('does not restore a comparison when a deeper run is cancelled', async () => {
    vi.stubEnv('VITE_KEPLER_COMPARE', '1');
    await initialize(true);
    generate();
    answerPlan([], { signature: 'primary', alternatives: [selectionClock('found', 3)] });
    expect(latest().kepler?.status).toBe('ready');
    generate(config, true);
    call(hook => hook.cancel());
    expect(latest().is_running).toBe(false);
    expect(latest().kepler).toBeNull();
});
