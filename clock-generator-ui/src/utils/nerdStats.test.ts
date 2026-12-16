import { describe, expect, it } from 'vitest';
import type { CoreTaskCounts } from '../worker/coreTally';
import type { ClockAlternativeRunView, ClockAlternativeView } from '../worker/types';
import { nerdStatsLines, secondsText, upsText, withRequestStats, type RunStats } from './nerdStats';

const counts = (ticks: CoreTaskCounts['ticks'], task_ms: number): CoreTaskCounts => ({ session: true, answered: 0, answered_by: {}, panics: 0,
    core_ms: 0, task_ms, open_ms: 0, memory_bytes: 0, ...(ticks !== undefined && { ticks }) });

const clock = (id: string) => ({ id }) as unknown as ClockAlternativeView;
const runOf = (ids: string[], also: ClockAlternativeRunView[] = []) =>
    ({ signature: ids.join('+'), alternatives: ids.map(clock), ...(also.length > 0 && { also }) }) as ClockAlternativeRunView;

describe('Stats for nerds', () => {
    it('rounds the rate to three figures and shows seconds as a reader reads them', () => {
        expect(upsText(412_345, 1000)).toBe('≈ 412,000 UPS');
        expect(upsText(1_234_567, 3000)).toBe('≈ 412,000 UPS');
        expect(upsText(987, 1000)).toBe('≈ 987 UPS');
        expect(upsText(0, 1000)).toBeNull();
        expect(upsText(5, 0)).toBeNull();
        expect([secondsText(40), secondsText(2449), secondsText(132_400)]).toEqual(['0.04 s', '2.4 s', '132 s']);
    });

    it('gives every clock of a request the request\'s numbers and says they are shared', () => {
        const run = runOf(['a', 'b'], [runOf(['c'])]);
        withRequestStats(run, counts({ prepare: 100, warm_up: 2000, judged: 410_000 }, 1000));
        const clocks = [...run.alternatives, ...run.also![0].alternatives];
        expect(clocks.map(it => it.madeBy)).toEqual(clocks.map(() => [{ ticks: { prepare: 100, warm_up: 2000, judged: 410_000 }, ms: 1000, clocks: 3 }]));
        expect(nerdStatsLines(clocks[0].madeBy, undefined)).toEqual([
            'This clock: 412,100 ticks (prepare 100, warm-up 2,000, judged 410,000).',
            'Time: 1.0 s on a worker, ≈ 412,000 UPS.',
            'Shared: the request that made this clock made 3 clocks. These numbers are for all of them, and the run total counts them once.',
        ]);
    });

    it('states the planning run on the plan\'s clock and adds a tightening to the clock it tightened', () => {
        const planned = runOf(['a']);
        withRequestStats(planned, counts({ prepare: 10, warm_up: 0, judged: 990 }, 500), { planning: true });
        const tightened = runOf(['a']);
        withRequestStats(tightened, counts({ prepare: 0, warm_up: 0, judged: 1000 }, 250), { tightening: true }, planned.alternatives[0].madeBy);
        expect(nerdStatsLines(tightened.alternatives[0].madeBy, undefined)).toEqual([
            'This clock: 2,000 ticks (prepare 10, warm-up 0, judged 1,990).',
            'Time: 0.75 s on a worker, ≈ 2,670 UPS.',
            'Includes the planning run that every other clock starts from.',
            'Includes tightening the clock: 1,000 ticks in 0.25 s.',
        ]);
    });

    it('adds the run total, and shows nothing for a clock kept before it was counted', () => {
        const run: RunStats = { ticks: { prepare: 1000, warm_up: 0, judged: 9_000_000 }, worker_ms: 3000, elapsed_ms: 1200, requests: 5 };
        expect(nerdStatsLines(undefined, run)).toEqual([
            'All clocks of this run: 9,001,000 ticks from 5 requests, 3.0 s of worker time, ≈ 3,000,000 UPS; 1.2 s from Generate to the last result.',
        ]);
        expect(nerdStatsLines(undefined, undefined)).toEqual([]);
        const uncounted = runOf(['a']);
        withRequestStats(uncounted, counts(undefined, 10));
        expect(uncounted.alternatives[0].madeBy).toBeUndefined();
    });
});
