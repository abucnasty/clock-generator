// @vitest-environment happy-dom
import { screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { belt, show, names } from '../test/fixtures';
import { keyOfRef } from '../utils/itemBridge';
import { ChestFilterSlotSelector } from './ChestFilterSlotSelector';
import { NearLaneSelect } from './NearLaneSelect';

it('shows the quality pip on the selected Near lane and in its menu', async () => {
    const iron = keyOfRef({ name: 'iron-plate', quality: 'rare' });
    const source = { type: 'belt', id: 1, near_lane: 1 } as const;
    const belts = [belt(1, { lanes: [{ ingredient: iron, stack_size: 1 }, { ingredient: 'copper-plate', stack_size: 1 }] })];
    const { user } = show(<NearLaneSelect source={source} belts={belts} onChange={vi.fn()} />, {
        names: names({ 'iron-plate': 'Iron plate', 'copper-plate': 'Copper plate' }),
    });
    const field = screen.getByRole('combobox', { name: 'Nearest lane of the belt' });
    const pip = 'img[src$="/badge-rare.png"]';
    expect(field.querySelector(pip)).not.toBeNull();
    await user.click(field);
    const list = screen.getByRole('listbox');
    expect(within(list).getByRole('option', { name: /Lane 1: Rare iron plate/i }).querySelector(pip)).not.toBeNull();
    expect(within(list).getByRole('option', { name: /Lane 2: Copper plate/i }).querySelector('img[src*="/badge-"]')).toBeNull();
});

it('announces the Delete shortcut on filled chest filter slots', async () => {
    const onRemoveFilter = vi.fn();
    const { user } = show(<ChestFilterSlotSelector filters={[{ item_name: 'iron-plate', quantity: 5 }]}
        itemNames={['iron-plate']} onFilterChange={vi.fn()} onRemoveFilter={onRemoveFilter} />);
    const filled = screen.getByRole('button', { name: /^Filter 1:/ });
    const empty = screen.getByRole('button', { name: 'Configure filter 2' });
    expect(filled.getAttribute('aria-keyshortcuts')).toBe('Delete');
    expect(empty.hasAttribute('aria-keyshortcuts')).toBe(false);
    await user.tab();
    expect(document.activeElement).toBe(filled);
    await user.keyboard('{Delete}');
    expect(onRemoveFilter).toHaveBeenCalledWith(0);
});
