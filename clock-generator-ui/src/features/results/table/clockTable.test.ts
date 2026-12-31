import { expect, it } from 'vitest';
import { estimatePrismClock, PRISM_1_0_PRICES, PRISM_1_0_UNPRICED_ITEMS, PRISM_RANKING_MODEL, type PrismClockCounts, type PrismPartId, type PrismUnpricedItemId } from 'clock-generator/light';
import { AUTOMATION_240, MILITARY_240, viewsOf } from '@/test/checkedLanesFixtures';
import { clockTableOf, heldOrderOf } from './clockTable';

it('keeps comparison order when the rail groups mixed unstable clocks', () => {
    const views = viewsOf(AUTOMATION_240);
    const unstable = views.find(view => view.verdict === 'unstable')!;
    const alternatives = [
        { ...unstable, occurrence: 'first' },
        { ...views.find(view => view.verdict === 'no recovery')!, occurrence: 'caveat' },
        { ...views.find(view => view.verdict === 'stable')!, occurrence: 'stable' },
        { ...unstable, occurrence: 'second' },
    ];
    const table = clockTableOf(alternatives, ['second', 'stable', 'caveat', 'first']);
    expect(table.rows.map(row => row.key)).toEqual(['stable', 'second', 'caveat', 'first']);
    expect(table.groups.map(group => group.clocks.map(row => row.key))).toEqual([
        ['stable'], ['caveat'], ['second', 'first'],
    ]);
});

it('numbers clocks of one name by rank, also while a run holds the rows in another order', () => {
    const military = viewsOf(MILITARY_240);
    const clock = military.find(view => view.id === 'round_robin_polling_shared')!;
    const plain = military.find(view => view.id === 'round_robin_polling')!;
    const at = (occurrence: string, rank: number, view = clock) =>
        ({ ...view, occurrence, ordinary: { occurrence, rank, recommended: rank === 1, recommendation: rank === 1 } });
    const table = clockTableOf([at('b', 2), at('plain', 3, plain), at('a', 1)], ['b', 'plain', 'a']);
    expect(table.rows.map(row => [row.key, row.distinction, row.listed_name])).toEqual([
        ['b', 'shared enable windows · version 2', 'Round-Robin Polling · shared enable windows · version 2'],
        ['plain', null, 'Round-Robin Polling'],
        ['a', 'shared enable windows · version 1', 'Round-Robin Polling · shared enable windows · version 1'],
    ]);
});

it('orders rows and held order by Prism estimate while keeping unestimated clocks in their group', () => {
    const base = viewsOf(AUTOMATION_240).find(view => view.verdict === 'stable')!;
    const countsFor = (priced_overrides: Partial<Record<PrismPartId, number>> = {}): PrismClockCounts => ({
        priced: Object.fromEntries(PRISM_1_0_PRICES.map(rule => [rule.id, priced_overrides[rule.id] ?? 0])) as Record<PrismPartId, number>,
        unpriced: Object.fromEntries(PRISM_1_0_UNPRICED_ITEMS.map(rule => [rule.id, 0])) as Record<PrismUnpricedItemId, number>,
        borrowed: [],
        start_count: 1,
    });
    const clocks = [
        { ...base, id: 'axiom-first', occurrence: 'occ-a', ranking: { ...base.ranking, wake_ups_per_minute: 50 }, prism_estimate: estimatePrismClock(countsFor({ deciders: 6, counters: 1 })) },
        { ...base, id: 'no-estimate', occurrence: 'occ-n', ranking: { ...base.ranking, wake_ups_per_minute: 100 }, prism_estimate: null },
        { ...base, id: 'prism-first', occurrence: 'occ-p', ranking: { ...base.ranking, wake_ups_per_minute: 200 }, prism_estimate: estimatePrismClock(countsFor({ deciders: 1, counters: 1 })) },
    ];
    const table = clockTableOf(clocks, undefined, PRISM_RANKING_MODEL.short_name);
    expect(table.rows.map(row => [row.key, row.rank])).toEqual([['occ-p', 1], ['occ-a', 2], ['occ-n', 3]]);
    expect(table.uncertainty?.pick_index).toBe(2);
    expect(heldOrderOf([], clocks, PRISM_RANKING_MODEL.short_name)).toEqual(['occ-p', 'occ-a', 'occ-n']);
});
