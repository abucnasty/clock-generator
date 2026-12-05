import { describe, expect, it } from 'vitest';
import { addCoreCounts, coreSummaryOf, coreSwitchOf, newCoreTally, taskCountsOf, type CoreTaskCounts } from './coreTally';

describe("the core's switch in the address", () => {
    it.each([
        ['', null], ['?debug', null], ['?core', null], ['?core=yes', null], ['?core=on', 'on'], ['?debug&core=off', 'off'],
    ])('%s is %s', (search, expected) => {
        expect(coreSwitchOf(search)).toBe(expected);
    });
});

const task = (counts: Partial<CoreTaskCounts>): CoreTaskCounts => ({ session: true, answered: 0, answered_by: {}, fallback: {}, hook_fallback: {}, panics: 0,
    live_reads: {}, core_ms: 0, build_ms: 0, typescript_ms: 0, task_ms: 0, open_ms: 0, memory_bytes: 0, ...counts });

describe("a generation's console line", () => {
    it('sums the tasks: the runs the core answered, the runs TypeScript made by reason, their seconds and the largest memory', () => {
        const tally = newCoreTally('on', 1000);
        addCoreCounts(tally, task({ answered: 10, answered_by: { seam: 8, ladder: 2 }, fallback: { reader: 2 }, hook_fallback: { 'alone: x': 1 }, core_ms: 40, build_ms: 10,
            typescript_ms: 30, open_ms: 9, memory_bytes: 64 * 2 ** 20 }));
        addCoreCounts(tally, task({ answered: 5, answered_by: { seam: 5 }, fallback: { reader: 1, planning: 4 }, core_ms: 20, memory_bytes: 32 * 2 ** 20 }));
        expect(coreSummaryOf(tally, 3500, 'done')).toEqual({ core: 'on', outcome: 'done', seconds: 2.5, tasks: 2, answered: 15, answered_by: { seam: 13, ladder: 2 },
            typescript_runs: 7, core_seconds: 0.07, typescript_seconds: 0.03, open_seconds: 0.009, peak_memory_mib: 64, panics: 0,
            typescript_reasons: { planning: 4, reader: 3 }, hook_reasons: { 'alone: x': 1 } });
    });

    it('names the members read that the core was not asked for', () => {
        const tally = newCoreTally('on', 0);
        addCoreCounts(tally, task({ live_reads: { final_history: 1 } }));
        expect(coreSummaryOf(tally, 0, 'done')).toMatchObject({ live_reads: { final_history: 1 } });
    });

    it('names the tasks that ran without the core, and why', () => {
        const tally = newCoreTally('on', 0);
        addCoreCounts(tally, task({ session: false, error: 'no job' }));
        addCoreCounts(tally, task({ session: false, error: 'no job' }));
        expect(coreSummaryOf(tally, 0, 'failed')).toMatchObject({ tasks_without_core: 2, errors: ['no job'] });
    });

    it('with the core off, gives the seconds only', () => {
        expect(coreSummaryOf(newCoreTally('off', 0), 1234, 'stopped')).toEqual({ core: 'off', outcome: 'stopped', seconds: 1.234 });
    });

    it("a task without the run backend's counts answered nothing", () => {
        expect(taskCountsOf(undefined, { task_ms: 5, open_ms: 1, memory_bytes: 2 })).toEqual(task({ task_ms: 5, open_ms: 1, memory_bytes: 2 }));
    });

    it("counts a hook's answers once and its TypeScript runs at the seam only", () => {
        const hook = (answered: number, fallback: Record<string, number>) => ({ answered, fallback, panics: 0, core_ms: 1, build_ms: 1, ts_ms: 50 });
        const counts = { core_mode: { answered: 3, fallback: { reader: 2 }, panics: 0, live_reads: {}, core_ms: 10, build_ms: 2, fallback_ms: 50 },
            copies_hook: hook(0, {}), alone_hook: hook(1, { 'an output belt': 1 }), ladder_hook: hook(2, { 'live member': 1 }), span_hook: hook(4, { 'an output belt splitter': 1 }) };
        const made = taskCountsOf(counts as never, { task_ms: 0, open_ms: 0, memory_bytes: 0 });
        expect(made).toMatchObject({ answered: 10, answered_by: { seam: 3, copies: 0, alone: 1, ladder: 2, span: 4 }, fallback: { reader: 2 },
            hook_fallback: { 'alone: an output belt': 1, 'ladder: live member': 1, 'span: an output belt splitter': 1 }, core_ms: 14, build_ms: 6, typescript_ms: 50 });
    });
});
