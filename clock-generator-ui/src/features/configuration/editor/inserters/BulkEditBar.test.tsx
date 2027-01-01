// @vitest-environment happy-dom
import { screen, within } from '@testing-library/react';
import { itemRef } from 'clock-generator/light';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { build, inserter, show } from '@/test/fixtures';
import { BulkEditBar } from './BulkEditBar';
import { updateInserters } from './inserterEdits';

const clocked = (id: number, start: number) => inserter(id, { overrides: {
    enable_control: { mode: 'CLOCKED', ranges: [{ start, end: 10 }], decider_build_order: id - 1 },
} });

it.each([
    { rows: 'implicit and explicit Automatic', selected: [inserter(1), inserter(2, { overrides: { enable_control: { mode: 'AUTO' } } })], mode: 'Automatic', calls: [] },
    { rows: 'different decider orders', selected: [clocked(1, 0), clocked(2, 0)], mode: 'Clocked', calls: [] },
    { rows: 'different windows', selected: [clocked(1, 0), clocked(2, 1)], mode: 'Automatic', calls: [[{ overrides: { enable_control: undefined } }, 'rule']] },
])('opens on $mode and applies only a mixed selection on untouched Save for $rows', async ({ selected, mode, calls }) => {
    const apply = vi.fn();
    const { user } = show(<BulkEditBar selected={selected} total={2} priority_ids={[]} available_items={[]} item_names={[]}
        onApply={apply} onSelectAll={vi.fn()} onClear={vi.fn()} onReturnFocus={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /^Enabled override/ }));
    expect.soft(screen.getByRole<HTMLInputElement>('radio', { name: new RegExp('^' + mode) }).checked).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(apply.mock.calls).toStrictEqual(calls);
});

it('makes every selected inserter take the chosen item, one with a blacklist too', async () => {
    const iron = itemRef('iron-plate'), copper = itemRef('copper-plate');
    const start = build({ inserters: [inserter(1, { filters: [iron] }), inserter(2, { filters: [iron], filter_mode: 'blacklist' })] });
    let edited = start;
    function Page() {
        const [config, setConfig] = useState(start);
        edited = config;
        return <BulkEditBar selected={config.inserters} total={2} priority_ids={[]} available_items={[]} item_names={['iron-plate', 'copper-plate']}
            onApply={updates => setConfig(updateInserters(config, config.inserters.map(row => row._uuid), updates))} onSelectAll={vi.fn()} onClear={vi.fn()} onReturnFocus={vi.fn()} />;
    }
    const { user } = show(<Page />);
    await user.click(screen.getByRole('button', { name: 'Filters…' }));
    await user.click(screen.getByRole('button', { name: /^(Add filter 1$|Filter 1:)/ }));
    const picker = within(screen.getByRole('dialog', { name: 'Choose an inserter filter' }));
    await user.type(picker.getByRole('textbox', { name: 'Search items' }), copper.name);
    await user.click(picker.getByRole('button', { name: copper.name }));
    await user.click(picker.getByRole('button', { name: 'Apply' }));
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(edited.inserters.map(({ filters, filter_mode }) => ({ filters, filter_mode }))).toEqual([
        { filters: [copper], filter_mode: undefined }, { filters: [copper], filter_mode: undefined },
    ]);
});
