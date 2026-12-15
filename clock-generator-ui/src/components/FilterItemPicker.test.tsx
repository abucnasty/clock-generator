// @vitest-environment happy-dom
import { fireEvent, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { names, show } from '../test/fixtures';
import { FilterItemPicker } from './FilterItemPicker';

it('opens with the saved quality and applies the full item reference', () => {
    const item = { name: 'iron-ore', quality: 'uncommon' } as const;
    const apply = vi.fn();
    show(<FilterItemPicker anchor={document.body} label="Choose an item" itemNames={['iron-ore', 'iron-plate']}
        initialItem={item} onClose={() => {}} onApply={apply} />,
    { names: names({ 'iron-ore': 'Iron ore', 'iron-plate': 'Iron plate' }) });
    const picker = within(screen.getByRole('dialog'));
    expect(picker.getAllByRole('button', { name: 'Iron ore' })).toHaveLength(1);
    fireEvent.click(picker.getByRole('button', { name: 'Apply' }));
    expect(apply.mock.calls[0][0]).toEqual(item);
});
