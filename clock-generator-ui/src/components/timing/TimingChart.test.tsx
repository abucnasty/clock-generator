// @vitest-environment happy-dom
import { act, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { show } from '../../test/fixtures';
import { TimingChart } from './TimingChart';
import { groupRows, type TimingRow } from './timingRows';

it('opens each clock’s recorded-swing tooltip with keyboard focus', async () => {
    const row: TimingRow = {
        id: 'inserter:1', kind: 'inserter', number: 1, label: 'Inserter 1',
        items: [], bars: [], repeats: false, windowsKey: '[]', windowCount: 0, swingCount: 2, recordedEnd: 108,
    };
    const other = { ...row, swingCount: 3 };
    show(<TimingChart view="transfers" groups={groupRows([row], 'none', item => item.name)}
        other={new Map([[row.id, other]])} otherMode="outline" tags={{ a: '#1', b: '#2', periodA: 108, periodB: 108 }}
        domain={{ start: 0, end: 108 }} tick={0} overview={{ changes: [], current: undefined }} legend={null}
        missed={new Map()} missedB={new Map()} hover={null} onHover={() => {}} open={new Set()}
        onToggle={() => {}} onSeek={() => {}} rowHeight={24} labelWidth={180} noteWidth={200} />);
    for (const count of [2, 3]) {
        const detail = `${count} swings recorded over 108 ticks`;
        const lane = screen.getByRole('img', { name: count === 2 ? /^Inserter 1:/ : /^#2, Inserter 1:/ });
        expect(lane.getAttribute('aria-label')).toContain(detail);
        expect(lane.tabIndex).toBe(0);
        act(() => lane.focus());
        const tooltip = await screen.findByRole('tooltip');
        expect(tooltip.textContent).toBe(detail);
        expect(lane.getAttribute('aria-describedby')).toBe(tooltip.id);
        act(() => lane.blur());
        await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
    }
});
