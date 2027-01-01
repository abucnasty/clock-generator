// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import data from 'clock-generator/resources/data-filtered.json?raw';
import rocketFuel from 'clock-generator/resources/config-samples/gleba/rocket-fuel/rocket-fuel-60.json';
import { computeMachineFacts, ConfigSchema, deriveOutputTransfers, FactorioDataService, machineFuelOf, type Config, type FactorioData } from 'clock-generator/browser';
import { itemRef } from 'clock-generator/light';
import { useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ConfigFlowDiagram } from '@/components/ConfigFlowDiagram';
import { configurationActions, configured } from '@/test/configured';
import { names, show } from '@/test/fixtures';
import { furnaceBuild } from '@/test/furnaceBuild';
import { configToFormData, formDataToConfig } from '@/utils/configForm/configMapping';
import { inferInserterItems } from '@/utils/inferInserterItems';
import { withBurnerFuels } from '@/worker/burnerFuels';
import type { EngineAnswers, EngineQuery, RecipeLookup } from '@/worker/types';
import { serializeConfig } from '../build/savedBuild';
import { patchMachine } from './machines/machineEdits';
import { MachinesForm } from './machines/MachinesForm';

const ask = vi.hoisted(() => vi.fn());
vi.mock('@/worker/engineClient', () => ({ askEngine: ask }));
const game = JSON.parse(data) as FactorioData;
FactorioDataService.initialize(game);
const crafting_machines = {
    machines: withBurnerFuels(Object.values(game.crafting_machine), game.item_prototype ?? {}),
    recipeCategories: Object.fromEntries(Object.values(game.recipe).map(recipe => [recipe.name, recipe.categories])),
};
const getRecipeInfo: RecipeLookup = ({ name }) => ({
    ingredients: game.recipe[name].ingredients.map(item => itemRef(item.name)), results: game.recipe[name].results.map(item => itemRef(item.name)),
});

/** The kinds of question that the engine is still busy with */
const waiting = new Set<EngineQuery['kind']>();
beforeEach(() => {
    waiting.clear();
    ask.mockImplementation(async (query: EngineQuery) => {
        if (waiting.has(query.kind)) return new Promise(() => {});
        if (query.kind === 'machine-facts') return computeMachineFacts(query.params);
        if (query.kind !== 'machine-row-fuels') throw new Error(`Unexpected query ${query.kind}`);
        const fuels: EngineAnswers['machine-row-fuels'] = {};
        for (const machine of query.config.machines) if (!machine.fuel) fuels[machine.id] = machineFuelOf(machine, query.config);
        return fuels;
    });
});

/** The machine list and the diagram of one build, which keeps their edits; gives the build as it is saved */
async function openPage(start: object, transfersOf: (config: Config) => EngineAnswers['output-transfers']['transfers'] | null = () => []) {
    let saved = '';
    function Page() {
        const [form, setForm] = useState(() => configToFormData(ConfigSchema.parse(start)));
        saved = serializeConfig(form);
        const output_transfers = transfersOf(formDataToConfig(form));
        return configured(<>
            <MachinesForm engine_config={formDataToConfig(form)} machines={form.machines} belts={form.belts} chests={form.chests}
                inserters={form.inserters} drills={[]} recipe_names={['iron-plate']} getRecipeInfo={getRecipeInfo}
                output_transfers={output_transfers} output_transfers_loading={output_transfers === null} />
            <ConfigFlowDiagram selection={null} onSelectionChange={vi.fn()} />
        </>, { config: form, state: { getRecipeInfo, output_transfers }, actions: {
            ...configurationActions(), patchMachine: (index, patch) => setForm(prev => patchMachine(prev, index, patch)) } });
    }
    const { user } = show(<Page />, { crafting_machines, names: names({ coal: 'Coal', wood: 'Wood', nutrients: 'Nutrients', 'iron-ore': 'Iron ore',
        'copper-plate': 'Copper plate', 'steel-furnace': 'Steel furnace', 'electric-furnace': 'Electric furnace' }) });
    await act(async () => {});
    const row = within(screen.getByRole('group', { name: 'Machine 1' }));
    await act(async () => { fireEvent.click(row.getByRole('button', { name: 'Entity details for Machine 1' })); });
    await act(async () => { fireEvent.click(row.getByRole('tab', { name: 'Input Routes' })); });
    return { user, row, saved: () => saved, routes: () => within(row.getByRole('tabpanel', { name: 'Input Routes' })) };
}
type Page = Awaited<ReturnType<typeof openPage>>;
const routeOf = ({ routes }: Page, item: string) => routes().queryByRole('group', { name: item })?.textContent;
const unassigned = ({ routes }: Page) => routes().queryByText('Unassigned configured connections')?.parentElement?.textContent;
const drawn = (id: number) => document.querySelector(`[data-id="inserter-${id}"]`)?.getAttribute('aria-label');
const listed = ({ row }: Page) => row.queryByRole('img', { name: /^Fuel: / })?.getAttribute('aria-label');

/** Opens the machine from the diagram, with its facts */
async function openDialog() {
    await act(async () => { fireEvent.click(document.querySelector('[data-id="machine-1"]')!); });
    const dialog = within(screen.getByRole('dialog', { name: 'Machine 1' }));
    const facts = await dialog.findByRole('button', { name: /Machine Facts/ });
    if (facts.getAttribute('aria-expanded') !== 'true') await act(async () => { fireEvent.click(facts); });
    return { dialog, fuel: () => dialog.queryByText('Fuel:')?.nextElementSibling?.textContent };
}
async function choose(field: HTMLElement, name: string) {
    await act(async () => { fireEvent.click(field); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Apply' })); });
}
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

/** The furnace, with inserters 3 and up from the belt or the chests given */
const furnaceWith = (more: { belt?: string; chests?: object[]; inserters: object[] }) => {
    const start = furnaceBuild(['iron-ore', 'coal']);
    return { ...start, chests: [...start.chests!, ...more.chests ?? []], inserters: [...start.inserters, ...more.inserters],
        belts: [{ id: 1, type: 'transport-belt', lanes: [{ ingredient: itemRef(more.belt ?? 'wood'), stack_size: 1 }, { ingredient: null, stack_size: 1 }] }] };
};

it.each([['Automatic', undefined], ['chosen', itemRef('nutrients')]])('routes and draws the nutrients of the rocket fuel sample, %s', async (_, fuel) => {
    const page = await openPage({ ...rocketFuel, machines: rocketFuel.machines.map(machine => ({ ...machine, fuel })) });
    expect.soft(routeOf(page, 'Nutrients')).toBe('NutrientsFrom Belt 3Inserter 10');
    expect.soft(unassigned(page) ?? '').not.toContain('Nutrients');
    for (const id of [10, 12, 13]) expect.soft(drawn(id)).toContain('takes nutrients from Belt 3');
});

it.each([
    ['the facts, with a chosen fuel', 'machine-facts', 'coal', 'CoalFrom Chest 1Inserter 1'],
    ['the facts, with an automatic fuel', 'machine-facts', undefined, 'CoalFrom Chest 1Inserter 1'],
    ['the automatic fuel', 'machine-row-fuels', undefined, undefined],
] as const)('calls no fuel unassigned before %s arrive', async (_, kind, fuel, route) => {
    waiting.add(kind);
    const start = furnaceBuild(['iron-ore', 'coal', 'copper-plate'], fuel);
    // machines configured alike share a question: no other test may wait for this one
    const page = await openPage({ ...start, machines: [{ ...start.machines[0], productivity: 10 }] });
    expect.soft(routeOf(page, 'Coal')).toBe(route);
    expect.soft(unassigned(page)).toContain('Copper plate');
    expect.soft(unassigned(page)).not.toContain('Coal');
    expect(drawn(1)).toContain('takes iron ore and coal from');
});

it('gives a fuel that another machine makes its route when the engine names it, and calls it unassigned at no time before', async () => {
    const start = { ...rocketFuel, machines: [...rocketFuel.machines, { ...rocketFuel.machines[0], id: 4, recipe: itemRef('nutrients-from-bioflux'), fuel: undefined }],
        inserters: rocketFuel.inserters.map(inserter => inserter.id === 10 ? { ...inserter, source: { type: 'machine', id: 4 } } : inserter) };
    for (const [waits, transfersOf] of [[true, () => null], [false, () => null], [true, deriveOutputTransfers]] as const) {
        waiting.clear();
        if (waits) waiting.add('machine-row-fuels');
        expect.soft(unassigned(await openPage(start, transfersOf)) ?? '').not.toContain('Inserter 10');
        cleanup();
    }
    waiting.clear();
    expect(routeOf(await openPage(start, deriveOutputTransfers), 'Nutrients')).toContain('Inserter 10');
});

it('names the coal of an automatic furnace in the list, the routes, the dialog and the diagram, and saves none', async () => {
    const page = await openPage(furnaceWith({ belt: 'copper-plate', inserters: [{ id: 3, source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }] }));
    const saved = page.saved();
    expect.soft(listed(page)).toContain('Fuel: Coal, ');
    expect.soft(routeOf(page, 'Coal')).toBe('CoalFrom Chest 1Inserter 1');
    expect.soft(unassigned(page)).toContain('Copper plate · Configured source connection: Belt 1 → Machine 1 · item not in known inputs');
    expect.soft(unassigned(page)).not.toContain('Coal');
    expect.soft(drawn(1)).toContain('takes iron ore and coal from');
    const { dialog, fuel } = await openDialog();
    expect.soft(fuel()).toBe('0.02/s Coal');
    await page.user.hover(dialog.getByText('Fuel:'));
    expect.soft((await screen.findByRole('tooltip')).textContent).toMatch(/crafting0\.0225\/s while crafting$/);
    expect(page.saved()).toBe(saved);
    expect((JSON.parse(saved) as Config).machines[0]).not.toHaveProperty('fuel');
});

it('names legendary coal that alone reaches an automatic furnace, in the list, the routes and the diagram', async () => {
    const page = await openPage(furnaceBuild(['iron-ore', itemRef('coal', 'legendary')]));
    expect.soft(listed(page)).toContain('Fuel: Legendary coal, ');
    expect.soft(routeOf(page, 'Legendary coal')).toContain('Legendary coalFrom Chest 1Inserter 1');
    expect.soft(unassigned(page) ?? '').not.toContain('coal');
    expect.soft(drawn(1)).toContain('takes iron ore and legendary coal from');
});

it('moves the legendary coal that a car holds, not the uncommon coal that only the filter of its empty slot names', () => {
    const start = furnaceWith({ belt: 'copper-plate', inserters: [{ id: 3, source: { type: 'chest', id: 3 }, sink: { type: 'machine', id: 1 } }],
        chests: [{ id: 3, type: 'car', slot_filters: [{ slot: 1, item: itemRef('coal', 'uncommon') }], contents: [{ slot: 2, item: itemRef('coal', 'legendary'), count: 50 }] }] });
    const build = ConfigSchema.parse({ ...start, chests: [furnaceBuild(['iron-ore']).chests![0], ...start.chests.slice(1)] });
    const form = configToFormData(build);
    const moved = inferInserterItems(form.inserters[2], form.machines, form.belts, form.chests, getRecipeInfo, form.inserters, crafting_machines);
    expect(moved).toEqual([machineFuelOf(build.machines[0], build)]);
    expect(moved).toEqual([itemRef('coal', 'legendary')]);
});

it('takes a fuel of a higher quality from the picker', async () => {
    const page = await openPage(furnaceBuild(['iron-ore', 'coal', itemRef('coal', 'legendary')]));
    await page.user.click(page.row.getAllByRole('tab')[0]);
    await page.user.click(page.row.getByRole('button', { name: 'Fuel, Machine 1' }));
    await page.user.click(screen.getByRole('button', { name: 'Coal' }));
    await page.user.click(screen.getByRole('radio', { name: 'Legendary' }));
    await page.user.click(screen.getByRole('button', { name: 'Apply' }));
    await closed();
    expect((JSON.parse(page.saved()) as Config).machines[0].fuel).toEqual(itemRef('coal', 'legendary'));
    expect(listed(page)).toContain('Fuel: Legendary coal, ');
    expect(drawn(1)).toContain('takes iron ore and legendary coal from');
});

it('follows in the dialog the fuel of the list, and the machine of the draft until Cancel', async () => {
    const page = await openPage(furnaceBuild(['iron-ore', 'coal']));
    const start = page.saved();
    await act(async () => { fireEvent.click(page.row.getAllByRole('tab')[0]); });
    const field = () => page.row.getByRole('button', { name: 'Fuel, Machine 1' });
    await choose(field(), 'Wood');
    const wood = await openDialog();
    expect(wood.fuel()).toBe('0.04/s Wood');
    // Automatic burns coal here, and the electric furnace nothing
    await choose(wood.dialog.getByRole('button', { name: 'Machine' }), 'Electric furnace');
    expect(wood.fuel()).toBeUndefined();
    await choose(wood.dialog.getByRole('button', { name: 'Machine' }), 'Steel furnace');
    expect(wood.fuel()).toContain('Coal');
    waiting.add('machine-row-fuels');
    await page.user.type(wood.dialog.getByRole('spinbutton', { name: 'Crafting Speed' }), '5{Tab}');
    expect(wood.fuel()).toBeUndefined();
    waiting.clear();
    const chosen = page.saved();
    await act(async () => { fireEvent.click(wood.dialog.getByRole('button', { name: 'Cancel' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Discard' })); });
    await closed();
    expect(page.saved()).toBe(chosen);
    await act(async () => { fireEvent.click(field()); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Clear item' })); });
    await closed();
    expect(page.saved()).toBe(start);
    expect((await openDialog()).fuel()).toBe('0.02/s Coal');
});

/** The furnace, with wood that comes through two chests */
const woodThroughChests = () => furnaceWith({ chests: [{ id: 3, type: 'car' }, { id: 4, type: 'tank' }], inserters: [
    { id: 3, source: { type: 'belt', id: 1 }, sink: { type: 'chest', id: 3 } },
    { id: 4, source: { type: 'chest', id: 3 }, sink: { type: 'chest', id: 4 } },
    { id: 5, source: { type: 'chest', id: 4 }, sink: { type: 'machine', id: 1 }, filters: [itemRef('wood')] },
] });

it('calls no inserter unassigned that can bring the fuel through two chests, before the automatic fuel arrives', async () => {
    waiting.add('machine-row-fuels');
    const start = woodThroughChests();
    const page = await openPage({ ...start, inserters: [...start.inserters, { id: 6, source: { type: 'chest', id: 4 }, sink: { type: 'machine', id: 1 }, filters: [itemRef('copper-plate')] }] });
    expect(unassigned(page)).toContain('Inserter 6');
    expect(unassigned(page)).not.toContain('Inserter 5');
});

it('names the wood that the engine traces through two chests in every place', async () => {
    const page = await openPage(woodThroughChests());
    expect.soft(listed(page)).toContain('Fuel: Wood, ');
    expect.soft(routeOf(page, 'Wood')).toBe('WoodFrom Tank 4Inserter 5');
    expect.soft(unassigned(page)).not.toContain('Wood');
    expect.soft(unassigned(page)).toContain('Coal');
    expect.soft(drawn(1)).toContain('takes iron ore from');
    expect.soft(drawn(5)).toContain('takes wood from');
    expect((await openDialog()).fuel()).toBe('0.04/s Wood');
});

it('draws the fuel also where an inserter brings more ingredients than fit', async () => {
    const recipe = itemRef('overgrowth-yumako-soil');
    const start = furnaceBuild([...getRecipeInfo(recipe)!.ingredients.map(item => item.name).filter(name => name !== 'water'), 'nutrients']);
    await openPage({ ...start, machines: [{ ...start.machines[0], recipe, prototype: 'biochamber' }] });
    expect(drawn(1)).toMatch(/^Inserter 1, takes \S+ and \S+ and nutrients from/);
});

it('leaves an electric furnace without a fuel, with its coal unassigned', async () => {
    const start = furnaceBuild(['iron-ore', 'coal']);
    const page = await openPage({ ...start, machines: [{ ...start.machines[0], prototype: 'electric-furnace' }] });
    expect(listed(page)).toBeUndefined();
    expect(routeOf(page, 'Coal')).toBeUndefined();
    expect(unassigned(page)).toContain('Coal');
    expect(drawn(1)).toContain('takes iron ore from');
    expect((await openDialog()).fuel()).toBeUndefined();
});
