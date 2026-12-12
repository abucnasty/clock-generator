// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { show } from '../test/fixtures';
import { ChestFilterSlotSelector } from './ChestFilterSlotSelector';

it('keeps the chest filter quantity legible over its icon', () => {
    show(<ChestFilterSlotSelector filters={[{ item_name: 'iron-plate', quantity: 42 }]} itemNames={['iron-plate']}
        onFilterChange={vi.fn()} onRemoveFilter={vi.fn()} />);
    const { color, backgroundColor } = getComputedStyle(screen.getByText('42'));
    expect(color).toBe('#fff');
    expect(backgroundColor).toBe('#1a1a1a');
});
