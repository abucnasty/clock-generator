// @vitest-environment happy-dom
import { itemRef as fixtureItem } from 'clock-generator/light';
import { screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { names, show } from '@/test/fixtures';
import { ChestFilterSlotSelector } from './ChestFilterSlotSelector';
import { InserterKindFields } from './InserterKindFields';

it('requires a stated infinity stock count, including when the minimum is zero', async () => {
    const onFilterChange = vi.fn();
    const { user } = show(<ChestFilterSlotSelector
        filters={[{ item_name: fixtureItem('iron-plate'), quantity: 100 }]}
        item_names={['iron-plate']}
        max_slots={10}
        quantity_label="Stock to maintain"
        can_add_more
        onFilterChange={onFilterChange}
        onRemoveFilter={vi.fn()}
    />);
    await user.click(screen.getByRole('button', { name: /^Filter 1: iron-plate/ }));
    const picker = within(screen.getByRole('dialog'));
    const amount = picker.getByLabelText('Stock to maintain');
    await user.clear(amount);
    expect(picker.getByRole<HTMLButtonElement>('button', { name: 'Apply' }).disabled).toBe(true);
    await user.type(amount, '0{Enter}');
    expect(onFilterChange).toHaveBeenCalledExactlyOnceWith(0, { item_name: fixtureItem('iron-plate'), quantity: 0 });
});

it('keeps reach changes blocked on drop-only inserters without a stored position', async () => {
    const onChange = vi.fn();
    const { user } = show(<InserterKindFields
        compact={false}
        label="Inserter 1"
        value={{
            prototype: 'fast-inserter',
            source: { type: 'machine', id: 1 },
            sink: { type: 'belt', id: 1, drop: { lane: 1, position: 0.125 } },
        }}
        onChange={onChange}
    />, { names: names({ 'fast-inserter': 'Fast inserter', 'long-handed-inserter': 'Long-handed inserter' }) });
    await user.click(screen.getByRole('combobox', { name: 'Type, Inserter 1' }));
    const long_handed = screen.getByRole('option', { name: /Long-handed inserter/i });
    expect(long_handed.getAttribute('aria-disabled')).toBe('true');
});
