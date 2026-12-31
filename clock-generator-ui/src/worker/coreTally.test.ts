import { describe, expect, it } from 'vitest';
import { addCoreCounts, coreSummaryOf, newCoreTally, stageTicksOf, taskCountsOf, type CoreTaskCounts } from './coreTally';

const task = (counts: Partial<CoreTaskCounts>): CoreTaskCounts => ({ session: true, answered: 0, answered_by: {}, panics: 0,
    core_ms: 0, task_ms: 0, open_ms: 0, memory_bytes: 0, ...counts });

describe("a generation's console line", () => {
    it('adds the native answers of all tasks and keeps peak memory', () => {
        const tally = newCoreTally(1000);
        addCoreCounts(tally, task({ answered: 10, answered_by: { seam: 8, ladder: 2 }, core_ms: 40, open_ms: 9, memory_bytes: 64 * 2 ** 20,
            task_ms: 1500, ticks: { prepare: 10, warm_up: 200, judged: 3000 } }));
        addCoreCounts(tally, task({ answered: 5, answered_by: { seam: 5 }, core_ms: 20, memory_bytes: 32 * 2 ** 20, task_ms: 700 }));
        expect(coreSummaryOf(tally, 3500, 'done')).toEqual({ outcome: 'done', seconds: 2.5, tasks: 2, answered: 15, answered_by: { seam: 13, ladder: 2 },
            core_seconds: 0.06, open_seconds: 0.009, peak_memory_mib: 64, panics: 0, ticks: 3210, task_seconds: 2.2 });
        expect(coreSummaryOf(tally, 3500, 'done', 'model@1.0.0')).toMatchObject({ outcome: 'done', ranking_model: 'model@1.0.0' });
    });

    it('names the tasks whose simulator session failed', () => {
        const tally = newCoreTally(0);
        addCoreCounts(tally, task({ session: false, error: 'no job' }));
        addCoreCounts(tally, task({ session: false, error: 'no job' }));
        expect(coreSummaryOf(tally, 0, 'failed')).toMatchObject({ tasks_without_core: 2, errors: ['no job'] });
    });

    it('counts native operations once, including whole-copy reads', () => {
        const times = { task_ms: 5, open_ms: 1, memory_bytes: 2 };
        expect(taskCountsOf(undefined, times)).toEqual(task(times));
        const answered = { seam: 3, copies: 0, alone: 1, ladder: 2, span: 4, takes: 1, observation: 1 };
        expect(taskCountsOf({ answered, core_ms: 9, panics: 1 }, times)).toEqual(task({ answered: 12, answered_by: answered, core_ms: 9, panics: 1, ...times }));
    });

    it('sums the ledger rows of a request by stage, every loop of a stage counted and the ticks left out not', () => {
        const row = (stage: 'prepare' | 'warm_up' | 'judged', loop: string, ticks: number, left_out?: number) =>
            ({ maker: null, purpose: 'planning' as const, stage, loop: loop as 'prepare_step', runs: 1, ticks, ...(left_out !== undefined && { left_out }) });
        const ticks = stageTicksOf([row('prepare', 'prepare_step', 7), row('warm_up', 'warmup_step', 300, 50), row('judged', 'simulate_step', 1200),
            row('judged', 'loss_trials', 80), row('judged', 'phase_proof', 20)]);
        expect(ticks).toEqual({ prepare: 7, warm_up: 300, judged: 1300 });
        const times = { task_ms: 5, open_ms: 1, memory_bytes: 2 };
        expect(taskCountsOf(undefined, times, ticks).ticks).toBe(ticks);
        const tally = newCoreTally(0);
        addCoreCounts(tally, task({ ticks }));
        addCoreCounts(tally, task({ ticks }));
        expect(tally.ticks).toEqual({ prepare: 14, warm_up: 600, judged: 2600 });
    });
});
