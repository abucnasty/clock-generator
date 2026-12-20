// @vitest-environment happy-dom
import { itemRef as fixtureItem } from 'clock-generator/light';
import data from '../../../../../clock-generator/resources/data-filtered.json?raw';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { computeMachineFacts, ConfigSchema, FactorioDataService, type Config } from 'clock-generator/browser';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { serializeConfig } from '@/hooks/usePersistedConfigForm';
import { names, show, machine as machineRow } from '@/test/fixtures';
import { furnaceBuild } from '@/test/furnaceBuild';
import { configToFormData, formDataToConfig } from '@/utils/configForm/configMapping';
import type { ConfigFormData, MachineFormData } from '@/utils/configForm/formData';
import { askEngine } from '@/worker/engineClient';
import type { EngineAnswers, CraftingMachineData, RecipeLookup } from '@/worker/types';
import { MachinesForm } from './MachinesForm';
import { SearchOnlyRecipesContext } from '@/hooks/useGameNames';
import factorioData from '../../../../../clock-generator/resources/data-filtered.json';
import { MachineIconPicker, MachinePrototypeField, RecipeNotMadeNote } from '@/components/MachineFields';
import { MachineSettingsFields } from '../EntityFields';

vi.mock('@/worker/engineClient', () => ({ askEngine: vi.fn() }));
FactorioDataService.initialize(JSON.parse(data));

type PatchMachine = ComponentProps<typeof MachinesForm>['onPatch'];

function rowsOf(form: ConfigFormData, onPatch: PatchMachine) {
    return <MachinesForm engine_config={formDataToConfig(form)} machines={form.machines} belts={form.belts}
        chests={form.chests} inserters={form.inserters} drills={[]} recipe_names={['iron-plate']}
        onAdd={vi.fn()} onUpdate={vi.fn()} onPatch={onPatch} onRemove={vi.fn()} onDuplicate={vi.fn()} onReorder={vi.fn()} />;
}

function amountPerCraft(row: HTMLElement) {
    const panel = within(row).getByRole('tabpanel', { name: 'Machine Facts' });
    return within(panel).getByText('Fuel Per Craft:').nextElementSibling?.textContent;
}

it('displays the current supplied fuel through stock and filter edits on the same row', async () => {
    const projected = vi.fn<(config: Config) => Promise<EngineAnswers['machine-row-fuels']>>()
        .mockResolvedValueOnce({ 1: fixtureItem('coal') })
        .mockResolvedValueOnce({ 1: fixtureItem('wood') })
        .mockResolvedValueOnce({ 1: fixtureItem('coal') });
    vi.mocked(askEngine).mockImplementation(async query => {
        if (query.kind === 'machine-row-fuels') return projected(query.config);
        if (query.kind === 'machine-facts') return computeMachineFacts(query.params);
        throw new Error(`Unexpected query ${query.kind}`);
    });

    const start = furnaceBuild(['iron-ore', 'coal']);
    const stock = furnaceBuild(['iron-ore', 'coal', 'wood']);
    const both = ConfigSchema.parse({
        ...start,
        machines: [...start.machines, { ...start.machines[0], id: 2, fuel: fixtureItem('coal') }],
        inserters: [
            ...start.inserters,
            { ...start.inserters[0], id: 3, sink: { type: 'machine', id: 2 } },
            { ...start.inserters[1], id: 4, source: { type: 'machine', id: 2 } },
        ],
    });
    const initial = configToFormData(both);
    const with_wood = { ...initial, chests: configToFormData(stock).chests };
    const filtered = { ...with_wood, inserters: with_wood.inserters.map(inserter => inserter.id === 1
        ? { ...inserter, filters: [fixtureItem('iron-ore'), fixtureItem('coal')] } : inserter) };
    const onPatch = vi.fn<PatchMachine>();
    const { rerender } = show(rowsOf(initial, onPatch), { names: names({ coal: 'Coal', wood: 'Wood' }) });
    await act(async () => {});

    const [inferred, explicit] = [1, 2].map(id => screen.getByRole('group', { name: `Machine ${id}` }));
    const summary = (row: HTMLElement, fuel: string) => within(row).getByLabelText(new RegExp(`^Fuel: ${fuel}, `), { selector: '[role="img"]' });
    const explicit_coal = summary(explicit, 'Coal');
    const coal = summary(inferred, 'Coal');
    expect(coal.getAttribute('aria-label')).toBe(explicit_coal.getAttribute('aria-label'));
    expect(projected).toHaveBeenLastCalledWith(formDataToConfig(initial));

    for (const [row, id] of [[inferred, 1], [explicit, 2]] as const) {
        fireEvent.click(within(row).getByRole('button', { name: `Entity details for Machine ${id}` }));
    }
    expect(within(inferred).queryByText(/Imported fuel/)).toBeNull();
    expect(within(explicit).getByText(/^Imported fuel/).textContent).toBe('Imported fuel (read-only): Coal.');
    for (const row of [inferred, explicit]) fireEvent.click(within(row).getByRole('tab', { name: 'Machine Facts' }));
    const coal_amount = amountPerCraft(explicit);
    expect(coal_amount).toBeTruthy();
    expect(amountPerCraft(inferred)).toBe(coal_amount);

    await act(async () => { rerender(rowsOf(with_wood, onPatch)); });
    const wood = summary(inferred, 'Wood');
    expect(wood.getAttribute('aria-label')).not.toBe(coal.getAttribute('aria-label'));
    expect(projected).toHaveBeenLastCalledWith(formDataToConfig(with_wood));
    const wood_amount = amountPerCraft(inferred);
    expect(wood_amount).toBeTruthy();
    expect(wood_amount).not.toBe(coal_amount);
    expect(summary(explicit, 'Coal')).toBe(explicit_coal);
    expect(amountPerCraft(explicit)).toBe(coal_amount);

    await act(async () => { rerender(rowsOf(filtered, onPatch)); });
    expect(summary(inferred, 'Coal')).toBeDefined();
    expect(projected).toHaveBeenLastCalledWith(formDataToConfig(filtered));
    expect(amountPerCraft(inferred)).toBe(coal_amount);
    expect(summary(explicit, 'Coal')).toBe(explicit_coal);
    expect(amountPerCraft(explicit)).toBe(coal_amount);

    let deliverOld!: (answer: EngineAnswers['machine-row-fuels']) => void;
    projected.mockImplementationOnce(() => new Promise(resolve => { deliverOld = resolve; })).mockResolvedValueOnce({ 1: fixtureItem('coal') });
    await act(async () => { rerender(rowsOf(with_wood, onPatch)); });
    expect(projected).toHaveBeenCalledTimes(4);
    expect(within(inferred).getAllByText('Updating production…').length).toBeGreaterThan(0);
    await act(async () => { rerender(rowsOf(filtered, onPatch)); });
    expect(projected).toHaveBeenCalledTimes(5);
    expect(summary(inferred, 'Coal')).toBeDefined();
    await act(async () => deliverOld({ 1: fixtureItem('wood') }));
    expect(within(inferred).getByRole('img', { name: /^Fuel: Coal, / })).toBeDefined();
    expect(amountPerCraft(inferred)).toBe(coal_amount);
    expect(screen.getByRole('group', { name: 'Machine 1' })).toBe(inferred);

    expect(filtered.machines[0]).not.toHaveProperty('fuel');
    expect(formDataToConfig(filtered).machines[0]).not.toHaveProperty('fuel');
    expect(JSON.parse(serializeConfig(filtered)).machines[0]).not.toHaveProperty('fuel');
    expect(JSON.parse(serializeConfig(filtered)).machines[1]).toHaveProperty('fuel', fixtureItem('coal'));
    expect(onPatch).not.toHaveBeenCalled();
});

it('lists the configured quality variant as a pending row\'s inputs and outputs', async () => {
    vi.mocked(askEngine).mockImplementation(() => new Promise(() => {}));
    const start = furnaceBuild(['iron-ore', 'coal']);
    const form = configToFormData(start);
    const uncommon = { ...form, machines: form.machines.map(machine => ({ ...machine, recipe: fixtureItem('iron-plate', 'uncommon') })) };
    const getRecipeInfo = vi.fn<RecipeLookup>(({ name, quality }) => ({
        ingredients: [fixtureItem('iron-ore', quality)], results: [fixtureItem(name, quality)],
    }));
    show(<MachinesForm engine_config={formDataToConfig(uncommon)} machines={uncommon.machines} belts={uncommon.belts}
        chests={uncommon.chests} inserters={uncommon.inserters} drills={[]} recipe_names={['iron-plate']} getRecipeInfo={getRecipeInfo}
        onAdd={vi.fn()} onUpdate={vi.fn()} onPatch={vi.fn()} onRemove={vi.fn()} onDuplicate={vi.fn()} onReorder={vi.fn()} />,
        { names: names({ 'iron-plate': 'Iron plate', 'iron-ore': 'Iron ore' }) });
    await act(async () => {});

    const row = screen.getByRole('group', { name: 'Machine 1' });
    expect(getRecipeInfo).toHaveBeenCalledWith(fixtureItem('iron-plate', 'uncommon'));
    fireEvent.click(within(row).getByRole('button', { name: 'Entity details for Machine 1' }));
    fireEvent.click(within(row).getByRole('tab', { name: 'Output Routes' }));
    expect(within(within(row).getByRole('tabpanel', { name: 'Output Routes' })).getAllByText(/Uncommon iron plate/).length).toBeGreaterThan(0);
});

describe("Machine fields", () => {
    const crafting_machines: CraftingMachineData = {
        machines: Object.values(factorioData.crafting_machine),
        recipeCategories: Object.fromEntries(Object.values(factorioData.recipe).map(recipe => [recipe.name, recipe.categories])),
    };
    const machine = (fields: Partial<MachineFormData>) => machineRow(2, { recipe: { name: 'lithium', quality: 'normal' as const }, crafting_speed: 40, ...fields });
    const cryogenic = machine({ prototype: 'cryogenic-plant', quality: 'legendary' });

    it.each([
        { where: 'row', speed: '40', ui: <MachineSettingsFields machine={cryogenic} onChange={vi.fn()} onPatch={vi.fn()} /> },
    ])('hints the Crafting Speed field with the machine at its quality ($where)', ({ speed, ui }) => {
        show(ui, { crafting_machines });
        expect(screen.getByText('cryogenic-plant (Legendary): 5× before modules and beacons, which change it. The clock uses the speed in this field.')).toBeDefined();
        expect(screen.queryByRole<HTMLInputElement>('spinbutton', { name: 'Crafting Speed' })?.value).toBe(speed);
    });

    it.each([
        { what: 'the Machine field', button: 'Machine, Machine 2', picker: 'Choose a machine for Machine, Machine 2',
            ui: <MachinePrototypeField machine={machine({ prototype: 'electric-furnace', quality: 'rare' })} onPatch={vi.fn()} input_aria_label="Machine, Machine 2" /> },
        { what: "a row's machine icon", button: 'Change machine, Machine 2', picker: 'Choose a machine for Machine 2',
            ui: <MachineIconPicker machine={machine({ prototype: 'electric-furnace' })} onPatch={vi.fn()} button_name="Change machine, Machine 2" row_name="Machine 2"><span>icon</span></MachineIconPicker> },
    ])('shows $what as a button that opens the Machine picker, closed until pressed', async ({ button, picker, ui }) => {
        const { user } = show(ui, { crafting_machines });
        const opener = screen.getByRole('button', { name: button });
        expect([opener.getAttribute('aria-haspopup'), opener.getAttribute('aria-expanded')]).toEqual(['dialog', 'false']);
        expect(screen.queryByRole('combobox')).toBeNull();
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

it('applies a search-only recipe, such as a recycling recipe, picked from its tile in a row with no machine', async () => {
    vi.mocked(askEngine).mockImplementation(() => new Promise(() => {}));
    const onPatch = vi.fn();
    const form = configToFormData(ConfigSchema.parse({ setpoint: { item: { name: 'iron-plate', quality: 'normal' }, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: { name: 'iron-plate', quality: 'normal' as const }, productivity: 0, crafting_speed: 1 }], inserters: [], belts: [], chests: [] }));
    const game = JSON.parse(data) as { names: Parameters<typeof show>[1] extends infer O ? O extends { names?: infer N } ? N : never : never };
    const { user } = show(<SearchOnlyRecipesContext.Provider value={['processing-unit-recycling']}>{rowsOf(form, onPatch)}</SearchOnlyRecipesContext.Provider>,
        { names: game.names });
    await user.click(screen.getByRole('button', { name: 'Recipe, Machine 1' }));
    const picker = screen.getByRole('dialog');
    await user.type(within(picker).getByRole('textbox', { name: 'Search recipes' }), 'processing unit recycling');
    await user.click(within(picker).getByRole('button', { name: 'Processing unit recycling' }));
    const apply = within(picker).getByRole<HTMLButtonElement>('button', { name: 'Apply' });
    expect(apply.disabled).toBe(false);
    await user.click(apply);
    expect(onPatch).toHaveBeenCalledWith(0, expect.objectContaining({ recipe: fixtureItem('processing-unit-recycling') }));
});

it('selects and previews an uncommon machine recipe', async () => {
    vi.mocked(askEngine).mockImplementation(() => new Promise(() => {}));
    const form = configToFormData(ConfigSchema.parse({ setpoint: { item: { name: 'iron-plate', quality: 'normal' }, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: { name: 'iron-plate', quality: 'normal' as const }, productivity: 0, crafting_speed: 1 }], inserters: [], belts: [], chests: [] }));
    const patch = vi.fn();
    const { user } = show(rowsOf(form, patch), { names: { item: {}, recipe: { 'iron-plate': 'Iron plate' } } });
    await user.click(screen.getByRole('button', { name: 'Recipe, Machine 1' }));
    const picker = within(screen.getByRole('dialog'));
    await user.click(picker.getByRole('radio', { name: 'Uncommon' }));
    expect(picker.getByText('Uncommon iron plate')).toBeDefined();
    await user.click(picker.getByRole('button', { name: 'Apply' }));
    expect(patch).toHaveBeenCalledWith(0, expect.objectContaining({ recipe: { name: 'iron-plate', quality: 'uncommon' } }));
});
