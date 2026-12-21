import { describe, expect, it } from 'vitest';
import { newCoreTally, type CoreTaskCounts } from '../worker/coreTally';
import type { ClockAlternativeRunView, ClockAlternativeView } from '../worker/resultTypes';
import { generationStatsLine, nerdStatsLines, nerdStatsRows, runStatsOf, secondsText, upsText, withRequestStats, withTriedTightening, type RequestStats } from './nerdStats';

const counts = (ticks: CoreTaskCounts['ticks'], task_ms: number): CoreTaskCounts => ({ session: true, answered: 0, answered_by: {}, panics: 0,
    core_ms: 0, task_ms, open_ms: 0, memory_bytes: 0, ...(ticks !== undefined && { ticks }) });

const clock = (id: string) => ({ id }) as unknown as ClockAlternativeView;
const runOf = (ids: string[], also: ClockAlternativeRunView[] = []) =>
    ({ signature: ids.join('+'), alternatives: ids.map(clock), ...(also.length > 0 && { also }) }) as ClockAlternativeRunView;

describe('Stats for nerds', () => {
    it('rounds the rate to three figures and shows seconds as a reader reads them', () => {
        expect(upsText(412_345, 1000)).toBe('≈ 412,000');
        expect(upsText(1_234_567, 3000)).toBe('≈ 412,000');
        expect(upsText(987, 1000)).toBe('≈ 987');
        expect(upsText(0, 1000)).toBeNull();
        expect(upsText(5, 0)).toBeNull();
        expect([secondsText(40), secondsText(2449), secondsText(132_400)]).toEqual(['0.04 s', '2.4 s', '132 s']);
    });

    it('gives every clock of a request the request\'s numbers and says the work was shared', () => {
        const run = runOf(['a', 'b'], [runOf(['c'])]);
        withRequestStats(run, counts({ prepare: 100, warm_up: 2000, judged: 410_000 }, 1000));
        const clocks = [...run.alternatives, ...run.also![0].alternatives];
        expect(clocks.map(it => it.madeBy)).toEqual(clocks.map(() => [{ ticks: { prepare: 100, warm_up: 2000, judged: 410_000 }, ms: 1000, clocks: 3 }]));
        expect(nerdStatsRows(clocks[0].madeBy)).toEqual([
            { label: 'Preparation', value: '100' },
            { label: 'Warm-up', value: '2,000' },
            { label: 'Checking', value: '410,000' },
            { label: 'Total ticks', value: '412,100' },
            { label: 'Time', value: '1.0 s' },
            { label: 'Speed (UPS)', value: '≈ 412,000' },
        ]);
        expect(nerdStatsLines(clocks[0].madeBy)).toEqual(['The original ticks and time were shared by 3 clocks.']);
    });

    it('states the planning run on the plan\'s clock and adds a tightening to the clock it replaced', () => {
        const planned = runOf(['a']);
        withRequestStats(planned, counts({ prepare: 10, warm_up: 0, judged: 990 }, 500), { planning: true });
        const tightened = runOf(['a']);
        withRequestStats(tightened, counts({ prepare: 0, warm_up: 0, judged: 1000 }, 250), { tightening: true }, planned.alternatives[0].madeBy);
        const requests = tightened.alternatives[0].madeBy;
        expect(nerdStatsRows(requests).map(row => row.value)).toEqual(['10', '0', '1,990', '2,000', '0.75 s', '≈ 2,670']);
        expect(nerdStatsLines(requests)).toEqual([
            'Includes the planning simulation.',
            'Tried tightening for 0.25 s (1,000 ticks).',
        ]);
    });

    it('keeps a tightening that changed nothing on the clock it was tried on, apart from the work its siblings share', () => {
        const run = runOf(['a', 'b']);
        withRequestStats(run, counts({ prepare: 0, warm_up: 0, judged: 4000 }, 2000));
        const [tried, sibling] = run.alternatives;
        withTriedTightening(tried, counts({ prepare: 0, warm_up: 0, judged: 1000 }, 500));
        expect(nerdStatsRows(tried.madeBy).map(row => row.value)).toEqual(['0', '0', '5,000', '5,000', '2.5 s', '≈ 2,000']);
        expect(nerdStatsLines(tried.madeBy)).toEqual([
            'The original ticks and time were shared by 2 clocks.',
            'Tried tightening for 0.50 s (1,000 ticks).',
        ]);
        expect(sibling.madeBy).toHaveLength(1);
    });

    it('rates the whole run by its elapsed time, which workers side by side make shorter than their time added up', () => {
        // two requests of 3 s each that ran side by side: 3.2 s from the plan to the last result
        const tally = { ...newCoreTally(1000), tasks: 2, task_ms: 6000, ticks: { prepare: 1000, warm_up: 0, judged: 9_599_000 } };
        const run = runStatsOf(tally, 4200)!;
        expect(run).toEqual({ ticks: { prepare: 1000, warm_up: 0, judged: 9_599_000 }, elapsed_ms: 3200, requests: 2 });
        expect(generationStatsLine(run)).toBe('9,600,000 ticks in 3.2 s (≈ 3,000,000 UPS)');
        expect(runStatsOf(newCoreTally(0), 1000)).toBeUndefined();
    });

    it('omits a rate when it cannot be calculated', () => {
        const request: RequestStats = { ticks: { prepare: 0, warm_up: 0, judged: 0 }, ms: 0, clocks: 1 };
        expect(nerdStatsRows([request]).at(-1)).toEqual({ label: 'Speed (UPS)', value: '—' });
        expect(generationStatsLine({ ticks: request.ticks, elapsed_ms: 0, requests: 1 })).toBe('0 ticks in 0.00 s');
        expect(generationStatsLine({ ticks: request.ticks, elapsed_ms: 0, requests: 0 })).toBeNull();
    });

    it('shows nothing for a clock kept before it was counted', () => {
        expect(nerdStatsRows(undefined)).toEqual([]);
        expect(nerdStatsRows([])).toEqual([]);
        expect(nerdStatsLines(undefined)).toEqual([]);
        expect(generationStatsLine(undefined)).toBeNull();
        const uncounted = runOf(['a']);
        withRequestStats(uncounted, counts(undefined, 10));
        withTriedTightening(uncounted.alternatives[0], counts(undefined, 10));
        expect(uncounted.alternatives[0].madeBy).toBeUndefined();
    });
});
