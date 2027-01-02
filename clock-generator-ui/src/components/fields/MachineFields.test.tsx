// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import factorioData from 'clock-generator/resources/data-filtered.json';
import { machine as machineRow, show } from '@/test/fixtures';
import type { MachineFormData } from '@/utils/configForm/formData';
import type { CraftingMachineData } from '@/worker/types';
import { withBurnerFuels } from '@/worker/burnerFuels';
import { MachinePrototypeField, RecipeNotMadeNote } from './MachineFields';

const crafting_machines: CraftingMachineData = {
    machines: withBurnerFuels(Object.values(factorioData.crafting_machine), factorioData.item_prototype),
    recipeCategories: Object.fromEntries(Object.values(factorioData.recipe).map(recipe => [recipe.name, recipe.categories])),
};

describe('Machine fields', () => {
    const machine = (fields: Partial<MachineFormData>) => machineRow(2, { recipe: { name: 'lithium', quality: 'normal' as const }, crafting_speed: 40, ...fields });

    it('shows the Machine field as a button that opens the Machine picker, closed until pressed', async () => {
        const { user } = show(
            <MachinePrototypeField machine={machine({ prototype: 'electric-furnace', quality: 'rare' })} onPatch={vi.fn()} input_aria_label="Machine, Machine 2" />,
            { crafting_machines },
        );
        const opener = screen.getByRole('button', { name: 'Machine, Machine 2' });
        expect([opener.getAttribute('aria-haspopup'), opener.getAttribute('aria-expanded')]).toEqual(['dialog', 'false']);
        expect(screen.queryByRole('dialog')).toBeNull();
        await user.click(opener);
        expect(screen.getByRole('dialog', { name: 'Choose a machine for Machine, Machine 2' })).toBeDefined();
        expect(opener.getAttribute('aria-expanded')).toBe('true');
    });

    it("says on the row that a machine cannot make the row's recipe", () => {
        show(<RecipeNotMadeNote machine={machine({ prototype: 'assembling-machine-1' })} />, { crafting_machines });
        expect(screen.getByText("assembling-machine-1 can't craft lithium. Machines that can: chemical-plant, cryogenic-plant.")).toBeDefined();
    });
});
