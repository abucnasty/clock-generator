// @vitest-environment happy-dom
import { fireEvent, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { ChestType } from 'clock-generator/light';
import { belt as beltRow, bufferChest, infinityChest, machine as machineRow, names, show } from '../test/fixtures';
import { FactorioIcon } from './FactorioIcon';
import { SELECT_NAMES } from '../utils/a11yLabels';
import { BeltLaneFields, BeltStrategyField, ChestFields, MachineSettingsFields } from './EntityFields';

const belt = beltRow(3, { strategy: 'export', lanes: [{ ingredient: 'iron-plate', stack_size: 8, consumption_per_second: 2 }, { ingredient: 'iron-plate', stack_size: 8 }] });
const field = (name: string) => screen.getByRole('textbox', { name });

it('keeps dialog machine edits within the draft whitelist and preserves numeric clear defaults', async () => {
    const machine = machineRow(1, { recipe: 'iron-plate', productivity: 25, crafting_speed: 3, prototype: 'biochamber' });
    const onChange = vi.fn();
    const { user, unmount } = show(<MachineSettingsFields machine={machine} dialog onChange={onChange} onPatch={vi.fn()} />);
    expect(screen.queryByRole('textbox', { name: 'Energy Consumption (%)' })).toBeNull();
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
    expect(onChange).toHaveBeenCalledWith({ strategy: undefined, lanes: [{ ingredient: 'iron-plate', stack_size: 8 }, { ingredient: 'iron-plate', stack_size: 8 }] });
    expect(belt.lanes[0].consumption_per_second).toBe(2);
});

it.each([false, true])('keeps imported lane geometry read-only while external consumption stays editable (dialog: %s)', async dialog => {
    const onChange = vi.fn();
    const { user } = show(<BeltLaneFields belt={belt} itemNames={[]} readOnly dialog={dialog} onChange={onChange} />);
    const consumed = screen.getAllByRole('textbox', { name: 'Consumed /s' });
    expect(consumed).toHaveLength(2);
    expect(screen.getAllByRole('textbox')).toEqual(consumed);
    expect(screen.queryByRole('button', { name: /lane/i })).toBeNull();
    await user.clear(consumed[0]);
    await user.tab();
    expect(onChange).toHaveBeenCalledWith({ lanes: [{ ingredient: 'iron-plate', stack_size: 8, consumption_per_second: undefined }, belt.lanes[1]] });
    expect(belt.lanes[0].consumption_per_second).toBe(2);
});

it.each([false, true])('names a read-only lane with no item as having no item (dialog: %s)', dialog => {
    const lanes = [{ ingredient: 'iron-plate', stack_size: 4 }, { ingredient: '', stack_size: 4 }];
    show(<BeltLaneFields belt={beltRow(5, { lanes: lanes as never })} itemNames={[]} readOnly dialog={dialog} onChange={vi.fn()} />);
    expect(screen.getByText('No item. Stack size: 4 (read-only).')).toBeDefined();
    expect(screen.queryByText(/Ingredient: \./)).toBeNull();
});

it.each([false, true])('preserves infinity stock zero and delegates type conversion to the caller (dialog: %s)', async dialog => {
    const chest = infinityChest(2, { item_filter: [{ item_name: 'iron-plate', request_count: 100 }] });
    const onChange = vi.fn(), onSwitchType = vi.fn();
    const { user } = show(<ChestFields chest={chest} itemNames={['iron-plate']} dialog={dialog} onChange={onChange} onSwitchType={onSwitchType} />);
    await user.click(screen.getAllByRole('combobox')[0]);
    await user.click(screen.getByRole('option', { name: 'Buffer chest' }));
    expect(onSwitchType).toHaveBeenCalledWith(ChestType.BUFFER_CHEST);
    expect(onChange).not.toHaveBeenCalled();

    await user.click(within(screen.getByRole('group', { name: 'Chest filters' })).getByRole('button', { name: /^Filter 1: iron-plate \(100\)/ }));
    const picker = screen.getByRole('dialog');
    const quantity = within(picker).getByRole('spinbutton');
    await user.clear(quantity);
    await user.type(quantity, '0');
    await user.click(within(picker).getByRole('button', { name: 'Apply' }));
    expect(onChange).toHaveBeenCalledWith({ item_filter: [{ item_name: 'iron-plate', request_count: 0 }] });
    expect(chest.item_filter[0].request_count).toBe(100);
    expect(chest.remove_unfiltered_items).toBe(true);
});

it('keeps buffer storage clear fallback and filter edits independent', async () => {
    const chest = bufferChest(2, { item_filter: 'iron-plate', storage_size: 8 });
    const onChange = vi.fn();
    const { user } = show(<ChestFields chest={chest} itemNames={[]} onChange={onChange} onSwitchType={vi.fn()} />);
    await user.clear(screen.getByRole('spinbutton'));
    expect(onChange).toHaveBeenCalledWith({ storage_size: 1 });
    expect(chest.item_filter).toBe('iron-plate');
});

const key = 'iron-plate/uncommon';
const gameNames = names({ 'iron-plate': 'Iron plate' });
/** The ingredient of lane 1 */
const ingredient = () => screen.getAllByRole<HTMLInputElement>('combobox', { name: 'Ingredient' })[0];

function editBelt(initial = 'iron-plate') {
    const changed = vi.fn();
    function Editor() {
        const [value, setValue] = useState({ ...belt, lanes: [{ ...belt.lanes[0], ingredient: initial }, belt.lanes[1]] } as typeof belt);
        return <BeltLaneFields belt={value} itemNames={['iron-plate']} readOnly={false} dialog
            onChange={update => { changed(update); setValue({ ...value, ...update }); }} />;
    }
    return { ...show(<Editor />, { names: gameNames }), changed };
}

function enterIngredient(text: string) {
    const input = ingredient();
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: text } });
    fireEvent.keyDown(input, { key: 'Enter' });
}

it('offers the qualified belt ingredient by name and stores its key', async () => {
    const { user, changed } = editBelt();
    await user.click(ingredient());
    await user.click(screen.getByRole('option', { name: 'Uncommon iron plate' }));
    expect(changed).toHaveBeenLastCalledWith({ lanes: [{ ...belt.lanes[0], ingredient: key }, belt.lanes[1]] });
    expect(ingredient().value).toBe('Uncommon iron plate');
});

it('names a typed qualified ingredient immediately', () => {
    const { changed } = editBelt();
    enterIngredient(key);
    expect(changed).toHaveBeenLastCalledWith({ lanes: [{ ...belt.lanes[0], ingredient: key }, belt.lanes[1]] });
    expect(ingredient().value).toBe('Uncommon iron plate');
    expect(ingredient().parentElement?.title).toBe('Uncommon iron plate');
});

it('restores the name when the typed qualified key is already selected', () => {
    editBelt(key);
    expect(ingredient().value).toBe('Uncommon iron plate');
    enterIngredient(key);
    expect(ingredient().value).toBe('Uncommon iron plate');
});

it('uses the base icon with the qualified name when a qualified belt is reopened', () => {
    const { container } = editBelt(key);
    expect(ingredient().value).toBe('Uncommon iron plate');
    show(<><FactorioIcon name="iron-plate" /><FactorioIcon name={key} titled /></>, { names: gameNames });
    const normalIcon = screen.getByRole('img', { name: 'Iron plate' });
    expect(container.querySelector('img')?.getAttribute('src')).toBe(normalIcon.getAttribute('src'));
    const icon = screen.getByRole('img', { name: 'Uncommon iron plate' });
    expect(icon.getAttribute('src')).toBe(normalIcon.getAttribute('src'));
    expect(icon.title).toBe('Uncommon iron plate');
});

it.each(['iron-plate//uncommon', 'unknown-plate/uncommon', 'iron-plate/unheard-of'])('rejects the invalid ingredient %s', token => {
    const { changed } = editBelt();
    enterIngredient(token);
    expect(changed).not.toHaveBeenCalled();
    expect(ingredient().value).toBe('Iron plate');
});

it('keeps custom unqualified belt ingredients', () => {
    const { changed } = editBelt();
    enterIngredient('custom-plate');
    expect(changed).toHaveBeenLastCalledWith({ lanes: [{ ...belt.lanes[0], ingredient: 'custom-plate' }, belt.lanes[1]] });
});

it.each([
    ['lane 1 picked', 'iron-plate', ''],
    ['lane 2 picked', '', 'copper-plate'],
    ['no lane picked', '', ''],
])('shows both lane pickers of a belt with %s in its dialog, and no button that adds or removes a lane', (_name, one, two) => {
    const lanes = [{ ingredient: one, stack_size: 4 }, { ingredient: two, stack_size: 4 }];
    show(<BeltLaneFields belt={beltRow(4, { lanes: lanes as never })} itemNames={['iron-plate', 'copper-plate']} readOnly={false} dialog onChange={vi.fn()} />,
        { names: gameNames });
    expect(screen.getAllByRole('combobox', { name: 'Ingredient' })).toHaveLength(2);
    expect(screen.getByText('Lane 1:')).toBeDefined();
    expect(screen.getByText('Lane 2:')).toBeDefined();
    expect(screen.queryByRole('button', { name: /Add Second Lane|Add Lane|Remove lane|Delete lane/ })).toBeNull();
});
