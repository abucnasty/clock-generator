// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { FactorioData, ImportInputs, LayoutBuild } from 'clock-generator/browser';
import { itemRef, setBeltAdditions, setEntityAdditions } from 'clock-generator/light';
import accumulatorScaffold from 'clock-generator/resources/config-samples/intermediates/accumulator/accumulator-320.scaffold?raw';
import dataJson from 'clock-generator/resources/data-filtered.json?raw';
import allResearch from 'clock-generator/test-data/import/parts/all-research.json';
import captiveSpawnerFixture from 'clock-generator/test-data/import/captive-spawner.json';
import moltenFixture from 'clock-generator/test-data/import/fluid-setpoint-mock.json';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import { EDITOR_PARTS, useEditor, type Editor, type EditorPart } from '@/features/layout-editor';
import { pageWidth } from '@/test/fixtures';
import { cableLayout, recordIn } from '@/test/layoutBuild';
import { planAdmission } from '@/test/planAdmission';
import { pointerHits } from '@/test/pointerHits';
import { startWorker } from '@/test/simulationWorker';
import { buildKey, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 30_000 });
const factorio_data = JSON.parse(dataJson) as FactorioData;
const { build: cableBuild, edit_data } = cableLayout(engine);
const { profile, template, bonuses } = allResearch as ImportInputs['research'];
const research = { profile, template, bonuses };
const SLOW = { timeout: 10_000 };

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
let beforeRead: () => Promise<void>;

vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        if (query.kind === 'layout-read') await beforeRead();
        const response = await worker({ type: 'query', requestId: 1, query: structuredClone(query) });
        if (response.type !== 'answer') throw new Error((response as { message: string }).message);
        return structuredClone(response.answer);
    },
    createSimulationWorker: () => {
        const port = {
            onmessage: null as null | ((event: { data: WorkerResponse }) => void), onerror: null, terminate() {},
            postMessage(message: WorkerRequest) {
                const send = (data: WorkerResponse) => {
                    if ('ticket' in message && 'runId' in data) Object.assign(data, { ticket: message.ticket });
                    queueMicrotask(() => port.onmessage?.({ data }));
                };
                if (message.type === 'initialize') send({ type: 'initialized' });
                else if (message.type === 'plan') {
                    send({ type: 'planned', runId: message.runId, primarySignature: 'primary', admission: planAdmission(message),
                        context: { swings: 2, primary_stable: true, window_cycle_ticks: 60 }, assumptions: { startDependenceRequested: false }, tasks: [] });
                    send({ type: 'primary-completed', runId: message.runId, primary: { signature: 'primary', alternatives: [] } });
                } else if (message.type === 'validate') void worker(message).then(send);
            },
        };
        return port;
    },
    loadFactorioData: async () => '{}',
}));
vi.mock('./pageResults', () => ({ page_results: {
    open: async () => ({ entries: () => [], put: () => {}, setPick: async () => {} }), readShownMarker: () => null, writeShownMarker: () => {},
} }));

const own_parts = EDITOR_PARTS.length;
const withPart = (part: EditorPart) => (EDITOR_PARTS as EditorPart[]).push(part);
const editor = () => document.querySelector('[data-layout-editor]') as HTMLElement | null;
const inEditor = () => within(editor()!);
const registerRows = (name: RegExp) =>
    [...editor()!.querySelectorAll<HTMLElement>('[data-register-row]')].filter(el => name.test(el.getAttribute('aria-label') ?? ''));
const registerRow = (name: RegExp) => {
    const matches = registerRows(name);
    if (matches.length !== 1) throw new Error(`Expected 1 register row matching ${name}, found ${matches.length}`);
    return matches[0];
};
const settingsEl = () => document.getElementById('layout-settings')!;
const inSettings = () => within(settingsEl());
const click = (element: Element) => act(async () => { fireEvent.click(element); });
const clickView = (label: 'Layout' | 'List' | 'Diagram') =>
    click(within(screen.getByRole('group', { name: 'How the build is shown' })).getByRole('button', { name: label }));
const saved = (): LayoutBuild => JSON.parse(localStorage.getItem(buildKey(sessionStorage.getItem(TAB_BUILD_KEY)!))!) as LayoutBuild;

function buildFromEntities(entities: Record<string, unknown>[], options: { research?: ImportInputs['research']; items_per_second?: number } = {}): LayoutBuild {
    const bp = { blueprint: { item: 'blueprint', version: 562949954076673, entities, wires: [] } } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0];
    const text = engine.encodeBlueprintFileBrowser(bp);
    const inputs: ImportInputs = { research: options.research ?? research, answers: {}, setpoint: { copies: 1 } };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    const stored = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second: options.items_per_second ?? 10 });
    if ('kind' in stored) throw new Error(stored.problem);
    return stored;
}

function moduleRequest(name: string, inventory: number, slots: { slot: number; quality?: string }[]) {
    const by_quality = new Map<string, number[]>();
    for (const { slot, quality = 'normal' } of slots) by_quality.set(quality, [...(by_quality.get(quality) ?? []), slot]);
    return [...by_quality.entries()].map(([quality, stacks]) => ({
        id: { name, ...(quality !== 'normal' && { quality }) },
        items: { in_inventory: stacks.map(stack => ({ inventory, stack })) },
    }));
}

function mixedEffectsBuild(): LayoutBuild {
    return buildFromEntities([
        { entity_number: 1, name: 'infinity-chest', position: { x: 1.5, y: -1.5 }, infinity_settings: { filters: [{ index: 1, name: 'iron-plate', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
        { entity_number: 2, name: 'stack-inserter', position: { x: 1.5, y: -0.5 }, direction: 0 },
        {
            entity_number: 3, name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 }, quality: 'rare', recipe: 'iron-gear-wheel',
            items: [
                ...moduleRequest('productivity-module-3', 4, [{ slot: 0, quality: 'legendary' }, { slot: 1, quality: 'legendary' }]),
                ...moduleRequest('speed-module-3', 4, [{ slot: 2, quality: 'normal' }, { slot: 3, quality: 'uncommon' }]),
            ],
        },
        { entity_number: 4, name: 'stack-inserter', position: { x: 1.5, y: 3.5 }, direction: 0 },
        { entity_number: 5, name: 'steel-chest', position: { x: 1.5, y: 4.5 } },
        { entity_number: 6, name: 'beacon', position: { x: 6.5, y: 1.5 }, quality: 'normal', items: moduleRequest('speed-module-3', 1, [{ slot: 0 }, { slot: 1 }]) },
        { entity_number: 7, name: 'beacon', position: { x: -3.5, y: 1.5 }, quality: 'legendary', items: moduleRequest('speed-module-3', 1, [{ slot: 0, quality: 'legendary' }, { slot: 1, quality: 'legendary' }]) },
    ]);
}

function biochamberBuild(): LayoutBuild {
    return buildFromEntities([
        { entity_number: 1, name: 'infinity-chest', position: { x: 1.5, y: -1.5 }, infinity_settings: { filters: [{ index: 1, name: 'nutrients', count: 100, mode: 'at-least' }, { index: 2, name: 'yumako-mash', count: 100, mode: 'at-least' }, { index: 3, name: 'jelly', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
        { entity_number: 2, name: 'stack-inserter', position: { x: 1.5, y: -0.5 }, direction: 0 },
        {
            entity_number: 3, name: 'biochamber', position: { x: 1.5, y: 1.5 }, recipe: 'bioflux',
            items: moduleRequest('efficiency-module-3', 4, [{ slot: 0 }, { slot: 1 }, { slot: 2 }]),
        },
        { entity_number: 4, name: 'stack-inserter', position: { x: 1.5, y: 3.5 }, direction: 0 },
        { entity_number: 5, name: 'steel-chest', position: { x: 1.5, y: 4.5 } },
    ]);
}

function accumulator814Build(): LayoutBuild {
    const text = accumulatorScaffold.trim();
    const inputs: ImportInputs = { research, answers: {}, setpoint: { copies: 1 } };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    const stored = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second: 320 });
    if ('kind' in stored) throw new Error(stored.problem);
    return stored;
}

beforeAll(async () => {
    const start = await startWorker([]);
    vi.unstubAllGlobals();
    let last: Promise<unknown> = Promise.resolve();
    worker = request => {
        const answer = last.then(() => start(request));
        last = answer.catch(() => {});
        return answer;
    };
});

beforeEach(() => {
    pointerHits();
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    localStorage.clear();
    sessionStorage.clear();
    pageWidth(1280);
    beforeRead = async () => {};
});

afterEach(() => {
    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
});

async function openBuild(build: LayoutBuild) {
    let now!: Editor;
    const Spy = () => { now = useEditor(); return null; };
    withPart({ overlays: [{ key: 'spy', content: Spy }] });
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => within(document.querySelector('header')!).getByText('Paste from Factorio'), SLOW);
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File([JSON.stringify(build)], 'build.json', { type: 'application/json' });
    await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
    await waitFor(() => {
        expect(editor()).not.toBeNull();
        expect(now?.facts.read_state).toBe('current');
    }, SLOW);
    return () => now;
}

it('edits machine prototype, quality, overrides with screen-reader description, Reset, Undo and reload persistence', async () => {
    const now = await openBuild(cableBuild());
    await click(registerRow(/^Machine 1/));
    await waitFor(() => expect(inSettings().getByLabelText('Crafting speed')).toBeTruthy(), SLOW);

    // Override both crafting speed and productivity in two quick edits while read is pending
    let release!: () => void;
    beforeRead = () => new Promise<void>(resolve => { release = resolve; });
    const speed_input = inSettings().getByLabelText('Crafting speed') as HTMLInputElement;
    const prod_input = inSettings().getByLabelText('Productivity (%)') as HTMLInputElement;
    const calc_speed = speed_input.value;

    await act(async () => { fireEvent.change(speed_input, { target: { value: '12.5' } }); });
    await act(async () => { fireEvent.change(prod_input, { target: { value: '45' } }); });
    // Both edits stay in the open build before the read returns
    expect(recordIn(saved(), 1).overrides).toMatchObject({ crafting_speed: 12.5, productivity: 45 });
    expect(inSettings().getByText('Updating…')).toBeTruthy();
    beforeRead = async () => {};
    await act(async () => { release(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);

    // Screen reader hears that the field is an override via aria-describedby
    const speed_desc_id = speed_input.getAttribute('aria-describedby') ?? '';
    expect(speed_desc_id).not.toBe('');
    const desc_text = speed_desc_id.split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' ');
    expect(desc_text).toContain('Override');

    // Head chip counts both overrides; register row shows override mark & accessible label
    expect(inSettings().getByText('2 overrides')).toBeTruthy();
    await click(inSettings().getByRole('button', { name: 'Back' }));
    const machine_rows = registerRows(/Machine 1.*2 overrides/);
    expect(machine_rows.some(row => row.querySelector('[data-override-mark="1"]') !== null)).toBe(true);

    // List table also marks overrides
    await clickView('List');
    await waitFor(() => expect(inEditor().getByLabelText(/^Crafting speed · Calculated .* · Override 12\.5×$/)).toBeTruthy(), SLOW);
    await clickView('Layout');

    // Re-open settings and verify Reset to calculated value is its own Undo step
    await click(registerRows(/Machine 1, Copper cable, 2 overrides/)[0]);
    const reset_speed = await waitFor(() => within(document.getElementById('layout-override-crafting_speed')!).getByRole('button', { name: /^Reset to/ }), SLOW);
    expect(reset_speed.textContent).toContain(calc_speed);
    await click(reset_speed);
    expect(recordIn(saved(), 1).overrides).toEqual({ productivity: 45 });

    // Undo restores the speed override
    await click(inEditor().getByRole('button', { name: 'Undo' }));
    expect(recordIn(saved(), 1).overrides).toMatchObject({ crafting_speed: 12.5, productivity: 45 });

    // Change machine prototype via shared Machine picker, change quality, and verify persistence across reload
    await click(inSettings().getByRole('button', { name: 'Machine' }));
    const machine_search = await waitFor(() => screen.getByLabelText('Search machines'), SLOW);
    await act(async () => { fireEvent.change(machine_search, { target: { value: 'Assembling machine 2' } }); });
    await act(async () => { fireEvent.keyDown(machine_search, { key: 'Enter' }); });
    expect(recordIn(saved(), 1).prototype).toBe('assembling-machine-2');

    await act(async () => { fireEvent.mouseDown(inSettings().getByRole('combobox', { name: 'Machine quality' })); });
    await click(screen.getByRole('option', { name: 'Rare' }));
    expect(recordIn(saved(), 1).quality).toBe('rare');

    // Reload from localStorage
    cleanup();
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
    await click(await waitFor(() => registerRow(/Machine 1, Copper cable, 2 overrides/), SLOW));
    await waitFor(() => {
        expect((inSettings().getByLabelText('Crafting speed') as HTMLInputElement).value).toBe('12.5');
        expect((inSettings().getByLabelText('Productivity (%)') as HTMLInputElement).value).toBe('45');
        expect(inSettings().getByText('2 overrides')).toBeTruthy();
        expect(recordIn(saved(), 1).prototype).toBe('assembling-machine-2');
        expect(recordIn(saved(), 1).quality).toBe('rare');
    }, SLOW);

    // Undo after prototype change restores previous prototype (and a 4-module machine refuses a 2-slot prototype)
    cleanup();
    await openBuild(mixedEffectsBuild());
    await click(registerRow(/^Machine 1, Iron gear wheel$/));
    await click(inSettings().getByRole('button', { name: 'Machine' }));
    const search2 = await waitFor(() => screen.getByLabelText('Search machines'), SLOW);
    await act(async () => { fireEvent.change(search2, { target: { value: 'Assembling machine 2' } }); });
    await act(async () => { fireEvent.keyDown(search2, { key: 'Enter' }); });
    expect(recordIn(saved(), 3).prototype).toBe('assembling-machine-3');
    await waitFor(() => expect(document.querySelector('[data-message]')?.textContent).toBeTruthy(), SLOW);
});

it('offers fuel and energy consumption on burners, and keeps a stated fuel readable and removable on an electric machine', async () => {
    // 1. Burner machine (biochamber): fuel picker + energy consumption override + Effects -80% floor
    await openBuild(biochamberBuild());
    await click(registerRow(/^Machine 1/));
    await waitFor(() => expect(inSettings().getByLabelText('Fuel')).toBeTruthy(), SLOW);
    const energy_input = inSettings().getByLabelText('Energy consumption (%)') as HTMLInputElement;
    expect(energy_input.value).toBe('-80');

    // Override energy consumption and reset
    await act(async () => { fireEvent.change(energy_input, { target: { value: '120' } }); });
    expect(recordIn(saved(), 3).overrides).toMatchObject({ energy_consumption_bonus: 120 });
    await click(await waitFor(() => within(document.getElementById('layout-override-energy_consumption_bonus')!).getByRole('button', { name: /Reset to -80%/ }), SLOW));
    expect(recordIn(saved(), 3).overrides).toBeUndefined();

    // Effects tab shows -80% energy floor
    await click(inSettings().getByRole('tab', { name: 'Effects' }));
    const energy_box = await waitFor(() => settingsEl().querySelector('[data-effects-energy]') as HTMLElement, SLOW);
    expect(energy_box.textContent).toContain('Minimum −80%');

    // 2. Electric machine with a stated fuel in the build: readable and removable, no fuel picker offered after removal
    cleanup();
    const with_fuel = setEntityAdditions([1], { fuel: itemRef('coal') })(cableBuild(), edit_data);
    if (with_fuel.kind !== 'edited') throw new Error('expected edited');
    await openBuild(with_fuel.build);
    await click(registerRow(/^Machine 1, Copper cable$/));
    const stated_fuel_box = await waitFor(() => settingsEl().querySelector('[data-stated-electric-fuel]') as HTMLElement, SLOW);
    expect(stated_fuel_box.textContent).toContain('Coal');
    expect(inSettings().queryByLabelText('Fuel')).toBeNull();
    await click(within(stated_fuel_box).getByRole('button', { name: 'Remove' }));
    expect(settingsEl().querySelector('[data-stated-electric-fuel]')).toBeNull();
    expect(recordIn(saved(), 1)).not.toHaveProperty('fuel');
});

it('shows Inputs and Outputs with clickable links to every feeding and taking entity, and timing facts', async () => {
    const now = await openBuild(mixedEffectsBuild());
    await click(registerRow(/^Machine 1/));

    // Inputs tab: iron plate + clickable Chest 1 and Inserter 1 links
    await click(inSettings().getByRole('tab', { name: 'Inputs' }));
    await waitFor(() => expect(inSettings().getByText('Iron plate')).toBeTruthy(), SLOW);
    const chest_link = inSettings().getByRole('button', { name: 'Chest 1' });
    await click(chest_link);
    expect(now().selected?.kind).toBe('chest');

    // Go back to Machine 1 -> Outputs tab: Iron gear wheel, timing facts, clickable Inserter 2 and Chest 2
    await click(inSettings().getByRole('button', { name: 'Back' }));
    await click(registerRows(/^Machine 1, Iron gear wheel$/)[0]);
    await click(inSettings().getByRole('tab', { name: 'Outputs' }));
    await waitFor(() => expect(inSettings().getByText('Timing')).toBeTruthy(), SLOW);
    expect(inSettings().getByText('Craft')).toBeTruthy();
    const out_inserter = await waitFor(() => inSettings().getByRole('button', { name: 'Inserter 2' }), SLOW);
    expect(inSettings().getByRole('button', { name: 'Chest 2' })).toBeTruthy();
    await click(out_inserter);
    expect(now().selected?.kind).toBe('inserter');
    expect(now().selected?.id).toBe(2);

    // Diagram view shows machine settings read-only (inert)
    await click(inSettings().getByRole('button', { name: 'Back' }));
    await click(registerRows(/^Machine 1, Iron gear wheel$/)[0]);
    await clickView('Diagram');
    expect(settingsEl().querySelector('[data-look-only]')?.hasAttribute('inert')).toBe(true);
});

it('shows mixed-quality modules and beacons apart in Effects and names where a productivity cap cuts the bonus', async () => {
    const capped_research: ImportInputs['research'] = {
        ...research,
        bonuses: { ...research.bonuses, recipes: { ...research.bonuses.recipes, 'iron-gear-wheel': { productivity_bonus: 280 } } },
    };
    const build = buildFromEntities([
        { entity_number: 1, name: 'infinity-chest', position: { x: 1.5, y: -1.5 }, infinity_settings: { filters: [{ index: 1, name: 'iron-plate', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
        { entity_number: 2, name: 'stack-inserter', position: { x: 1.5, y: -0.5 }, direction: 0 },
        {
            entity_number: 3, name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 }, quality: 'rare', recipe: 'iron-gear-wheel',
            items: [
                ...moduleRequest('productivity-module-3', 4, [{ slot: 0, quality: 'legendary' }, { slot: 1, quality: 'legendary' }]),
                ...moduleRequest('speed-module-3', 4, [{ slot: 2, quality: 'normal' }, { slot: 3, quality: 'uncommon' }]),
            ],
        },
        { entity_number: 4, name: 'stack-inserter', position: { x: 1.5, y: 3.5 }, direction: 0 },
        { entity_number: 5, name: 'steel-chest', position: { x: 1.5, y: 4.5 } },
        { entity_number: 6, name: 'beacon', position: { x: 6.5, y: 1.5 }, quality: 'normal', items: moduleRequest('speed-module-3', 1, [{ slot: 0 }, { slot: 1 }]) },
        { entity_number: 7, name: 'beacon', position: { x: -3.5, y: 1.5 }, quality: 'legendary', items: moduleRequest('speed-module-3', 1, [{ slot: 0, quality: 'legendary' }, { slot: 1, quality: 'legendary' }]) },
    ], { research: capped_research });

    await openBuild(build);
    await click(registerRow(/^Machine 1/));
    await click(inSettings().getByRole('tab', { name: 'Effects' }));

    const own_section = inSettings().getByRole('region', { name: 'In this machine' });
    expect(own_section.textContent).toContain('2 × Productivity module 3');
    expect(own_section.textContent).toContain('Legendary');
    expect(own_section.textContent).toContain('2 × +25% = +50% productivity');
    expect(own_section.textContent).toContain('Speed module 3');
    expect(own_section.textContent).toContain('Uncommon');

    const beacon_section = inSettings().getByRole('region', { name: 'From beacons' });
    expect(beacon_section.textContent).toContain('2 × Beacon');
    expect(beacon_section.textContent).toContain('Profile ×0.7071');
    expect(beacon_section.textContent).toContain('Normal');
    expect(beacon_section.textContent).toContain('Legendary');
    expect(beacon_section.textContent).toContain('+548% speed');

    const speed_eq = settingsEl().querySelector('[data-effects-speed]')!;
    expect(speed_eq.textContent).toContain('Base 1.25× × 1.6 (Rare) = 2×');
    expect(speed_eq.textContent).toContain('= 14.66×');

    const prod_eq = settingsEl().querySelector('[data-effects-productivity]')!;
    expect(prod_eq.textContent).toContain('330%');
    expect(prod_eq.textContent).toContain('Capped at 300%');

    // Stating speed and productivity overrides must leave Effects parts and General Reset showing the calculated values
    await click(inSettings().getByRole('tab', { name: 'General' }));
    await act(async () => { fireEvent.change(inSettings().getByLabelText('Crafting speed'), { target: { value: '9.5' } }); });
    await act(async () => { fireEvent.change(inSettings().getByLabelText('Productivity (%)'), { target: { value: '120' } }); });
    await waitFor(() => {
        expect(within(document.getElementById('layout-override-crafting_speed')!).getByRole('button', { name: /Reset to 14\.66×/ })).toBeTruthy();
        expect(within(document.getElementById('layout-override-productivity')!).getByRole('button', { name: /Reset to 300%/ })).toBeTruthy();
    }, SLOW);

    await click(inSettings().getByRole('tab', { name: 'Effects' }));
    const calculated_box = await waitFor(() => inSettings().getByRole('region', { name: 'Calculated before overrides' }), SLOW);
    expect(calculated_box.textContent).toContain('14.66×');
    expect(calculated_box.textContent).toContain('Override: 9.5×');
    expect(calculated_box.textContent).toContain('300%');
    expect(calculated_box.textContent).toContain('Override: 120%');
    expect(settingsEl().querySelector('[data-effects-speed]')!.textContent).toContain('= 14.66×');
    expect(settingsEl().querySelector('[data-effects-productivity]')!.textContent).toContain('Capped at 300%');
    expect(inSettings().getByRole('region', { name: 'From beacons' }).textContent).toContain('+548% speed');
});

it('clears a stale reveal request when a question is answered before the next read arrives so links to issues still focus', async () => {
    // Two-ingredient recipes fed from plain belts open lane-item questions on both belts 11 and 21
    const build = buildFromEntities([
        { entity_number: 11, name: 'transport-belt', position: { x: 0.5, y: -1.5 }, direction: 4 },
        { entity_number: 12, name: 'transport-belt', position: { x: 1.5, y: -1.5 }, direction: 4 },
        { entity_number: 13, name: 'transport-belt', position: { x: 2.5, y: -1.5 }, direction: 4 },
        { entity_number: 2, name: 'stack-inserter', position: { x: 1.5, y: -0.5 }, direction: 0 },
        { entity_number: 3, name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 }, recipe: 'electronic-circuit' },
        { entity_number: 4, name: 'stack-inserter', position: { x: 1.5, y: 3.5 }, direction: 0 },
        { entity_number: 5, name: 'steel-chest', position: { x: 1.5, y: 4.5 } },
        { entity_number: 21, name: 'transport-belt', position: { x: 10.5, y: -1.5 }, direction: 4 },
        { entity_number: 22, name: 'transport-belt', position: { x: 11.5, y: -1.5 }, direction: 4 },
        { entity_number: 23, name: 'transport-belt', position: { x: 12.5, y: -1.5 }, direction: 4 },
        { entity_number: 24, name: 'stack-inserter', position: { x: 11.5, y: -0.5 }, direction: 0 },
        { entity_number: 25, name: 'assembling-machine-3', position: { x: 11.5, y: 1.5 }, recipe: 'electronic-circuit' },
        { entity_number: 26, name: 'stack-inserter', position: { x: 11.5, y: 3.5 }, direction: 0 },
        { entity_number: 27, name: 'steel-chest', position: { x: 11.5, y: 4.5 } },
    ]);
    const now = await openBuild(build);
    expect(now().facts.questions.length).toBeGreaterThanOrEqual(2);

    // Select belt 11 so EntityOpenQuestions shows "Go to question"
    await act(async () => { now().select([11]); });
    const go_btn = await waitFor(() => inSettings().getAllByRole('button', { name: 'Go to question' })[0], SLOW);

    // Hold the next read, answer belt 11's lanes, then click "Go to question" while the read is still pending
    let release!: () => void;
    beforeRead = () => new Promise<void>(resolve => { release = resolve; });
    await act(async () => {
        now().edit(setBeltAdditions(11, { lane_1: { item: itemRef('iron-plate') }, lane_2: { item: itemRef('copper-cable') } }));
    });
    await click(go_btn);

    // Release the read: belt 11's questions are now gone, while belt 21's questions remain
    beforeRead = async () => {};
    await act(async () => { release(); });
    await waitFor(() => {
        expect(now().facts.read_state).toBe('current');
        expect(now().facts.questions.some(q => q.subject.entity_number === 11)).toBe(false);
        expect(now().facts.questions.some(q => q.subject.entity_number === 21)).toBe(true);
    }, SLOW);

    // Open another entity's settings, then follow the header problems popover link to a question: it must reveal and focus inside #layout-issues
    await act(async () => { now().select([3]); });
    await waitFor(() => expect(document.getElementById('layout-settings')).not.toBeNull(), SLOW);
    await click(document.getElementById('build-validation')!);
    const issues_link = await waitFor(() => screen.getByRole('button', { name: /lane 1 holds/i }), SLOW);
    await click(issues_link);
    await waitFor(() => expect(document.getElementById('layout-issues')?.contains(document.activeElement)).toBe(true), SLOW);
});

it('reaches the picture in at most 25 Tab stops on the 814-entity build via Skip to the picture in Layout and List', async () => {
    const build = accumulator814Build();
    expect(build.entities).toHaveLength(814);
    await openBuild(build);

    const tabStopsBefore = (target: Element): number => {
        const selector = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
        const stops = [...document.querySelectorAll<HTMLElement>(selector)].filter(el => !el.closest('[inert]') && el.tabIndex >= 0);
        return stops.indexOf(target as HTMLElement) + 1;
    };

    for (const view of ['Layout', 'List'] as const) {
        await clickView(view);
        const skip = await waitFor(() => inEditor().getByRole('link', { name: 'Skip to the picture' }), SLOW);
        const stops = tabStopsBefore(skip);
        expect(stops).toBeGreaterThan(0);
        expect(stops).toBeLessThanOrEqual(25);
        await click(skip);
        expect(document.activeElement).toBe(document.querySelector('[data-route-diagram]'));
    }
    // Rows of the register remain reachable
    await clickView('Layout');
    expect(document.querySelectorAll('[data-register-row]').length).toBeGreaterThan(100);
});

it('keeps fluid outputs after route summaries arrive and shows both ingredient and fuel contributions when shared', async () => {
    // 1. Foundry making molten-iron: item transfer summary arrives with empty results, fluid product must stay visible
    const foundry_text = engine.encodeBlueprintFileBrowser({ blueprint: moltenFixture.blueprint } as Parameters<typeof engine.encodeBlueprintFileBrowser>[0]);
    const foundry_inputs: ImportInputs = { research: moltenFixture.research as ImportInputs['research'], answers: {}, setpoint: { copies: 1 } };
    const foundry_pasted = engine.importBlueprint(foundry_text, foundry_inputs, factorio_data);
    if (foundry_pasted.kind !== 'build') throw new Error(`foundry paste failed: ${foundry_pasted.problem}`);
    const foundry_build = engine.layoutBuildOfPaste(foundry_text, foundry_inputs, foundry_pasted, factorio_data, { items_per_second: 93.75 });
    if ('kind' in foundry_build) throw new Error(`foundry layout failed: ${foundry_build.problem}`);

    await openBuild(foundry_build);
    await click(registerRow(/^Machine 1/));
    await click(inSettings().getByRole('tab', { name: 'Outputs' }));
    await waitFor(() => expect(inSettings().queryByText('Checking output routes…')).toBeNull(), SLOW);
    await waitFor(() => expect(settingsEl().textContent).toContain('93.75 fluid/s'), SLOW);
    expect(settingsEl().textContent).toContain('Molten iron');
    expect(settingsEl().textContent).toContain('750/craft');
    expect(settingsEl().textContent).toContain('By pipe');
    expect(settingsEl().textContent).not.toContain('No known outputs.');

    cleanup();

    // 2. Normal biochamber making pentapod-egg (speed 2, no modules): nutrients is both ingredient (4/s) and fuel (0.25/s)
    const egg_build_raw = buildFromEntities([
        { entity_number: 1, name: 'infinity-chest', position: { x: 0.5, y: -1.5 }, infinity_settings: { filters: [{ index: 1, name: 'nutrients', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
        { entity_number: 2, name: 'stack-inserter', position: { x: 0.5, y: -0.5 }, direction: 0 },
        { entity_number: 3, name: 'infinity-chest', position: { x: 2.5, y: -1.5 }, infinity_settings: { filters: [{ index: 1, name: 'pentapod-egg', count: 20, mode: 'at-least' }], remove_unfiltered_items: false } },
        { entity_number: 4, name: 'stack-inserter', position: { x: 2.5, y: -0.5 }, direction: 0 },
        { entity_number: 5, name: 'biochamber', position: { x: 1.5, y: 1.5 }, recipe: 'pentapod-egg' },
        { entity_number: 6, name: 'stack-inserter', position: { x: 1.5, y: 3.5 }, direction: 0 },
        { entity_number: 7, name: 'steel-chest', position: { x: 1.5, y: 4.5 } },
    ], { items_per_second: 1 / 6 });
    const egg_build: LayoutBuild = { ...egg_build_raw, setpoint: { ...egg_build_raw.setpoint, item: itemRef('pentapod-egg') } };

    await openBuild(egg_build);
    await click(registerRow(/^Machine 1/));
    await click(inSettings().getByRole('tab', { name: 'Inputs' }));
    const nutrients_section = await waitFor(() => inSettings().getByRole('region', { name: 'Nutrients' }), SLOW);
    await waitFor(() => expect(nutrients_section.textContent).toContain('4.25/s'), SLOW);
    expect(nutrients_section.textContent).toContain('(ingredient + fuel)');
    expect(nutrients_section.textContent).toContain('Ingredient: 30/craft');
    expect(nutrients_section.textContent).toContain('4/s');
    expect(nutrients_section.textContent).toContain('Fuel: 1.875/craft · 0.25/s');
    expect(within(nutrients_section).getAllByRole('button', { name: /^Inserter 1$/ })).toHaveLength(1);

    // At target (half of 1/3 eggs/s max -> share = 0.5): ingredient 2/s + fuel 0.125/s = 2.125/s (2.13/s)
    await click(inEditor().getByRole('button', { name: 'At target' }));
    await waitFor(() => expect(nutrients_section.textContent).toContain('2.13/s'), SLOW);
    expect(nutrients_section.textContent).toContain('2/s');
    expect(nutrients_section.textContent).toContain('0.13/s');
});

it('moves focus to #layout-settings when following entity links from machine routes and from questions', async () => {
    // 1. Machine Inputs link -> selecting Belt 1 must move focus to #layout-settings
    await openBuild(cableBuild());
    await click(registerRow(/^Machine 1/));
    await click(inSettings().getByRole('tab', { name: 'Inputs' }));
    const belt_route_link = await waitFor(() => inSettings().getAllByRole('button', { name: /^Belt 1$/ })[0], SLOW);
    await click(belt_route_link);
    expect(document.activeElement).toBe(document.getElementById('layout-settings'));

    cleanup();

    // 2. Question entity link -> clicking Belt 1 link in QuestionsPanel must move focus to #layout-settings
    const belt_question_build = buildFromEntities([
        { entity_number: 11, name: 'transport-belt', position: { x: 0.5, y: -1.5 }, direction: 4 },
        { entity_number: 12, name: 'transport-belt', position: { x: 1.5, y: -1.5 }, direction: 4 },
        { entity_number: 13, name: 'transport-belt', position: { x: 2.5, y: -1.5 }, direction: 4 },
        { entity_number: 2, name: 'stack-inserter', position: { x: 1.5, y: -0.5 }, direction: 0 },
        { entity_number: 3, name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 }, recipe: 'electronic-circuit' },
        { entity_number: 4, name: 'stack-inserter', position: { x: 1.5, y: 3.5 }, direction: 0 },
        { entity_number: 5, name: 'steel-chest', position: { x: 1.5, y: 4.5 } },
    ]);
    await openBuild(belt_question_build);
    const issues = document.getElementById('layout-issues')!;
    const belt_link = await waitFor(() => within(issues).getAllByRole('button', { name: /Belt 1/ })[0], SLOW);
    await click(belt_link);
    expect(document.activeElement).toBe(document.getElementById('layout-settings'));
});

it('shows dashes instead of maximum rates under At target when no target rate is available', async () => {
    const raw = cableBuild();
    const no_target: LayoutBuild = { ...raw, setpoint: { ...raw.setpoint, item: null } };
    await openBuild(no_target);
    await click(registerRow(/^Machine 1/));
    await click(inEditor().getByRole('button', { name: 'At target' }));

    await click(inSettings().getByRole('tab', { name: 'Inputs' }));
    const plate_section = await waitFor(() => inSettings().getByRole('region', { name: 'Copper plate' }), SLOW);
    expect(settingsEl().textContent).toContain('Required at target');
    expect(settingsEl().textContent).toContain('Rates at the setpoint unavailable.');
    expect(settingsEl().textContent).not.toContain('showing maximum rates');
    expect(plate_section.textContent).toContain('—');
    expect(plate_section.textContent).not.toMatch(/\d+(?:\.\d+)?\/s/);

    await click(inSettings().getByRole('tab', { name: 'Outputs' }));
    const cable_section = await waitFor(() => inSettings().getByRole('region', { name: 'Copper cable' }), SLOW);
    expect(settingsEl().textContent).toContain('Produced at target');
    expect(settingsEl().textContent).toContain('Rates at the setpoint unavailable.');
    expect(settingsEl().textContent).not.toContain('showing maximum rates');
    expect(cable_section.textContent).toContain('—');
    expect(cable_section.textContent).not.toMatch(/\d+(?:\.\d+)?\/s/);
});

it('shows the furnace message in Effects for an empty furnace and for an assembler switched into a furnace', async () => {
    // 1. Bare stone furnace with no inferred recipe
    const bare_furnace = buildFromEntities([
        { entity_number: 1, name: 'stone-furnace', position: { x: 1, y: 1 } },
    ]);
    const nowFurnace = await openBuild(bare_furnace);
    await act(async () => { nowFurnace().select([1]); });
    await click(inSettings().getByRole('tab', { name: 'Effects' }));
    expect(settingsEl().textContent).toContain('Connect inserters with known items');
    expect(settingsEl().textContent).not.toContain('Choose a recipe');

    cleanup();

    // 2. Assembler with stated recipe (left unclocked by circuit_set) switched to electric-furnace
    const wired_bp = {
        blueprint: {
            item: 'blueprint', version: 562949954076673, wires: [[1, 1, 2, 1]],
            entities: [
                { entity_number: 1, name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 }, recipe: 'copper-cable', control_behavior: { set_recipe: true } },
                { entity_number: 2, name: 'small-electric-pole', position: { x: 4.5, y: 1.5 } },
            ],
        },
    } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0];
    const wired_text = engine.encodeBlueprintFileBrowser(wired_bp);
    const wired_inputs: ImportInputs = { research, answers: {}, setpoint: { copies: 1 } };
    const wired_pasted = engine.importBlueprint(wired_text, wired_inputs, factorio_data);
    if (wired_pasted.kind !== 'build') throw new Error(wired_pasted.problem);
    const wired_build = engine.layoutBuildOfPaste(wired_text, wired_inputs, wired_pasted, factorio_data, { items_per_second: 4 });
    if ('kind' in wired_build) throw new Error(wired_build.problem);

    const nowWired = await openBuild(wired_build);
    await act(async () => { nowWired().select([1]); });
    await click(inSettings().getByRole('button', { name: 'Machine' }));
    const furnace_search = await waitFor(() => screen.getByLabelText('Search machines'), SLOW);
    await act(async () => { fireEvent.change(furnace_search, { target: { value: 'Electric furnace' } }); });
    await act(async () => { fireEvent.keyDown(furnace_search, { key: 'Enter' }); });
    await click(inSettings().getByRole('tab', { name: 'Effects' }));
    await waitFor(() => expect(settingsEl().textContent).toContain('Connect inserters with known items'), SLOW);
    expect(settingsEl().textContent).not.toContain('Choose a recipe');
    expect(settingsEl().textContent).not.toContain('Left out of the clock');
});

it('keeps stated fuel and energy override saved as unused when switching a burner to electric, and restores both in one Undo', async () => {
    const base = biochamberBuild();
    const with_fuel = setEntityAdditions([3], { fuel: itemRef('nutrients'), energy_consumption_bonus: 50 })(base, edit_data);
    if (with_fuel.kind !== 'edited') throw new Error(with_fuel.reason);
    await openBuild(with_fuel.build);

    await click(registerRow(/^Machine 1/));
    await waitFor(() => expect(inSettings().getByRole('button', { name: '1 override' })).toBeTruthy(), SLOW);
    expect(document.getElementById('layout-override-energy_consumption_bonus')?.hasAttribute('data-override')).toBe(true);

    // Switch burner -> electric: neither fuel nor energy_consumption_bonus is dropped, neither is marked as an active override
    await click(inSettings().getByRole('button', { name: 'Machine' }));
    const machine_search = await waitFor(() => screen.getByLabelText('Search machines'), SLOW);
    await act(async () => { fireEvent.change(machine_search, { target: { value: 'Assembling machine 3' } }); });
    await act(async () => { fireEvent.keyDown(machine_search, { key: 'Enter' }); });
    await waitFor(() => expect(settingsEl().querySelector('[data-stated-electric-fuel]')).not.toBeNull(), SLOW);
    expect(settingsEl().querySelector('[data-stated-electric-energy]')).not.toBeNull();
    expect(settingsEl().querySelector('[data-stated-electric-energy]')!.textContent).toContain('Not used by this machine.');
    expect(document.getElementById('layout-override-energy_consumption_bonus')).toBeNull();
    expect(inSettings().queryByRole('button', { name: /override/i })).toBeNull();

    // Register rows (number tile and expanded row) must not carry an active override mark while electric,
    // and #layout-issues lists both stated fuel and stated energy consumption bonus as unused
    await click(inSettings().getByRole('button', { name: 'Back' }));
    const register_rows = registerRows(/^Machine 1/);
    expect(register_rows.length).toBeGreaterThanOrEqual(1);
    for (const row of register_rows) {
        expect(row.querySelector('[data-override-mark]')).toBeNull();
        expect(row.getAttribute('aria-label')).not.toContain('override');
    }
    await waitFor(() => {
        const issues_text = document.getElementById('layout-issues')?.textContent ?? '';
        expect(issues_text).toContain('stated fuel is not used by this build');
        expect(issues_text).toContain('stated energy consumption bonus is not used by this build');
    }, SLOW);

    // One Undo step returns to biochamber with both fuel and active energy override intact
    await click(inEditor().getByRole('button', { name: 'Undo' }));
    await click(registerRows(/^Machine 1/)[0]);
    await waitFor(() => expect(document.getElementById('layout-override-energy_consumption_bonus')?.hasAttribute('data-override')).toBe(true), SLOW);
    expect(inSettings().getByRole('button', { name: '1 override' })).toBeTruthy();
    expect(inSettings().getByRole('button', { name: 'Fuel' }).textContent).toContain('Nutrients');

    // Redo back to electric and remove the unused energy value explicitly
    await click(inEditor().getByRole('button', { name: 'Redo' }));
    const energy_card = await waitFor(() => settingsEl().querySelector<HTMLElement>('[data-stated-electric-energy]')!, SLOW);
    await click(within(energy_card).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(settingsEl().querySelector('[data-stated-electric-energy]')).toBeNull(), SLOW);
    expect(settingsEl().querySelector('[data-stated-electric-fuel]')).not.toBeNull();
    await click(inSettings().getByRole('button', { name: 'Back' }));
    await waitFor(() => {
        const issues_text = document.getElementById('layout-issues')?.textContent ?? '';
        expect(issues_text).toContain('stated fuel is not used by this build');
        expect(issues_text).not.toContain('stated energy consumption bonus is not used by this build');
    }, SLOW);
});

it('clears the explicit recipe when switching an assembler to a furnace so furnace inference works, persists on reload, and restores in one Undo', async () => {
    const build = buildFromEntities([
        { entity_number: 1, name: 'infinity-chest', position: { x: 1.5, y: -1.5 }, infinity_settings: { filters: [{ index: 1, name: 'iron-plate', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
        { entity_number: 2, name: 'stack-inserter', position: { x: 1.5, y: -0.5 }, direction: 0 },
        { entity_number: 3, name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 }, recipe: 'iron-gear-wheel', recipe_quality: 'rare' },
        { entity_number: 4, name: 'stack-inserter', position: { x: 1.5, y: 3.5 }, direction: 0 },
        { entity_number: 5, name: 'steel-chest', position: { x: 1.5, y: 4.5 } },
    ]);
    await openBuild(build);
    await click(registerRow(/^Machine 1/));

    await click(inSettings().getByRole('button', { name: 'Machine' }));
    const machine_search = await waitFor(() => screen.getByLabelText('Search machines'), SLOW);
    await act(async () => { fireEvent.change(machine_search, { target: { value: 'Electric furnace' } }); });
    await act(async () => { fireEvent.keyDown(machine_search, { key: 'Enter' }); });

    await waitFor(() => expect(settingsEl().textContent).toContain('Steel plate'), SLOW);
    expect(settingsEl().textContent).not.toContain('Iron gear wheel');
    const saved_record = recordIn(saved(), 3) as { prototype: string; recipe?: string; recipe_quality?: string };
    expect(saved_record.prototype).toBe('electric-furnace');
    expect(saved_record.recipe).toBeUndefined();
    expect(saved_record.recipe_quality).toBeUndefined();

    // Reload preserves the furnace and its inferred Steel plate recipe
    const persisted = saved();
    cleanup();
    await openBuild(persisted);
    await click(registerRow(/^Machine 1/));
    await waitFor(() => expect(settingsEl().textContent).toContain('Steel plate'), SLOW);

    // One Undo step from the live edit restores both assembling-machine-3 and its rare iron-gear-wheel recipe
    cleanup();
    await openBuild(build);
    await click(registerRow(/^Machine 1/));
    await click(inSettings().getByRole('button', { name: 'Machine' }));
    const machine_search2 = await waitFor(() => screen.getByLabelText('Search machines'), SLOW);
    await act(async () => { fireEvent.change(machine_search2, { target: { value: 'Electric furnace' } }); });
    await act(async () => { fireEvent.keyDown(machine_search2, { key: 'Enter' }); });
    await waitFor(() => expect(settingsEl().textContent).toContain('Steel plate'), SLOW);
    await click(inEditor().getByRole('button', { name: 'Undo' }));
    await waitFor(() => {
        const restored = recordIn(saved(), 3) as { prototype: string; recipe?: string; recipe_quality?: string };
        expect(restored.prototype).toBe('assembling-machine-3');
        expect(restored.recipe).toBe('iron-gear-wheel');
        expect(restored.recipe_quality).toBe('rare');
    }, SLOW);

    // Upgrading a pasted furnace that already carries an explicit recipe must still succeed
    cleanup();
    const stone_furnace = buildFromEntities([
        { entity_number: 1, name: 'infinity-chest', position: { x: 1.5, y: -1.5 }, infinity_settings: { filters: [{ index: 1, name: 'iron-ore', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
        { entity_number: 2, name: 'stack-inserter', position: { x: 1.5, y: -0.5 }, direction: 0 },
        { entity_number: 3, name: 'stone-furnace', position: { x: 1, y: 1 }, recipe: 'iron-plate' },
        { entity_number: 4, name: 'stack-inserter', position: { x: 1.5, y: 2.5 }, direction: 0 },
        { entity_number: 5, name: 'steel-chest', position: { x: 1.5, y: 3.5 } },
    ]);
    await openBuild(stone_furnace);
    await click(registerRow(/^Machine 1/));
    await click(inSettings().getByRole('button', { name: 'Machine' }));
    const steel_search = await waitFor(() => screen.getByLabelText('Search machines'), SLOW);
    await act(async () => { fireEvent.change(steel_search, { target: { value: 'Steel furnace' } }); });
    await act(async () => { fireEvent.keyDown(steel_search, { key: 'Enter' }); });
    await waitFor(() => expect(recordIn(saved(), 3).prototype).toBe('steel-furnace'), SLOW);
    await waitFor(() => expect((inSettings().getByLabelText('Crafting speed') as HTMLInputElement).value).toBe('2'), SLOW);
    expect(settingsEl().textContent).toContain('Iron plate');
});

it('shows the effective fixed recipe in General for a captive biter spawner without reviving cleared assembler recipes', async () => {
    const spawner_build = buildFromEntities([captiveSpawnerFixture.spawner, ...captiveSpawnerFixture.around]);
    const now = await openBuild(spawner_build);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await click(registerRow(/^Machine 1/));
    await waitFor(() => expect(inSettings().getByRole('button', { name: 'Recipe' }).textContent).toContain('Biter egg'), SLOW);

    // Clearing a recipe on an ordinary assembler must not revive the stale row recipe while reading or after settling
    cleanup();
    const nowCable = await openBuild(cableBuild());
    await click(registerRow(/^Machine 1/));
    expect(inSettings().getByRole('button', { name: 'Recipe' }).textContent).toContain('Copper cable');
    let release!: () => void;
    beforeRead = () => new Promise<void>(resolve => { release = resolve; });
    await click(inSettings().getByRole('button', { name: 'Recipe' }));
    const clear_btn = await waitFor(() => screen.getByRole('button', { name: /Clear/i }), SLOW);
    await click(clear_btn);
    expect(inSettings().getByRole('button', { name: 'Recipe' }).textContent).not.toContain('Copper cable');
    beforeRead = async () => {};
    await act(async () => { release(); });
    await waitFor(() => expect(nowCable().facts.read_state).toBe('current'), SLOW);
    expect(inSettings().getByRole('button', { name: 'Recipe' }).textContent).not.toContain('Copper cable');
});

it('switches a stone furnace to an electric furnace and back across grid parity, with Undo, reload and collision refusal', async () => {
    const furnace_build = buildFromEntities([
        { entity_number: 1, name: 'stone-furnace', position: { x: 10, y: 10 } },
        { entity_number: 2, name: 'stack-inserter', position: { x: 11.5, y: 9.5 }, direction: 12 },
    ]);
    const now = await openBuild(furnace_build);
    await act(async () => { now().select([1]); });
    await waitFor(() => expect(inSettings().getByRole('button', { name: 'Machine' })).toBeTruthy(), SLOW);

    // Switch stone-furnace (2x2) -> electric-furnace (3x3): shifts onto the tile grid away from inserter 2
    await click(inSettings().getByRole('button', { name: 'Machine' }));
    const search1 = await waitFor(() => screen.getByLabelText('Search machines'), SLOW);
    await act(async () => { fireEvent.change(search1, { target: { value: 'Electric furnace' } }); });
    await act(async () => { fireEvent.keyDown(search1, { key: 'Enter' }); });
    await waitFor(() => expect(recordIn(saved(), 1)).toMatchObject({ prototype: 'electric-furnace', position: { x: 9.5, y: 9.5 } }), SLOW);

    // Undo restores both prototype and position in one step
    await click(inEditor().getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(recordIn(saved(), 1)).toMatchObject({ prototype: 'stone-furnace', position: { x: 10, y: 10 } }), SLOW);

    // Redo back to electric-furnace and reload from localStorage
    await click(inEditor().getByRole('button', { name: 'Redo' }));
    await waitFor(() => expect(recordIn(saved(), 1)).toMatchObject({ prototype: 'electric-furnace', position: { x: 9.5, y: 9.5 } }), SLOW);
    cleanup();
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
    expect(recordIn(saved(), 1)).toMatchObject({ prototype: 'electric-furnace', position: { x: 9.5, y: 9.5 } });

    // Refused when boxed in on all four sides: keeps stone-furnace and shows the present refusal text
    cleanup();
    const boxed = buildFromEntities([
        { entity_number: 1, name: 'stone-furnace', position: { x: 10, y: 10 } },
        { entity_number: 2, name: 'steel-chest', position: { x: 8.5, y: 8.5 } },
        { entity_number: 3, name: 'steel-chest', position: { x: 11.5, y: 8.5 } },
        { entity_number: 4, name: 'steel-chest', position: { x: 8.5, y: 11.5 } },
        { entity_number: 5, name: 'steel-chest', position: { x: 11.5, y: 11.5 } },
    ]);
    const nowBoxed = await openBuild(boxed);
    await act(async () => { nowBoxed().select([1]); });
    await click(inSettings().getByRole('button', { name: 'Machine' }));
    const search2 = await waitFor(() => screen.getByLabelText('Search machines'), SLOW);
    await act(async () => { fireEvent.change(search2, { target: { value: 'Electric furnace' } }); });
    await act(async () => { fireEvent.keyDown(search2, { key: 'Enter' }); });
    expect(recordIn(saved(), 1)).toMatchObject({ prototype: 'stone-furnace', position: { x: 10, y: 10 } });
    await waitFor(() => expect(document.querySelector('[data-message]')?.textContent).toContain('Something else stands there.'), SLOW);
});
