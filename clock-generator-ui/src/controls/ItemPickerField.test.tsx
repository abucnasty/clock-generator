// @vitest-environment happy-dom
import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { names, show } from '@/test/fixtures';
import type { ItemRef } from 'clock-generator/light';
import { FilterItemPicker } from './FilterItemPicker';
import { ItemPickerField, ItemPickerSuggestions } from './ItemPickerField';

const game_names = names({ 'iron-ore': 'Iron ore', 'copper-cable': 'Copper cable', 'molten-iron': 'Molten iron', 'no-item': 'No item',
    'iron-plate': 'Iron plate', 'automation-science-pack': 'Automation science pack' });
const options = ['iron-ore', 'iron-plate', 'copper-cable', 'molten-iron'];
const uncommon_ore: ItemRef = { name: 'iron-ore', quality: 'uncommon' };

function field(value: ItemRef | null, extra: Partial<Extract<Parameters<typeof ItemPickerField>[0], { value: ItemRef | null }>> = {}) {
    const onChange = vi.fn();
    const view = show(<ItemPickerField label="Lane 1" input_aria_label="Ingredient, Belt 1, lane 1" value={value} options={options}
        onChange={onChange} {...extra} />, { names: game_names });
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
        show(<ItemPickerField label="Item" input_aria_label="Item, Setpoint" value={{ name: 'automation-science-pack', quality: 'uncommon' }}
            options={['automation-science-pack']} onChange={vi.fn()} />, { names: game_names });
        const item = screen.getByRole<HTMLInputElement>('button', { name: 'Item, Setpoint' });
        expect(item.value).toBe('Automation science pack');
        expect(item.closest('.MuiInputBase-root')!.querySelector('img[src$="badge-uncommon.png"]')).not.toBeNull();
        expect(item.closest('[title]')?.getAttribute('title')).toBe('Uncommon automation science pack');
        const described = (item.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent ?? '');
        expect(described).toContain('Uncommon automation science pack');
    });

    it('describes an icon-only field by its item and quality, on the control a keyboard reaches', () => {
        show(<ItemPickerField label="Item" input_aria_label="Item" icon_only value={uncommon_ore} options={options} onChange={vi.fn()} />, { names: game_names });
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
        const { open } = field(uncommon_ore);
        const dialog = await open();
        expect(within(dialog).getByRole('tab', { name: 'Intermediate products' }).getAttribute('aria-selected')).toBe('true');
        expect(tabs(dialog)).not.toContain('Other');
        expect(within(dialog).getByRole('button', { name: 'Iron ore' }).getAttribute('aria-pressed')).toBe('true');
        expect(quality(dialog).getByRole('radio', { name: 'Uncommon' }).getAttribute('aria-checked')).toBe('true');
        expect(within(dialog).getByText('Uncommon iron ore')).toBeDefined();
    });

    it('applies the quality picked with the item', async () => {
        const { open, user, onChange } = field(uncommon_ore);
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
        const { open, user, onChange } = field(uncommon_ore, { allow_fluids: true });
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
        field(null, { allow_fluids: true });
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
        const { open } = field(uncommon_ore, { options: ['iron-ore', 'iron-ore', 'iron-plate'] });
        const dialog = await open();
        expect(tabs(dialog)).toEqual(['Intermediate products']);
        expect(within(dialog).getAllByRole('button', { name: 'Iron ore' })).toHaveLength(1);
    });
});

it('forces normal quality when the pick moves from uncommon ore to a block marker of the catalog, and gives the quality back after', async () => {
    const onApply = vi.fn();
    const { user } = show(<FilterItemPicker anchor={document.body} label="Choose a slot filter" item_names={['no-item', 'iron-ore']}
        locked_names={['no-item']} initial_item={uncommon_ore} onClose={() => {}} onApply={onApply} />, { names: game_names });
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
    const { user } = show(<FilterItemPicker anchor={document.body} label="Choose a slot filter" item_names={['no-item', 'iron-ore']}
        locked_names={['no-item']} priority={{ label: 'Block slots', items: [{ name: 'no-item', quality: 'normal' }] }} initial_item={uncommon_ore}
        onClose={() => {}} onApply={onApply} />, { names: game_names });
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('tab', { name: 'Block slots' }));
    await user.click(within(dialog).getByRole('button', { name: 'No item' }));
    expect(quality(dialog).getByRole('radio', { name: 'Normal' }).getAttribute('aria-checked')).toBe('true');
    expect(quality(dialog).getByRole<HTMLButtonElement>('radio', { name: 'Uncommon' }).disabled).toBe(true);
    expect(within(dialog).getByText('Block markers have no quality')).toBeDefined();
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledExactlyOnceWith({ name: 'no-item', quality: 'normal' }, 1);
});

describe('the labelled suggestions', () => {
    const many: ItemRef[] = ['iron-ore', 'iron-plate', 'copper-cable', 'molten-iron', 'no-item', 'automation-science-pack', 'coal', 'stone', 'wood', 'sulfur']
        .map(name => ({ name, quality: name === 'coal' ? 'uncommon' : 'normal' }));
    const labelled_names = names({ ...game_names.item, coal: 'Coal' });

    it('names each suggestion in full with its icon and quality pip, at most eight, and counts the rest for Another item', () => {
        const { container } = show(<ItemPickerSuggestions labelled options={many} value={null} onChange={vi.fn()} labelFor={name => `${name}, lane 1`} />, { names: labelled_names });
        const group = within(container).getByRole('group');
        const buttons = within(group).getAllByRole('button');
        expect(buttons).toHaveLength(8);
        expect(buttons[0].textContent).toContain('Iron ore');
        expect(buttons[6].getAttribute('aria-label')).toBe('Uncommon coal, lane 1');
        expect(buttons[6].querySelector('img[src$="badge-uncommon.png"]')).not.toBeNull();
        expect(within(container).getByText('2 more in Another item')).toBeDefined();
    });

    it('keeps matching candidates in the same column, and marks selected, inferred and conflicting choices in words', () => {
        const columns: ItemRef[] = [{ name: 'iron-plate', quality: 'normal' }, { name: 'copper-cable', quality: 'normal' }, { name: 'iron-ore', quality: 'normal' }];
        const { container } = show(<ItemPickerSuggestions labelled columns={columns} options={[columns[2], columns[0]]} value={columns[0]}
            inferred={columns[2]} conflict={columns[0]} onChange={vi.fn()} />, { names: labelled_names });
        const [ore, plate] = within(container).getAllByRole('button');
        expect(ore.dataset.column).toBe('3');
        expect(plate.dataset.column).toBe('1');
        expect(plate.getAttribute('aria-pressed')).toBe('true');
        expect(plate.getAttribute('aria-label')).toBe('Iron plate, selected, conflicts with its feed');
        expect(ore.getAttribute('aria-label')).toBe('Iron ore, inferred');
    });

    it('keeps the default icon buttons where the variant is not asked for', () => {
        const { container } = show(<ItemPickerSuggestions options={many} value={null} onChange={vi.fn()} />, { names: labelled_names });
        expect(within(container).queryByRole('group')).toBeNull();
        expect(within(container).getAllByRole('button')).toHaveLength(8);
        expect(within(container).getAllByRole('button')[0].textContent).toBe('');
    });

    it('offers the whole priority group in Another item where the suggestions overflow', async () => {
        const { user } = show(<ItemPickerField label="Lane 1" input_aria_label="Ingredient, Belt 1, lane 1" value={null} options={['iron-ore', 'iron-plate', 'coal']}
            priority={{ label: 'Suggested items', items: many }} onChange={vi.fn()} />, { names: labelled_names });
        await user.click(screen.getByRole('button', { name: 'Ingredient, Belt 1, lane 1' }));
        expect(within(screen.getByRole('dialog')).getByRole('tab', { name: 'Suggested items' })).toBeDefined();
    });

    it('uses recipe labels for recipe suggestions and a recipe picker priority tab', async () => {
        const recipe_names = names(game_names.item, { 'casting-iron-gear-wheel': 'Casting iron gear wheel' });
        const offered = [{ name: 'casting-iron-gear-wheel', quality: 'normal' as const }];
        const onPick = vi.fn();
        const { container, user } = show(<>
            <ItemPickerSuggestions labelled recipe options={offered} value={null} onChange={onPick} />
            <ItemPickerField kind="recipe" label="Machine 1 recipe" input_aria_label="Machine 1 recipe" value={null}
                options={['casting-iron-gear-wheel', 'iron-gear-wheel']}
                priority={{ label: 'Found in the blueprint', items: offered }} onChange={onPick} />
        </>, { names: recipe_names });
        const suggestion = within(container).getByRole('button', { name: 'Casting iron gear wheel' });
        expect(suggestion.textContent).toContain('Casting iron gear wheel');
        await user.click(suggestion);
        expect(onPick).toHaveBeenCalledWith(offered[0]);

        await user.click(screen.getByRole('button', { name: 'Machine 1 recipe' }));
        const dialog = screen.getByRole('dialog');
        const first_tab = within(dialog).getAllByRole('tab')[0];
        expect(first_tab.getAttribute('aria-label')).toBe('Found in the blueprint');
        expect(first_tab.getAttribute('aria-selected')).toBe('true');
        expect(within(dialog).getByRole('button', { name: 'Casting iron gear wheel' })).toBeDefined();
    });
});

it('draws no empty group of labelled suggestions', () => {
    const { container } = show(<ItemPickerSuggestions labelled options={[]} value={null} onChange={vi.fn()} />, { names: game_names });
    expect(within(container).queryByRole('group')).toBeNull();
});
