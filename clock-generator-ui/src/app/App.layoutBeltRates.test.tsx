// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { ImportInputs, LayoutBuild } from 'clock-generator/browser';
import { itemRef, placeEntities } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import { EDITOR_PARTS, useEditor, type Editor, type EditorPart } from '@/features/layout-editor';
import { cableLayout } from '@/test/layoutBuild';
import { pointerHits } from '@/test/pointerHits';
import { startWorker } from '@/test/simulationWorker';
import { LEGACY_BUILD_KEY } from '@/utils/buildLibrary';
import { beltLabelsOf } from '@/utils/layoutBeltLabels';
import { LAYOUT_TILE_PX } from '@/utils/layoutBounds';
import { routeLodOf } from '@/utils/layoutRouteCanvas';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 20_000 });
const SLOW = { timeout: 10_000 };
const { factorio_data, inputs: base_inputs } = cableLayout(engine);

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
let beltRatesGate: (() => Promise<void>) | null = null;
let belt_rates_error_once: string | null = null;
let belt_rates_calls = 0;

vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        if (query.kind === 'layout-belt-target-rates') {
            belt_rates_calls += 1;
            if (beltRatesGate !== null) {
                const gate = beltRatesGate;
                beltRatesGate = null;
                await gate();
            }
            if (belt_rates_error_once !== null) {
                const message = belt_rates_error_once;
                belt_rates_error_once = null;
                throw new Error(message);
            }
        }
        const response = await worker({ type: 'query', requestId: 1, query: structuredClone(query) });
        if (response.type !== 'answer') throw new Error((response as { message: string }).message);
        return structuredClone(response.answer);
    },
    createSimulationWorker: () => {
        const port = {
            onmessage: null as null | ((event: { data: object }) => void),
            onerror: null,
            terminate() {},
            postMessage(message: { type: string }) {
                if (message.type === 'initialize') queueMicrotask(() => port.onmessage?.({ data: { type: 'initialized' } }));
            },
        };
        return port;
    },
    loadFactorioData: async () => '{}',
}));
vi.mock('./pageResults', () => ({
    page_results: {
        open: async () => ({ entries: () => [], put: () => {}, setPick: async () => {} }),
        readShownMarker: () => null,
        writeShownMarker: () => {},
    },
}));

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
    beltRatesGate = null;
    belt_rates_error_once = null;
    belt_rates_calls = 0;
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    localStorage.clear();
    sessionStorage.clear();
});

const own_parts = EDITOR_PARTS.length;
afterEach(() => {
    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const click = (element: Element) => act(async () => { fireEvent.click(element); });
const inEditor = () => within(document.querySelector<HTMLElement>('[data-layout-editor]')!);

/**
 * Real blueprint read by the real reader (no hand-filled config fields):
 * - B1: copper-plate on L1, iron-gear-wheel on L2 (distinct lanes -> per-lane numbers)
 * - B2: automation-science-pack on L2 only (single output lane -> per-lane number)
 * - B3: copper-plate on both L1 and L2 feeding machine 2 making copper-cable? Instead: B1 (L1 copper-plate, L2 iron-gear-wheel)
 *   feeds automation-science-pack machine; B2 (output) receives drops from two opposite sides or same item; and B3 is an
 *   unconnected belt (no inserters -> dash).
 */
function realBuild(): LayoutBuild {
    // Machine 3 makes iron-gear-wheel from B1 (both lanes iron-plate -> undecided total!), drops onto B2 L2.
    // Infinity chest drops copper-plate onto B2 L1. Machine 10 makes automation-science-pack from B2 (distinct L1/L2 -> per-lane numbers!)
    // and drops onto B3. Entity 20 is a standalone belt line (no inserter -> dash).
    const bp = {
        blueprint: {
            item: 'blueprint',
            version: 562949954076673,
            entities: [
                { entity_number: 1, name: 'turbo-transport-belt', position: { x: 0.5, y: 0.5 }, direction: 4 },
                { entity_number: 2, name: 'bulk-inserter', position: { x: 0.5, y: 1.5 }, direction: 0 },
                { entity_number: 3, name: 'assembling-machine-3', position: { x: 0.5, y: 3.5 }, recipe: 'iron-gear-wheel' },
                { entity_number: 4, name: 'bulk-inserter', position: { x: 0.5, y: 5.5 }, direction: 0 },
                { entity_number: 5, name: 'turbo-transport-belt', position: { x: -0.5, y: 6.5 }, direction: 4 },
                { entity_number: 6, name: 'turbo-transport-belt', position: { x: 0.5, y: 6.5 }, direction: 4 },
                { entity_number: 7, name: 'infinity-chest', position: { x: -0.5, y: 8.5 }, infinity_settings: { filters: [{ name: 'copper-plate', count: 100, mode: 'at-least', index: 1 }] } },
                { entity_number: 8, name: 'bulk-inserter', position: { x: -0.5, y: 7.5 }, direction: 8 },
                { entity_number: 9, name: 'bulk-inserter', position: { x: 0.5, y: 7.5 }, direction: 0 },
                { entity_number: 10, name: 'assembling-machine-3', position: { x: 0.5, y: 9.5 }, recipe: 'automation-science-pack' },
                { entity_number: 11, name: 'bulk-inserter', position: { x: 0.5, y: 11.5 }, direction: 0 },
                { entity_number: 12, name: 'turbo-transport-belt', position: { x: 0.5, y: 12.5 }, direction: 4 },
                { entity_number: 20, name: 'turbo-transport-belt', position: { x: 8.5, y: 0.5 }, direction: 4 },
            ],
            wires: [],
        },
    } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0];
    const text = engine.encodeBlueprintFileBrowser(bp);
    const inputs: ImportInputs = {
        research: base_inputs.research,
        answers: {},
        setpoint: { item: itemRef('automation-science-pack'), copies: 1 },
    };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind !== 'build') throw new Error(pasted.problem);
    const built = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second: 10 });
    if ('kind' in built) throw new Error(built.problem);
    return built;
}

async function openBuild(build: LayoutBuild): Promise<{ editor: () => Editor }> {
    let latest: Editor | null = null;
    const Probe = () => { latest = useEditor(); return null; };
    (EDITOR_PARTS as EditorPart[]).push({ overlays: [{ key: 'probe-belt-rates', content: Probe }] });
    localStorage.setItem(LEGACY_BUILD_KEY, JSON.stringify(build));
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => expect(latest?.facts.read_state).toBe('current'), SLOW);
    await waitFor(() => expect(latest?.open_questions).toEqual([]), SLOW);
    return { editor: () => latest! };
}

function labelWords(editor: Editor): string[][] {
    const scale = 24;
    const labels = beltLabelsOf({
        scene: editor.scene,
        camera: { x: 200, y: 200, zoom: scale / LAYOUT_TILE_PX },
        size: { width: 1000, height: 800 },
        look: editor.look,
        lod: routeLodOf(scale),
    });
    return labels.map(label => label.parts.map(part => 'text' in part ? part.text : part.thing.name));
}

async function toggleLaneRates(expected_checked: boolean) {
    await click(inEditor().getByRole('button', { name: 'Layers' }));
    const checkbox = await screen.findByRole('checkbox', { name: 'Lane rates at target' });
    expect((checkbox as HTMLInputElement).checked).toBe(!expected_checked);
    await click(checkbox);
    expect((checkbox as HTMLInputElement).checked).toBe(expected_checked);
    fireEvent.keyDown(checkbox, { key: 'Escape' });
}

it('starts off, shows per-lane numbers, a total and a dash when on, updates on edit, clears while reading or open question, and hides when off', async () => {
    const { editor } = await openBuild(realBuild());

    // Off at first: no belt target rate query, no scope banner, no rate labels
    expect(editor().look.belts.rates).toBe(false);
    expect(belt_rates_calls).toBe(0);
    expect(document.querySelector('[data-belt-rates-scope]')).toBeNull();
    expect(labelWords(editor()).flat().some(word => word.includes('/s') || word === '—')).toBe(false);

    // Switch on: B1 (both lanes iron-plate -> total 20/s), B2 (L1 copper-plate 10/s, L2 iron-gear-wheel 10/s),
    // B3 (L2 automation-science-pack 10/s), B4 (standalone belt -> dash)
    await toggleLaneRates(true);
    await waitFor(() => expect(document.querySelector('[data-belt-rates-scope]')?.textContent).toBe('Lane rates at target, items/s · whole belt · — not known'), SLOW);
    expect(belt_rates_calls).toBeGreaterThan(0);

    const words_at_10 = labelWords(editor());
    expect(words_at_10).toContainEqual(['B1', 'total', '20/s']);
    expect(words_at_10).toContainEqual(['B2', 'L1', 'copper-plate', '10/s', 'L2', 'iron-gear-wheel', '10/s']);
    expect(words_at_10).toContainEqual(['B3', 'L2', 'automation-science-pack', '10/s']);
    expect(words_at_10).toContainEqual(['B4', '—']);

    // Edit setpoint to 20/s with the worker gated: old numbers (10/s, 20/s) disappear while in flight, then new numbers (20/s, 40/s) arrive
    let release!: () => void;
    beltRatesGate = () => new Promise<void>(resolve => { release = resolve; });
    const rate_input = within(document.querySelector<HTMLElement>('section[aria-label="Setpoint"]')!).getByLabelText(/Items per second/i);
    await act(async () => {
        fireEvent.change(rate_input, { target: { value: '20' } });
        fireEvent.blur(rate_input);
    });
    await waitFor(() => expect(document.querySelector('[data-belt-rates-scope]')).toBeNull(), SLOW);
    expect(labelWords(editor()).flat().some(word => word.includes('/s') || word === '—')).toBe(false);

    await act(async () => { release(); });
    await waitFor(() => expect(document.querySelector('[data-belt-rates-scope]')).not.toBeNull(), SLOW);
    const words_at_20 = labelWords(editor());
    expect(words_at_20).toContainEqual(['B1', 'total', '40/s']);
    expect(words_at_20).toContainEqual(['B2', 'L1', 'copper-plate', '20/s', 'L2', 'iron-gear-wheel', '20/s']);
    expect(words_at_20).toContainEqual(['B3', 'L2', 'automation-science-pack', '20/s']);
    expect(words_at_20).toContainEqual(['B4', '—']);

    // Open a question by placing an inserter taking from the standalone belt into a new multi-ingredient machine: old numbers disappear and notice states why
    await act(async () => {
        editor().edit(placeEntities([
            { name: 'bulk-inserter', position: { x: 8.5, y: 1.5 }, direction: 0 },
            { name: 'assembling-machine-3', position: { x: 8.5, y: 3.5 }, recipe: 'automation-science-pack' },
        ]));
    });
    await waitFor(() => expect(editor().open_questions.length).toBeGreaterThan(0), SLOW);
    expect(document.querySelector('[data-belt-rates-scope]')).toBeNull();
    expect(document.querySelector('[data-belt-rates-error]')?.textContent).toContain('answer open questions first');
    expect(labelWords(editor()).flat().some(word => word.includes('/s') || word === '—')).toBe(false);

    // Undo restores ready build; a failing belt-rates query surfaces its reason in the notice rather than staying silent
    belt_rates_error_once = 'Target exceeds belt capacity.';
    await act(async () => { editor().undo(); });
    await waitFor(() => expect(document.querySelector('[data-belt-rates-error]')?.textContent).toContain('Target exceeds belt capacity.'), SLOW);
    expect(document.querySelector('[data-belt-rates-scope]')).toBeNull();

    // Missing/non-positive target rate shows its reason in the notice; restoring a positive rate brings numbers back
    await act(async () => {
        fireEvent.change(rate_input, { target: { value: '0' } });
        fireEvent.blur(rate_input);
    });
    await waitFor(() => expect(document.querySelector('[data-belt-rates-error]')?.textContent).toContain('set a target item and rate'), SLOW);
    await act(async () => {
        fireEvent.change(rate_input, { target: { value: '10' } });
        fireEvent.blur(rate_input);
    });
    await waitFor(() => expect(document.querySelector('[data-belt-rates-scope]')).not.toBeNull(), SLOW);

    // Switching off hides rates and notice
    await toggleLaneRates(false);
    expect(document.querySelector('[data-belt-rates-notice]')).toBeNull();
    expect(labelWords(editor()).flat().some(word => word.includes('/s') || word === '—')).toBe(false);
});

it('shows per-lane rates on an unmodified real build whose two output arms drop onto opposite lanes (inline and side)', async () => {
    const bp = {
        blueprint: {
            item: 'blueprint',
            version: 562949954076673,
            entities: [
                { entity_number: 1, name: 'assembling-machine-3', position: { x: 0.5, y: 0.5 }, recipe: 'iron-gear-wheel' },
                { entity_number: 2, name: 'infinity-chest', position: { x: 0.5, y: -2.5 }, infinity_settings: { filters: [{ name: 'iron-plate', count: 100, mode: 'at-least', index: 1 }] } },
                { entity_number: 3, name: 'bulk-inserter', position: { x: 0.5, y: -1.5 }, direction: 0 },
                { entity_number: 4, name: 'bulk-inserter', position: { x: 2.5, y: 0.5 }, direction: 12 },
                { entity_number: 5, name: 'bulk-inserter', position: { x: 0.5, y: 2.5 }, direction: 0 },
                { entity_number: 6, name: 'turbo-transport-belt', position: { x: 3.5, y: 0.5 }, direction: 4 },
                { entity_number: 7, name: 'turbo-transport-belt', position: { x: 4.5, y: 0.5 }, direction: 8 },
                { entity_number: 8, name: 'turbo-transport-belt', position: { x: 4.5, y: 1.5 }, direction: 8 },
                { entity_number: 9, name: 'turbo-transport-belt', position: { x: 4.5, y: 2.5 }, direction: 8 },
                { entity_number: 10, name: 'turbo-transport-belt', position: { x: 4.5, y: 3.5 }, direction: 12 },
                { entity_number: 11, name: 'turbo-transport-belt', position: { x: 3.5, y: 3.5 }, direction: 12 },
                { entity_number: 12, name: 'turbo-transport-belt', position: { x: 2.5, y: 3.5 }, direction: 12 },
                { entity_number: 13, name: 'turbo-transport-belt', position: { x: 1.5, y: 3.5 }, direction: 12 },
                { entity_number: 14, name: 'turbo-transport-belt', position: { x: 0.5, y: 3.5 }, direction: 12 },
            ],
            wires: [],
        },
    } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0];
    const text = engine.encodeBlueprintFileBrowser(bp);
    const inputs: ImportInputs = {
        research: base_inputs.research,
        answers: {},
        setpoint: { item: itemRef('iron-gear-wheel'), copies: 1 },
    };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind !== 'build') throw new Error(pasted.problem);
    const built = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second: 2 });
    if ('kind' in built) throw new Error(built.problem);

    const { editor } = await openBuild(built);
    await toggleLaneRates(true);
    await waitFor(() => expect(document.querySelector('[data-belt-rates-scope]')).not.toBeNull(), SLOW);

    expect(labelWords(editor())).toContainEqual(['B1', 'L1', 'iron-gear-wheel', '1/s', 'L2', 'iron-gear-wheel', '1/s']);
});

it('settles the notice on a ready build without belts instead of staying on calculating', async () => {
    const bp = {
        blueprint: {
            item: 'blueprint',
            version: 562949954076673,
            entities: [
                { entity_number: 1, name: 'infinity-chest', position: { x: 0.5, y: 0.5 }, infinity_settings: { filters: [{ name: 'iron-plate', count: 100, mode: 'at-least', index: 1 }] } },
                { entity_number: 2, name: 'bulk-inserter', position: { x: 0.5, y: 1.5 }, direction: 0 },
                { entity_number: 3, name: 'assembling-machine-3', position: { x: 0.5, y: 3.5 }, recipe: 'iron-gear-wheel' },
                { entity_number: 4, name: 'bulk-inserter', position: { x: 0.5, y: 5.5 }, direction: 0 },
                { entity_number: 5, name: 'infinity-chest', position: { x: 0.5, y: 6.5 }, infinity_settings: { remove_unfiltered_items: true, filters: [] } },
            ],
            wires: [],
        },
    } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0];
    const text = engine.encodeBlueprintFileBrowser(bp);
    const inputs: ImportInputs = {
        research: base_inputs.research,
        answers: {},
        setpoint: { item: itemRef('iron-gear-wheel'), copies: 1 },
    };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind !== 'build') throw new Error(pasted.problem);
    const built = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second: 1 });
    if ('kind' in built) throw new Error(built.problem);

    const { editor } = await openBuild(built);
    expect(editor().scene.lines.size).toBe(0);
    await toggleLaneRates(true);
    await waitFor(() => expect(document.querySelector('[data-belt-rates-scope]')?.textContent).toBe('Lane rates at target · no belts in build'), SLOW);
    expect(document.querySelector('[data-belt-rates-notice]')?.textContent).not.toContain('calculating');
});

it('shows the read blocker instead of calculating forever on a partial read with a paste cause and no open questions', async () => {
    const bp = {
        blueprint: {
            item: 'blueprint',
            version: 562949954076673,
            entities: [
                { entity_number: 1, name: 'turbo-transport-belt', position: { x: 0.5, y: 0.5 }, direction: 4 },
                { entity_number: 2, name: 'bulk-inserter', position: { x: 0.5, y: 1.5 }, direction: 0 },
                { entity_number: 3, name: 'assembling-machine-3', position: { x: 0.5, y: 3.5 }, recipe: 'iron-gear-wheel' },
                { entity_number: 4, name: 'bulk-inserter', position: { x: 0.5, y: 5.5 }, direction: 0 },
                { entity_number: 5, name: 'turbo-transport-belt', position: { x: 0.5, y: 6.5 }, direction: 4 },
                { entity_number: 6, name: 'assembling-machine-3', position: { x: 6.5, y: 3.5 }, recipe: 'no-such-recipe' },
            ],
            wires: [],
        },
    } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0];
    const text = engine.encodeBlueprintFileBrowser(bp);
    const inputs: ImportInputs = {
        research: base_inputs.research,
        answers: {},
        setpoint: { item: itemRef('iron-gear-wheel'), copies: 1 },
    };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind !== 'build') throw new Error(pasted.problem);
    const built = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second: 1 });
    if ('kind' in built) throw new Error(built.problem);

    const { editor } = await openBuild(built);
    expect(editor().facts.read_state).toBe('current');
    expect(editor().facts.read_ready).toBe(false);
    expect(editor().open_questions).toEqual([]);

    await toggleLaneRates(true);
    await waitFor(() => expect(document.querySelector('[data-belt-rates-error]')).not.toBeNull(), SLOW);
    const notice_text = document.querySelector('[data-belt-rates-error]')?.textContent ?? '';
    expect(notice_text).toContain('Lane rates at target unavailable');
    expect(notice_text).not.toContain('calculating');
    expect(belt_rates_calls).toBe(0);
});
