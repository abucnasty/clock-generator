import { expect, it } from 'vitest';
import { AUTOMATION_240, viewsOf } from '@/test/checkedLanesFixtures';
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
