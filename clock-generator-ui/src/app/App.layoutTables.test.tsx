// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { itemRef, placeEntities, setBeltAdditions, setEntityAdditions, setValues, type LayoutEdit, type NewEntity } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import { EDITOR_PARTS, useEditor, type Editor, type EditorPart } from '@/features/layout-editor';
import { cableLayout, recordIn } from '@/test/layoutBuild';
import { pointerHits } from '@/test/pointerHits';
import { startWorker } from '@/test/simulationWorker';
import { buildKey, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import { emptyLayoutForm } from '@/utils/configForm/layoutForm';
import { LAYOUT_TILE_PX } from '@/utils/layoutBounds';
import { rateText } from '@/utils/layoutPainter';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

// The whole page on the real worker: what List, the register and the Diagram show of a build comes from its reads.
vi.setConfig({ testTimeout: 30_000 });
const SLOW = { timeout: 10_000 };
const { build: cableBuild, edit_data, inputs } = cableLayout(engine);
const edited = (build: LayoutBuild, ...edits: LayoutEdit[]) => edits.reduce((open, edit) => {
    const outcome = edit(open, edit_data);
    if (outcome.kind !== 'edited') throw new Error(JSON.stringify(outcome));
    return outcome.build;
}, build);

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
const asked: EngineQuery['kind'][] = [];
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        asked.push(query.kind);
        const response = await worker({ type: 'query', requestId: 1, query: structuredClone(query) });
        if (response.type !== 'answer') throw new Error((response as { message: string }).message);
        return structuredClone(response.answer);
    },
    createSimulationWorker: () => {
        const port = { onmessage: null as null | ((event: { data: object }) => void), onerror: null, terminate() {},
            postMessage(message: { type: string }) { if (message.type === 'initialize') queueMicrotask(() => port.onmessage?.({ data: { type: 'initialized' } })); } };
        return port;
    },
    loadFactorioData: async () => '{}',
}));
vi.mock('./pageResults', () => ({ page_results: {
    open: async () => ({ entries: () => [], put: () => {}, setPick: async () => {} }), readShownMarker: () => null, writeShownMarker: () => {},
} }));

beforeAll(async () => {
    const start = await startWorker([]);
    vi.unstubAllGlobals();
    // one request at a time, so that each is given its own answer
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
    asked.length = 0;
});
const own_parts = EDITOR_PARTS.length;
afterEach(() => {
    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const click = (element: Element) => act(async () => { fireEvent.click(element); });
const press = (key: string) => act(async () => { fireEvent.keyDown(document.body, { key }); });
const header = () => within(document.querySelector('header')!);
const show = (view: 'Layout' | 'List' | 'Diagram') => click(header().getByText(view, { selector: 'button' }));
const editor = () => document.querySelector<HTMLElement>('[data-layout-editor]');
const inEditor = () => within(editor()!);
const button = (name: string | RegExp) => inEditor().getAllByRole('button', { name })[0];
const saved = () => JSON.parse(localStorage.getItem(buildKey(sessionStorage.getItem(TAB_BUILD_KEY)!)) ?? '{}') as LayoutBuild;
const table = (name: string) => within(inEditor().getByRole('table', { name }));
/** The row of an entity, by the name of the button that selects it */
const row = (name: RegExp) => inEditor().getAllByRole('button', { name }).find(it => it.closest('tr') !== null)!.closest('tr')!;
const textOf = (element: Element | null) => element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const flows = (name: RegExp) => [...row(name).querySelectorAll('[data-machine-flow] [title*=" · "]')].map(textOf);

/** Opens a build with a part that tells the test what the editor is, in each view with a picture */
async function open(build: LayoutBuild) {
    let now!: Editor;
    const Spy = () => { now = useEditor(); return null; };
    (EDITOR_PARTS as EditorPart[]).push({ overlays: [{ key: 'spy', content: Spy }] });
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
    await act(async () => { fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"]')!, { target: { files: [new File([JSON.stringify(build)], 'build.json')] } }); });
    await waitFor(() => expect(now?.entities.find(({ kind }) => kind === 'machine')?.row).toBeTruthy(), SLOW);
    return () => now;
}

async function clickPicture(now: Editor, x: number, y: number) {
    const surface = document.querySelector('[data-route-surface]')!, { x: left, y: top, zoom } = now.picture()!.camera();
    const at = { clientX: left + x * zoom * LAYOUT_TILE_PX, clientY: top + y * zoom * LAYOUT_TILE_PX, button: 0, pointerId: 1 };
    await act(async () => { fireEvent.pointerDown(surface, at); fireEvent.pointerUp(surface, at); });
}

/** Another machine of the build, to the right of it, that makes `recipe` */
const beside = (build: LayoutBuild, recipe: string): LayoutEdit => {
    const { position: { x, y }, prototype } = build.entities.find(({ kind }) => kind === 'machine')!;
    return placeEntities([{ name: prototype, position: { x: x + 40, y }, recipe }]);
};
const twoMachines = (recipe: string) => edited(cableBuild(), beside(cableBuild(), recipe));

it('compares the machines: what goes in and out at most and at the setpoint, speed, productivity and load, with an override beside the calculated value', async () => {
    const now = await open(cableBuild());
    await show('List');
    await waitFor(() => expect(flows(/^Machine 1, /)).toHaveLength(2), SLOW);
    const { crafting_speed, productivity } = now().entityOf(1)!.row as { crafting_speed: number; productivity: number };
    expect(textOf(row(/^Machine 1, /))).toContain(`${productivity}%`);
    // no second question to the engine for the load: it comes with the rates at the setpoint
    expect(asked).not.toContain('machine-target-rates');
    for (const flow of flows(/^Machine 1, /)) expect(flow).toMatch(/≤[\d.]+\/s$/);

    await click(inEditor().getAllByRole('button', { name: 'At target' })[0]);
    await waitFor(() => expect(flows(/^Machine 1, /)[1]).toMatch(/ 4\/s$/), SLOW);
    // two cables of a plate, and the productivity on top
    expect(flows(/^Machine 1, /)[0]).toContain(`${Number((2 / (1 + productivity / 100)).toFixed(2))}/s`);
    const load = () => row(/^Machine 1, /).cells[4];
    expect(textOf(load())).toMatch(/^[\d.]+%$/);

    await act(async () => { now().edit(setEntityAdditions([1], { crafting_speed: 0.5 })); });
    const both = await waitFor(() => table('Machines').getByLabelText(/^Crafting speed · Calculated/), SLOW);
    expect(both.getAttribute('aria-label')).toBe(`Crafting speed · Calculated ${Number(crafting_speed.toFixed(3))}× · Override 0.5×`);
    await waitFor(() => expect(textOf(load())).toMatch(/above max$/), SLOW);
});

it('unfolds the routes and the facts of a machine, and has what the form lists of inserters, belts and chests', async () => {
    const now = await open(cableBuild());
    await show('List');
    await click(button(/^Details of Machine 1, /));
    for (const text of ['Input routes', 'Output routes', 'Machine facts', 'Insertion Limit Multiplier:']) await waitFor(() => expect(inEditor().getByText(text)).toBeTruthy(), SLOW);
    expect(button(/^Details of Machine 1, /).getAttribute('aria-expanded')).toBe('true');
    // unfolding selects nothing
    expect(now().selection.size).toBe(0);

    const { entities } = now();
    const count = (kind: string) => new Set(entities.filter(entity => entity.kind === kind && entity.id !== null).map(({ id }) => id)).size;
    for (const [name, kind] of [['Inserters', 'inserter'], ['Belts', 'belt'], ['Chests', 'chest']] as const) {
        await click(button(`${name} (${count(kind)})`));
        expect(table(name).getAllByRole('row')).toHaveLength(count(kind) + 1);
    }
    await click(button(/^Inserters \(/));
    const inserter = entities.find(({ kind }) => kind === 'inserter')!;
    const { source, sink } = inserter.row as { source: { type: string; id: number }; sink: { type: string; id: number } };
    const [, from, items, to, hand, enabled] = [...row(/^Inserter 1, /).cells].map(textOf);
    expect([from, to].map(text => text.toLowerCase())).toEqual([source, sink].map(({ type, id }) => `${type} ${id}`));
    expect(items).toMatch(/(Automatic|Set)$/);
    expect(hand).toMatch(/^\d+$/);
    expect(enabled).toBe('Automatic');
    await click(button(/^Details of Inserter 1, /));
    for (const text of ['Quality', 'Hand size']) expect(inEditor().getAllByText(text).length).toBeGreaterThan(0);
    await act(async () => { now().edit(setValues([inserter.entity_number], { override_stack_size: 3 })); });
    await waitFor(() => expect(table('Inserters').getByLabelText(/^Hand size · Calculated \d+ · Override 3$/)).toBeTruthy(), SLOW);
});

it('has what the form lists of a drill: what it mines and drops into, its bonuses and its rule, with the routes unfolded', async () => {
    const now = await open(cableBuild());
    const { position: { x, y } } = now().entities.find(({ kind }) => kind === 'machine')!.placed;
    // a drill that faces north drops into what stands before it
    await act(async () => { now().edit(placeEntities([{ name: 'electric-furnace', position: { x: x + 40, y } }, { name: 'electric-mining-drill', position: { x: x + 40, y: y + 3 } }])); });
    const drillNow = () => now().entities.find(({ kind }) => kind === 'drill')!;
    await act(async () => { now().edit(setEntityAdditions([drillNow().entity_number], { ore: itemRef('iron-ore'), productivity: 30 })); });
    await waitFor(() => expect(drillNow().row).toBeTruthy(), SLOW);
    await show('List');
    await click(button('Drills (1)'));
    const [name, mines, into, speed, productivity, enabled] = [...table('Drills').getAllByRole('row')[1].querySelectorAll<HTMLTableCellElement>('th, td')].map(textOf);
    expect([name, mines, into, speed, productivity, enabled]).toEqual(['1Electric mining drill', 'Iron ore Iron ore', 'Machine 2', '0%', '30%', 'Automatic']);
    expect(table('Drills').getByLabelText(/^Productivity · Calculated \d+% · Override 30%$/)).toBeTruthy();
    await click(button(/^Details of .*rill 1/));
    await waitFor(() => expect(inEditor().getByText('Output routes')).toBeTruthy(), SLOW);
});

/** The value of a fact in the open details, by its name */
const fact = (name: string) => textOf(inEditor().getAllByText(name).find(({ tagName }) => tagName === 'DT')!.nextElementSibling);

it.each([0.001, 0.0123, 4])('prints the same rate in the table, the register, the picture and the facts of a machine: %s/s', async items_per_second => {
    const now = await open(cableBuild(items_per_second));
    await click(button('At target'));
    const text = `${{ 0.0123: 0.01 }[items_per_second] ?? items_per_second}/s`;
    await waitFor(() => expect(textOf(document.querySelector('[data-machine-rate]'))).toBe(text), SLOW);
    expect(rateText(now().scene.boxes.find(({ id, kind }) => kind === 'machine' && id === 1)!.rate!)).toBe(text);
    await show('List');
    await waitFor(() => expect(flows(/^Machine 1, /)[1]).toMatch(new RegExp(` ${text}$`)), SLOW);
    expect(flows(/^Machine 1, /)[0]).not.toMatch(/ 0\/s$/);
    await click(button(/^Details of Machine 1, /));
    expect(textOf((await waitFor(() => inEditor().getByText('Rate at the setpoint:'), SLOW)).nextElementSibling)).toBe(text);
});

it('gives the whole enable rule of an inserter and of a drill, with what ends it', async () => {
    const now = await open(cableBuild());
    const { position: { x, y } } = now().entities.find(({ kind }) => kind === 'machine')!.placed;
    await act(async () => { now().edit(placeEntities([{ name: 'electric-furnace', position: { x: x + 40, y } }, { name: 'electric-mining-drill', position: { x: x + 40, y: y + 3 } }])); });
    const numberOf = (kind: string) => now().entities.find(entity => entity.kind === kind)!.entity_number;
    await act(async () => { now().edit(setEntityAdditions([numberOf('drill')], { ore: itemRef('iron-ore') })); });
    await show('List');
    const oneTo = (operator: '>' | '<') => ({ operator: 'AND' as const, rules: [{ left: { type: 'CONSTANT' as const, value: 1 }, operator, right: { type: 'CONSTANT' as const, value: 0 } }] });
    for (const [kind, tab, name] of [['inserter', /^Inserters \(/, /^Details of Inserter 1, /], ['drill', /^Drills \(/, /^Details of .*rill 1/]] as const) {
        await click(button(tab));
        await click(button(name));
        expect(fact('Enabled')).toBe('Automatic: the generator decides when it is on.');
        const rule = (enable_control: object) => act(async () => { now().edit(setEntityAdditions([numberOf(kind)], { enable_control } as Parameters<typeof setEntityAdditions>[1])); });
        for (const operator of ['>', '<'] as const) {
            await rule({ mode: 'CONDITIONAL', rule_set: oneTo(operator), latch: { release: oneTo('<') } });
            await waitFor(() => expect(fact('Enabled')).toBe(`On while 1 ${operator} 0. Once on, it stays on until 1 < 0.`), SLOW);
            expect(fact('In the blueprint')).toMatch(/^No blueprint: Conditional rules are not supported/);
        }
        await rule({ mode: 'CLOCKED', ranges: [{ start: 3, end: 9 }, { start: 20, end: 20 }], window_cycle_ticks: 60 });
        await waitFor(() => expect(fact('Enabled')).toBe('On at ticks 3–9 and 20 of every 60 ticks.'), SLOW);
        expect(fact('Clock')).toBe('Run Check only or Generate to see the period.');
    }
});

it('names the inserter of an input route, and selects it', async () => {
    const now = await open(cableBuild());
    await show('List');
    await click(button(/^Details of Machine 1, /));
    const { id, entity_number } = now().entities.find(({ kind, row }) => kind === 'inserter' && (row as { sink: { type: string } } | null)?.sink.type === 'machine')!;
    const routes = () => within(inEditor().getByText('Input routes').parentElement!);
    const named = await waitFor(() => routes().getAllByRole('button', { name: `Edit Inserter ${id}` })[0], SLOW);
    expect(textOf(named)).toBe(`Inserter ${id}`);
    await click(named);
    expect(now().selection).toEqual(new Set([entity_number]));
    expect(row(new RegExp(`^Inserter ${id}, `)).querySelector('[aria-pressed]')!.getAttribute('aria-pressed')).toBe('true');
});

it('selects the same entity in List, Layout and Diagram, and opens the table of its kind', async () => {
    const now = await open(cableBuild());
    await show('List');
    await click(row(/^Machine 1, /));
    expect(now().selection).toEqual(new Set([1]));
    expect(row(/^Machine 1, /).querySelector('[aria-pressed]')!.getAttribute('aria-pressed')).toBe('true');
    await show('Layout');
    expect(inEditor().getByLabelText('Settings of Machine 1')).toBeTruthy();
    const inserter = now().entities.find(({ kind }) => kind === 'inserter')!;
    await act(async () => { now().select([inserter.entity_number]); });
    await show('List');
    expect(row(/^Inserter 1, /).querySelector('[aria-pressed]')!.getAttribute('aria-pressed')).toBe('true');
    // the table that was chosen stays, also in another view
    await click(button(/^Chests \(/));
    await show('Layout');
    await show('List');
    expect(inEditor().getByRole('table', { name: 'Chests' })).toBeTruthy();
    await show('Diagram');
    expect(inEditor().getByLabelText(`Settings of ${inserter.label}`)).toBeTruthy();
});

it('does not draw the table again while the picture moves', async () => {
    const now = await open(cableBuild());
    let drawn = 0;
    const Counted = () => { drawn++; return null; };
    (EDITOR_PARTS as EditorPart[]).push({ tables: [{ key: 'counted', label: 'Counted', content: Counted }] });
    await show('List');
    await click(button('Counted'));
    // answers of the worker that are still on their way draw it too
    await waitFor(async () => { const seen = drawn; await act(async () => { await new Promise(done => setTimeout(done, 100)); }); expect(drawn).toBe(seen); }, SLOW);
    const before = drawn;
    for (const x of [10, 20, 30]) await act(async () => { now().setCamera({ x, y: 5, zoom: 1 }); });
    expect(now().camera).toEqual({ x: 30, y: 5, zoom: 1 });
    expect(drawn).toBe(before);
});

it('changes an entity in the settings beside the table as the Layout view does, with the same Undo', async () => {
    await open(cableBuild());
    const before = saved();
    const setSpeed = async () => {
        await act(async () => { fireEvent.change(inEditor().getByLabelText('Crafting speed'), { target: { value: '12.5' } }); });
        const after = saved();
        await click(button('Undo'));
        await waitFor(() => expect(saved()).toEqual(before), SLOW);
        return after;
    };
    await click(button(/^Machine 1/));
    const in_layout = await setSpeed();
    expect(in_layout).not.toEqual(before);
    await show('List');
    expect(await setSpeed()).toEqual(in_layout);
});

it('makes an entity from List only by its place in the picture, however the tool is left', async () => {
    const now = await open(cableBuild());
    const before = saved(), count = now().entities.length;
    await show('List');
    const take = async () => {
        if (inEditor().queryByRole('group', { name: 'Add entity' }) === null) await click(button('Add entity'));
        if (inEditor().queryByRole('group', { name: 'Chests' }) === null) await click(within(inEditor().getByRole('group', { name: 'Add entity' })).getByText('Chests'));
        await click(button('Steel chest'));
        expect(now().tool).toBe('place:steel-chest');
    };
    const nothingMade = () => { expect(now().entities).toHaveLength(count); expect(saved()).toEqual(before); };
    await take();
    nothingMade();
    await press('Escape');
    expect(now().tool).toBeNull();
    nothingMade();

    // another kind while it is in hand, and the rows of the tables
    await take();
    for (const name of [/^Belts \(/, /^Inserters \(/, /^Machines \(/]) await click(button(name));
    await click(row(/^Machine 1, /));
    nothingMade();
    await click(button('Steel chest'));
    expect(now().tool).toBeNull();

    // another view puts it away: the Diagram offers nothing, and nothing is in hand in the Layout view
    for (const view of ['Diagram', 'Layout'] as const) {
        await show('List');
        await take();
        await show(view);
        expect(inEditor().queryByText('Cancel')).toBeNull();
        nothingMade();
    }
    expect(now().tool).toBeNull();

    await show('List');
    await take();
    const { max_x, max_y } = now().scene.bounds!;
    await clickPicture(now(), max_x + 3.5, max_y + 3.5);
    expect(now().entities).toHaveLength(count + 1);
    expect(now().entities.at(-1)!.placed).toMatchObject({ name: 'steel-chest', position: { x: expect.any(Number), y: expect.any(Number) } });
    expect(saved().entities).toHaveLength(count + 1);
});

it('keeps the place and zoom of the Diagram while another view is open, and changes nothing there', async () => {
    await open(cableBuild());
    const before = saved();
    await show('Diagram');
    const place = () => document.querySelector<HTMLElement>('.react-flow__viewport')!.style.transform;
    await click(button('Zoom In'));
    await click(button('Zoom In'));
    const zoomed = place();
    await show('Layout');
    await show('Diagram');
    expect(place()).toBe(zoomed);
    for (const node of document.querySelectorAll('.react-flow__node')) await click(node);
    for (const key of ['Delete', 'Backspace', 'r', 'm', 'c']) await press(key);
    expect(inEditor().queryByText(/^Add entity$/i)).toBeNull();
    expect(saved()).toEqual(before);
});

it('shows the settings and the setpoint beside the Diagram without a way to change them', async () => {
    const now = await open(cableBuild());
    // the editor as the settings have it: the other one is of the views with a picture
    let settings_editor!: Editor;
    const Mark = () => { settings_editor = useEditor(); return null; };
    (EDITOR_PARTS as EditorPart[]).push({ marks: [{ key: 'beside', content: Mark }] });
    const speed = () => inEditor().getByLabelText<HTMLInputElement>('Crafting speed');
    const isInert = (element: Element) => element.closest('[inert]') !== null;
    await show('Diagram');
    const before = saved();
    // the setpoint, whose edits do not go through the editor
    expect(isInert(inEditor().getByLabelText('Setpoint'))).toBe(true);
    expect(inEditor().queryByText('Advanced')).toBeNull();
    for (const kind of ['machine', 'inserter', 'belt', 'chest'] as const) {
        const { entity_number } = now().entities.find(entity => entity.kind === kind)!;
        await act(async () => { now().select([entity_number]); });
        const scrolled = editor()!.querySelector<HTMLElement>('[data-settings-scroll]')!;
        expect(scrolled.tabIndex).toBe(0);
        expect(isInert(scrolled)).toBe(false);
        for (const control of scrolled.querySelectorAll('input, textarea, button, [role="combobox"], [role="button"]')) expect(isInert(control), control.outerHTML).toBe(true);
        // no entity is edited there, whatever asks for it
        expect(settings_editor.view).toBe('diagram');
        await act(async () => { expect(settings_editor.edit(setValues([entity_number], { quality: 'rare' }))).toBeNull(); });
        for (const key of ['Delete', 'Backspace', 'r', 'ArrowLeft']) await press(key);
    }
    expect(saved()).toEqual(before);
    await act(async () => { now().select([1]); });
    for (const view of ['Layout', 'List'] as const) {
        await show(view);
        expect([...now().selection]).toEqual([1]);
        expect(isInert(speed())).toBe(false);
        await act(async () => { fireEvent.change(speed(), { target: { value: view === 'List' ? '7' : '8' } }); });
        expect(recordIn(saved(), 1).overrides).toMatchObject({ crafting_speed: view === 'List' ? 7 : 8 });
        await show('Diagram');
        expect(isInert(speed())).toBe(true);
    }
});

it('tells a fuel that was set from the one that the engine picks', async () => {
    const now = await open(cableBuild());
    const { position: { x, y } } = now().entities.find(({ kind }) => kind === 'machine')!.placed;
    await act(async () => { now().edit(placeEntities([{ name: 'stone-furnace', position: { x: x + 40.5, y: y + 0.5 } }, { name: 'electric-mining-drill', position: { x: x + 40, y: y + 3 } }])); });
    await act(async () => { now().edit(setEntityAdditions([now().entities.find(({ kind }) => kind === 'drill')!.entity_number], { ore: itemRef('iron-ore') })); });
    const furnace = () => now().entities.find(({ prototype }) => prototype === 'stone-furnace')!;
    await waitFor(() => expect(furnace().row).toBeTruthy(), SLOW);
    await show('List');
    await click(button(/^Details of Machine 2/));
    const fuel = () => inEditor().getAllByText('Fuel').find(({ tagName }) => tagName === 'DT')!.nextElementSibling!.textContent;
    await waitFor(() => expect(fuel()).toMatch(/^Automatic/), SLOW);
    await act(async () => { now().edit(setEntityAdditions([furnace().entity_number], { fuel: itemRef('coal') })); });
    await waitFor(() => expect(fuel()).toBe('Coal'), SLOW);
});

it('shows machines that make the same in a grid as rows of numbers, with the selected one and its inserters under them', async () => {
    const now = await open(twoMachines('copper-cable'));
    await waitFor(() => expect(inEditor().getByRole('region', { name: 'Copper cable, 2 machines' })).toBeTruthy(), SLOW);
    const line = () => within(inEditor().getByRole('group', { name: 'Machines' }));
    expect(line().getAllByRole('button').map(textOf).map(text => text.replace(/[^\d].*/, ''))).toEqual(['1', '2']);
    await act(async () => { fireEvent.pointerEnter(line().getAllByRole('button')[1]); });
    expect(now().pointed.size).toBe(1);
    await click(line().getAllByRole('button')[0]);
    expect(now().selection).toEqual(new Set([1]));
    await click(button('Back'));
    expect(line().getAllByRole('button')[0].getAttribute('aria-pressed')).toBe('true');
    expect(inEditor().getAllByRole('button', { name: /^Inserter \d/ }).length).toBeGreaterThan(0);

    // the machines alone, to compare
    await click(button('Machines (2)'));
    await waitFor(() => expect(table('Machines').getAllByRole('row')).toHaveLength(3), SLOW);
    expect(flows(/^Machine 1, /)).toHaveLength(2);
});

it('gives each machine a line of its own where they make different things', async () => {
    await open(twoMachines('iron-gear-wheel'));
    await waitFor(() => expect(inEditor().getByRole('region', { name: 'Machines and their inserters' })).toBeTruthy(), SLOW);
    expect(document.querySelector('[data-number-rows]')).toBeNull();
    const machines = within(inEditor().getByRole('region', { name: 'Machines and their inserters' }));
    expect(machines.getAllByRole('button', { name: /^Machine \d/ }).map(it => it.getAttribute('aria-label'))).toEqual(['Machine 1, Copper cable, Section 1', 'Machine 2, Iron gear wheel, Section 2']);
    expect(screen.queryByRole('group', { name: 'Top row' })).toBeNull();
});

const placedAt = (name: string, x: number, y: number, direction = 0): NewEntity => ({ name, position: { x, y }, direction });
const IRON_INFINITY = { infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } } as Parameters<typeof setValues>[1];

function allKindsBuild(with_section: boolean): LayoutBuild {
    const line = (y: number): NewEntity[] => [
        placedAt('infinity-chest', -1.5, y),
        placedAt('stack-inserter', -0.5, y, 12),
        placedAt('assembling-machine-3', 1.5, y),
        placedAt('stack-inserter', 3.5, y, 12),
        placedAt('steel-chest', 4.5, y),
        placedAt('electric-mining-drill', -1.5, y + 6, 8),
        placedAt('turbo-transport-belt', -1.5, y + 8, 4),
        placedAt('turbo-transport-belt', -0.5, y + 8, 4),
        placedAt('stack-inserter', -0.5, y + 9, 0),
        placedAt('steel-chest', -0.5, y + 10),
    ];
    const unreached: NewEntity[] = [
        placedAt('infinity-chest', 40.5, 1.5),
        placedAt('bulk-inserter', 45.5, 1.5, 12),
        placedAt('assembling-machine-3', 50.5, 1.5),
        placedAt('electric-mining-drill', 56.5, 1.5, 8),
        placedAt('turbo-transport-belt', 62.5, 1.5, 4),
    ];
    const built = edited(
        emptyLayoutForm(inputs.research)._layout!.build,
        placeEntities([...line(1.5), ...line(25.5), ...unreached]),
        setValues([1, 11, 21], IRON_INFINITY),
        setValues([3, 13, 23], { recipe: 'iron-gear-wheel' }),
        setValues([22], { use_filters: true, filter_mode: 'blacklist', filters: [{ index: 1, name: 'iron-plate', quality: 'normal' }] } as Parameters<typeof setValues>[1]),
        setEntityAdditions([6, 16, 24], { ore: itemRef('iron-ore') }),
        setBeltAdditions(7, { lane_1: { item: itemRef('iron-ore') } }),
        setBeltAdditions(17, { lane_1: { item: itemRef('iron-ore') } }),
        setBeltAdditions(25, { lane_1: { item: itemRef('iron-plate') } }),
    );
    return with_section ? { ...built, section: { entities: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] } } : built;
}

it.each([
    ['in the section', true, { chest: 1, inserter: 2, machine: 3, drill: 6, belt: 7 }],
    ['outside the section', true, { chest: 11, inserter: 12, machine: 13, drill: 16, belt: 17 }],
    ['no section chosen', false, { chest: 1, inserter: 2, machine: 3, drill: 6, belt: 7 }],
    ['no inserter reaches it', false, { chest: 21, inserter: 22, machine: 23, drill: 24, belt: 25 }],
] as const)('General and List show the same settings for every entity kind (%s)', async (placement, with_section, nums) => {
    const now = await open(allKindsBuild(with_section));
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);

    const visibleText = (root: Element | null) => {
        if (root === null) return '';
        const inputs = [...root.querySelectorAll('input')].map(input => input.value).filter(Boolean);
        const labels = [...root.querySelectorAll('[aria-label], img[alt]')].map(el => el.getAttribute('aria-label') || el.getAttribute('alt') || '').filter(Boolean);
        return [textOf(root), ...inputs, ...labels].join(' ');
    };
    const checkEntity = async (entity_number: number, list_tab: RegExp, expected_text: string, settings_tab?: 'Lanes') => {
        await show('Layout');
        await act(async () => { now().select(new Set([entity_number])); });
        if (settings_tab !== undefined) {
            await click(within(document.querySelector('#layout-settings')!).getByRole('tab', { name: settings_tab }));
        }
        const general_text = visibleText(document.querySelector('#layout-settings'));
        expect(general_text).toContain(expected_text);

        await show('List');
        await click(button(list_tab));
        const entity = now().entityOf(entity_number)!;
        const entity_row = row(new RegExp(`^${entity.label!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`));
        const list_row_text = visibleText(entity_row);
        expect(list_row_text).toContain(expected_text);
    };

    // Chest (infinity filter iron-plate)
    await checkEntity(nums.chest, /^Chests\b/, 'Iron plate');
    // Inserter (iron-plate moved or Block list on unreached)
    await checkEntity(nums.inserter, /^Inserters\b/, placement === 'no inserter reaches it' ? 'Block list' : 'Iron plate');
    // Machine (iron-gear-wheel recipe)
    await checkEntity(nums.machine, /^Machines\b/, 'Iron gear wheel');
    // Drill (iron-ore mined resource)
    await checkEntity(nums.drill, /^Drills\b/, 'Iron ore');
    // Belt (lane 1 item in Lanes tab matches List)
    await checkEntity(nums.belt, /^Belts\b/, placement === 'no inserter reaches it' ? 'Iron plate' : 'Iron ore', 'Lanes');

    // Outside the section: clearing chest 11's filter removes it from both General and List
    if (placement === 'outside the section') {
        await show('Layout');
        await act(async () => { now().select(new Set([nums.chest])); });
        await act(async () => { now().edit(setValues([nums.chest], { infinity_settings: { filters: [], remove_unfiltered_items: false } } as Parameters<typeof setValues>[1])); });
        expect(visibleText(document.querySelector('#layout-settings'))).not.toContain('Iron plate');
        await show('List');
        await click(button(/^Chests\b/));
        const chest_entity = now().entityOf(nums.chest)!;
        expect(visibleText(row(new RegExp(`^${chest_entity.label!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)))).toContain('Any item');
    }
});
