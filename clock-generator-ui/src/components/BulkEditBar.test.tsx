// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { inserter, show } from '../test/fixtures';
import { BulkEditBar } from './BulkEditBar';

const clocked = (id: number, start: number) => inserter(id, { overrides: {
    enable_control: { mode: 'CLOCKED', ranges: [{ start, end: 10 }], decider_build_order: id - 1 },
} });

it.each([
    { rows: 'implicit and explicit Auto', selected: [inserter(1), inserter(2, { overrides: { enable_control: { mode: 'AUTO' } } })], mode: 'Auto', calls: [] },
    { rows: 'different decider orders', selected: [clocked(1, 0), clocked(2, 0)], mode: 'Clocked', calls: [] },
    { rows: 'different windows', selected: [clocked(1, 0), clocked(2, 1)], mode: 'Auto', calls: [[{ overrides: { enable_control: undefined } }, 'rule']] },
])('opens on $mode and applies only a mixed selection on untouched Save for $rows', async ({ selected, mode, calls }) => {
    const apply = vi.fn();
    const { user } = show(<BulkEditBar selected={selected} total={2} priority_ids={[]} available_items={[]} item_names={[]}
        onApply={apply} onSelectAll={vi.fn()} onClear={vi.fn()} onReturnFocus={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /^Enable control override/ }));
    expect.soft(screen.getByRole<HTMLInputElement>('radio', { name: new RegExp('^' + mode) }).checked).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(apply.mock.calls).toStrictEqual(calls);
});
