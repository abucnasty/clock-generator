// @vitest-environment happy-dom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ConfigSchema } from 'clock-generator/browser';
import { reasonString } from 'clock-generator/light';
import App from './App';
import { MessageProvider } from './components/Messages';
import { SetpointForm } from './components/SetpointForm';
import { names, show } from './test/fixtures';
import './test/mockBuildPanels';
import { TARGET_RECIPE_NAME } from './utils/a11yLabels';
import { parseFormConfig } from './worker/formConfig';
import type { EngineQuery, ValidationFailedResponse, WorkerRequest, WorkerResponse } from './worker/types';

vi.unmock('./components/SetpointForm');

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
vi.mock('./worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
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

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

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
