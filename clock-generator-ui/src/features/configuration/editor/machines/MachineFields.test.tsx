// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import factorioData from 'clock-generator/resources/data-filtered.json';
import { machine as machineRow, show } from '@/test/fixtures';
import type { MachineFormData } from '@/utils/configForm/formData';
import type { CraftingMachineData } from '@/worker/types';
import { withBurnerFuels } from '@/worker/burnerFuels';
import { MachineIconPicker, MachineSettingsFields, RecipeNotMadeNote } from './MachineFields';

const crafting_machines: CraftingMachineData = {
    machines: withBurnerFuels(Object.values(factorioData.crafting_machine), factorioData.item_prototype),
    recipeCategories: Object.fromEntries(Object.values(factorioData.recipe).map(recipe => [recipe.name, recipe.categories])),
};

const field = (name: string) => screen.getByRole('spinbutton', { name });

describe('Machine settings', () => {
    it('keeps dialog machine edits within the draft whitelist and preserves numeric clear defaults', async () => {
        const machine = machineRow(1, { recipe: { name: 'iron-plate', quality: 'normal' as const }, productivity: 25, crafting_speed: 3, prototype: 'biochamber' });
        const onChange = vi.fn();
        const { user, unmount } = show(<MachineSettingsFields machine={machine} dialog onChange={onChange} onPatch={vi.fn()} />, { crafting_machines });
        expect(screen.queryByRole('spinbutton', { name: 'Energy Consumption (%)' })).toBeNull();
        for (const name of ['Productivity (%)', 'Crafting Speed']) {
            await user.clear(field(name));
            await user.tab();
        }
        // a cleared field commits its default, and the dialog edits nothing else
        expect(new Set(onChange.mock.calls.map(call => call.join(' ')))).toEqual(new Set(['productivity 0', 'crafting_speed 1']));
        unmount();

        show(<MachineSettingsFields machine={machine} onChange={onChange} onPatch={vi.fn()} />, { crafting_machines });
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
});

describe('Machine fields', () => {
    const machine = (fields: Partial<MachineFormData>) => machineRow(2, { recipe: { name: 'lithium', quality: 'normal' as const }, crafting_speed: 40, ...fields });

    it('hints the Crafting Speed field with the machine at its quality', () => {
        show(<MachineSettingsFields machine={machine({ prototype: 'cryogenic-plant', quality: 'legendary' })} onChange={vi.fn()} onPatch={vi.fn()} />, { crafting_machines });
        expect(screen.getByText('cryogenic-plant (Legendary): 5× before modules and beacons, which change it. The clock uses the speed in this field.')).toBeDefined();
        expect(screen.queryByRole<HTMLInputElement>('spinbutton', { name: 'Crafting Speed' })?.value).toBe('40');
    });

    it.each([
        { what: 'the Machine field', button: 'Machine, Machine 2', picker: 'Choose a machine for Machine, Machine 2',
            ui: <MachineSettingsFields machine={machine({ prototype: 'electric-furnace', quality: 'rare' })} onPatch={vi.fn()} onChange={vi.fn()} /> },
        { what: "a row's machine icon", button: 'Change machine, Machine 2', picker: 'Choose a machine for Machine 2',
            ui: <MachineIconPicker machine={machine({ prototype: 'electric-furnace' })} onPatch={vi.fn()} button_name="Change machine, Machine 2" row_name="Machine 2"><span>icon</span></MachineIconPicker> },
    ])('shows $what as a button that opens the Machine picker, closed until pressed', async ({ button, picker, ui }) => {
        const { user } = show(ui, { crafting_machines });
        const opener = screen.getByRole('button', { name: button });
        expect([opener.getAttribute('aria-haspopup'), opener.getAttribute('aria-expanded')]).toEqual(['dialog', 'false']);
        expect(screen.queryAllByRole('combobox').map(field => field.getAttribute('aria-label'))).toEqual(button === 'Machine, Machine 2' ? ['Machine quality, Machine 2'] : []);
        expect(screen.queryByRole('dialog')).toBeNull();
        await user.click(opener);
        expect(screen.getByRole('dialog', { name: picker })).toBeDefined();
        expect(opener.getAttribute('aria-expanded')).toBe('true');
    });

    it("says on the row that a machine cannot make the row's recipe", () => {
        show(<RecipeNotMadeNote machine={machine({ prototype: 'assembling-machine-1' })} />, { crafting_machines });
        expect(screen.getByText("assembling-machine-1 can't craft lithium. Machines that can: chemical-plant, cryogenic-plant.")).toBeDefined();
    });
});
