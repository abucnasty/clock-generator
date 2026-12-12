// @vitest-environment happy-dom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ConfigSchema, type Config, type OutputTransferSummary, type SerializableMachineFacts } from 'clock-generator/browser';
import { reasonString } from 'clock-generator/light';
import App from './App';
import { EntityEditDialog } from './components/EntityEditDialog';
import { MessageProvider } from './components/Messages';
import { SetpointForm } from './components/SetpointForm';
import { machine, names, show } from './test/fixtures';
import { coreAssets } from './test/coreWasm';
import './test/mockBuildPanels';
import { TARGET_RECIPE_NAME } from './utils/a11yLabels';
import { buildKey, TAB_BUILD_KEY } from './utils/buildLibrary';
import { parseFormConfig } from './worker/formConfig';
import type { EngineAnswers, EngineQuery, ValidationFailedResponse, WorkerRequest, WorkerResponse } from './worker/types';
import factorioData from '../../clock-generator/resources/data-filtered.json?raw';
import cultivation from '../../clock-generator/resources/config-samples/gleba/iron-bacteria/iron-bacteria-380-cultivation.json?raw';

vi.unmock('./components/SetpointForm');
vi.mock('./components/MachinesForm', () => ({ MachinesForm: () => null }));

const normal = 'iron-plate';
const uncommon = 'iron-plate/uncommon';
const coProduct = 'jellynut-seed/uncommon';
const gameNames = names({ 'iron-plate': 'Iron plate', 'jellynut-seed': 'Jellynut seed' });
const recipe = 'iron-plate';
const output = { kind: 'output' as const, item: normal, choices: [normal, uncommon, coProduct] };
const productOf = (name: string) => name === recipe ? output : null;
const eligibility = { eligibleOutputs: [normal, uncommon] };

function form(initial: string) {
    const changed = vi.fn();
    function Editor() {
        const [item, setItem] = useState(initial);
        return <SetpointForm recipe={item} recipeNames={[recipe]} machineRecipes={[recipe]} recipeOutputOf={productOf}
            {...eligibility} itemsPerSecond={1} copies={1} counts="made" machinesMax={null}
            onRecipeChange={value => { setItem(value); changed(value); }}
            onItemsPerSecondChange={vi.fn()} onCopiesChange={vi.fn()} onCountsChange={vi.fn()} />;
    }
    return { ...show(<Editor />, { names: gameNames }), changed };
}

const outputField = () => screen.getByRole('combobox', { name: 'Output' });

it('opens the configured uncommon output and selects both qualities by their keys', () => {
    const { changed } = form(uncommon);
    expect(outputField().textContent).toBe('Uncommon iron plate');
    fireEvent.mouseDown(outputField(), { button: 0 });
    const selected = screen.getByRole('option', { selected: true, name: 'Uncommon iron plate' });
    expect(selected.getAttribute('data-value')).toBe(uncommon);
    fireEvent.click(screen.getByRole('option', { name: 'Iron plate' }));
    expect(changed).toHaveBeenLastCalledWith(normal);
    fireEvent.mouseDown(outputField(), { button: 0 });
    fireEvent.click(screen.getByRole('option', { name: 'Uncommon iron plate' }));
    expect(changed.mock.calls).toEqual([[normal], [uncommon]]);
});

it('names a qualified co-product that is refused on open and on selection', () => {
    const refusal = 'Uncommon jellynut seed is not counted yet; choose iron-plate';
    const { unmount } = form(coProduct);
    expect(screen.getByText(refusal)).toBeDefined();
    unmount();
    const { changed } = form(normal);
    fireEvent.mouseDown(outputField(), { button: 0 });
    fireEvent.click(screen.getByRole('option', { name: 'Uncommon jellynut seed' }));
    expect(screen.getByText(refusal)).toBeDefined();
    expect(changed).not.toHaveBeenCalled();
});

const reason = { code: 'not-counted-yet' as const, item: coProduct, choice: uncommon };
const diagnostics: NonNullable<ValidationFailedResponse['diagnostics']> = [
    { kind: 'field', path: ['setpoint', 'item'], message: reasonString(reason), reason },
    { kind: 'refusal', opening: `Check refused ${coProduct}.`, problems: [`The build makes ${uncommon}.`] },
];
const checked = vi.fn((message: Extract<WorkerRequest, { type: 'validate' }>): ValidationFailedResponse => ({
    type: 'validation-failed', requestId: message.requestId, message: reasonString(reason), diagnostics,
}));

vi.mock('./worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('./components/ResultsWorkspace', () => ({ ResultsWorkspace: () => null }));
let answerQuery: ((query: EngineQuery) => Promise<unknown>) | undefined;
vi.mock('./worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        if (answerQuery && ['config-file', 'lookups', 'machine-facts'].includes(query.kind)) return answerQuery(query);
        if (query.kind === 'config-file') {
            const read = parseFormConfig(ConfigSchema, query.config);
            if (!read.success) throw read.error;
            return read.data;
        }
        if (query.kind === 'lookups') return {
            recipeNames: [recipe], itemNames: [normal, 'jellynut-seed'], hiddenRecipes: [], resourceNames: [], names: gameNames,
            recipes: new Map(), craftingMachines: { machines: [], recipeCategories: {} },
        };
        return new Promise(() => {});
    },
    createSimulationWorker: () => {
        const worker = {
            onmessage: null as null | ((event: { data: WorkerResponse }) => void),
            onerror: null,
            terminate() {},
            postMessage(message: WorkerRequest) {
                if (message.type === 'initialize') queueMicrotask(() => worker.onmessage?.({ data: { type: 'initialized' } }));
                if (message.type === 'validate') queueMicrotask(() => worker.onmessage?.({ data: checked(message) }));
            },
        };
        return worker;
    },
    loadFactorioData: async () => '{}',
}));
vi.mock('./utils/resultsStore', () => ({
    openResultsStore: async () => ({ entries: () => [], put: async () => {}, setPick: async () => {} }),
    readShownMarker: () => null, writeShownMarker: () => {},
}));

afterEach(() => { answerQuery = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

async function startWorker() {
    const browser = globalThis.self;
    const replies: WorkerResponse[] = [];
    const port = {
        onmessage: null as null | ((event: { data: WorkerRequest }) => Promise<void>),
        postMessage: (response: WorkerResponse) => replies.push(response),
    };
    vi.stubGlobal('self', port);
    await import('./worker/simulation.worker');
    vi.stubGlobal('self', browser);
    const request = async (data: WorkerRequest) => {
        await port.onmessage!({ data });
        return data.type === 'query' ? replies.find(reply => 'requestId' in reply && reply.requestId === data.requestId)! : replies.at(-1)!;
    };
    expect(await request({ type: 'initialize', factorioData, core: coreAssets })).toEqual({ type: 'initialized' });
    return request;
}

let worker: ReturnType<typeof startWorker> | undefined;
let nextQueryId = 0;
async function queryWorker<K extends EngineQuery['kind']>(query: Extract<EngineQuery, { kind: K }>): Promise<EngineAnswers[K]> {
    const send = await (worker ??= startWorker());
    const response = await send({ type: 'query', requestId: ++nextQueryId, query });
    if (response.type !== 'answer') throw new Error(JSON.stringify(response));
    return response.answer as EngineAnswers[K];
}

it('opens a format-1 build on its saved uncommon output and saves each selected full key', async () => {
    answerQuery = async query => query.kind === 'lookups' || query.kind === 'config-file'
        ? queryWorker(query) : new Promise(() => {});
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    localStorage.clear();
    sessionStorage.clear();
    await (worker ??= startWorker());
    const { container } = render(<MessageProvider><App /></MessageProvider>);
    await act(async () => {});
    const base = { recipe, prototype: 'electric-furnace', crafting_speed: 1, productivity: 0 };
    const config = {
        format: 1, setpoint: { item: uncommon, items_per_second: 1, copies: 1 },
        machines: [
            { id: 1, ...base, recipe_quality: 'rare' },
            { id: 2, ...base, recipe_quality: 'uncommon', use_recipe_quality: true },
        ],
        belts: [], inserters: [], chests: [],
    };
    const file = new File([JSON.stringify(config)], 'qualities.json');
    await act(async () => {
        fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
    });
    const setpoint = within(container.querySelector<HTMLElement>('[data-build-anchor="target"]')!);
    const output = () => setpoint.getByRole('combobox', { name: 'Output' });
    expect(setpoint.queryByRole('combobox', { name: 'Output' })?.textContent).toBe('Uncommon iron plate');
    const saved = () => JSON.parse(localStorage.getItem(buildKey(sessionStorage.getItem(TAB_BUILD_KEY)!))!);
    expect(saved().setpoint.item).toBe(uncommon);

    fireEvent.mouseDown(output(), { button: 0 });
    expect(screen.getByRole('option', { name: 'Uncommon iron plate', selected: true }).getAttribute('data-value')).toBe(uncommon);
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['Iron plate', 'Uncommon iron plate']);
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: 'Iron plate' })); });
    expect(saved().setpoint.item).toBe(normal);
    fireEvent.mouseDown(output(), { button: 0 });
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: 'Uncommon iron plate' })); });
    expect(saved().setpoint.item).toBe(uncommon);

    fireEvent.mouseDown(setpoint.getByRole('combobox', { name: 'Counts' }), { button: 0 });
    fireEvent.click(screen.getByRole('option', { name: 'Items destroyed' }));
    fireEvent.keyDown(setpoint.getByRole('combobox', { name: TARGET_RECIPE_NAME }), { key: 'ArrowDown' });
    expect(screen.getByRole('option', { name: 'Iron ore' })).toBeDefined();
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: 'Uncommon iron ore' })); });
    expect(saved().setpoint.item).toBe('iron-ore/uncommon');
});

it('returns on-demand worker facts for the opted-in recipe without qualifying a legacy label', async () => {
    const params = { recipe, crafting_speed: 1, productivity: 0, recipe_quality: 'uncommon' as const };
    const qualified = await queryWorker({ kind: 'machine-facts', params: { ...params, use_recipe_quality: true } });
    const legacy = await queryWorker({ kind: 'machine-facts', params });
    expect(qualified).toMatchObject({ recipe, output_item: uncommon, inputs: [{ item_name: 'iron-ore/uncommon' }] });
    expect(legacy).toMatchObject({ recipe, output_item: normal, inputs: [{ item_name: 'iron-ore' }] });
    const { recipeVariants } = await queryWorker({ kind: 'lookups' });
    expect(recipeVariants.get('molten-iron-from-lava')?.get('uncommon')?.output).toMatchObject({
        item: 'stone/uncommon', choices: ['molten-iron', 'stone/uncommon'], fluid_choice: 'molten-iron',
    });
});

const transfer = (item_name: string, inserter_id: number): OutputTransferSummary => ({
    source: { type: 'machine', id: 1 }, physical_target: null, mechanism: 'inserters', status: 'known',
    results: [{ item_name, direct: 'none', coverage: 'covered', inserters: [{ inserter_id, target: { type: 'chest', id: 1 } }] }],
});

it.each([true, false])('keeps the edited draft current with a configured lookup available: %s', async variantAvailable => {
    const configured = { recipe_quality: 'uncommon' as const, use_recipe_quality: true };
    const row = machine(1, { recipe, ...configured, prototype: 'electric-furnace', crafting_speed: variantAvailable ? 4 : 6 });
    const editedPrototype = 'steel-furnace';
    const facts: SerializableMachineFacts = {
        recipe, crafting_speed: row.crafting_speed, productivity: 0, type: 'furnace', output_item: normal,
        output_per_craft: 1, output_rate_per_second: 1, output_block_size: 1, overload_multiplier: 1,
        ticks_per_craft: 60, ticks_per_bonus_craft: 0, insertion_duration_ticks: 1, inputs: [],
    };
    let resolveFacts!: (facts: SerializableMachineFacts) => void;
    const pending = new Promise<SerializableMachineFacts>(resolve => { resolveFacts = resolve; });
    answerQuery = async query => query.kind === 'machine-facts' && query.params.prototype === editedPrototype ? pending : facts;
    const props = {
        open: true, entityType: 'machine' as const, entityId: 1, onClose: vi.fn(),
        machines: [row], belts: [], chests: [], inserters: [], recipeNames: [recipe], itemNames: [],
        getRecipeInfo: (_: string, settings?: { use_recipe_quality?: boolean }) => settings?.use_recipe_quality
            ? variantAvailable ? { ingredients: [], results: [uncommon] } : null : { ingredients: [], results: [normal] },
        onPatchMachine: vi.fn(), onUpdateInserter: vi.fn(), onUpdateBelt: vi.fn(), onUpdateChest: vi.fn(), onSwitchChestType: vi.fn(),
        outputTransfers: [transfer(normal, 7)], onEditInserter: vi.fn(),
    };
    const { rerender } = show(<EntityEditDialog {...props} />, {
        names: names({ ...gameNames.item, 'electric-furnace': 'Electric furnace', 'steel-furnace': 'Steel furnace' }),
        craftingMachines: {
            machines: ['electric-furnace', 'steel-furnace'].map(name => ({
                name, type: 'furnace', crafting_speed: 2, crafting_categories: ['smelting'], burner_fuel_categories: [],
            })),
            recipeCategories: { [recipe]: ['smelting'] },
        },
    });
    await act(async () => {});
    const dialog = within(screen.getByRole('dialog', { name: 'Machine 1' }));
    expect(dialog.getByRole('button', { name: 'Edit Inserter 7' })).toBeDefined();
    fireEvent.click(dialog.getByRole('button', { name: 'Machine' }));
    fireEvent.click(screen.getByRole('button', { name: 'Steel furnace' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(dialog.queryByRole('button', { name: 'Edit Inserter 7' })).toBeNull();
    expect(dialog.queryByRole('group', { name: 'Iron plate' })).toBeNull();
    expect(dialog.queryAllByText('Output routes unavailable').length).toBeGreaterThan(0);
    expect(Boolean(dialog.queryByRole('group', { name: 'Uncommon iron plate' }))).toBe(variantAvailable);

    await act(async () => resolveFacts({ ...facts, output_item: uncommon }));
    expect(dialog.getByRole('group', { name: 'Uncommon iron plate' })).toBeDefined();
    fireEvent.click(dialog.getByRole('button', { name: /Machine Facts/i }));
    expect(dialog.getAllByText('Uncommon iron plate')).toHaveLength(2);
    rerender(<EntityEditDialog {...props} machines={[{ ...row, prototype: editedPrototype }]}
        outputTransfers={[transfer(uncommon, 8)]} />);
    expect(dialog.getByRole('button', { name: 'Edit Inserter 8' })).toBeDefined();
    expect(dialog.queryByRole('button', { name: 'Edit Inserter 7' })).toBeNull();
});

it.each(['normal', 'uncommon'])('projects the full kick-start key for a replay with %s recipe quality', async quality => {
    const base: Config = JSON.parse(cultivation);
    const qualified = quality === 'uncommon';
    const item = qualified ? 'iron-bacteria/uncommon' : 'iron-bacteria';
    const config = ConfigSchema.parse({
        ...base, setpoint: { ...base.setpoint, item },
        machines: base.machines.map(machine => ({ ...machine, ...(qualified && { recipe_quality: 'uncommon', use_recipe_quality: true }) })),
        belts: base.belts.map(belt => ({ ...belt, lanes: belt.lanes.map(lane => ({
            ...lane, ingredient: qualified && lane.ingredient === 'bioflux' ? 'bioflux/uncommon' : lane.ingredient,
        })) })),
        chests: [{ id: 1, type: 'infinity-chest', item_filter: [{ item_name: item, request_count: 1 }] }],
        overrides: { ...base.overrides, kick_start_items: 3 },
    });
    const send = await (worker ??= startWorker());
    const completed = await send({ type: 'plan', runId: qualified ? 12 : 11, config, streamLogs: false });
    if (completed.type !== 'primary-completed') throw new Error(JSON.stringify(completed));
    expect(completed.primary?.alternatives[0].assumptions.kickStarts).toEqual([
        { machineId: 'machine:1', item, items: 3 }, { machineId: 'machine:2', item, items: 3 },
    ]);
});

it('names the setpoint and refusal lead in Build check while preserving the reason and focus target', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    localStorage.clear();
    sessionStorage.clear();
    const { container } = render(<MessageProvider><App /></MessageProvider>);
    await act(async () => {});
    const config = {
        format: 1, setpoint: { item: coProduct, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe, prototype: 'electric-furnace', crafting_speed: 1, productivity: 0 }],
        belts: [], inserters: [{ id: 1, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 } }],
        chests: [{ id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
    };
    const file = new File([JSON.stringify(config)], 'build.json');
    await act(async () => {
        fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
    });
    const header = within(document.querySelector('header')!);
    fireEvent.click(header.getByLabelText('More options'));
    await act(async () => { fireEvent.click(within(screen.getByRole('menu')).getByText('Check only')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(checked).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ config: expect.objectContaining({ setpoint: config.setpoint }) }));
    const panel = within(document.getElementById('build-validation')!);
    const issue = 'Recipe: Uncommon jellynut seed is not counted yet; choose Uncommon iron plate';
    const group = within(panel.getByRole('group', { name: issue }));
    expect(group.getByText(issue)).toBeDefined();
    expect(panel.getByText('Check refused Uncommon jellynut seed.')).toBeDefined();
    expect(document.getElementById('build-validation')!.textContent).not.toMatch(/(?:iron-plate|jellynut-seed)\/uncommon/);
    expect(panel.getByRole('group', { name: issue }).id).toBe('validation-issue-target-recipe');
    await act(async () => { fireEvent.click(group.getByRole('button', { name: 'Review setting' })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: TARGET_RECIPE_NAME }));
    expect(checked.mock.results[0].value.diagnostics?.[0]).toMatchObject({
        path: ['setpoint', 'item'], reason: { item: 'jellynut-seed/uncommon', choice: 'iron-plate/uncommon' },
    });
});
