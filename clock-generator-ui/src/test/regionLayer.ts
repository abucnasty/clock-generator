import type { Config } from 'clock-generator/browser';
import { mergedWindowReplacementOf, tightenSelectedTaskOf } from 'clock-generator/light';
import { expect } from 'vitest';
import { settleSlot } from '@/worker/ordinaryTasks';
import { runPlannedTasks, startWorker } from './coreGeneration';
import { core_assets } from './coreWasm';

/** The clock one worker's actual Improve pass selects before Backward Scheduling, for a comparison with native generation. Captures the tightening input separately. */
export async function selectedByPage(config: Config) {
    const send = await startWorker(core_assets);
    try {
        const planning = await send({ type: 'plan', runId: 1, config, streamLogs: false });
        const plan = planning.find(r => r.type === 'planned');
        if (!plan) throw new Error('Missing region plan');
        expect(plan.tasks).toContainEqual(expect.objectContaining({ id: 'region-layer', region_layer: true }));
        const dispatched: string[] = [];
        const { search, runs, rank } = await runPlannedTasks(config, plan, planning, async request => {
            dispatched.push(request.taskId);
            return send(request);
        });
        const check = search.pending[0];
        const clock = check?.finished;
        if (!clock) throw new Error('The selected clock was not checked');
        const answer = (await send({ type: 'check-selected', runId: 1, config, streamLogs: false, clock })).find(it => it.type === 'task-completed')?.check;
        expect(answer).toEqual({ answer: 'holds' });
        expect(settleSlot(search, check.id, null, undefined, undefined, false, undefined, answer)).toBe(true);
        expect(search.request.stage).toBe('improve');
        expect(search.pending.map(it => it.id)).toEqual(['backward-scheduling']);
        expect(search.receipts[0]).toMatchObject({ kind: 'reply', ticket: { id: 'primary' } });
        expect(dispatched.slice(-2)).toEqual(['per-branch', 'region-layer']);
        expect(search.omissions.slice(-2)).toMatchObject([
            { id: 'takt-witness', reason: 'holds' }, { id: 'tighten-selected', reason: 'stage' },
        ]);
        const shipped = rank();
        const selected = shipped.alternatives[shipped.selected_index];
        const merged = mergedWindowReplacementOf(runs, selected);
        const tighten = tightenSelectedTaskOf({ tightenInput: selected.tightenInput }, merged?.windowMergeCost);
        const page = rank(true);
        return { page: page.alternatives[page.selected_index], tightenInput: tighten?.input };
    } finally {
        await send({ type: 'core-end' });
    }
}
