import { expect, it } from 'vitest';
import { AUTOMATION_240, MILITARY_240, viewsOf } from '@/test/checkedLanesFixtures';
import { clockTableOf } from './clockTable';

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
