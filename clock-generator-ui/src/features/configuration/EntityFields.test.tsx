// @vitest-environment happy-dom
import { itemRef as fixtureItem } from 'clock-generator/light';
import { screen, within } from '@testing-library/react';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { ChestType } from 'clock-generator/light';
import { belt as beltRow, bufferChest, infinityChest, machine as machineRow, names, show } from '@/test/fixtures';
import { SELECT_NAMES } from '@/utils/a11yLabels';
import { ChestFields } from './EntityFields';
import { BeltLaneFields, BeltStrategyField } from './editor/belts/BeltsForm';
import { MachineSettingsFields } from './editor/machines/MachinesForm';

const belt = beltRow(3, { strategy: 'export', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 8, consumption_per_second: 2 }, { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 8 }] });
const field = (name: string) => screen.getByRole('spinbutton', { name });

it('keeps dialog machine edits within the draft whitelist and preserves numeric clear defaults', async () => {
    const machine = machineRow(1, { recipe: { name: 'iron-plate', quality: 'normal' as const }, productivity: 25, crafting_speed: 3, prototype: 'biochamber' });
    const onChange = vi.fn();
    const { user, unmount } = show(<MachineSettingsFields machine={machine} dialog onChange={onChange} onPatch={vi.fn()} />);
    expect(screen.queryByRole('spinbutton', { name: 'Energy Consumption (%)' })).toBeNull();
    for (const name of ['Productivity (%)', 'Crafting Speed']) {
        await user.clear(field(name));
        await user.tab();
    }
    // a cleared field commits its default, and the dialog edits nothing else
    expect(new Set(onChange.mock.calls.map(call => call.join(' ')))).toEqual(new Set(['productivity 0', 'crafting_speed 1']));
    unmount();

    show(<MachineSettingsFields machine={machine} onChange={onChange} onPatch={vi.fn()} nutrients />);
    await user.clear(field('Energy Consumption (%)'));
    await user.click(field('Energy Consumption (%)'));
    await user.paste('-40');
    await user.tab();
    expect(onChange).toHaveBeenLastCalledWith('energy_consumption_bonus', -40);
    // no lower than the game allows
    await user.clear(field('Energy Consumption (%)'));
    await user.paste('-95');
    await user.tab();
    expect(onChange).toHaveBeenLastCalledWith('energy_consumption_bonus', -80);
    expect(machine.energy_consumption_bonus).toBeUndefined();
});

it('switches normal belts by removing external consumption without mutating the original lanes', async () => {
    const onChange = vi.fn();
    const { user } = show(<BeltStrategyField belt={belt} onChange={onChange} />);
    await user.click(screen.getByRole('combobox', { name: `${SELECT_NAMES.beltStrategy}, Belt 3` }));
    await user.click(screen.getByRole('option', { name: 'Normal' }));
    expect(onChange).toHaveBeenCalledWith({ strategy: undefined, lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 8 }, { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 8 }] });
    expect(belt.lanes[0].consumption_per_second).toBe(2);
});

it.each([false, true])('keeps imported lane geometry read-only while external consumption stays editable (dialog: %s)', async dialog => {
    const onChange = vi.fn();
    const { user } = show(<BeltLaneFields belt={belt} item_names={[]} read_only dialog={dialog} onChange={onChange} />);
    const consumed = screen.getAllByRole('spinbutton', { name: 'Consumed /s' });
    expect(consumed).toHaveLength(2);
    expect(screen.getAllByRole('spinbutton')).toEqual(consumed);
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /lane/i })).toBeNull();
    await user.clear(consumed[0]);
    await user.tab();
    expect(onChange).toHaveBeenCalledWith({ lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 8, consumption_per_second: undefined }, belt.lanes[1]] });
    expect(belt.lanes[0].consumption_per_second).toBe(2);
});

it('stores a fraction as a numeric consumption rate', async () => {
    const onChange = vi.fn();
    const { user } = show(<BeltLaneFields belt={belt} item_names={[]} read_only onChange={onChange} />);
    const [consumed] = screen.getAllByRole('spinbutton', { name: 'Consumed /s' });
    await user.clear(consumed);
    await user.type(consumed, '16/7');
    await user.tab();
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ lanes: [{ ...belt.lanes[0], consumption_per_second: 16 / 7 }, belt.lanes[1]] });
});

it('opens a stored fractional rate unchanged and saves nothing on focus then blur or Enter', async () => {
    const onChange = vi.fn();
    const stored = beltRow(3, { strategy: 'export', lanes: [{ ingredient: fixtureItem('iron-plate'), stack_size: 8, consumption_per_second: 16 / 7 }, { ingredient: fixtureItem('iron-plate'), stack_size: 8 }] });
    const { user } = show(<BeltLaneFields belt={stored} item_names={[]} read_only onChange={onChange} />);
    const [consumed] = screen.getAllByRole('spinbutton', { name: 'Consumed /s' });
    await user.click(consumed);
    await user.tab();
    await user.click(consumed);
    await user.keyboard('{Enter}');
    expect(onChange).not.toHaveBeenCalled();
});

it.each([false, true])('names a read-only lane with no item as having no item (dialog: %s)', dialog => {
    const lanes = [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }];
    show(<BeltLaneFields belt={beltRow(5, { lanes: lanes as never })} item_names={[]} read_only dialog={dialog} onChange={vi.fn()} />);
    expect(screen.getByText('No item. Stack size: 4 (read-only).')).toBeDefined();
    const ingredient_lines = screen.queryAllByText((_, element) => element?.tagName === 'P' && /^Ingredient:/.test(element.textContent ?? ''));
    expect(ingredient_lines.map(line => line.textContent)).toEqual(['Ingredient: iron-plate. Stack size: 4 (read-only).']);
});

it.each([false, true])('preserves infinity stock zero and delegates type conversion to the caller (dialog: %s)', async dialog => {
    const chest = infinityChest(2, { item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 100 }] });
    const onChange = vi.fn(), onSwitchType = vi.fn();
    const { user } = show(<ChestFields chest={chest} item_names={['iron-plate']} dialog={dialog} onChange={onChange} onSwitchType={onSwitchType} />);
    await user.click(screen.getAllByRole('combobox')[0]);
    await user.click(screen.getByRole('option', { name: 'Buffer chest' }));
    expect(onSwitchType).toHaveBeenCalledWith(ChestType.BUFFER_CHEST);
    expect(onChange).not.toHaveBeenCalled();

    await user.click(within(screen.getByRole('group', { name: 'Chest filters' })).getByRole('button', { name: /^Filter 1: iron-plate \(100\)/ }));
    const picker = screen.getByRole('dialog');
    const quantity = within(picker).getByLabelText('Stock to maintain');
    await user.clear(quantity);
    await user.type(quantity, '0');
    await user.click(within(picker).getByRole('button', { name: 'Apply' }));
    expect(onChange).toHaveBeenCalledWith({ item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 0 }] });
    expect(chest.item_filter[0].request_count).toBe(100);
    expect(chest.remove_unfiltered_items).toBe(true);
});

it('keeps buffer storage clear fallback and filter edits independent', async () => {
    const chest = bufferChest(2, { item_filter: { name: "iron-plate", quality: "normal" }, storage_size: 8 });
    const onChange = vi.fn();
    const { user } = show(<ChestFields chest={chest} item_names={[]} onChange={onChange} onSwitchType={vi.fn()} />);
    await user.clear(screen.getByLabelText('Storage Size'));
    expect(onChange).toHaveBeenCalledWith({ storage_size: 1 });
    expect(chest.item_filter).toEqual({ name: "iron-plate", quality: "normal" });
});

const uncommon_plate = fixtureItem('iron-plate', 'uncommon');
const game_names = names({ 'iron-plate': 'Iron plate' });
/** The ingredient of lane 1 */
const ingredient = () => screen.getAllByRole<HTMLInputElement>('button', { name: /^Ingredient, / })[0];

function editBelt(initial = fixtureItem('iron-plate')) {
    const changed = vi.fn();
    function Editor() {
        const [value, setValue] = useState({ ...belt, lanes: [{ ...belt.lanes[0], ingredient: initial }, belt.lanes[1]] } as typeof belt);
        return <BeltLaneFields belt={value} item_names={['iron-plate']} read_only={false} dialog
            onChange={update => { changed(update); setValue({ ...value, ...update }); }} />;
    }
    return { ...show(<Editor />, { names: game_names }), changed };
}

it('picks the belt ingredient with its quality and stores its quality', async () => {
    const { user, changed } = editBelt();
    await user.click(ingredient());
    const picker = screen.getByRole('dialog');
    await user.click(within(picker).getByRole('radio', { name: 'Uncommon' }));
    await user.click(within(picker).getByRole('button', { name: 'Apply' }));
    expect(changed).toHaveBeenLastCalledWith({ lanes: [{ ...belt.lanes[0], ingredient: uncommon_plate }, belt.lanes[1]] });
    expect([ingredient().value, ingredient().closest('[title]')?.getAttribute('title')]).toEqual(['Iron plate', 'Uncommon iron plate']);
});

it('reopens a qualified belt ingredient with its name, the base icon and its quality pip', () => {
    const { container } = editBelt(uncommon_plate);
    expect([ingredient().value, ingredient().closest('[title]')?.getAttribute('title')]).toEqual(['Iron plate', 'Uncommon iron plate']);
    const field = ingredient().closest('.MuiInputBase-root')!;
    expect(field.querySelector('img[src="/icons/iron-plate.png"]')).not.toBeNull();
    expect(field.querySelector('img[src$="badge-uncommon.png"]')).not.toBeNull();
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/icons/iron-plate.png');
});

it.each([
    ['lane 1 picked', 'iron-plate', ''],
    ['lane 2 picked', '', 'copper-plate'],
    ['no lane picked', '', ''],
])('shows both lane pickers of a belt with %s in its dialog, and no button that adds or removes a lane', (_name, one, two) => {
    const lanes = [{ ingredient: one ? fixtureItem(one) : null, stack_size: 4 }, { ingredient: two ? fixtureItem(two) : null, stack_size: 4 }];
    show(<BeltLaneFields belt={beltRow(4, { lanes: lanes as never })} item_names={['iron-plate', 'copper-plate']} read_only={false} dialog onChange={vi.fn()} />,
        { names: game_names });
    expect(screen.getAllByRole('button', { name: /^Ingredient, Belt 4, lane [12]$/ })).toHaveLength(2);
    expect(screen.getByText('Lane 1:')).toBeDefined();
    expect(screen.getByText('Lane 2:')).toBeDefined();
    expect(screen.queryByRole('button', { name: /Add Second Lane|Add Lane|Remove lane|Delete lane/ })).toBeNull();
});

it('keeps a fractional storage size visible without applying it, and retains storage help (19)', async () => {
    const onChange = vi.fn();
    const { user } = show(<ChestFields chest={bufferChest(1)} item_names={[]} onChange={onChange}
        onSwitchType={vi.fn()} storage_help="The most the buffer holds." />);
    const input = screen.getByLabelText<HTMLInputElement>('Storage Size');
    await user.click(input);
    await user.keyboard('{Control>}a{/Control}');
    await user.paste('3.5');
    await user.tab();
    expect(onChange).not.toHaveBeenCalled();
    expect(input.value).toBe('3.5');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('button', { name: 'About storage size' })).toBeDefined();
});

it('requires a stated infinity stock count, including when the minimum is zero (20)', async () => {
    const chest = infinityChest(2, { item_filter: [{ item_name: fixtureItem('iron-plate'), request_count: 100 }] });
    const onChange = vi.fn();
    const { user } = show(<ChestFields chest={chest} item_names={['iron-plate']} onChange={onChange} onSwitchType={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /^Filter 1: iron-plate/ }));
    const picker = within(screen.getByRole('dialog'));
    const amount = picker.getByLabelText('Stock to maintain');
    await user.clear(amount);
    expect(picker.getByRole<HTMLButtonElement>('button', { name: 'Apply' }).disabled).toBe(true);
    await user.type(amount, '0{Enter}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ item_filter: [{ item_name: fixtureItem('iron-plate'), request_count: 0 }] });
});

it('does not turn a fractional belt stack size into a whole one (21)', async () => {
    const { user, changed } = editBelt();
    const input = screen.getAllByLabelText<HTMLInputElement>('Stack size')[0];
    await user.click(input);
    await user.keyboard('{Control>}a{/Control}');
    await user.paste('2.5');
    await user.tab();
    expect(changed).not.toHaveBeenCalled();
    expect(input.value).toBe('2.5');
    expect(input.getAttribute('aria-invalid')).toBe('true');
});
