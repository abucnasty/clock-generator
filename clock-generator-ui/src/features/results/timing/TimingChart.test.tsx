// @vitest-environment happy-dom
import { act, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { show } from '@/test/fixtures';
import { TimingChart } from './TimingChart';
import { groupRows, type TimingRow } from './timingRows';

it('opens each clock’s recorded-swing tooltip with keyboard focus', async () => {
    const row: TimingRow = {
        id: 'inserter:1', kind: 'inserter', number: 1, label: 'Inserter 1',
        items: [], bars: [], repeats: false, windows_key: '[]', window_count: 0, swing_count: 2, recorded_end: 108,
    };
    const other = { ...row, swing_count: 3 };
    show(<TimingChart view="transfers" groups={groupRows([row], 'none', item => item.name)}
        other={new Map([[row.id, other]])} other_mode="outline" tags={{ a: '#1', b: '#2', period_a: 108, period_b: 108 }}
        domain={{ start: 0, end: 108 }} tick={0} overview={{ changes: [], current: undefined }} legend={null}
        missed={new Map()} missed_b={new Map()} hover={null} onHover={() => {}} open={new Set()}
        onToggle={() => {}} onSeek={() => {}} row_height={24} label_width={180} note_width={200} />);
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

it('compares fuel inserters whose own clocks have different periods', () => {
    const row: TimingRow = {
        id: 'inserter:10', kind: 'inserter', number: 10, label: 'Inserter 10',
        items: [], bars: [], repeats: true, own_cycle: 192, windows_key: '192:[[[0,7]]]', window_count: 1, swing_count: 0,
    };
    const other = { ...row, own_cycle: 352, windows_key: '352:[[[0,7]]]' };
    show(<TimingChart view="windows" groups={groupRows([row], 'none', item => item.name)}
        other={new Map([[row.id, other]])} other_mode="outline" tags={{ a: '#1', b: '#2', period_a: 128, period_b: 128 }}
        domain={{ start: 0, end: 128 }} tick={0} overview={{ changes: [], current: undefined }} legend={null}
        missed={new Map()} missed_b={new Map()} hover={null} onHover={() => {}} open={new Set()}
        onToggle={() => {}} onSeek={() => {}} row_height={24} label_width={180} note_width={200} />);
    expect(screen.getByText('#2 opens 1 window per 352 ticks; #1 1 per 192')).toBeTruthy();
});
