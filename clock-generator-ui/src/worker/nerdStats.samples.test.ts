import { describe, expect, it, vi } from 'vitest';
import type { Config, TickLedgerRow } from 'clock-generator/browser';
import { generate } from '../test/coreGeneration';
import { coreAssets } from '../test/coreWasm';
import { nerdStatsLines, runStatsOf, withRequestStats } from '../utils/nerdStats';
import { addCoreCounts, newCoreTally } from './coreTally';
import type { ClockAlternativeRunView } from './types';

// the rows of every ledger the worker opens, as the engine gives them to its callback: the expected values below
const ledgers = vi.hoisted(() => [] as TickLedgerRow[][]);
vi.mock('clock-generator/browser', async importOriginal => {
    const engine = await importOriginal<typeof import('clock-generator/browser')>();
    return { ...engine, withTickLedger: ((sink, work, options) => engine.withTickLedger(sink && (count => {
        ledgers.push(count.rows);
        sink(count);
    }), work, options)) as typeof engine.withTickLedger };
});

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

/** A ledger's rows summed by stage here, apart from the worker's own sum */
function byStage(rows: readonly TickLedgerRow[]) {
    const stages = { prepare: 0, warm_up: 0, judged: 0 };
    for (const row of rows) stages[row.stage] += row.ticks;
    return stages;
}

describe('Stats for nerds through the worker', () => {
    it('shows each request\'s ledger rows on its clocks, and every request once in the run total', async () => {
        const { results, counts } = await generate(furnace, coreAssets);
        // the worker posts its counts just before each plan's or task's result; the last entry is the page's pick
        const completed = results[0].filter(it => ['primary-completed', 'task-completed'].includes((it as { type?: string }).type ?? '')) as
            { type: 'primary-completed' | 'task-completed'; primary?: ClockAlternativeRunView | null; run?: ClockAlternativeRunView | null }[];
        // one ledger a plan or task, in the order of their results
        expect(ledgers.length).toBe(completed.length);
        expect(counts[0].length).toBe(completed.length);
        const tally = newCoreTally(0);
        let shown = 0;
        completed.forEach((result, index) => {
            addCoreCounts(tally, counts[0][index]);
            const run = result.type === 'primary-completed' ? result.primary! : result.run;
            withRequestStats(run ?? null, counts[0][index], result.type === 'primary-completed' ? { planning: true } : {});
            const { prepare, warm_up, judged } = byStage(ledgers[index]);
            for (const clock of run?.alternatives ?? []) {
                expect(nerdStatsLines(clock.madeBy, undefined)[0])
                    .toBe(`${whole(prepare + warm_up + judged)} simulated ticks (${whole(prepare)} preparation, ${whole(warm_up)} warm-up, ${whole(judged)} checking).`);
                shown++;
            }
        });
        expect(shown).toBeGreaterThan(0);
        const all = byStage(ledgers.flat());
        // the planning run and the clocks' checks simulate ticks
        expect(all.prepare).toBeGreaterThan(0);
        expect(all.judged).toBeGreaterThan(0);
        expect(nerdStatsLines(undefined, runStatsOf(tally, 1000))).toEqual([
            `The whole run simulated ${whole(all.prepare + all.warm_up + all.judged)} ticks in 1.0 s (≈ ${whole(Number((all.prepare + all.warm_up + all.judged).toPrecision(3)))} UPS).`,
        ]);
    }, 120_000);
});
