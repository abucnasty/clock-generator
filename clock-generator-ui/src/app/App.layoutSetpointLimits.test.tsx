// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { ImportInputs, LayoutBuild } from 'clock-generator/browser';
import { itemRef, placeEntities, setEntityAdditions, type LayoutEdit } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import { EDITOR_PARTS, useEditor, type Editor, type EditorPart } from '@/features/layout-editor';
import { cableLayout } from '@/test/layoutBuild';
import { pointerHits } from '@/test/pointerHits';
import { startWorker } from '@/test/simulationWorker';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 20_000 });
const SLOW = { timeout: 10_000 };
const { build: cableBuild, factorio_data, inputs: base_inputs, edit_data } = cableLayout(engine);

const edited = (build: LayoutBuild, ...edits: LayoutEdit[]) => edits.reduce((open, edit) => {
    const outcome = edit(open, edit_data);
    if (outcome.kind !== 'edited') throw new Error(JSON.stringify(outcome));
    return outcome.build;
}, build);

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
let limitsGate: (() => Promise<void>) | null = null;

vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        if (query.kind === 'layout-setpoint-limits' && limitsGate !== null) {
            const gate = limitsGate;
            limitsGate = null;
            await gate();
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
    limitsGate = null;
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
const header = () => within(document.querySelector('header')!);
const show = (view: 'Layout' | 'List' | 'Diagram') => click(header().getByText(view, { selector: 'button' }));
const inEditor = () => within(document.querySelector<HTMLElement>('[data-layout-editor]')!);
const inSettings = () => within(document.getElementById('layout-settings')!);
const limitsLayerOf = (editor: Editor) =>
    EDITOR_PARTS.flatMap(part => part.layers ?? []).find(layer => layer.key === 'setpoint-limits')!.layerOf(editor);

/** Two-line build from a Factorio blueprint: furnace 1 (speed 64) and furnace 2 (speed 48) feeding equal gear assemblers. */
function twoLineLayoutBuild(items_per_second = 16): LayoutBuild {
    const entities = [
        // Shared iron-ore infinity chest at top feeding line 1 (x=1.5) and line 2 (x=9.5) via chests + inserters
        { entity_number: 1, name: 'infinity-chest', position: { x: 1.5, y: -2.5 }, infinity_settings: { filters: [{ index: 1, name: 'iron-ore', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
        { entity_number: 2, name: 'stack-inserter', quality: 'legendary', position: { x: 1.5, y: -1.5 }, direction: 0 },
        { entity_number: 3, name: 'electric-furnace', position: { x: 1.5, y: 0.5 } },
        { entity_number: 4, name: 'stack-inserter', quality: 'legendary', position: { x: 1.5, y: 2.5 }, direction: 0 },
        { entity_number: 5, name: 'assembling-machine-3', position: { x: 1.5, y: 4.5 }, recipe: 'iron-gear-wheel' },
        { entity_number: 6, name: 'stack-inserter', quality: 'legendary', position: { x: 1.5, y: 6.5 }, direction: 0 },
        { entity_number: 7, name: 'infinity-chest', position: { x: 1.5, y: 7.5 }, infinity_settings: { filters: [], remove_unfiltered_items: true } },

        { entity_number: 11, name: 'infinity-chest', position: { x: 9.5, y: -2.5 }, infinity_settings: { filters: [{ index: 1, name: 'iron-ore', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
        { entity_number: 12, name: 'stack-inserter', quality: 'legendary', position: { x: 9.5, y: -1.5 }, direction: 0 },
        { entity_number: 13, name: 'electric-furnace', position: { x: 9.5, y: 0.5 } },
        { entity_number: 14, name: 'stack-inserter', quality: 'legendary', position: { x: 9.5, y: 2.5 }, direction: 0 },
        { entity_number: 15, name: 'assembling-machine-3', position: { x: 9.5, y: 4.5 }, recipe: 'iron-gear-wheel' },
        { entity_number: 16, name: 'stack-inserter', quality: 'legendary', position: { x: 9.5, y: 6.5 }, direction: 0 },
        { entity_number: 17, name: 'infinity-chest', position: { x: 9.5, y: 7.5 }, infinity_settings: { filters: [], remove_unfiltered_items: true } },
    ];
    const bp = { blueprint: { item: 'blueprint', version: 562949954076673, entities, wires: [] } } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0];
    const text = engine.encodeBlueprintFileBrowser(bp);
    const inputs: ImportInputs = { research: base_inputs.research, answers: {}, setpoint: { item: itemRef('iron-gear-wheel'), copies: 1 } };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    const stored = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second });
    if ('kind' in stored) throw new Error(stored.problem);
    return edited(
        stored,
        setEntityAdditions([3], { crafting_speed: 64 }),
        setEntityAdditions([5, 15], { crafting_speed: 10 }),
        setEntityAdditions([13], { crafting_speed: 48 }),
    );
}

async function open(build: LayoutBuild) {
    let now!: Editor;
    const Spy = () => { now = useEditor(); return null; };
    (EDITOR_PARTS as EditorPart[]).push({ overlays: [{ key: 'spy', content: Spy }] });
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
    await act(async () => {
        fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"]')!, {
            target: { files: [new File([JSON.stringify(build)], 'build.json')] },
        });
    });
    await waitFor(() => expect(now?.edit_data !== null && now?.entities.some(entity => entity.row !== null)).toBe(true), SLOW);
    return () => now;
}

it('marks the slow furnace in the picture, register, List and panel, keeps Start enabled, and clears the mark at 15/s or faster speed', async () => {
    const now = await open(twoLineLayoutBuild(16));

    // Only furnace 13 (slow, speed 48) gets the setpoint-limit mark
    await waitFor(() => expect(document.querySelector('[data-setpoint-limit-mark="13"]')).toBeTruthy(), SLOW);
    expect(document.querySelector('[data-setpoint-limit-mark="3"]')).toBeNull();
    expect(limitsLayerOf(now())).not.toBeNull();

    // Start (Generate) is not stopped by the warning
    const generate_button = screen.getByRole('button', { name: /Generate/i });
    expect((generate_button as HTMLButtonElement).disabled).toBe(false);

    // Open Machine 13 settings: warning shows capacity, asked rate, reason, highest setpoint, and non-blocking note
    await act(async () => { now().select([13]); });
    const warning = await waitFor(() => inSettings().getByRole('alert'), SLOW);
    expect(warning.textContent).toContain('15/s');
    expect(warning.textContent).toContain('16/s');
    expect(warning.textContent).toContain('106.7%');
    expect(warning.textContent).toContain('crafting speed is 48× instead of 64×');
    expect(warning.textContent).toContain('Highest setpoint with equal shares: 15/s.');
    expect(warning.textContent).toContain('does not stop Generate');

    // Switch to List: mark is visible in Machines table too
    await show('List');
    await waitFor(() => expect(within(inEditor().getByRole('table', { name: 'Machines' })).getByLabelText(/Limits the setpoint/)).toBeTruthy(), SLOW);

    // Select both furnaces together: one multi-selection warning with their count
    await show('Layout');
    await act(async () => { now().select([3, 13]); });
    const multi_warning = await waitFor(() => document.querySelector('[data-multi-setpoint-limit-warning]'), SLOW);
    expect(multi_warning?.textContent).toContain('1 of 2 selected machines limits the setpoint.');
    expect(multi_warning?.textContent).toContain('15/s');

    // Lower setpoint to 15 (the shown highest setpoint): mark disappears everywhere
    await act(async () => { now().select([]); });
    const rate_input = inEditor().getByLabelText(/Items per second/i);
    await act(async () => {
        fireEvent.change(rate_input, { target: { value: '15' } });
        fireEvent.blur(rate_input);
    });
    await waitFor(() => expect(document.querySelector('[data-setpoint-limit-mark]')).toBeNull(), SLOW);
    expect(limitsLayerOf(now())).toBeNull();

    // Raise setpoint back to 16 -> mark returns; then raise furnace 13 crafting speed to 64 -> mark goes away
    await act(async () => {
        fireEvent.change(rate_input, { target: { value: '16' } });
        fireEvent.blur(rate_input);
    });
    await waitFor(() => expect(document.querySelector('[data-setpoint-limit-mark="13"]')).toBeTruthy(), SLOW);
    await act(async () => { now().edit(setEntityAdditions([13], { crafting_speed: 64 }) as LayoutEdit); });
    await waitFor(() => expect(document.querySelector('[data-setpoint-limit-mark]')).toBeNull(), SLOW);
});

it('drops a stale setpoint-limits answer when the setpoint changes before it arrives', async () => {
    let release!: () => void;
    limitsGate = () => new Promise<void>(resolve => { release = resolve; });

    const now = await open(twoLineLayoutBuild(16));
    await waitFor(() => expect(release).toBeDefined(), SLOW);
    const rate_input = inEditor().getByLabelText(/Items per second/i);
    await act(async () => {
        fireEvent.change(rate_input, { target: { value: '15' } });
        fireEvent.blur(rate_input);
    });
    await act(async () => { release(); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
    expect(now().setpoint_limits.size).toBe(0);
    expect(document.querySelector('[data-setpoint-limit-mark]')).toBeNull();
});

it('shows the engine reason once above the Machines table in List when at-target rates fail for an unconnected furnace', async () => {
    const now = await open(cableBuild(4));
    const { position: { x, y } } = now().entities.find(({ kind }) => kind === 'machine')!.placed;
    await act(async () => {
        now().edit(placeEntities([
            { name: 'electric-furnace', position: { x: x + 40, y } },
            { name: 'electric-mining-drill', position: { x: x + 40, y: y + 3 } },
        ]));
    });
    const drill = now().entities.find(({ kind }) => kind === 'drill')!;
    await act(async () => { now().edit(setEntityAdditions([drill.entity_number], { ore: itemRef('iron-ore') })); });
    await waitFor(() => expect(now().entities.filter(({ kind, row }) => kind === 'machine' && row !== null).length).toBe(2), SLOW);

    await show('List');
    await click(inEditor().getByRole('button', { name: 'At target' }));

    const notices = await waitFor(() => {
        const found = document.querySelectorAll('[data-target-rates-error]');
        expect(found.length).toBe(1);
        return found;
    }, SLOW);
    expect(notices[0].textContent).toContain('Rates at the setpoint unavailable:');
    expect(notices[0].textContent).toContain('missing output inserter');
});

it('treats a slow mining drill like a machine: marks it in the register, Drills table and General panel', async () => {
    const entities = [
        { entity_number: 1, name: 'big-mining-drill', position: { x: 1.5, y: -3.5 }, direction: 8 },
        { entity_number: 2, name: 'electric-furnace', position: { x: 1.5, y: 0.5 } },
        { entity_number: 3, name: 'stack-inserter', quality: 'legendary', position: { x: 1.5, y: 2.5 }, direction: 0 },
        { entity_number: 4, name: 'assembling-machine-3', position: { x: 1.5, y: 4.5 }, recipe: 'iron-gear-wheel' },
        { entity_number: 5, name: 'stack-inserter', quality: 'legendary', position: { x: 1.5, y: 6.5 }, direction: 0 },
        { entity_number: 6, name: 'infinity-chest', position: { x: 1.5, y: 7.5 }, infinity_settings: { filters: [], remove_unfiltered_items: true } },
    ];
    const bp = { blueprint: { item: 'blueprint', version: 562949954076673, entities, wires: [] } } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0];
    const text = engine.encodeBlueprintFileBrowser(bp);
    const inputs: ImportInputs = { research: base_inputs.research, answers: {}, setpoint: { item: itemRef('iron-gear-wheel'), copies: 1 } };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    const stored = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second: 10 });
    if ('kind' in stored) throw new Error(stored.problem);
    // Drill 1 with 0% speed bonus mines 2.5 iron-ore/s -> 2.5 iron-plate/s -> 1.25 iron-gear-wheel/s (rounded down: 1.2/s)
    const build = edited(
        stored,
        setEntityAdditions([1], { ore: itemRef('iron-ore'), speed_bonus: 0, productivity: 0 }),
        setEntityAdditions([2], { crafting_speed: 64 }),
        setEntityAdditions([4], { crafting_speed: 10 }),
    );

    const now = await open(build);
    await waitFor(() => expect(document.querySelector('[data-setpoint-limit-mark="1"]')).toBeTruthy(), SLOW);

    await act(async () => { now().select([1]); });
    const warning = await waitFor(() => inSettings().getByRole('alert'), SLOW);
    expect(warning.textContent).toContain('Mines 2.5/s');
    expect(warning.textContent).toContain('Highest setpoint with equal shares: 1.2/s.');

    await show('List');
    await click(inEditor().getByRole('button', { name: /^Drills/ }));
    await waitFor(() => expect(within(inEditor().getByRole('table', { name: 'Drills' })).getByLabelText(/Limits the setpoint/)).toBeTruthy(), SLOW);
});
