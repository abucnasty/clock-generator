// @vitest-environment happy-dom
import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { names, show } from '../test/fixtures';
import type { ItemRef } from 'clock-generator/light';
import { FilterItemPicker } from './FilterItemPicker';
import { ItemPickerField } from './ItemPickerField';

const gameNames = names({ 'iron-ore': 'Iron ore', 'copper-cable': 'Copper cable', 'molten-iron': 'Molten iron', 'no-item': 'No item',
    'iron-plate': 'Iron plate', 'automation-science-pack': 'Automation science pack' });
const options = ['iron-ore', 'iron-plate', 'copper-cable', 'molten-iron'];
const uncommonOre: ItemRef = { name: 'iron-ore', quality: 'uncommon' };

function field(value: ItemRef | null, extra: Partial<Extract<Parameters<typeof ItemPickerField>[0], { value: ItemRef | null }>> = {}) {
    const onChange = vi.fn();
    const view = show(<ItemPickerField label="Lane 1" inputAriaLabel="Ingredient, Belt 1, lane 1" value={value} options={options}
        onChange={onChange} {...extra} />, { names: gameNames });
    const open = async () => {
        await view.user.click(screen.getByRole('button', { name: 'Ingredient, Belt 1, lane 1' }));
        return screen.getByRole('dialog');
    };
    return { ...view, onChange, open };
}
const quality = (dialog: HTMLElement) => within(within(dialog).getByRole('radiogroup', { name: 'Quality' }));
const tabs = (dialog: HTMLElement) => within(dialog).getAllByRole('tab').map(tab => tab.getAttribute('aria-label'));

describe('the item+quality picker', () => {
    it('shows the item name alone after its icon with the quality pip, and says the quality in its tooltip and description', () => {
        show(<ItemPickerField label="Item" inputAriaLabel="Item, Setpoint" value={{ name: 'automation-science-pack', quality: 'uncommon' }}
            options={['automation-science-pack']} onChange={vi.fn()} />, { names: gameNames });
        const item = screen.getByRole<HTMLInputElement>('button', { name: 'Item, Setpoint' });
        expect(item.value).toBe('Automation science pack');
        expect(item.closest('.MuiInputBase-root')!.querySelector('img[src$="badge-uncommon.png"]')).not.toBeNull();
        expect(item.closest('[title]')?.getAttribute('title')).toBe('Uncommon automation science pack');
        const described = (item.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent ?? '');
        expect(described).toContain('Uncommon automation science pack');
    });

    it('describes an icon-only field by its item and quality, on the control a keyboard reaches', () => {
        show(<ItemPickerField label="Item" inputAriaLabel="Item" iconOnly value={uncommonOre} options={options} onChange={vi.fn()} />, { names: gameNames });
        const item = screen.getByRole<HTMLInputElement>('button', { name: 'Item' });
        expect(item.value).toBe('');
        const described = (item.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent ?? '');
        expect(described).toContain('Uncommon iron ore');
    });

    it('shows a normal item by its name, with no pip', () => {
        field({ name: 'iron-ore', quality: 'normal' });
        const item = screen.getByRole<HTMLInputElement>('button', { name: 'Ingredient, Belt 1, lane 1' });
        expect(item.value).toBe('Iron ore');
        expect(item.closest('.MuiInputBase-root')!.querySelector('img[src*="badge-"]')).toBeNull();
    });

    it('opens on uncommon iron ore in Intermediate products, not Other, with the tile and Uncommon chosen', async () => {
        const { open } = field(uncommonOre);
        const dialog = await open();
        expect(within(dialog).getByRole('tab', { name: 'Intermediate products' }).getAttribute('aria-selected')).toBe('true');
        expect(tabs(dialog)).not.toContain('Other');
        expect(within(dialog).getByRole('button', { name: 'Iron ore' }).getAttribute('aria-pressed')).toBe('true');
        expect(quality(dialog).getByRole('radio', { name: 'Uncommon' }).getAttribute('aria-checked')).toBe('true');
        expect(within(dialog).getByText('Uncommon iron ore')).toBeDefined();
    });

    it('applies the quality picked with the item', async () => {
        const { open, user, onChange } = field(uncommonOre);
        const dialog = await open();
        await user.click(quality(dialog).getByRole('radio', { name: 'Rare' }));
        await user.click(within(dialog).getByRole('button', { name: 'Apply' }));
        expect(onChange).toHaveBeenCalledExactlyOnceWith({ name: 'iron-ore', quality: 'rare' });
    });

    it('offers no Fluids tab without allowFluids, even for a fluid among the options', async () => {
        const { open } = field(null);
        expect(tabs(await open())).not.toContain('Fluids');
    });

    it('offers fluids with allowFluids, and locks a fluid to normal quality', async () => {
        const { open, user, onChange } = field(uncommonOre, { allowFluids: true });
        const dialog = await open();
        await user.click(within(dialog).getByRole('tab', { name: 'Fluids' }));
        await user.click(within(dialog).getByRole('button', { name: 'Molten iron' }));
        expect(quality(dialog).getByRole('radio', { name: 'Normal' }).getAttribute('aria-checked')).toBe('true');
        expect(quality(dialog).getByRole<HTMLButtonElement>('radio', { name: 'Rare' }).disabled).toBe(true);
        expect(within(dialog).getByText('Fluids have no quality')).toBeDefined();
        await user.click(within(dialog).getByRole('button', { name: 'Apply' }));
        expect(onChange).toHaveBeenCalledExactlyOnceWith({ name: 'molten-iron', quality: 'normal' });
    });

    it('says "Choose an item or fluid" with allowFluids', () => {
        field(null, { allowFluids: true });
        expect(screen.getByRole<HTMLInputElement>('button', { name: 'Ingredient, Belt 1, lane 1' }).placeholder).toBe('Choose an item or fluid');
    });

    it('sets both name and quality from a priority entry', async () => {
        const { open, user, onChange } = field(null, { priority: { label: 'Made by this build', items: [{ name: 'copper-cable', quality: 'uncommon' }] } });
        const dialog = await open();
        expect(tabs(dialog)[0]).toBe('Made by this build');
        await user.click(within(dialog).getByRole('button', { name: 'Uncommon copper cable' }));
        expect(quality(dialog).getByRole('radio', { name: 'Uncommon' }).getAttribute('aria-checked')).toBe('true');
        await user.click(within(dialog).getByRole('button', { name: 'Apply' }));
        expect(onChange).toHaveBeenCalledExactlyOnceWith({ name: 'copper-cable', quality: 'uncommon' });
    });

    it('uses one tile for an offered prototype regardless of selected quality', async () => {
        const { open } = field(uncommonOre, { options: ['iron-ore', 'iron-ore', 'iron-plate'] });
        const dialog = await open();
        expect(tabs(dialog)).toEqual(['Intermediate products']);
        expect(within(dialog).getAllByRole('button', { name: 'Iron ore' })).toHaveLength(1);
    });
});

it('forces normal quality when the pick moves from uncommon ore to a block marker of the catalog, and gives the quality back after', async () => {
    const onApply = vi.fn();
    const { user } = show(<FilterItemPicker anchor={document.body} label="Choose a slot filter" itemNames={['no-item', 'iron-ore']}
        lockedNames={['no-item']} initialItem={uncommonOre} onClose={() => {}} onApply={onApply} />, { names: gameNames });
    const dialog = screen.getByRole('dialog');
    expect(quality(dialog).getByRole('radio', { name: 'Uncommon' }).getAttribute('aria-checked')).toBe('true');
    // no priority tab: the marker's tile is the catalog's own
    expect(within(dialog).queryByRole('tab', { name: 'Block slots' })).toBeNull();
    await user.type(within(dialog).getByRole('textbox', { name: 'Search items' }), 'no item');
    await user.click(within(dialog).getByRole('button', { name: 'No item' }));
    expect(quality(dialog).getByRole('radio', { name: 'Normal' }).getAttribute('aria-checked')).toBe('true');
    expect(quality(dialog).getByRole<HTMLButtonElement>('radio', { name: 'Uncommon' }).disabled).toBe(true);
    expect(within(dialog).getByText('Block markers have no quality')).toBeDefined();
    await user.clear(within(dialog).getByRole('textbox', { name: 'Search items' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Search items' }), 'iron ore');
    await user.click(within(dialog).getByRole('button', { name: 'Iron ore' }));
    expect(quality(dialog).getByRole('radio', { name: 'Uncommon' }).getAttribute('aria-checked')).toBe('true');
    await user.clear(within(dialog).getByRole('textbox', { name: 'Search items' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Search items' }), 'no item');
    await user.click(within(dialog).getByRole('button', { name: 'No item' }));
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledExactlyOnceWith({ name: 'no-item', quality: 'normal' }, 1);
});

it('locks a block marker to normal quality', async () => {
    const onApply = vi.fn();
    const { user } = show(<FilterItemPicker anchor={document.body} label="Choose a slot filter" itemNames={['no-item', 'iron-ore']}
        lockedNames={['no-item']} priority={{ label: 'Block slots', items: [{ name: 'no-item', quality: 'normal' }] }} initialItem={uncommonOre}
        onClose={() => {}} onApply={onApply} />, { names: gameNames });
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('tab', { name: 'Block slots' }));
    await user.click(within(dialog).getByRole('button', { name: 'No item' }));
    expect(quality(dialog).getByRole('radio', { name: 'Normal' }).getAttribute('aria-checked')).toBe('true');
    expect(quality(dialog).getByRole<HTMLButtonElement>('radio', { name: 'Uncommon' }).disabled).toBe(true);
    expect(within(dialog).getByText('Block markers have no quality')).toBeDefined();
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledExactlyOnceWith({ name: 'no-item', quality: 'normal' }, 1);
});
