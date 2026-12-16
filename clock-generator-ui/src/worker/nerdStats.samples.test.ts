import { describe, expect, it } from 'vitest';
import type { Config } from 'clock-generator/browser';
import { generate } from '../test/coreGeneration';
import { coreAssets } from '../test/coreWasm';
import { nerdStatsLines, runStatsOf, withRequestStats } from '../utils/nerdStats';
import { addCoreCounts, newCoreTally, totalTicks } from './coreTally';
import type { ClockAlternativeRunView } from './types';

// a steel furnace with ore and coal from belts: a small build that makes a few clocks quickly
const furnace = {
    format: 2, setpoint: { item: { name: 'iron-plate', quality: 'normal' }, items_per_second: 0.3, copies: 1 },
    machines: [{ id: 1, recipe: { name: 'iron-plate', quality: 'normal' }, productivity: 0, crafting_speed: 2, prototype: 'steel-furnace' }],
    inserters: [
        { id: 1, source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 1 },
        { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 2 }, stack_size: 1 },
        { id: 3, source: { type: 'belt', id: 3 }, sink: { type: 'machine', id: 1 }, stack_size: 1 },
    ],
    belts: ['iron-ore', 'iron-plate', 'coal'].map(name => ({ name, quality: 'normal' })).map((ingredient, i) => ({
        id: i + 1, type: 'transport-belt',
        lanes: i === 1 ? [{ ingredient, stack_size: 1 }, { ingredient, stack_size: 1 }]
            : [{ ingredient, stack_size: 1, lane_end: { kind: 'infinite' } }, { ingredient: null, stack_size: 1 }],
    })), chests: [],
} as unknown as Config;

const whole = (n: number) => n.toLocaleString('en-US');

describe('Stats for nerds through the worker', () => {
    it('shows each request\'s ledger sums on its clocks, and every request once in the run total', async () => {
        const { results, counts } = await generate(furnace, coreAssets);
        // the worker posts its counts just before each plan's or task's result; the last entry is the page's pick
        const completed = results[0].filter(it => ['primary-completed', 'task-completed'].includes((it as { type?: string }).type ?? '')) as
            { type: 'primary-completed' | 'task-completed'; primary?: ClockAlternativeRunView | null; run?: ClockAlternativeRunView | null }[];
        expect(completed.length).toBe(counts[0].length);
        const tally = newCoreTally(0);
        let shown = 0;
        completed.forEach((result, index) => {
            const counted = counts[0][index];
            expect(counted.ticks).toBeDefined();
            addCoreCounts(tally, counted);
            const run = result.type === 'primary-completed' ? result.primary! : result.run;
            withRequestStats(run ?? null, counted, result.type === 'primary-completed' ? { planning: true } : {});
            for (const clock of run?.alternatives ?? []) {
                const [line] = nerdStatsLines(clock.madeBy, undefined);
                const { prepare, warm_up, judged } = counted.ticks!;
                expect(line).toBe(`This clock: ${whole(prepare + warm_up + judged)} ticks (prepare ${whole(prepare)}, warm-up ${whole(warm_up)}, judged ${whole(judged)}).`);
                shown++;
            }
        });
        expect(shown).toBeGreaterThan(0);
        // the planning run and the clocks' checks simulate ticks in every stage
        expect(tally.ticks.prepare).toBeGreaterThan(0);
        expect(tally.ticks.judged).toBeGreaterThan(0);
        const sum = counts[0].reduce((total, it) => total + totalTicks(it.ticks!), 0);
        const lines = nerdStatsLines(undefined, runStatsOf(tally, 1000));
        expect(runStatsOf(newCoreTally(0), 1000)).toBeUndefined();
        expect(lines[0]).toMatch(new RegExp(`^All clocks of this run: ${whole(sum)} ticks from ${counts[0].length} requests, `));
    }, 120_000);
});
