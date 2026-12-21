// @vitest-environment happy-dom
import { ItemMap } from 'clock-generator/light';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AUTOMATION_240, viewsOf } from '@/test/checkedLanesFixtures';
import { ClockRail } from './ClockRail';
import { clockTableOf } from './clockTable';

afterEach(cleanup);

it('moves focus to the requested occurrence even when maker IDs match', async () => {
    const clock = viewsOf(AUTOMATION_240)[AUTOMATION_240.selected_index];
    const alternatives = [0, 1].map(index => ({
        ...clock, clockWindows: {}, inserterClocks: {}, alwaysOnReasons: {}, simulationDurationTicks: 120,
        stateTransitionHistory: { total_duration_ticks: 120, entities: [], reasons: [] },
        occurrence: JSON.stringify(['run', index]),
    }));
    const select = vi.fn();
    const page = render(<ClockRail table={clockTableOf(alternatives)} search={null} pending={[]}
        selected_index={0} compare_index={null} recommended_index={0} onSelect={select}
        config={null} styles={new ItemMap()} itemLabel={item => item.name} />);
    const [first, second] = page.getAllByRole('option');
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(select).toHaveBeenCalledWith(1);
    await waitFor(() => expect(document.activeElement).toBe(second));
});
