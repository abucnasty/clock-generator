// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { ImportInputs, LayoutBuild } from 'clock-generator/browser';
import { itemRef, placeEntities, setBeltAdditions, setEntityAdditions, type LayoutEdit } from 'clock-generator/light';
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

function buildFromBlueprint(entities: readonly object[], item_name: string, items_per_second: number, copies = 1): LayoutBuild {
    const bp = { blueprint: { item: 'blueprint', version: 562949954076673, entities, wires: [] } } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0];
    const text = engine.encodeBlueprintFileBrowser(bp);
    const inputs: ImportInputs = { research: base_inputs.research, answers: {}, setpoint: { item: itemRef(item_name), copies } };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    const stored = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second });
    if ('kind' in stored) throw new Error(stored.problem);
    return stored;
}

/** Two independent furnace -> gear-wheel lines (furnace 3 at speed 64 => 20/s, furnace 13 at speed 48 => 15/s). */
function twoLineLayoutBuild(items_per_second: number, copies = 1): LayoutBuild {
    const entities = [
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
    return edited(
        buildFromBlueprint(entities, 'iron-gear-wheel', items_per_second, copies),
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

async function setSetpoint(value: string) {
    const rate_input = inEditor().getByLabelText(/Items per second/i);
    await act(async () => {
        fireEvent.change(rate_input, { target: { value } });
        fireEvent.blur(rate_input);
    });
}

it('shows exact warnings on the two-line build at 16, 18 and 22/s, keeps Generate enabled, and clears at 15/s or raised speed', async () => {
    const now = await open(twoLineLayoutBuild(16));

    // At 16/s: only furnace 13 (Machine 3, speed 48) is marked; uneven shares (up to 17.5/s) can still hold
    await waitFor(() => expect(document.querySelector('[data-setpoint-limit-mark="13"]')).toBeTruthy(), SLOW);
    expect(document.querySelector('[data-setpoint-limit-mark="3"]')).toBeNull();
    expect(limitsLayerOf(now())?.paintOver).toBeTypeOf('function');
    await waitFor(() => expect((screen.getByRole('button', { name: /Generate/i }) as HTMLButtonElement).disabled).toBe(false), SLOW);

    await act(async () => { now().select([13]); });
    const warning16 = await waitFor(() => inSettings().getByRole('alert'), SLOW);
    expect(warning16.textContent).toContain('Makes 15/s; the setpoint asks for 16/s (106.7%).');
    expect(warning16.textContent).toContain('Slower than Machine 1: crafting speed 48× instead of 64×.');
    expect(warning16.textContent).toContain('Highest setpoint: 15/s.');
    expect(warning16.textContent).not.toContain('with equal shares');
    expect(warning16.textContent).toContain('does not stop Generate');

    // Switch to List: mark is visible in Machines table too
    await show('List');
    await waitFor(() => expect(within(inEditor().getByRole('table', { name: 'Machines' })).getByLabelText(/Limits the setpoint/)).toBeTruthy(), SLOW);

    // Select both furnaces together: one multi-selection warning with their count
    await show('Layout');
    await act(async () => { now().select([3, 13]); });
    const multi_warning = await waitFor(() => document.querySelector('[data-multi-setpoint-limit-warning]'), SLOW);
    expect(multi_warning?.textContent).toContain('1 of 2 selected machines limits the setpoint.');
    expect(multi_warning?.textContent).toContain('Highest setpoint: 15/s.');

    // At 18/s (> free-share max 17.5/s): still only Machine 3 marked, ending switches to "No clock can hold this setpoint."
    await act(async () => { now().select([]); });
    await setSetpoint('18');
    await act(async () => { now().select([13]); });
    await waitFor(() => expect(inSettings().getByRole('alert').textContent).toContain('No clock can hold this setpoint.'), SLOW);
    const warning18 = inSettings().getByRole('alert').textContent ?? '';
    expect(warning18).toContain('Slower than Machine 1: crafting speed 48× instead of 64×.');
    expect(warning18).toContain('Highest setpoint: 15/s.');
    expect(warning18).not.toContain('uneven shares');
    expect(warning18).not.toContain('Generate');

    // At 22/s: BOTH furnaces marked; Machine 1 holds up to 20/s and names Machine 3 as setting 15/s
    await act(async () => { now().select([]); });
    await setSetpoint('22');
    await waitFor(() => {
        expect(document.querySelector('[data-setpoint-limit-mark="3"]')).toBeTruthy();
        expect(document.querySelector('[data-setpoint-limit-mark="13"]')).toBeTruthy();
    }, SLOW);
    await act(async () => { now().select([3]); });
    const warning22_fast = await waitFor(() => inSettings().getByRole('alert'), SLOW);
    expect(warning22_fast.textContent).toContain('Makes 20/s; the setpoint asks for 22/s (110%).');
    expect(warning22_fast.textContent).toContain('This machine holds up to 20/s.');
    expect(warning22_fast.textContent).toContain('Highest setpoint: 15/s (set by Machine 3).');
    expect(warning22_fast.textContent).toContain('No clock can hold this setpoint.');

    await act(async () => { now().select([13]); });
    const warning22_slow = await waitFor(() => inSettings().getByRole('alert'), SLOW);
    expect(warning22_slow.textContent).toContain('Makes 15/s; the setpoint asks for 22/s (146.7%).');
    expect(warning22_slow.textContent).not.toContain('This machine holds up to');
    expect(warning22_slow.textContent).toContain('Highest setpoint: 15/s.');
    expect(warning22_slow.textContent).toContain('No clock can hold this setpoint.');

    // Lower setpoint to 15: mark disappears everywhere; raise to 16 + raise speed to 64 -> clears everywhere
    await act(async () => { now().select([]); });
    await setSetpoint('15');
    await waitFor(() => expect(document.querySelector('[data-setpoint-limit-mark]')).toBeNull(), SLOW);
    expect(limitsLayerOf(now())).toBeNull();

    await setSetpoint('16');
    await waitFor(() => expect(document.querySelector('[data-setpoint-limit-mark="13"]')).toBeTruthy(), SLOW);
    await act(async () => { now().edit(setEntityAdditions([13], { crafting_speed: 64 }) as LayoutEdit); });
    await waitFor(() => expect(document.querySelector('[data-setpoint-limit-mark]')).toBeNull(), SLOW);
});

it('says "No clock can hold this setpoint." for one furnace alone at 15/s with 16/s asked', async () => {
    const entities = [
        { entity_number: 1, name: 'infinity-chest', position: { x: 1.5, y: -2.5 }, infinity_settings: { filters: [{ index: 1, name: 'iron-ore', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
        { entity_number: 2, name: 'stack-inserter', quality: 'legendary', position: { x: 1.5, y: -1.5 }, direction: 0 },
        { entity_number: 3, name: 'electric-furnace', position: { x: 1.5, y: 0.5 } },
        { entity_number: 4, name: 'stack-inserter', quality: 'legendary', position: { x: 1.5, y: 2.5 }, direction: 0 },
        { entity_number: 5, name: 'infinity-chest', position: { x: 1.5, y: 3.5 }, infinity_settings: { filters: [], remove_unfiltered_items: true } },
    ];
    const build = edited(buildFromBlueprint(entities, 'iron-plate', 16), setEntityAdditions([3], { crafting_speed: 48 }));
    const now = await open(build);

    await waitFor(() => expect(document.querySelector('[data-setpoint-limit-mark="3"]')).toBeTruthy(), SLOW);
    await act(async () => { now().select([3]); });
    const warning = await waitFor(() => inSettings().getByRole('alert'), SLOW);
    expect(warning.textContent).toContain('Makes 15/s; the setpoint asks for 16/s (106.7%).');
    expect(warning.textContent).toContain('Highest setpoint: 15/s.');
    expect(warning.textContent).toContain('No clock can hold this setpoint.');
    expect(warning.textContent).not.toContain('uneven shares');
    expect(warning.textContent).not.toContain('Generate');
    expect(warning.textContent).not.toContain('Slower than');
});

it('says "per copy" on makes and asks for when a build has several copies', async () => {
    const now = await open(twoLineLayoutBuild(32, 2));

    await waitFor(() => expect(document.querySelector('[data-setpoint-limit-mark="13"]')).toBeTruthy(), SLOW);
    await act(async () => { now().select([13]); });
    const warning = await waitFor(() => inSettings().getByRole('alert'), SLOW);
    expect(warning.textContent).toContain('Makes 15/s per copy; the setpoint asks for 16/s per copy (106.7%).');
    expect(warning.textContent).toContain('Highest setpoint: 30/s.');
});

it('names a belt filled by the build without a stated supply and drops that note once a supply rate is stated', async () => {
    const entities = [
        { entity_number: 1, name: 'infinity-chest', position: { x: 1.5, y: -2.5 }, infinity_settings: { filters: [{ index: 1, name: 'iron-ore', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
        { entity_number: 2, name: 'stack-inserter', quality: 'legendary', position: { x: 1.5, y: -1.5 }, direction: 0 },
        { entity_number: 3, name: 'electric-furnace', position: { x: 1.5, y: 0.5 } },
        { entity_number: 4, name: 'stack-inserter', quality: 'legendary', position: { x: 1.5, y: 2.5 }, direction: 0 },
        { entity_number: 5, name: 'turbo-transport-belt', position: { x: 1.5, y: 3.5 }, direction: 4 },
        { entity_number: 6, name: 'turbo-transport-belt', position: { x: 2.5, y: 3.5 }, direction: 4 },
        { entity_number: 7, name: 'stack-inserter', quality: 'legendary', position: { x: 2.5, y: 4.5 }, direction: 0 },
        { entity_number: 8, name: 'assembling-machine-3', position: { x: 2.5, y: 6.5 }, recipe: 'iron-gear-wheel' },
        { entity_number: 9, name: 'stack-inserter', quality: 'legendary', position: { x: 2.5, y: 8.5 }, direction: 0 },
        { entity_number: 10, name: 'infinity-chest', position: { x: 2.5, y: 9.5 }, infinity_settings: { filters: [], remove_unfiltered_items: true } },
    ];
    // Furnace 3 at speed 48 => 15 plates/s -> 7.5 gears/s; setpoint 10 gears/s
    const build = edited(
        buildFromBlueprint(entities, 'iron-gear-wheel', 10),
        setEntityAdditions([3], { crafting_speed: 48 }),
        setEntityAdditions([8], { crafting_speed: 10 }),
    );
    const now = await open(build);

    await waitFor(() => expect(document.querySelector('[data-setpoint-limit-mark="3"]')).toBeTruthy(), SLOW);
    await act(async () => { now().select([3]); });
    const warning = await waitFor(() => inSettings().getByRole('alert'), SLOW);
    expect(warning.textContent).toContain('Highest setpoint: 7.5/s.');
    expect(warning.textContent).toContain('Counts only what this build puts on Belt 1. If it also brings items from outside, set its supply rate.');

    // State a partial supply rate of 2 plates/s on the plate lane -> limit rises to (15 + 2) / 2 = 8.5/s, belt note disappears
    const belt_entity = now().entities.find(e => e.kind === 'belt' && e.row !== null)!;
    const plate_lane = belt_entity.kind === 'belt' && belt_entity.row?.lanes[0]?.ingredient?.name === 'iron-plate' ? 'lane_1' : 'lane_2';
    await act(async () => { now().edit(setBeltAdditions(belt_entity.entity_number, { [plate_lane]: { supply_rate: 2 } }) as LayoutEdit); });
    await waitFor(() => expect(inSettings().getByRole('alert').textContent).toContain('Highest setpoint: 8.5/s.'), SLOW);
    expect(inSettings().getByRole('alert').textContent).not.toContain('Counts only what this build puts on');

    // Raise stated supply rate to 6 plates/s -> (15 + 6) / 2 = 10.5/s >= 10/s -> mark clears
    await act(async () => { now().edit(setBeltAdditions(belt_entity.entity_number, { [plate_lane]: { supply_rate: 6 } }) as LayoutEdit); });
    await waitFor(() => expect(document.querySelector('[data-setpoint-limit-mark]')).toBeNull(), SLOW);
});

it('drops a stale setpoint-limits answer when the setpoint changes before it arrives', async () => {
    let release!: () => void;
    limitsGate = () => new Promise<void>(resolve => { release = resolve; });

    const now = await open(twoLineLayoutBuild(16));
    await waitFor(() => expect(release).toBeDefined(), SLOW);
    await setSetpoint('15');
    await act(async () => { release(); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
    expect(now().setpoint_limits.by_entity.size).toBe(0);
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
    // Drill 1 with 0% speed bonus mines 2.5 iron-ore/s -> 2.5 iron-plate/s -> 1.25 iron-gear-wheel/s (rounded down: 1.2/s)
    const build = edited(
        buildFromBlueprint(entities, 'iron-gear-wheel', 10),
        setEntityAdditions([1], { ore: itemRef('iron-ore'), speed_bonus: 0, productivity: 0 }),
        setEntityAdditions([2], { crafting_speed: 64 }),
        setEntityAdditions([4], { crafting_speed: 10 }),
    );

    const now = await open(build);
    await waitFor(() => expect(document.querySelector('[data-setpoint-limit-mark="1"]')).toBeTruthy(), SLOW);

    await act(async () => { now().select([1]); });
    const warning = await waitFor(() => inSettings().getByRole('alert'), SLOW);
    expect(warning.textContent).toContain('Mines 2.5/s');
    expect(warning.textContent).toContain('Highest setpoint: 1.2/s.');
    expect(warning.textContent).toContain('No clock can hold this setpoint.');

    await show('List');
    await click(inEditor().getByRole('button', { name: /^Drills/ }));
    await waitFor(() => expect(within(inEditor().getByRole('table', { name: 'Drills' })).getByLabelText(/Limits the setpoint/)).toBeTruthy(), SLOW);
});
