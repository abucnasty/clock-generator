// @vitest-environment happy-dom
import { fireEvent, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { names, show } from '../test/fixtures';
import { FilterItemPicker } from './FilterItemPicker';

it('opens with the saved quality and applies the full item reference', () => {
    const item = { name: 'iron-ore', quality: 'uncommon' } as const;
    const apply = vi.fn();
    show(<FilterItemPicker anchor={document.body} label="Choose an item" item_names={['iron-ore', 'iron-plate']}
        initial_item={item} onClose={() => {}} onApply={apply} />,
    { names: names({ 'iron-ore': 'Iron ore', 'iron-plate': 'Iron plate' }) });
    const picker = within(screen.getByRole('dialog'));
    expect(picker.getAllByRole('button', { name: 'Iron ore' })).toHaveLength(1);
    fireEvent.click(picker.getByRole('button', { name: 'Apply' }));
    expect(apply.mock.calls[0][0]).toEqual(item);
});

it('uses the selected quality for a custom machine recipe ID', () => {
    const apply = vi.fn();
    show(<FilterItemPicker anchor={document.body} label="Choose a recipe" kind="recipe" allow_custom
        item_names={['automation-science-pack']} onClose={() => {}} onApply={apply} />);
    const picker = within(screen.getByRole('dialog'));
    expect(picker.getByRole('radiogroup', { name: 'Quality' })).toBeDefined();
    fireEvent.click(picker.getByRole('radio', { name: 'Uncommon' }));
    fireEvent.change(picker.getByRole('textbox'), { target: { value: 'custom-recipe' } });
    fireEvent.click(picker.getByRole('button', { name: /Use recipe ID/ }));
    expect(apply).toHaveBeenCalledWith({ name: "custom-recipe", quality: "uncommon" }, 1);
});

it('locks a recipe that disallows quality to Normal', () => {
    show(<FilterItemPicker anchor={document.body} label="Choose a recipe" kind="recipe"
        item_names={['advanced-oil-processing']} locked_names={['advanced-oil-processing']}
        initial_item={{ name: 'advanced-oil-processing', quality: 'uncommon' }} onClose={() => {}} onApply={vi.fn()} />);
    const picker = within(screen.getByRole('dialog'));
    expect(picker.getByText('This recipe has no quality')).toBeDefined();
    expect(picker.getByRole('radio', { name: 'Normal' }).getAttribute('aria-checked')).toBe('true');
    expect(picker.getByRole<HTMLButtonElement>('radio', { name: 'Uncommon' }).disabled).toBe(true);
});
