// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { FactorioData, LayoutBuild } from 'clock-generator/browser';
import { editInOneStep, EnableControlMode, itemRef, placeEntities, removeEntities, setBeltAdditions, setEntityAdditions, setValues, type NewEntity } from 'clock-generator/light';
import dataJson from 'clock-generator/resources/data-filtered.json?raw';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import type * as Configuration from '@/features/configuration';
import { EDITOR_PARTS, useEditor, type Editor, type EditorPart } from '@/features/layout-editor';
import { pageWidth } from '@/test/fixtures';
import { cableLayout, recordIn, withCircuits } from '@/test/layoutBuild';
import { planAdmission } from '@/test/planAdmission';
import { pointerHits } from '@/test/pointerHits';
import { startWorker } from '@/test/simulationWorker';
import { buildKey, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import { editedTo, emptyLayoutForm } from '@/utils/configForm/layoutForm';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 30_000 });
const factorio_data = JSON.parse(dataJson) as FactorioData;
const { build: cableBuild, edit_data, inputs } = cableLayout(engine);
const SLOW = { timeout: 10_000 };

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
let beforeRead: () => Promise<void>;
type Form = ReturnType<typeof Configuration.useConfigForm>;
const page = vi.hoisted((): { layout: Form['layout'] } => ({ layout: null }));

vi.mock('@/features/configuration', async importOriginal => {
    const original = await importOriginal<typeof Configuration>();
    return { ...original, useConfigForm: (...args: Parameters<typeof original.useConfigForm>) => {
        const form = original.useConfigForm(...args);
        page.layout = form.layout;
        return form;
    } };
});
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
const header = () => within(document.querySelector('header')!);
const editorRoot = () => document.querySelector('[data-layout-editor]') as HTMLElement;
const inSettings = () => within(document.getElementById('layout-settings')!);
const click = (element: Element) => act(async () => { fireEvent.click(element); });
const clickView = (label: 'Layout' | 'List' | 'Diagram') => click(within(screen.getByRole('group', { name: 'How the build is shown' })).getByRole('button', { name: label }));
const savedBuild = () => JSON.parse(localStorage.getItem(buildKey(sessionStorage.getItem(TAB_BUILD_KEY)!)) ?? '{}') as LayoutBuild;
function inserterOf(editor: Editor, number: number) {
    const entity = editor.entityOf(number);
    if (entity?.kind !== 'inserter') throw new Error(`expected inserter ${number}`);
    return entity;
}

async function openBuild(build: LayoutBuild): Promise<() => Editor> {
    let seen: Editor | null = null;
    function Probe() { seen = useEditor(); return null; }
    (EDITOR_PARTS as EditorPart[]).push({ key: 'probe', overlays: [{ key: 'probe', content: Probe }] } as EditorPart);
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const { format, ...rest } = build;
    await act(async () => {
        fireEvent.change(input, { target: { files: [new File([JSON.stringify({ format, name: 'Test build', ...rest })], 'build.json')] } });
    });
    await waitFor(() => expect(seen?.facts.read_state).toBe('current'), SLOW);
    await waitFor(() => expect(seen?.edit_data).not.toBeNull(), SLOW);
    return () => seen!;
}

async function reloadPage(): Promise<() => Editor> {
    cleanup();
    let seen: Editor | null = null;
    function Probe() { seen = useEditor(); return null; }
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
    (EDITOR_PARTS as EditorPart[]).push({ key: 'probe', overlays: [{ key: 'probe', content: Probe }] } as EditorPart);
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => expect(seen?.facts.read_state).toBe('current'), SLOW);
    await waitFor(() => expect(seen?.edit_data).not.toBeNull(), SLOW);
    return () => seen!;
}

/** Picks an item inside the open FilterItemPicker by filtering via its search box, clicking the item, then clicking Apply. */
async function pickFilterItem(item_query: string, button_name: RegExp) {
    const picker = await screen.findByRole('dialog', { name: /Choose an inserter filter/ });
    const search = within(picker).getByRole('textbox');
    await act(async () => { fireEvent.change(search, { target: { value: item_query } }); });
    await click(within(picker).getByRole('button', { name: button_name }));
    await click(within(picker).getByRole('button', { name: 'Apply' }));
}
/** Chooses an option from a MUI SelectField combobox by label. */
async function chooseSelect(container: ReturnType<typeof within>, combobox_name: RegExp | string, option_text: RegExp | string) {
    const combo = container.getByRole('combobox', { name: combobox_name });
    await act(async () => { fireEvent.mouseDown(combo); });
    const listbox = await screen.findByRole('listbox');
    const option = within(listbox).getByRole('option', { name: option_text });
    await click(option);
}

/** Builds a layout with front-end belt pickup, side belt pickup, ground-drop, ground-pickup, and both-ground inserters. */
function frontAndGroundBuild(): { build: LayoutBuild; front_num: number; side_num: number; ground_num: number; ground_drop_num: number; ground_pickup_num: number } {
    const at = (name: string, x: number, y: number, more: Partial<NewEntity> = {}): NewEntity => ({ name, position: { x, y }, ...more });
    let build = emptyLayoutForm(inputs.research)._layout!.build;
    const apply = (edit: ReturnType<typeof placeEntities> | ReturnType<typeof setValues> | ReturnType<typeof setEntityAdditions>) => {
        const outcome = edit(build, edit_data);
        if (outcome.kind !== 'edited') throw new Error(outcome.reason);
        build = outcome.build;
    };
    // Belt line running east (direction 4) from x=0.5 to x=2.5 at y=4.5, fed by infinity chest at x=-1.5 via inserter
    // Front pickup inserter at x=3.5, y=4.5 facing west (12) -> picks up from (2.5, 4.5) straight end, drops into steel chest at (4.5, 4.5)
    // Side pickup inserter at x=1.5, y=3.5 facing south (8) -> picks up from (1.5, 4.5) side, drops into machine at (1.5, 1.5)
    // Ground inserters: both-ground at (10.5, 1.5), ground-drop from machine at (-0.5, 1.5), ground-pickup into machine at (3.5, 1.5)
    apply(placeEntities([
        at('infinity-chest', -1.5, 4.5), // 1
        at('stack-inserter', -0.5, 4.5, { direction: 12 }), // 2: picks west from (-1.5, 4.5), drops east onto (0.5, 4.5)
        at('turbo-transport-belt', 0.5, 4.5, { direction: 4 }), // 3
        at('turbo-transport-belt', 1.5, 4.5, { direction: 4 }), // 4
        at('turbo-transport-belt', 2.5, 4.5, { direction: 4 }), // 5
        at('stack-inserter', 3.5, 4.5, { direction: 12 }), // 6: picks west from belt end (2.5, 4.5), drops east into chest (4.5, 4.5)
        at('steel-chest', 4.5, 4.5), // 7
        at('assembling-machine-3', 1.5, 1.5), // 8
        at('stack-inserter', 1.5, 3.5, { direction: 8 }), // 9: picks south from belt (1.5, 4.5), drops north into machine (1.5, 1.5)
        at('stack-inserter', 10.5, 1.5, { direction: 8 }), // 10: ground pickup and drop
        at('stack-inserter', -0.5, 1.5, { direction: 4 }), // 11: picks east from machine (0.5, 1.5), drops west on ground (-1.5, 1.5)
        at('stack-inserter', 3.5, 1.5, { direction: 4 }), // 12: picks east from ground (4.5, 1.5), drops west into machine (2.5, 1.5)
    ]));
    apply(setValues([1], { infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } }));
    apply(setValues([8], { recipe: 'iron-gear-wheel' }));
    const read = engine.readLayoutBuild(build, factorio_data);
    if (read.kind !== 'read') throw new Error(JSON.stringify(read));
    return { build, front_num: 6, side_num: 9, ground_num: 10, ground_drop_num: 11, ground_pickup_num: 12 };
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
    page.layout = null;
    localStorage.clear();
    sessionStorage.clear();
    beforeRead = async () => {};
    pageWidth(1280);
});

afterEach(() => {
    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    pageWidth(1024);
});

it('edits every inserter General and Connections field, navigates override head links and entity links, resets overrides, and survives reload', async () => {
    const now = await openBuild(cableBuild());
    const inserters = now().entities.filter(e => e.kind === 'inserter' && e.row !== null);
    const target = inserters[0];
    if (target.kind !== 'inserter') throw new Error('expected inserter');
    await act(async () => { now().select([target.entity_number]); });

    // General tab: Enabled reads "Auto" when unset, Hand size shows calculated value for the inserter's prototype
    expect(inSettings().getByRole('button', { name: /Enabled: Automatic/ })).toBeTruthy();
    const handInput = () => inSettings().getByLabelText('Hand size') as HTMLInputElement;
    expect(handInput().value).toBe(String(target.row!.stack_size));

    // Change Type and Quality
    await chooseSelect(inSettings(), /^Type$/, /Bulk inserter/);
    await chooseSelect(inSettings(), /^Quality$/, /Rare/);
    expect(now().entityOf(target.entity_number)).toMatchObject({ prototype: 'bulk-inserter', quality: 'rare' });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);

    // Hand size override (bulk inserter calculated capacity is 12)
    await act(async () => { fireEvent.change(handInput(), { target: { value: '7' } }); });
    await waitFor(() => expect(inSettings().getByText('Reset to 12')).toBeTruthy(), SLOW);
    expect(now().entityOf(target.entity_number)!.stated).toMatchObject({ override_stack_size: 7 });

    // Enabled override via EnableControlModal -> Always on
    await click(inSettings().getByRole('button', { name: /Enabled: Automatic/ }));
    const dialog = await screen.findByRole('dialog', { name: /Enabled override/ });
    await click(within(dialog).getByLabelText(/Always on/));
    await click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(inSettings().getByRole('button', { name: /Enabled: Always on/ })).toBeTruthy(), SLOW);
    expect(inSettings().getByText('Reset to Automatic')).toBeTruthy();

    // Filters: set an explicit item, switch to Block list, verify saved
    const first_slot = inSettings().getByRole('button', { name: /Filter 1:|Add filter 1/ });
    await click(first_slot);
    await pickFilterItem('copper plate', /^Copper plate$/i);
    await waitFor(() => expect(inSettings().getByRole('button', { name: 'Block list' })).toBeTruthy(), SLOW);
    await click(inSettings().getByRole('button', { name: 'Block list' }));
    expect(now().entityOf(target.entity_number)!.stated).toMatchObject({
        filters: [itemRef('copper-plate')],
        filter_mode: 'blacklist',
    });

    // Switch to Connections tab, then use the header "2 overrides" popover to jump back to Hand size and Enabled
    await click(inSettings().getByRole('tab', { name: 'Connections' }));
    expect(inSettings().getByText('Takes from')).toBeTruthy();
    expect(inSettings().getByText('Drops into')).toBeTruthy();

    await click(inSettings().getByRole('button', { name: '2 overrides' }));
    const overrides_popover = await screen.findByRole('dialog', { name: 'Overrides' });
    await click(within(overrides_popover).getByRole('button', { name: 'Hand size' }));
    await waitFor(() => expect(document.activeElement).toBe(handInput()), SLOW);

    await click(inSettings().getByRole('button', { name: '2 overrides' }));
    const overrides_popover_2 = await screen.findByRole('dialog', { name: 'Overrides' });
    await click(within(overrides_popover_2).getByRole('button', { name: 'Enabled' }));
    await waitFor(() => expect(document.activeElement).toBe(inSettings().getByRole('button', { name: /Enabled: Always on/ })), SLOW);

    // Connections entity link selects target entity and focuses #layout-settings
    await click(inSettings().getByRole('tab', { name: 'Connections' }));
    const drop_row = inSettings().getByText('Drops into').nextElementSibling as HTMLElement;
    const drop_link = within(drop_row).getByRole('button');
    await click(drop_link);
    expect(document.activeElement?.id).toBe('layout-settings');
    expect(now().selected?.entity_number).not.toBe(target.entity_number);

    // Reload page and verify all changes persisted
    const afterReload = await reloadPage();
    const reloaded_target = afterReload().entityOf(target.entity_number)!;
    expect(reloaded_target).toMatchObject({
        prototype: 'bulk-inserter',
        quality: 'rare',
        stated: {
            override_stack_size: 7,
            enable_control: { mode: 'ALWAYS' },
            filters: [itemRef('copper-plate')],
            filter_mode: 'blacklist',
        },
    });

    // Reset both overrides, verify enable_control is omitted (never written as AUTO), and verify resets survive reload
    await act(async () => { afterReload().select([target.entity_number]); });
    await click(inSettings().getByRole('tab', { name: 'General' }));
    await click(inSettings().getByText('Reset to 12'));
    await click(inSettings().getByText('Reset to Automatic'));
    await waitFor(() => expect(inSettings().getByRole('button', { name: /Enabled: Automatic/ })).toBeTruthy(), SLOW);
    const record = recordIn(savedBuild(), target.entity_number);
    expect(record).not.toHaveProperty('override_stack_size');
    expect(record.overrides?.enable_control).toBeUndefined();

    const afterResetReload = await reloadPage();
    const after_reset_entity = afterResetReload().entityOf(target.entity_number)!;
    expect(after_reset_entity.stated).not.toHaveProperty('override_stack_size');
    expect(after_reset_entity.stated).not.toHaveProperty('enable_control');
});

it('copies an enable rule from another inserter and preserves blueprint filter mode across circuit filter edits, clears, restores, and mixed Undo', async () => {
    const base = cableBuild();
    const first_ins = base.entities.find(e => e.kind === 'inserter' && e.use_filters)?.entity_number
        ?? base.entities.find(e => e.kind === 'inserter')!.entity_number;
    // Give the wired inserter a blueprint blacklist on stone (matching import.test.ts circuit-controlled blacklist)
    const blacklisted = setValues([first_ins], {
        use_filters: true,
        filters: [{ index: 1, name: 'stone', quality: 'normal', comparator: '=' }],
        filter_mode: 'blacklist',
    })(base, edit_data);
    if (blacklisted.kind !== 'edited') throw new Error(blacklisted.reason);
    const wired = withCircuits(blacklisted.build, first_ins, ['filters']);
    const now = await openBuild(wired);
    const inserters = now().entities.filter(e => e.kind === 'inserter');
    const [a, b] = inserters;

    // Set a Clocked rule on inserter A
    await act(async () => { now().select([a.entity_number]); });
    await click(inSettings().getByRole('button', { name: /Enabled: Automatic/ }));
    const dialog_a = await screen.findByRole('dialog', { name: /Enabled override/ });
    await click(within(dialog_a).getByLabelText(/Clocked/));
    const start_input = within(dialog_a).getByLabelText(/Start tick, enable window 1/i);
    const end_input = within(dialog_a).getByLabelText(/End tick, enable window 1/i);
    await act(async () => {
        fireEvent.change(start_input, { target: { value: '5' } });
        fireEvent.change(end_input, { target: { value: '15' } });
    });
    await click(within(dialog_a).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(now().entityOf(a.entity_number)!.stated).toMatchObject({
        enable_control: { mode: 'CLOCKED', ranges: [{ start: 5, end: 15 }] },
    }), SLOW);

    // Select inserter B and copy A's rule from the modal (Auto has no rule to replace, so it copies directly)
    await act(async () => { now().select([b.entity_number]); });
    await click(inSettings().getByRole('button', { name: /Enabled: Automatic/ }));
    const dialog_b = await screen.findByRole('dialog', { name: /Enabled override/ });
    await chooseSelect(within(dialog_b), /Copy from/i, new RegExp(a.label!));
    await click(within(dialog_b).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(now().entityOf(b.entity_number)!.stated).toMatchObject({
        enable_control: { mode: 'CLOCKED', ranges: [{ start: 5, end: 15 }] },
    }), SLOW);

    // Circuit-set filters before any edit: blueprint fallback shows stone + Block list, and "Use blueprint filters" is NOT offered yet
    const ordinary_ins = inserters.find(e => e.entity_number !== first_ins)!.entity_number;
    await act(async () => { now().select([first_ins]); });
    expect(inSettings().getByText("A circuit sets this inserter's filters.")).toBeTruthy();
    expect(inSettings().queryByRole('button', { name: 'Use blueprint filters' })).toBeNull();
    expect(inSettings().getByRole('button', { name: 'Block list' }).getAttribute('aria-pressed')).toBe('true');

    // Editing slot 1 states a circuit answer while preserving the blueprint's Block list; "Use blueprint filters" now appears
    const slot = inSettings().getByRole('button', { name: /Filter 1:|Add filter 1/ });
    await click(slot);
    await pickFilterItem('copper cable', /^Copper cable$/i);
    expect(inserterOf(now(), first_ins).stated).toMatchObject({ filters: [itemRef('copper-cable')], filter_mode: 'blacklist' });
    expect(inSettings().getByRole('button', { name: 'Use blueprint filters' })).toBeTruthy();

    // Clearing via "Clear filters" states [] without deleting the blueprint's Block list
    await click(inSettings().getByRole('button', { name: 'Clear filters' }));
    expect(inserterOf(now(), first_ins).stated).toMatchObject({ filters: [], filter_mode: 'blacklist' });
    expect(inSettings().getByText('No filter (set by hand)')).toBeTruthy();

    // Reload: cleared circuit filter stays [] and blueprint Block list stays preserved
    const afterCircuitReload = await reloadPage();
    expect(inserterOf(afterCircuitReload(), first_ins).stated).toMatchObject({ filters: [], filter_mode: 'blacklist' });
    await act(async () => { afterCircuitReload().select([first_ins]); });
    expect(inSettings().getByText('No filter (set by hand)')).toBeTruthy();

    // "Use blueprint filters" takes back [] and restores stone WITH Block list still intact, and disappears
    await click(inSettings().getByRole('button', { name: 'Use blueprint filters' }));
    expect(inserterOf(afterCircuitReload(), first_ins).stated).toMatchObject({ filters: [itemRef('stone')], filter_mode: 'blacklist' });
    expect(inSettings().queryByRole('button', { name: 'Use blueprint filters' })).toBeNull();
    expect(inSettings().getByRole('button', { name: 'Block list' }).getAttribute('aria-pressed')).toBe('true');

    // Reload after restore: stone + Block list persist
    const afterRestoreReload = await reloadPage();
    expect(inserterOf(afterRestoreReload(), first_ins).stated).toMatchObject({ filters: [itemRef('stone')], filter_mode: 'blacklist' });

    // Removing the last filter slot directly also states [] while preserving Block list, and restore brings back stone + Block list
    await act(async () => { afterRestoreReload().select([first_ins]); });
    await click(inSettings().getByRole('button', { name: /Filter 1:/ }));
    const clear_picker = await screen.findByRole('dialog', { name: /Choose an inserter filter/ });
    await click(within(clear_picker).getByRole('button', { name: 'Clear slot' }));
    expect(inserterOf(afterRestoreReload(), first_ins).stated).toMatchObject({ filters: [], filter_mode: 'blacklist' });
    await click(inSettings().getByRole('button', { name: 'Use blueprint filters' }));
    expect(inserterOf(afterRestoreReload(), first_ins).stated).toMatchObject({ filters: [itemRef('stone')], filter_mode: 'blacklist' });

    // Mixed selection (ordinary blacklist + circuit-filtered blacklist): clearing in one step clears ordinary's filters+mode,
    // sets wired to [] while keeping its blueprint Block list, and 1 Undo restores both
    await act(async () => {
        afterRestoreReload().edit(editInOneStep([
            setValues([ordinary_ins], { use_filters: true, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' }], filter_mode: 'blacklist' }),
            setEntityAdditions([first_ins], { filters: [itemRef('copper-cable')] }),
        ]));
    });
    await act(async () => { afterRestoreReload().select([ordinary_ins, first_ins]); });
    await click(inSettings().getByRole('button', { name: 'Clear filters for 2' }));
    expect(inserterOf(afterRestoreReload(), ordinary_ins).stated).not.toHaveProperty('filters');
    expect(inserterOf(afterRestoreReload(), ordinary_ins).stated).not.toHaveProperty('filter_mode');
    expect(inserterOf(afterRestoreReload(), first_ins).stated).toMatchObject({ filters: [], filter_mode: 'blacklist' });
    await act(async () => { afterRestoreReload().undo(); });
    expect(inserterOf(afterRestoreReload(), ordinary_ins).stated).toMatchObject({ filters: [itemRef('iron-plate')], filter_mode: 'blacklist' });
    expect(inserterOf(afterRestoreReload(), first_ins).stated).toMatchObject({ filters: [itemRef('copper-cable')], filter_mode: 'blacklist' });
});

it('edits many inserters at once with one Undo each, shows differing values without overwriting, and offers keeping only inserters in a mixed selection', async () => {
    const now = await openBuild(cableBuild());
    const inserters = now().entities.filter(e => e.kind === 'inserter');
    const machine = now().entities.find(e => e.kind === 'machine')!;
    const [a, b] = inserters;

    // Give A and B different hand sizes, filters, and rules
    await act(async () => {
        now().edit(editInOneStep([
            setValues([a.entity_number], { override_stack_size: 4, use_filters: true, filters: [{ index: 1, name: 'copper-plate', quality: 'normal', comparator: '=' }] }),
            setEntityAdditions([a.entity_number], { enable_control: { mode: 'ALWAYS' } }),
            setValues([b.entity_number], { override_stack_size: 9, use_filters: undefined, filters: undefined }),
        ]));
    });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);

    // Mixed selection (machine + 2 inserters): settings stay closed, PictureFoot offers keeping only the 2 inserters
    await act(async () => { now().select([machine.entity_number, a.entity_number, b.entity_number]); });
    expect(document.getElementById('layout-settings')).toBeNull();
    const keep_btn = within(editorRoot()).getByRole('button', { name: 'Keep only the 2 inserters' });
    await click(keep_btn);

    // Now only the 2 inserters are selected, multi-inserter settings is open and focused
    expect([...now().selection].sort((x, y) => x - y)).toEqual([a.entity_number, b.entity_number].sort((x, y) => x - y));
    expect(document.activeElement?.id).toBe('layout-settings');
    expect(inSettings().getByRole('heading', { name: '2 inserters' })).toBeTruthy();

    // Differing values show "Different values" and screen-reader labels state how many inserters each field changes
    const hand = inSettings().getByLabelText('Hand size for 2 inserters') as HTMLInputElement;
    expect(hand.value).toBe('');
    expect(hand.placeholder).toBe('Different values');
    expect(inSettings().getByRole('button', { name: /Enabled for 2 inserters: Different values/ })).toBeTruthy();
    expect(inSettings().getByRole('group', { name: 'Inserter filter slots for 2 inserters' })).toBeTruthy();

    // Change hand size for both -> 1 Undo restores 4 and 9
    await act(async () => { fireEvent.change(hand, { target: { value: '6' } }); });
    expect(now().entityOf(a.entity_number)!.stated).toMatchObject({ override_stack_size: 6 });
    expect(now().entityOf(b.entity_number)!.stated).toMatchObject({ override_stack_size: 6 });
    await act(async () => { now().undo(); });
    expect(now().entityOf(a.entity_number)!.stated).toMatchObject({ override_stack_size: 4 });
    expect(now().entityOf(b.entity_number)!.stated).toMatchObject({ override_stack_size: 9 });

    // Change filters for both -> 1 Undo restores A's copper-plate and B's automatic filters
    await click(inSettings().getByRole('button', { name: 'Add filter 1' }));
    await pickFilterItem('iron plate', /^Iron plate$/i);
    expect(now().entityOf(a.entity_number)!.stated).toMatchObject({ filters: [itemRef('iron-plate')] });
    expect(now().entityOf(b.entity_number)!.stated).toMatchObject({ filters: [itemRef('iron-plate')] });
    await act(async () => { now().undo(); });
    expect(now().entityOf(a.entity_number)!.stated).toMatchObject({ filters: [itemRef('copper-plate')] });
    expect(now().entityOf(b.entity_number)!.stated).not.toHaveProperty('filters');

    // Bulk filter edit preserves Block list when both inserters already block different items, and 1 Undo restores both
    await act(async () => {
        now().edit(editInOneStep([
            setValues([a.entity_number], { use_filters: true, filters: [{ index: 1, name: 'copper-plate', quality: 'normal', comparator: '=' }], filter_mode: 'blacklist' }),
            setValues([b.entity_number], { use_filters: true, filters: [{ index: 1, name: 'iron-gear-wheel', quality: 'normal', comparator: '=' }], filter_mode: 'blacklist' }),
        ]));
    });
    expect(inSettings().getByRole('button', { name: 'Block list' }).getAttribute('aria-pressed')).toBe('true');
    await click(inSettings().getByRole('button', { name: 'Add filter 1' }));
    await pickFilterItem('iron plate', /^Iron plate$/i);
    expect(now().entityOf(a.entity_number)!.stated).toMatchObject({ filters: [itemRef('iron-plate')], filter_mode: 'blacklist' });
    expect(now().entityOf(b.entity_number)!.stated).toMatchObject({ filters: [itemRef('iron-plate')], filter_mode: 'blacklist' });
    await act(async () => { now().undo(); });
    expect(now().entityOf(a.entity_number)!.stated).toMatchObject({ filters: [itemRef('copper-plate')], filter_mode: 'blacklist' });
    expect(now().entityOf(b.entity_number)!.stated).toMatchObject({ filters: [itemRef('iron-gear-wheel')], filter_mode: 'blacklist' });

    // Change rule for both -> 1 Undo restores A's ALWAYS and B's Auto
    await click(inSettings().getByRole('button', { name: /Enabled for 2 inserters: Different values/ }));
    const dialog = await screen.findByRole('dialog', { name: /Enabled override/ });
    await click(within(dialog).getByLabelText(/Always on/));
    await click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(now().entityOf(a.entity_number)!.stated).toMatchObject({ enable_control: { mode: 'ALWAYS' } });
    expect(now().entityOf(b.entity_number)!.stated).toMatchObject({ enable_control: { mode: 'ALWAYS' } });
    await act(async () => { now().undo(); });
    expect(now().entityOf(a.entity_number)!.stated).toMatchObject({ enable_control: { mode: 'ALWAYS' } });
    expect(now().entityOf(b.entity_number)!.stated).not.toHaveProperty('enable_control');

    // Two quick edits in a row before a read finishes both stay; tryEdit changes nothing; removed entity is refused
    let release!: () => void;
    beforeRead = () => new Promise<void>(resolve => { release = resolve; });
    await act(async () => {
        now().edit(setValues([a.entity_number, b.entity_number], { quality: 'epic' }));
        now().edit(setValues([a.entity_number, b.entity_number], { override_stack_size: 10 }));
    });
    expect(now().entityOf(a.entity_number)).toMatchObject({ quality: 'epic', stated: { override_stack_size: 10 } });
    expect(now().entityOf(b.entity_number)).toMatchObject({ quality: 'epic', stated: { override_stack_size: 10 } });
    const preview = now().tryEdit(setValues([a.entity_number], { override_stack_size: 2 }));
    expect(preview?.kind).toBe('edited');
    expect(now().entityOf(a.entity_number)!.stated).toMatchObject({ override_stack_size: 10 });
    release();
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);

    // Removed entity is never written
    await act(async () => { now().edit(removeEntities([b.entity_number])); });
    let refused_outcome: ReturnType<Editor['edit']> = null;
    await act(async () => { refused_outcome = now().edit(setValues([b.entity_number], { override_stack_size: 5 })); });
    expect(refused_outcome).toMatchObject({ kind: 'refused', code: 'no-entity' });
});

it('keeps unfinished hand size text when a read comes back and when another entity is selected', async () => {
    const now = await openBuild(cableBuild());
    const inserter = now().entities.find(e => e.kind === 'inserter')!;
    const machine = now().entities.find(e => e.kind === 'machine')!;
    await act(async () => { now().select([inserter.entity_number]); });

    let release!: () => void;
    beforeRead = () => new Promise<void>(resolve => { release = resolve; });
    // Trigger a background read via another field, then type invalid unfinished text in Hand size
    await act(async () => { now().edit(setValues([inserter.entity_number], { quality: 'uncommon' })); });
    expect(inSettings().getByText('Updating…')).toBeTruthy();

    const hand = () => inSettings().getByLabelText('Hand size') as HTMLInputElement;
    await act(async () => { fireEvent.change(hand(), { target: { value: '2.5' } }); });
    expect(hand().value).toBe('2.5');
    expect(inSettings().getByText('Enter a whole number of 1 or more.')).toBeTruthy();
    expect(now().entityOf(inserter.entity_number)!.stated).not.toHaveProperty('override_stack_size');

    // Release the worker read: unfinished text stays
    release();
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(hand().value).toBe('2.5');

    // Select another entity and return: unfinished text still stays
    await act(async () => { now().select([machine.entity_number]); });
    await act(async () => { now().select([inserter.entity_number]); });
    expect(hand().value).toBe('2.5');

    // Finishing with a valid whole number commits and clears the problem
    await act(async () => { fireEvent.change(hand(), { target: { value: '5' } }); });
    expect(hand().value).toBe('5');
    expect(now().entityOf(inserter.entity_number)!.stated).toMatchObject({ override_stack_size: 5 });
});

it('handles front-end supply on single and partial multi-selections, surfaces unused values with Remove, ground endpoints, List, and read-only Diagram', async () => {
    const { build, front_num, side_num, ground_num, ground_drop_num, ground_pickup_num } = frontAndGroundBuild();
    const now = await openBuild(build);

    // Front-pickup inserter: Connections shows Front-end supply and persists edit
    await act(async () => { now().select([front_num]); });
    await click(inSettings().getByRole('tab', { name: 'Connections' }));
    await chooseSelect(inSettings(), /^Front-end supply$/, 'Under-fed and moving');
    expect(now().entityOf(front_num)!.stated).toMatchObject({ front_end_supply: 'moving' });

    // Multi-selection of 1 front pickup + 1 side pickup: Front-end supply applies ONLY to the 1 front pickup
    await act(async () => { now().select([front_num, side_num]); });
    expect(inSettings().getByText('Applies to 1 of 2 selected inserters (front pickups only).')).toBeTruthy();
    await chooseSelect(inSettings(), 'Front-end supply for 1 of 2 inserters', 'Draining');
    expect(now().entityOf(front_num)!.stated).toMatchObject({ front_end_supply: 'drained' });
    expect(now().entityOf(side_num)!.stated).not.toHaveProperty('front_end_supply');
    await act(async () => { now().undo(); });
    expect(now().entityOf(front_num)!.stated).toMatchObject({ front_end_supply: 'moving' });

    // Unused stated front_end_supply on a non-front pickup stays saved, shows "Not used by this inserter." and can be removed
    await act(async () => { now().edit(setEntityAdditions([side_num], { front_end_supply: 'kept_fed' })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now().select([side_num]); });
    expect(inSettings().getByText(/Not used by this inserter\./)).toBeTruthy();
    await click(inSettings().getByRole('button', { name: 'Remove' }));
    expect(now().entityOf(side_num)!.stated).not.toHaveProperty('front_end_supply');

    // Reload: both front-end supply edit ('moving') and unused removal persist across reload
    const afterSupplyReload = await reloadPage();
    expect(afterSupplyReload().entityOf(front_num)!.stated).toMatchObject({ front_end_supply: 'moving' });
    expect(afterSupplyReload().entityOf(side_num)!.stated).not.toHaveProperty('front_end_supply');

    // Ground-drop inserter: Connections shows linked Takes from (Machine 1) and Drops into (Ground)
    await act(async () => { afterSupplyReload().select([ground_drop_num]); });
    await click(inSettings().getByRole('tab', { name: 'Connections' }));
    const drop_takes_row = inSettings().getByText('Takes from').nextElementSibling as HTMLElement;
    expect(within(drop_takes_row).getByRole('button', { name: /Machine 1/ })).toBeTruthy();
    expect((inSettings().getByText('Drops into').nextElementSibling as HTMLElement).textContent).toBe('Ground');
    await click(within(drop_takes_row).getByRole('button', { name: /Machine 1/ }));
    expect(document.activeElement?.id).toBe('layout-settings');
    expect(afterSupplyReload().selected?.kind).toBe('machine');

    // Ground-pickup inserter: Connections shows Takes from (Ground) and linked Drops into (Machine 1)
    await act(async () => { afterSupplyReload().select([ground_pickup_num]); });
    await click(inSettings().getByRole('tab', { name: 'Connections' }));
    expect((inSettings().getByText('Takes from').nextElementSibling as HTMLElement).textContent).toBe('Ground');
    const pickup_drops_row = inSettings().getByText('Drops into').nextElementSibling as HTMLElement;
    await click(within(pickup_drops_row).getByRole('button', { name: /Machine 1/ }));
    expect(document.activeElement?.id).toBe('layout-settings');
    expect(afterSupplyReload().selected?.kind).toBe('machine');

    // Both-ground inserter: Connections shows Ground on both ends and General stays editable
    await act(async () => { afterSupplyReload().select([ground_num]); });
    await click(inSettings().getByRole('tab', { name: 'Connections' }));
    expect((inSettings().getByText('Takes from').nextElementSibling as HTMLElement).textContent).toBe('Ground');
    expect((inSettings().getByText('Drops into').nextElementSibling as HTMLElement).textContent).toBe('Ground');
    expect(inSettings().getByText(/Left out of the clock\./)).toBeTruthy();
    await click(inSettings().getByRole('tab', { name: 'General' }));
    await chooseSelect(inSettings(), /^Quality$/, /Epic/);
    expect(afterSupplyReload().entityOf(ground_num)).toMatchObject({ quality: 'epic' });

    // List view renders multi-inserter settings below the picture and Diagram renders LookOnly read-only
    await act(async () => { afterSupplyReload().select([front_num, side_num]); });
    await clickView('List');
    expect(inSettings().getByRole('heading', { name: '2 inserters' })).toBeTruthy();
    await clickView('Diagram');
    const look_only = document.getElementById('layout-settings')?.querySelector('[data-look-only]');
    expect(look_only).not.toBeNull();
    expect(look_only?.hasAttribute('inert')).toBe(true);
});

type FilterCaseKey = 'ord_allow' | 'ord_block' | 'wired_ans_allow' | 'wired_ans_block' | 'wired_clr_allow' | 'wired_clr_block';

/** Builds a small layout with all 6 filter-mode combinations: ordinary, wired+answered, wired+cleared × allow/block list. */
function sixFilterInsertersBuild(): { build: LayoutBuild; ids: Record<FilterCaseKey, number> } {
    const at = (name: string, x: number, y: number, more: Partial<NewEntity> = {}): NewEntity => ({ name, position: { x, y }, ...more });
    let build = emptyLayoutForm(inputs.research)._layout!.build;
    const apply = (edit: ReturnType<typeof placeEntities> | ReturnType<typeof setValues> | ReturnType<typeof setEntityAdditions>) => {
        const outcome = edit(build, edit_data);
        if (outcome.kind !== 'edited') throw new Error(outcome.reason);
        build = outcome.build;
    };
    // 6 pairs of infinity-chest -> stack-inserter -> steel-chest so every inserter is active and independent
    const xs = [0, 4, 8, 12, 16, 20];
    apply(placeEntities([
        ...xs.flatMap(x => [
            at('infinity-chest', x + 0.5, 0.5),
            at('stack-inserter', x + 0.5, 1.5, { direction: 0 }),
            at('steel-chest', x + 0.5, 2.5),
        ]),
        at('assembling-machine-3', 30.5, 1.5),
    ]));
    const chest_nums = xs.map((_, index) => index * 3 + 1);
    const ins_nums = xs.map((_, index) => index * 3 + 2);
    apply(setValues(chest_nums, {
        infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false },
    }));
    const ids: Record<FilterCaseKey, number> = {
        ord_allow: ins_nums[0],
        ord_block: ins_nums[1],
        wired_ans_allow: ins_nums[2],
        wired_ans_block: ins_nums[3],
        wired_clr_allow: ins_nums[4],
        wired_clr_block: ins_nums[5],
    };
    const row = (name: string) => [{ index: 1, name, quality: 'normal', comparator: '=' }];
    apply(setValues([ids.ord_allow], { use_filters: true, filters: row('iron-plate') }));
    apply(setValues([ids.ord_block], { use_filters: true, filters: row('iron-plate'), filter_mode: 'blacklist' }));
    apply(setValues([ids.wired_ans_allow, ids.wired_clr_allow], { use_filters: true, filters: row('stone') }));
    apply(setValues([ids.wired_ans_block, ids.wired_clr_block], { use_filters: true, filters: row('stone'), filter_mode: 'blacklist' }));
    for (const num of [ids.wired_ans_allow, ids.wired_ans_block, ids.wired_clr_allow, ids.wired_clr_block]) {
        build = withCircuits(build, num, ['filters']);
    }
    apply(setEntityAdditions([ids.wired_ans_allow, ids.wired_ans_block], { filters: [itemRef('copper-plate')] }));
    apply(setEntityAdditions([ids.wired_clr_allow, ids.wired_clr_block], { filters: [] }));
    return { build, ids };
}

const SINGLE_FILTER_CASES: readonly {
    label: string;
    key: FilterCaseKey;
    wired: boolean;
    initial_filters: readonly ReturnType<typeof itemRef>[];
    expected_mode: 'blacklist' | undefined;
}[] = [
    { label: 'ordinary allow list', key: 'ord_allow', wired: false, initial_filters: [itemRef('iron-plate')], expected_mode: undefined },
    { label: 'ordinary block list', key: 'ord_block', wired: false, initial_filters: [itemRef('iron-plate')], expected_mode: 'blacklist' },
    { label: 'wired stated allow list', key: 'wired_ans_allow', wired: true, initial_filters: [itemRef('copper-plate')], expected_mode: undefined },
    { label: 'wired stated block list', key: 'wired_ans_block', wired: true, initial_filters: [itemRef('copper-plate')], expected_mode: 'blacklist' },
    { label: 'wired cleared allow list', key: 'wired_clr_allow', wired: true, initial_filters: [], expected_mode: undefined },
    { label: 'wired cleared block list', key: 'wired_clr_block', wired: true, initial_filters: [], expected_mode: 'blacklist' },
];

it.each(SINGLE_FILTER_CASES)('keeps filter_mode unchanged on single item add and remove with one Undo ($label)', async ({ key, wired, initial_filters, expected_mode }) => {
    const { build, ids } = sixFilterInsertersBuild();
    const now = await openBuild(build);
    const num = ids[key];
    await act(async () => { now().select([num]); });

    // Add an item into the next free slot -> mode stays unchanged, 1 Undo restores initial filters and mode
    const next_slot = initial_filters.length + 1;
    await click(inSettings().getByRole('button', { name: `Add filter ${next_slot}` }));
    await pickFilterItem('iron gear wheel', /^Iron gear wheel$/i);
    expect(inserterOf(now(), num).stated.filters).toEqual([...initial_filters, itemRef('iron-gear-wheel')]);
    expect(inserterOf(now(), num).stated.filter_mode).toBe(expected_mode);

    await act(async () => { now().undo(); });
    expect(inserterOf(now(), num).stated.filters).toEqual(initial_filters);
    expect(inserterOf(now(), num).stated.filter_mode).toBe(expected_mode);

    // Prepare 2 items, then remove slot 2 -> mode stays unchanged, 1 Undo restores both items and mode
    await click(inSettings().getByRole('button', { name: `Add filter ${next_slot}` }));
    await pickFilterItem('iron gear wheel', /^Iron gear wheel$/i);
    if (initial_filters.length === 0) {
        await click(inSettings().getByRole('button', { name: 'Add filter 2' }));
        await pickFilterItem('copper cable', /^Copper cable$/i);
    }
    const two_items = inserterOf(now(), num).stated.filters!;
    expect(two_items).toHaveLength(2);
    await click(inSettings().getByRole('button', { name: /Filter 2:/ }));
    const picker = await screen.findByRole('dialog', { name: /Choose an inserter filter/ });
    await click(within(picker).getByRole('button', { name: 'Clear slot' }));
    expect(inserterOf(now(), num).stated.filters).toEqual([two_items[0]]);
    expect(inserterOf(now(), num).stated.filter_mode).toBe(expected_mode);

    await act(async () => { now().undo(); });
    expect(inserterOf(now(), num).stated.filters).toEqual(two_items);
    expect(inserterOf(now(), num).stated.filter_mode).toBe(expected_mode);

    // Removing the last filter slot on a wired inserter keeps filter_mode intact too
    if (wired) {
        await act(async () => { now().undo(); });
        await click(inSettings().getByRole('button', { name: /Filter 1:/ }));
        const last_picker = await screen.findByRole('dialog', { name: /Choose an inserter filter/ });
        await click(within(last_picker).getByRole('button', { name: 'Clear slot' }));
        expect(inserterOf(now(), num).stated.filters).toEqual([]);
        expect(inserterOf(now(), num).stated.filter_mode).toBe(expected_mode);
        await act(async () => { now().undo(); });
        expect(inserterOf(now(), num).stated.filter_mode).toBe(expected_mode);
    }
});

it('keeps every filter_mode unchanged in a 6-way mixed selection for add/remove with one Undo, surfaces differing modes, and persists restored modes across reload', async () => {
    const { build, ids } = sixFilterInsertersBuild();
    const now = await openBuild(build);
    const all_ids = SINGLE_FILTER_CASES.map(({ key }) => ids[key]);
    const expectedModes = () => SINGLE_FILTER_CASES.map(({ expected_mode }) => expected_mode);
    const actualModes = (editor: Editor) => all_ids.map(num => inserterOf(editor, num).stated.filter_mode);

    await act(async () => { now().select(all_ids); });

    // Bulk Add slot 1 across all 6: every inserter gets iron-gear-wheel and keeps its own filter_mode
    await click(inSettings().getByRole('button', { name: 'Add filter 1' }));
    await pickFilterItem('iron gear wheel', /^Iron gear wheel$/i);
    for (const num of all_ids) expect(inserterOf(now(), num).stated.filters).toEqual([itemRef('iron-gear-wheel')]);
    expect(actualModes(now())).toEqual(expectedModes());

    // Differing modes are explicitly stated beside the shared item, and neither Allow nor Block list is pressed
    expect(inSettings().getByText(/Different values: Allow list and Block list/i)).toBeTruthy();
    expect(inSettings().getByRole('button', { name: 'Allow list' }).getAttribute('aria-pressed')).toBe('false');
    expect(inSettings().getByRole('button', { name: 'Block list' }).getAttribute('aria-pressed')).toBe('false');

    // 1 Undo restores all 6 distinct initial filter lists and modes
    await act(async () => { now().undo(); });
    for (const { key, initial_filters, expected_mode } of SINGLE_FILTER_CASES) {
        expect(inserterOf(now(), ids[key]).stated.filters).toEqual(initial_filters);
        expect(inserterOf(now(), ids[key]).stated.filter_mode).toBe(expected_mode);
    }

    // Bulk Add slot 1 + Add slot 2 + Remove slot 2: every mode stays unchanged across add & remove, and 1 Undo restores both items
    await click(inSettings().getByRole('button', { name: 'Add filter 1' }));
    await pickFilterItem('iron gear wheel', /^Iron gear wheel$/i);
    await click(inSettings().getByRole('button', { name: 'Add filter 2' }));
    await pickFilterItem('copper cable', /^Copper cable$/i);
    expect(actualModes(now())).toEqual(expectedModes());

    await click(inSettings().getByRole('button', { name: /Filter 2:/ }));
    const remove_picker = await screen.findByRole('dialog', { name: /Choose an inserter filter/ });
    await click(within(remove_picker).getByRole('button', { name: 'Clear slot' }));
    for (const num of all_ids) expect(inserterOf(now(), num).stated.filters).toEqual([itemRef('iron-gear-wheel')]);
    expect(actualModes(now())).toEqual(expectedModes());
    await act(async () => { now().undo(); });
    for (const num of all_ids) expect(inserterOf(now(), num).stated.filters).toEqual([itemRef('iron-gear-wheel'), itemRef('copper-cable')]);
    expect(actualModes(now())).toEqual(expectedModes());

    // Choosing Block list sets all 6 (clearing the mixed-mode notice); 1 Undo restores mixed modes; Allow list sets all 6
    await click(inSettings().getByRole('button', { name: 'Block list' }));
    expect(actualModes(now())).toEqual(all_ids.map(() => 'blacklist'));
    expect(inSettings().queryByText(/Different values: Allow list and Block list/i)).toBeNull();
    await act(async () => { now().undo(); });
    expect(actualModes(now())).toEqual(expectedModes());

    await click(inSettings().getByRole('button', { name: 'Allow list' }));
    expect(actualModes(now())).toEqual(all_ids.map(() => undefined));
    await act(async () => { now().undo(); });
    expect(actualModes(now())).toEqual(expectedModes());

    // Clear all 6 -> choose iron-plate in slot 1 -> restore blueprint filters for the 4 wired inserters -> wired block lists stay blacklist after reload
    await click(inSettings().getByRole('button', { name: 'Clear filters for 6' }));
    await click(inSettings().getByRole('button', { name: 'Add filter 1' }));
    await pickFilterItem('iron plate', /^Iron plate$/i);
    expect(inserterOf(now(), ids.wired_ans_block).stated.filter_mode).toBe('blacklist');
    expect(inserterOf(now(), ids.wired_clr_block).stated.filter_mode).toBe('blacklist');
    await click(inSettings().getByRole('button', { name: 'Use blueprint filters for 4' }));
    expect(inserterOf(now(), ids.wired_ans_block).stated).toMatchObject({ filters: [itemRef('stone')], filter_mode: 'blacklist' });
    expect(inserterOf(now(), ids.wired_clr_block).stated).toMatchObject({ filters: [itemRef('stone')], filter_mode: 'blacklist' });

    const afterReload = await reloadPage();
    expect(inserterOf(afterReload(), ids.wired_ans_block).stated).toMatchObject({ filters: [itemRef('stone')], filter_mode: 'blacklist' });
    expect(inserterOf(afterReload(), ids.wired_clr_block).stated).toMatchObject({ filters: [itemRef('stone')], filter_mode: 'blacklist' });
});

it('resets an emptied Hand size back to calculated on blur for one and many in one Undo step while keeping empty text focused across reads', async () => {
    const now = await openBuild(cableBuild());
    const inserters = now().entities.filter(e => e.kind === 'inserter' && e.row !== null);
    const [a, b] = inserters;
    // Use stack-inserters (capacity 16) so Backspace twice goes 16 -> 1 -> ""
    await act(async () => { now().edit(setValues([a.entity_number, b.entity_number], { name: 'stack-inserter' })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now().select([a.entity_number]); });

    const hand = () => inSettings().getByLabelText(/^Hand size/) as HTMLInputElement;
    expect(hand().value).toBe('16');
    expect(inserterOf(now(), a.entity_number).stated).not.toHaveProperty('override_stack_size');

    // Backspace twice: 16 -> 1 -> "", hold a background read while focused, confirm "" stays while focused
    let release!: () => void;
    beforeRead = () => new Promise<void>(resolve => { release = resolve; });
    await act(async () => {
        hand().focus();
        fireEvent.change(hand(), { target: { value: '1' } });
        fireEvent.change(hand(), { target: { value: '' } });
    });
    expect(hand().value).toBe('');
    release();
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(hand().value).toBe('');

    // Leaving the emptied field resets to calculated (no hidden override of 1)
    await act(async () => { fireEvent.blur(hand()); });
    expect(inserterOf(now(), a.entity_number).stated).not.toHaveProperty('override_stack_size');
    expect(hand().value).toBe('16');

    // Clearing an existing override (8 -> "") and leaving resets it in one Undo step
    await act(async () => {
        hand().focus();
        fireEvent.change(hand(), { target: { value: '8' } });
        fireEvent.blur(hand());
    });
    expect(inserterOf(now(), a.entity_number).stated).toMatchObject({ override_stack_size: 8 });
    await act(async () => {
        hand().focus();
        fireEvent.change(hand(), { target: { value: '' } });
        fireEvent.blur(hand());
    });
    expect(inserterOf(now(), a.entity_number).stated).not.toHaveProperty('override_stack_size');
    expect(hand().value).toBe('16');
    await act(async () => { now().undo(); });
    expect(inserterOf(now(), a.entity_number).stated).toMatchObject({ override_stack_size: 8 });

    // Multi-inserter: differing overrides (4 and 9) cleared to "" and left reset both in one Undo step
    await act(async () => {
        now().edit(editInOneStep([
            setValues([a.entity_number], { override_stack_size: 4 }),
            setValues([b.entity_number], { override_stack_size: 9 }),
        ]));
    });
    await act(async () => { now().select([a.entity_number, b.entity_number]); });
    await act(async () => {
        hand().focus();
        fireEvent.change(hand(), { target: { value: '1' } });
        fireEvent.change(hand(), { target: { value: '' } });
        fireEvent.blur(hand());
    });
    expect(inserterOf(now(), a.entity_number).stated).not.toHaveProperty('override_stack_size');
    expect(inserterOf(now(), b.entity_number).stated).not.toHaveProperty('override_stack_size');
    await act(async () => { now().undo(); });
    expect(inserterOf(now(), a.entity_number).stated).toMatchObject({ override_stack_size: 4 });
    expect(inserterOf(now(), b.entity_number).stated).toMatchObject({ override_stack_size: 9 });
});

it('shows which hand size counts from the read when an override exceeds capacity and hides it within the limit', async () => {
    const now = await openBuild(cableBuild());
    const target = now().entities.find(e => e.kind === 'inserter' && e.row !== null)!;
    await act(async () => { now().edit(setValues([target.entity_number], { name: 'stack-inserter' })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now().select([target.entity_number]); });

    const hand = () => inSettings().getByLabelText('Hand size') as HTMLInputElement;
    // Set explicit override 16 on stack inserter (within capacity 16 -> no capped note)
    await act(async () => {
        fireEvent.change(hand(), { target: { value: '15' } });
        fireEvent.change(hand(), { target: { value: '16' } });
        fireEvent.blur(hand());
    });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(document.getElementById('layout-settings')?.querySelector('[data-capped-hand-size]')).toBeNull();

    // Switch Type to Inserter (capacity 4): saved value stays 16, and beside the field stands that 4 counts
    await chooseSelect(inSettings(), /^Type$/, /^Inserter$/);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await waitFor(() => expect(inserterOf(now(), target.entity_number).row?.stack_size).toBe(4), SLOW);
    expect(inserterOf(now(), target.entity_number).stated).toMatchObject({ override_stack_size: 16 });
    expect(hand().value).toBe('16');
    const capped = document.getElementById('layout-settings')?.querySelector('[data-capped-hand-size]');
    expect(capped?.textContent).toMatch(/4/);

    // Lowering override to 4 (within limit): note disappears
    await act(async () => {
        fireEvent.change(hand(), { target: { value: '4' } });
        fireEvent.blur(hand());
    });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(document.getElementById('layout-settings')?.querySelector('[data-capped-hand-size]')).toBeNull();
});

it('sends one layout-read per edit and zero when moving the picture camera on single or multi overridden inserters', async () => {
    let layout_reads = 0;
    const prev = beforeRead;
    beforeRead = async () => {
        layout_reads += 1;
        await prev();
    };
    try {
        const now = await openBuild(cableBuild());
        const inserters = now().entities.filter(e => e.kind === 'inserter' && e.row !== null);
        const [a, b] = inserters;

        // Single overridden inserter: one edit sends exactly one layout-read (no second read for calculated values)
        await act(async () => { now().select([a.entity_number]); });
        await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
        const before_edit = layout_reads;
        await act(async () => { now().edit(setValues([a.entity_number], { override_stack_size: 8 })); });
        await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
        expect(layout_reads - before_edit).toBe(1);
        for (const x of [10, 20, 30]) await act(async () => { now().setCamera({ x, y: 5, zoom: 1 }); });
        expect(layout_reads - before_edit).toBe(1);

        // Multi overridden inserters: camera moves send zero layout-reads
        await act(async () => { now().select([a.entity_number, b.entity_number]); });
        await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
        const before_many = layout_reads;
        for (const x of [40, 50, 60]) await act(async () => { now().setCamera({ x, y: 5, zoom: 1 }); });
        expect(layout_reads).toBe(before_many);
    } finally {
        beforeRead = prev;
    }
});

it('deletes stale hand-size drafts on base change, entity removal, and opening another build', async () => {
    const now = await openBuild(cableBuild());
    const inserters = now().entities.filter(e => e.kind === 'inserter' && e.row !== null);
    const [a, b] = inserters;
    const expected_hand = String(inserterOf(now(), a.entity_number).row!.stack_size);
    const hand = () => inSettings().getByLabelText(/^Hand size/) as HTMLInputElement;

    // 1. Type "2.5" in A -> set 3 on [A, B] -> Undo -> select A: "2.5" must NOT come back
    await act(async () => { now().select([a.entity_number]); });
    await act(async () => { fireEvent.change(hand(), { target: { value: '2.5' } }); });
    expect(hand().value).toBe('2.5');
    await act(async () => { now().select([a.entity_number, b.entity_number]); });
    await act(async () => {
        fireEvent.change(hand(), { target: { value: '3' } });
        fireEvent.blur(hand());
    });
    await act(async () => { now().undo(); });
    await act(async () => { now().select([a.entity_number]); });
    expect(hand().value).toBe(expected_hand);

    // 2. Place a fresh trailing inserter, type "2.5", remove it, place a new inserter getting the same number: "2.5" must NOT show
    await act(async () => { now().edit(placeEntities([{ name: 'stack-inserter', position: { x: 25.5, y: 25.5 }, direction: 0 }])); });
    const placed_num = Math.max(...now().entities.map(e => e.entity_number));
    await act(async () => { now().select([placed_num]); });
    await act(async () => { fireEvent.change(hand(), { target: { value: '2.5' } }); });
    expect(hand().value).toBe('2.5');
    await act(async () => { now().edit(removeEntities([placed_num])); });
    await act(async () => { now().edit(placeEntities([{ name: 'stack-inserter', position: { x: 27.5, y: 25.5 }, direction: 0 }])); });
    const replacement_num = Math.max(...now().entities.map(e => e.entity_number));
    expect(replacement_num).toBe(placed_num);
    await act(async () => { now().select([replacement_num]); });
    expect(hand().value).not.toBe('2.5');

    // 3. Type "2.5" in A, then open another build with the same entity number: "2.5" must NOT show
    await act(async () => { now().select([a.entity_number]); });
    await act(async () => { fireEvent.change(hand(), { target: { value: '2.5' } }); });
    expect(hand().value).toBe('2.5');
    const second_build = cableBuild();
    const { format, ...rest } = second_build;
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => {
        fireEvent.change(input, { target: { files: [new File([JSON.stringify({ format, name: 'Second build', ...rest })], 'second.json')] } });
    });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now().select([a.entity_number]); });
    expect(hand().value).toBe(expected_hand);
});

it('keeps circuit-filter mode, unanswered circuit detection, Connections links, and front-end supply working for inserters outside the chosen section', async () => {
    const at = (name: string, x: number, y: number, more: Partial<NewEntity> = {}): NewEntity => ({ name, position: { x, y }, ...more });
    let build = emptyLayoutForm(inputs.research)._layout!.build;
    const apply = (edit: ReturnType<typeof placeEntities> | ReturnType<typeof setValues> | ReturnType<typeof setEntityAdditions>) => {
        const outcome = edit(build, edit_data);
        if (outcome.kind !== 'edited') throw new Error(outcome.reason);
        build = outcome.build;
    };
    // Section 1 (gears) at y=1.5: infinity chest (1) -> inserter (2) -> gears machine (3) -> inserter (4) -> steel chest (5)
    // Section 2 (iron-stick) at y=20.5: infinity chest (6) -> inserter (7) -> belt (8,9,10) -> front-pickup inserter (11) -> stick machine (12) -> wired unanswered inserter (13) -> steel chest (14)
    apply(placeEntities([
        at('infinity-chest', -1.5, 1.5), // 1
        at('stack-inserter', -0.5, 1.5, { direction: 12 }), // 2: picks west from chest 1, drops east into machine 3
        at('assembling-machine-3', 1.5, 1.5), // 3: gears
        at('stack-inserter', 3.5, 1.5, { direction: 12 }), // 4: picks west from machine 3, drops east into chest 5
        at('steel-chest', 4.5, 1.5), // 5

        at('infinity-chest', -1.5, 20.5), // 6
        at('stack-inserter', -0.5, 20.5, { direction: 12 }), // 7: feeds belt 8
        at('turbo-transport-belt', 0.5, 20.5, { direction: 4 }), // 8
        at('turbo-transport-belt', 1.5, 20.5, { direction: 4 }), // 9
        at('turbo-transport-belt', 2.5, 20.5, { direction: 4 }), // 10
        at('stack-inserter', 3.5, 20.5, { direction: 12 }), // 11: front-straight-end pickup from belt 10, drops east into machine 12
        at('assembling-machine-3', 5.5, 20.5), // 12: iron-stick
        at('stack-inserter', 7.5, 20.5, { direction: 12 }), // 13: wired unanswered output inserter
        at('steel-chest', 8.5, 20.5), // 14
    ]));
    apply(setValues([1, 6], {
        infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false },
    }));
    apply(setValues([3], { recipe: 'iron-gear-wheel' }));
    apply(setValues([12], { recipe: 'iron-stick' }));
    apply(setValues([2], { use_filters: true, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' }] }));
    apply(setValues([11], {
        use_filters: true,
        filters: [{ index: 1, name: 'stone', quality: 'normal', comparator: '=' }],
        filter_mode: 'blacklist',
    }));
    apply(setValues([13], {
        use_filters: true,
        filters: [{ index: 1, name: 'stone', quality: 'normal', comparator: '=' }],
        filter_mode: 'blacklist',
    }));
    build = withCircuits(build, 11, ['filters']);
    build = withCircuits(build, 13, ['filters']);
    apply(setEntityAdditions([11], { filters: [itemRef('copper-plate')], front_end_supply: 'moving' }));
    // Choose only the gears section (entities 1..5) so the stick line (6..14) is excluded from the chosen section
    build = { ...build, section: { entities: [1, 2, 3, 4, 5] } };

    const now = await openBuild(build);
    expect(now().facts.chosen).not.toBeNull();
    // Both excluded wired inserters stay in circuit_filters: 11 answered (true), 13 unanswered (false)
    expect(now().facts.circuit_filters.get(11)).toBe(true);
    expect(now().facts.circuit_filters.get(13)).toBe(false);
    expect(inserterOf(now(), 11).row).toBeNull();

    // 1. Excluded unanswered wired inserter (13): shows circuit notice, does NOT offer restore, clearing keeps blacklist
    await act(async () => { now().select([13]); });
    expect(inSettings().getByText("A circuit sets this inserter's filters.")).toBeTruthy();
    expect(inSettings().queryByRole('button', { name: 'Use blueprint filters' })).toBeNull();
    await click(inSettings().getByRole('button', { name: 'Clear filters' }));
    expect(inserterOf(now(), 13).stated).toMatchObject({ filters: [], filter_mode: 'blacklist' });
    await act(async () => { now().undo(); });
    expect(inserterOf(now(), 13).stated).toMatchObject({ filters: [itemRef('stone')], filter_mode: 'blacklist' });

    // 2. Excluded answered wired inserter (11): single clear preserves blacklist & 1 Undo restores copper-plate + blacklist
    await act(async () => { now().select([11]); });
    expect(inSettings().getByRole('button', { name: 'Use blueprint filters' })).toBeTruthy();
    await click(inSettings().getByRole('button', { name: 'Clear filters' }));
    expect(inserterOf(now(), 11).stated).toMatchObject({ filters: [], filter_mode: 'blacklist' });
    await act(async () => { now().undo(); });
    expect(inserterOf(now(), 11).stated).toMatchObject({ filters: [itemRef('copper-plate')], filter_mode: 'blacklist' });

    // 3. Connections on excluded inserter (11): shows Takes from (Belt link), Drops into (Machine link), and editable Front-end supply (NOT unused)
    await click(inSettings().getByRole('tab', { name: 'Connections' }));
    expect(document.getElementById('layout-settings')?.querySelector('[data-unused-field="front_end_supply"]')).toBeNull();
    const takes_row = inSettings().getByText('Takes from').nextElementSibling as HTMLElement;
    const drops_row = inSettings().getByText('Drops into').nextElementSibling as HTMLElement;
    expect(within(takes_row).getByRole('button', { name: /Belt/ })).toBeTruthy();
    expect(within(drops_row).getByRole('button', { name: /Machine/ })).toBeTruthy();
    expect(inSettings().getByRole('combobox', { name: 'Front-end supply' }).textContent).toBe('Under-fed and moving');

    // Bulk Connections selection [gears inserter 2, excluded stick front-pickup 11]: includes 11 in Front-end supply edit
    await act(async () => { now().select([2, 11]); });
    expect(inSettings().getByText('Applies to 1 of 2 selected inserters (front pickups only).')).toBeTruthy();
    await chooseSelect(inSettings(), 'Front-end supply for 1 of 2 inserters', 'Draining');
    expect(inserterOf(now(), 11).stated).toMatchObject({ front_end_supply: 'drained' });
    await act(async () => { now().undo(); });
    expect(inserterOf(now(), 11).stated).toMatchObject({ front_end_supply: 'moving' });

    // Clicking Drops into link on excluded inserter selects the stick machine and focuses #layout-settings
    await act(async () => { now().select([11]); });
    await click(within(inSettings().getByText('Drops into').nextElementSibling as HTMLElement).getByRole('button', { name: /Machine/ }));
    expect(document.activeElement?.id).toBe('layout-settings');
    expect(now().selected?.entity_number).toBe(12);

    // 4. Mixed clear [gears inserter 2, excluded stick inserter 11] + Undo + reload + include whole build + restore blueprint filters -> stone stays blacklist
    await act(async () => { now().select([2, 11]); });
    await click(inSettings().getByRole('tab', { name: 'General' }));
    await click(inSettings().getByRole('button', { name: 'Clear filters for 2' }));
    expect(inserterOf(now(), 2).stated).not.toHaveProperty('filters');
    expect(inserterOf(now(), 11).stated).toMatchObject({ filters: [], filter_mode: 'blacklist' });
    await act(async () => { now().undo(); });
    expect(inserterOf(now(), 2).stated).toMatchObject({ filters: [itemRef('iron-plate')] });
    expect(inserterOf(now(), 11).stated).toMatchObject({ filters: [itemRef('copper-plate')], filter_mode: 'blacklist' });

    await click(inSettings().getByRole('button', { name: 'Clear filters for 2' }));
    const afterReload = await reloadPage();
    // Include whole build (clear section choice), select 11, click Use blueprint filters -> stone + blacklist intact
    await act(async () => {
        afterReload().edit(open => {
            const { section: _old, ...rest } = open;
            void _old;
            return editedTo(rest);
        });
    });
    await waitFor(() => expect(afterReload().facts.chosen).toBeNull(), SLOW);
    await act(async () => { afterReload().select([11]); });
    await click(inSettings().getByRole('button', { name: 'Use blueprint filters' }));
    expect(inserterOf(afterReload(), 11).stated).toMatchObject({ filters: [itemRef('stone')], filter_mode: 'blacklist' });
});

it('keeps picture scene, List, settings, and Reset controls in agreement with overrides, deferred edits, and unused saved values', async () => {
    const now = await openBuild(cableBuild());
    const sceneItemOf = (entity_number: number) => {
        const item = now().scene.items.find(it => it.key === `entity:${entity_number}`);
        if (item === undefined) return undefined;
        return {
            speed: item.kind === 'box' ? item.box.speed : undefined,
            hand: item.kind === 'inserter' ? item.inserter.hand : undefined,
            overridden: item.overridden,
        };
    };
    const machine = now().entities.find(e => e.kind === 'machine' && e.row !== null)!;
    const inserter = now().entities.find(e => e.kind === 'inserter' && e.row !== null)!;
    const calc_hand = inserterOf(now(), inserter.entity_number).row!.stack_size!;
    const calc_speed = machine.kind === 'machine' ? machine.row!.crafting_speed : 0;

    // 1. Without overrides: picture, List, and settings agree
    await act(async () => { now().select([machine.entity_number]); });
    expect(sceneItemOf(machine.entity_number)?.speed).toBe(calc_speed);
    expect((inSettings().getByLabelText(/^Crafting speed/) as HTMLInputElement).value).toBe(String(calc_speed));
    await clickView('List');
    const machineSpeedCell = () => {
        const table = screen.getByRole('table', { name: 'Machines' });
        const headers = [...table.querySelectorAll('thead th')].map(th => th.textContent?.trim() ?? '');
        const speed_index = headers.indexOf('Speed');
        expect(speed_index).toBeGreaterThanOrEqual(0);
        return table.querySelectorAll('tbody tr')[0].querySelectorAll('th, td')[speed_index]!;
    };
    expect(machineSpeedCell().textContent).toContain(`${calc_speed}`);
    await clickView('Layout');

    // 2. With machine override: picture, List, settings agree
    await act(async () => { now().select([machine.entity_number]); });
    await act(async () => { now().edit(setEntityAdditions([machine.entity_number], { crafting_speed: 9.5 })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(sceneItemOf(machine.entity_number)?.speed).toBe(9.5);
    expect(sceneItemOf(machine.entity_number)?.overridden).toContain('speed');
    expect((inSettings().getByLabelText(/^Crafting speed/) as HTMLInputElement).value).toBe('9.5');
    await clickView('List');
    expect(within(machineSpeedCell() as HTMLElement).getByLabelText(/^Crafting speed · Calculated .* · Override 9\.5×$/)).toBeTruthy();
    await clickView('Layout');

    // 3. Hand size: capped override (20) shows effective cap on picture & List and "Counts as <cap>" in settings;
    //    deferred edit from settled 2 to 8 (or calc_hand) shows new value in settings and List at once while picture keeps 2 until the read returns, then all agree
    await act(async () => { now().select([inserter.entity_number]); });
    await act(async () => { now().edit(setValues([inserter.entity_number], { override_stack_size: 20 })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(sceneItemOf(inserter.entity_number)?.hand).toBe(calc_hand);
    expect((inSettings().getByLabelText(/^Hand size/) as HTMLInputElement).value).toBe('20');
    expect(document.getElementById('layout-settings')?.querySelector('[data-capped-hand-size]')?.textContent).toContain(`Counts as ${calc_hand}`);
    await clickView('List');
    await click(screen.getByRole('button', { name: /^Inserters \(/ }));
    expect(within(screen.getByRole('table', { name: 'Inserters' })).getByLabelText(new RegExp(`^Hand size · Calculated ${calc_hand} · Override ${calc_hand}$`))).toBeTruthy();
    await clickView('Layout');

    await act(async () => { now().select([inserter.entity_number]); });
    await act(async () => { now().edit(setValues([inserter.entity_number], { override_stack_size: 2 })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(sceneItemOf(inserter.entity_number)?.hand).toBe(2);

    const prev = beforeRead;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    beforeRead = async () => { await gate; };
    const next_hand = Math.min(8, calc_hand);
    try {
        await act(async () => {
            fireEvent.change(inSettings().getByLabelText(/^Hand size/), { target: { value: String(next_hand) } });
        });
        expect((inSettings().getByLabelText(/^Hand size/) as HTMLInputElement).value).toBe(String(next_hand));
        expect(document.getElementById('layout-settings')?.querySelector('[data-capped-hand-size]')).toBeNull();
        // Last complete read stays whole on picture; List follows the side panel immediately.
        expect(sceneItemOf(inserter.entity_number)?.hand).toBe(2);
        await clickView('List');
        await click(screen.getByRole('button', { name: /^Inserters \(/ }));
        expect(within(screen.getByRole('table', { name: 'Inserters' })).getByLabelText(new RegExp(`^Hand size · Calculated ${calc_hand} · Override ${next_hand}$`))).toBeTruthy();
        await clickView('Layout');
    } finally {
        release();
        beforeRead = prev;
    }
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(sceneItemOf(inserter.entity_number)?.hand).toBe(next_hand);
    await clickView('List');
    await click(screen.getByRole('button', { name: /^Inserters \(/ }));
    expect(within(screen.getByRole('table', { name: 'Inserters' })).getByLabelText(new RegExp(`^Hand size · Calculated ${calc_hand} · Override ${next_hand}$`))).toBeTruthy();
    await clickView('Layout');

    // 4. Clearing machine recipe leaves saved 9.5 unused: Reset stays visible (plain Reset) and picture still marks it overridden
    await act(async () => { now().select([machine.entity_number]); });
    await act(async () => { now().edit(setValues([machine.entity_number], { recipe: undefined })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(sceneItemOf(machine.entity_number)?.overridden).toContain('speed');
    const speed_box = document.getElementById('layout-override-crafting_speed')!;
    expect(speed_box.textContent).not.toContain('Reset to');
    // Reset removes the unused override cleanly
    await click(within(speed_box).getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(sceneItemOf(machine.entity_number)?.overridden ?? []).not.toContain('speed');

    // 5. Ground inserter with ALWAYS shows plain Reset (not "Reset to Auto")
    await act(async () => {
        now().edit(placeEntities([{ name: 'fast-inserter', position: { x: 40.5, y: 40.5 }, direction: 0 }]));
    });
    const ground_num = Math.max(...now().entities.map(e => e.entity_number));
    await act(async () => { now().edit(setEntityAdditions([ground_num], { enable_control: { mode: EnableControlMode.ALWAYS } })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now().select([ground_num]); });
    const ground_enable = document.getElementById('layout-override-enable_control')!;
    expect(within(ground_enable).getByRole('button', { name: 'Reset' })).toBeTruthy();
    expect(ground_enable.textContent).not.toContain('Reset to Automatic');
    expect(ground_enable.textContent).not.toContain('calculated Automatic');
});

it('shows calculated hand for stored override_stack_size 0, keeps ground bulk inserter hand, ignores AUTO enable rules, and drops stale data on reused numbers or failed reads', async () => {
    const build = cableBuild();
    const now = await openBuild(build);
    const sceneItemOf = (entity_number: number) => {
        const item = now().scene.items.find(it => it.key === `entity:${entity_number}`);
        if (item === undefined) return undefined;
        return {
            speed: item.kind === 'box' ? item.box.speed : undefined,
            productivity: item.kind === 'box' ? item.box.productivity : undefined,
            hand: item.kind === 'inserter' ? item.inserter.hand : undefined,
            overridden: item.overridden,
        };
    };

    // (1) Stored override_stack_size: 0 on a stack inserter (capacity 16) shows 16 everywhere, not capped, and is removable
    await act(async () => {
        now().edit(placeEntities([{ name: 'stack-inserter', position: { x: 35.5, y: 35.5 }, direction: 0 }]));
    });
    const stack_num = Math.max(...now().entities.map(e => e.entity_number));
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now().edit(setValues([stack_num], { override_stack_size: 0 })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now().select([stack_num]); });
    expect(sceneItemOf(stack_num)?.hand).toBe(16);
    expect((inSettings().getByLabelText(/^Hand size/) as HTMLInputElement).value).toBe('16');
    expect(document.getElementById('layout-settings')?.querySelector('[data-capped-hand-size]')).toBeNull();
    await clickView('List');
    await click(screen.getByRole('button', { name: /^Inserters \(/ }));
    const inserters_table = screen.getByRole('table', { name: 'Inserters' });
    expect(within(inserters_table).getByLabelText(/^Hand size · Calculated 16 · Override 16$/)).toBeTruthy();
    const stack_label = inserterOf(now(), stack_num).label!;
    await click(within(inserters_table).getByRole('button', { name: new RegExp(`^Details of ${stack_label}`) }));
    expect(inserters_table.textContent).toContain('16, set');
    await clickView('Layout');
    await act(async () => { now().select([stack_num]); });
    await click(within(document.getElementById('layout-override-override_stack_size')!).getByRole('button', { name: 'Reset to 16' }));
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(inserterOf(now(), stack_num).stated.override_stack_size).toBeUndefined();
    await clickView('List');
    await click(screen.getByRole('button', { name: /^Inserters \(/ }));
    const after_reset_table = screen.getByRole('table', { name: 'Inserters' });
    await click(within(after_reset_table).getByRole('button', { name: new RegExp(`^Details of ${stack_label}`) }));
    expect(after_reset_table.textContent).toContain('16, automatic');
    expect(after_reset_table.textContent).not.toContain('16, set');
    await clickView('Layout');

    // (2) Ground bulk inserter (capacity 12) keeps 12 and Reset to 12; selected with a routed bulk inserter shows 12 (not Different values)
    const routed_bulk = now().entities.find(e => e.kind === 'inserter' && e.row !== null && e.prototype === 'bulk-inserter');
    await act(async () => {
        now().edit(placeEntities([{ name: 'bulk-inserter', position: { x: 42.5, y: 42.5 }, direction: 0 }]));
    });
    const ground_bulk = Math.max(...now().entities.map(e => e.entity_number));
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now().select([ground_bulk]); });
    expect(sceneItemOf(ground_bulk)?.hand).toBe(12);
    expect((inSettings().getByLabelText(/^Hand size/) as HTMLInputElement).value).toBe('12');
    expect(document.getElementById('layout-settings')?.textContent).not.toContain('Unavailable');
    await act(async () => { now().edit(setValues([ground_bulk], { override_stack_size: 4 })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(within(document.getElementById('layout-override-override_stack_size')!).getByRole('button', { name: 'Reset to 12' })).toBeTruthy();
    await click(within(document.getElementById('layout-override-override_stack_size')!).getByRole('button', { name: 'Reset to 12' }));
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    if (routed_bulk !== undefined) {
        await act(async () => { now().select([ground_bulk, routed_bulk.entity_number]); });
        expect((inSettings().getByLabelText(/^Hand size/) as HTMLInputElement).value).toBe('12');
        expect(document.getElementById('layout-settings')?.textContent).not.toContain('Different values');
    }

    // (3) Stored enable_control: { mode: 'AUTO' } is no override anywhere (picture, header, register, List)
    const live_ins = now().entities.find(e => e.kind === 'inserter' && e.row !== null)!;
    await act(async () => {
        now().edit(setEntityAdditions([live_ins.entity_number], { enable_control: { mode: EnableControlMode.AUTO } }));
    });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(sceneItemOf(live_ins.entity_number)?.overridden ?? []).toHaveLength(0);
    await act(async () => { now().select([live_ins.entity_number]); });
    expect(document.getElementById('layout-override-enable_control')?.hasAttribute('data-override')).toBe(false);
    expect(document.getElementById('layout-settings')?.textContent).not.toMatch(/\b1 override\b/);
    await clickView('List');
    await click(screen.getByRole('button', { name: /^Inserters \(/ }));
    expect(within(screen.getByRole('table', { name: 'Inserters' })).queryByLabelText(/^Enabled ·.*Override/)).toBeNull();
    await clickView('Layout');

    // (4) Reused highest entity number (delete stack inserter with override 2, place basic inserter while read is held back)
    //     drops stale 16 immediately; same when read fails; and same on machine prototype change.
    await act(async () => {
        now().edit(placeEntities([{ name: 'stack-inserter', position: { x: 46.5, y: 46.5 }, direction: 0 }]));
    });
    const highest = Math.max(...now().entities.map(e => e.entity_number));
    await act(async () => { now().edit(setValues([highest], { override_stack_size: 2 })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);

    const prevBefore = beforeRead;
    let release!: () => void;
    const held_gate = new Promise<void>(resolve => { release = resolve; });
    beforeRead = async () => { await held_gate; };
    try {
        await act(async () => {
            now().edit(editInOneStep([
                removeEntities([highest]),
                placeEntities([{ name: 'inserter', position: { x: 46.5, y: 46.5 }, direction: 0 }]),
            ]));
        });
        const replaced_num = Math.max(...now().entities.map(e => e.entity_number));
        expect(replaced_num).toBe(highest);
        await act(async () => { now().select([replaced_num]); });
        expect(sceneItemOf(replaced_num)?.hand).toBeUndefined();
        expect((inSettings().getByLabelText(/^Hand size/) as HTMLInputElement).value).toBe('');
        // Also check machine prototype change while read is held back drops stale speed & productivity
        const machine = now().entities.find(e => e.kind === 'machine' && e.row !== null && e.prototype !== 'assembling-machine-1')!;
        await act(async () => { now().edit(setValues([machine.entity_number], { name: 'assembling-machine-1' })); });
        await act(async () => { now().select([machine.entity_number]); });
        expect(sceneItemOf(machine.entity_number)?.speed).toBeUndefined();
        expect(sceneItemOf(machine.entity_number)?.productivity).toBeUndefined();
        expect(machine.row).not.toBeNull();
        expect(now().entityOf(machine.entity_number)?.row).toBeNull();
    } finally {
        release();
        beforeRead = prevBefore;
    }
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);

    // Failed read after replacing highest entity number keeps stale values cleared
    const prevWorker = worker;
    worker = async request => request.type === 'query' && request.query.kind === 'layout-read'
        ? { type: 'error', requestId: request.requestId, message: 'read failed in test' }
        : prevWorker(request);
    try {
        const fail_num = Math.max(...now().entities.map(e => e.entity_number));
        await act(async () => {
            now().edit(editInOneStep([
                removeEntities([fail_num]),
                placeEntities([{ name: 'stack-inserter', position: { x: 46.5, y: 46.5 }, direction: 0 }]),
            ]));
        });
        await waitFor(() => expect(now().facts.read_state).toBe('failed'), SLOW);
        expect(document.querySelector('[data-read-status="failed"]')?.textContent).toContain('read failed in test');
        await act(async () => { now().select([fail_num]); });
        expect(sceneItemOf(fail_num)?.hand).toBeUndefined();
        expect((inSettings().getByLabelText(/^Hand size/) as HTMLInputElement).value).toBe('');
        await clickView('List');
        expect(document.querySelector('[data-list-table]')).toBeTruthy();
        expect(document.querySelector('[data-read-status="failed"]')?.textContent).toContain('read failed in test');
        await clickView('Layout');
    } finally {
        worker = prevWorker;
    }
});

it('shows drill productivity in scene, keeps expanded rows and belt labels aligned during deferred edits, and drops stale corner on prototype replacement', async () => {
    const build = cableBuild();
    const now = await openBuild(build);
    const boxItemOf = (entity_number: number) => {
        const item = now().scene.items.find(it => it.key === `entity:${entity_number}`);
        return item?.kind === 'box' ? item.box : undefined;
    };

    // 1. Drill productivity override (30% over calculated 20%) shows in final Picture scene and resets to 20
    const drillBuild = editInOneStep([
        placeEntities([
            { name: 'electric-mining-drill', position: { x: 50.5, y: 1.5 }, direction: 8 },
            { name: 'steel-chest', position: { x: 50.5, y: 3.5 } },
            { name: 'stack-inserter', position: { x: 50.5, y: 4.5 }, direction: 0 },
            { name: 'steel-furnace', position: { x: 51, y: 6 } },
        ]),
    ]);
    await act(async () => { now().edit(drillBuild); });
    const drill_num = now().entities.find(e => e.prototype === 'electric-mining-drill')!.entity_number;
    await act(async () => { now().edit(setEntityAdditions([drill_num], { ore: itemRef('iron-ore'), productivity: 30 })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(boxItemOf(drill_num)?.productivity).toBe(30);
    await act(async () => { now().edit(setEntityAdditions([drill_num], { productivity: undefined })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(boxItemOf(drill_num)?.productivity).toBe(20);

    // 2. Deferred edits on belt lane stack (2 -> 3 -> Reset to 4), supply rate (12/s -> cleared), item (iron -> copper),
    //    inserter hand (2 -> 4), and inserter Enabled all agree across Picture, List cell, BeltLanePreview name, expanded row, and Settings.
    const live_ins = now().entities.find(e => e.kind === 'inserter' && e.row !== null)!;
    const live_belt = now().entities.find((e): e is Extract<typeof e, { kind: 'belt' }> => e.kind === 'belt' && e.row !== null && e.row.lanes.some(l => l.ingredient !== null))!;
    const belt_line = now().scene.lines.get(now().facts.beltOf(live_belt)!.line)!;
    const setBeltLane = (entity_number: number, lane: 1 | 2, patch: Record<string, unknown>) =>
        now().edit(open => {
            const updated = open.entities.map(e => {
                if (e.entity_number !== entity_number) return e;
                const prev_lanes = (e as { lanes?: Record<number, Record<string, unknown>> }).lanes ?? {};
                const next_lane = { ...(prev_lanes[lane] ?? {}), ...patch };
                for (const key of Object.keys(next_lane)) {
                    if (next_lane[key] === undefined) delete next_lane[key];
                }
                return { ...e, lanes: { ...prev_lanes, [lane]: next_lane } };
            });
            return editedTo({ ...open, entities: updated });
        });
    const settled_belt_row = live_belt.row!;
    const orig_phys = now().facts.beltOf(live_belt)!.lanes.find(l => l.at !== null && settled_belt_row.lanes[l.at]?.ingredient !== null)!.lane;
    const orig_at = now().facts.beltOf(live_belt)!.lanes[orig_phys - 1].at!;
    const calc_stack = settled_belt_row.lanes[orig_at].stack_size;
    await act(async () => {
        now().edit(setValues([live_ins.entity_number], { override_stack_size: 2 }));
        setBeltLane(belt_line.first, orig_phys, { stack_size: 2, supply_rate: 12 });
    });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);

    const prevBefore = beforeRead;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    beforeRead = async () => { await gate; };
    try {
        // 2a. Change stack 2 -> 3, item -> copper-plate, clear supply_rate 12/s, hand 2 -> 4, enable ALWAYS
        //     While read is held back, Picture keeps the last complete read whole and unchanged;
        //     Settings and List share `entityShown`, so what the user gave comes first in both.
        await act(async () => {
            now().edit(setValues([live_ins.entity_number], { override_stack_size: 4 }));
            now().edit(setEntityAdditions([live_ins.entity_number], { enable_control: { mode: EnableControlMode.ALWAYS } }));
            setBeltLane(belt_line.first, orig_phys, { stack_size: 3, supply_rate: undefined, item: itemRef('copper-plate') });
        });
        expect(now().scene.lines.get(belt_line.first)?.stacks?.[orig_phys - 1]).toBe(2);
        const live_scene_ins = now().scene.items.find(it => it.key === live_ins.key);
        expect(live_scene_ins?.kind === 'inserter' ? live_scene_ins.inserter.hand : undefined).toBe(2);

        await clickView('List');
        await click(screen.getByRole('button', { name: /^Inserters \(/ }));
        const ins_table = screen.getByRole('table', { name: 'Inserters' });
        await click(within(ins_table).getAllByRole('button', { name: /^Details of Inserter/ })[0]);
        expect(ins_table.textContent).toContain('4, set');
        expect(ins_table.textContent).toContain('On all the time.');
        expect(ins_table.textContent).toContain('Not wired to the clock: no combinator.');

        // Reset enable_control back to Automatic while read is still held -> expanded sentence & blueprint note revert immediately
        await act(async () => {
            now().edit(setEntityAdditions([live_ins.entity_number], { enable_control: undefined }));
        });
        expect(ins_table.textContent).toContain('Automatic: the generator decides when it is on.');
        expect(ins_table.textContent).toContain("The generator finds this inserter's enable windows, and the blueprint switches it on in them.");
        // Restore ALWAYS so the settled-read check below still asserts ALWAYS
        await act(async () => {
            now().edit(setEntityAdditions([live_ins.entity_number], { enable_control: { mode: EnableControlMode.ALWAYS } }));
        });
        expect(ins_table.textContent).toContain('On all the time.');

        await click(screen.getByRole('button', { name: /^Belts \(/ }));
        const belt_table = screen.getByRole('table', { name: 'Belts' });
        expect(belt_table.textContent).toContain('×3');
        expect(within(belt_table).getByRole('img', { name: new RegExp(`Lane ${orig_at + 1}: Copper plate, stack 3`) })).toBeTruthy();
        await click(within(belt_table).getAllByRole('button', { name: /^Details of Belt/ })[0]);
        const expanded_lane = within(belt_table).getByRole('region', { name: `Lane ${orig_at + 1}` });
        expect(expanded_lane.textContent).not.toContain('12/s');

        // 2b. Reset stack_size (3 -> undefined, calculated calc_stack) while read is still held back:
        //     Both Settings and List show calc_stack at once; Picture keeps stack 2 until the read returns.
        await act(async () => {
            setBeltLane(belt_line.first, orig_phys, { stack_size: undefined });
        });
        expect(within(belt_table).getByRole('img', { name: new RegExp(`Lane ${orig_at + 1}: Copper plate, stack ${calc_stack}`) })).toBeTruthy();
        await clickView('Layout');
        await act(async () => { now().select([belt_line.first]); });
        await click(inSettings().getByRole('tab', { name: 'Lanes' }));
        expect((within(inSettings().getByRole('region', { name: `Lane ${orig_phys}` })).getByLabelText(/Stack size/i) as HTMLInputElement).value).toBe(String(calc_stack));
    } finally {
        release();
        beforeRead = prevBefore;
    }
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    // Once the read settles, Picture, List cell, BeltLanePreview, expanded row, and Settings all change together.
    expect(now().scene.lines.get(belt_line.first)?.stacks?.[orig_phys - 1]).toBe(calc_stack);
    await clickView('List');
    await click(screen.getByRole('button', { name: /^Belts \(/ }));
    const settled_belt_table = screen.getByRole('table', { name: 'Belts' });
    expect(settled_belt_table.textContent).toContain('Copper plate');
    expect(within(settled_belt_table).getByRole('img', { name: new RegExp(`Lane ${orig_at + 1}: Copper plate, stack ${calc_stack}`) })).toBeTruthy();
    await click(screen.getByRole('button', { name: /^Inserters \(/ }));
    const settled_ins_table = screen.getByRole('table', { name: 'Inserters' });
    await click(within(settled_ins_table).getAllByRole('button', { name: /^Details of Inserter/ })[0]);
    expect(settled_ins_table.textContent).toContain('4, set');
    expect(settled_ins_table.textContent).toContain('Always');
    await clickView('Layout');

    // 3. A machine of another type keeps the icon of its own recipe while the read runs; the electric furnace that takes
    //    the number of the assembler has no recipe and shows none.
    await act(async () => {
        now().edit(placeEntities([{ name: 'assembling-machine-3', position: { x: 65.5, y: 1.5 }, recipe: 'iron-gear-wheel' }]));
    });
    const high_asm = Math.max(...now().entities.map(e => e.entity_number));
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(boxItemOf(high_asm)?.corner).toMatchObject({ name: 'iron-gear-wheel', recipe: true });

    const prevBefore2 = beforeRead;
    let release2!: () => void;
    const gate2 = new Promise<void>(resolve => { release2 = resolve; });
    beforeRead = async () => { await gate2; };
    try {
        await act(async () => { now().edit(setValues([high_asm], { name: 'assembling-machine-2' })); });
        expect(boxItemOf(high_asm)?.corner).toMatchObject({ name: 'iron-gear-wheel', recipe: true });
    } finally {
        release2();
        beforeRead = prevBefore2;
    }
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(boxItemOf(high_asm)?.corner).toMatchObject({ name: 'iron-gear-wheel', recipe: true });

    const prevBefore3 = beforeRead;
    let release3!: () => void;
    const gate3 = new Promise<void>(resolve => { release3 = resolve; });
    beforeRead = async () => { await gate3; };
    try {
        await act(async () => {
            now().edit(editInOneStep([
                removeEntities([high_asm]),
                placeEntities([{ name: 'electric-furnace', position: { x: 65.5, y: 1.5 } }]),
            ]));
        });
        expect(boxItemOf(high_asm)?.corner).toBeUndefined();
    } finally {
        release3();
        beforeRead = prevBefore3;
    }
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(boxItemOf(high_asm)?.corner).toBeUndefined();
});

/** Places the entities and sets their values, as numbered by their place in the list. */
function placedBuild(entities: readonly NewEntity[], values: readonly (readonly [number, Parameters<typeof setValues>[1]])[]): LayoutBuild {
    return [placeEntities([...entities]), ...values.map(([number, patch]) => setValues([number], patch))].reduce((open, edit) => {
        const outcome = edit(open, edit_data);
        if (outcome.kind !== 'edited') throw new Error(outcome.reason);
        return outcome.build;
    }, emptyLayoutForm(inputs.research)._layout!.build);
}
const placedAt = (name: string, x: number, y: number, direction = 0): NewEntity => ({ name, position: { x, y }, direction });
const IRON_STOCK = { infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } } as Parameters<typeof setValues>[1];

/** The text that the List shows in one column of an entity's row */
function listCell(table_name: string, entity_number: number, column: string): string {
    const table = screen.getByRole('table', { name: table_name });
    const at = within(table).getAllByRole('columnheader').findIndex(header => header.textContent === column);
    return table.querySelector(`[data-entity-row="entity:${entity_number}"]`)!.children[at].textContent;
}
async function openList(table_name: string) {
    await clickView('List');
    if (screen.queryByRole('table', { name: table_name }) === null) await click(screen.getByRole('button', { name: new RegExp(`^${table_name} \\(`) }));
}
/** Holds the next read back until it is told to answer or to fail */
function holdRead(): { answer: () => void; fail: () => void } {
    let settle!: { answer: () => void; fail: () => void };
    const gate = new Promise<void>((resolve, reject) => { settle = { answer: resolve, fail: () => reject(new Error('read failed in test')) }; });
    beforeRead = () => gate;
    return { answer: () => { beforeRead = async () => {}; settle.answer(); }, fail: () => { beforeRead = async () => {}; settle.fail(); } };
}

it.each([
    { stated: 'nothing', size: undefined, stack: '16', bulk: '12', origin: 'automatic' },
    { stated: 'a hand below the capacity', size: 4, stack: '4', bulk: '4', origin: 'set' },
    { stated: 'a hand above the capacity', size: 20, stack: '16', bulk: '12', origin: 'set' },
])('shows the hand of the last read in the picture and the settled hand in the List where the build states $stated', async ({ size, stack, bulk, origin }) => {
    const build = placedBuild([
        placedAt('infinity-chest', -1.5, 1.5), placedAt('stack-inserter', -0.5, 1.5, 12), placedAt('assembling-machine-3', 1.5, 1.5), placedAt('stack-inserter', 3.5, 1.5, 12), placedAt('steel-chest', 4.5, 1.5),
        placedAt('infinity-chest', -1.5, 20.5), placedAt('stack-inserter', -0.5, 20.5, 12), placedAt('assembling-machine-3', 1.5, 20.5), placedAt('stack-inserter', 3.5, 20.5, 12), placedAt('steel-chest', 4.5, 20.5),
        // nothing tells what this belt brings, so its inserter waits for an answer
        placedAt('turbo-transport-belt', 0.5, 44.5, 4), placedAt('turbo-transport-belt', 1.5, 44.5, 4), placedAt('stack-inserter', 1.5, 43.5, 8), placedAt('assembling-machine-3', 1.5, 41.5), placedAt('stack-inserter', 3.5, 41.5, 12), placedAt('steel-chest', 4.5, 41.5),
        placedAt('bulk-inserter', 60.5, 60.5),
    ], [[1, IRON_STOCK], [6, IRON_STOCK], [3, { recipe: 'iron-gear-wheel' }], [8, { recipe: 'iron-gear-wheel' }], [14, { recipe: 'electronic-circuit' }]]);
    const with_row = 2, outside = 7, held_back = 13, on_ground = 17;
    const numbers = [with_row, outside, held_back, on_ground];
    const now = await openBuild({ ...build, section: { entities: [1, 2, 3, 4, 5, 11, 12, 13, 14, 15, 16] } });
    const state = (hand: number | undefined) => act(async () => { now().edit(setValues(numbers, { override_stack_size: hand })); });
    const isRead = (read_state: string) => waitFor(() => expect(now().facts.read_state).toBe(read_state), SLOW);
    if (size !== undefined) { await state(size); await isRead('current'); }
    expect(inserterOf(now(), with_row).row).not.toBeNull();
    expect([outside, held_back, on_ground].map(number => inserterOf(now(), number).row)).toEqual([null, null, null]);
    expect(now().facts.whole_row_index!.inserters.has(inserterOf(now(), outside).id!)).toBe(true);
    expect(now().facts.held_back_rows!.inserters.has(inserterOf(now(), held_back).id!)).toBe(true);
    expect(now().facts.ground_inserters.has(on_ground)).toBe(true);

    const handDetailOf = async (entity_number: number): Promise<string> => {
        const table = screen.getByRole('table', { name: 'Inserters' });
        const row = table.querySelector(`[data-entity-row="entity:${entity_number}"]`) as HTMLElement;
        const toggle = within(row).getByRole('button', { name: /^Details of / });
        if (toggle.getAttribute('aria-expanded') !== 'true') await click(toggle);
        const detail_row = row.nextElementSibling as HTMLElement;
        const dt = [...detail_row.querySelectorAll('dt')].find(el => el.textContent?.trim() === 'Hand size');
        return dt?.nextElementSibling?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    };
    const panelHandOf = async (entity_number: number): Promise<string> => {
        await act(async () => { now().select([entity_number]); });
        return (inSettings().getByRole('spinbutton', { name: 'Hand size' }) as HTMLInputElement).value;
    };

    await openList('Inserters');
    const snapshot = async () => {
        const out = [];
        for (const number of numbers) {
            const item = now().scene.by_key.get(`entity:${number}`);
            out.push({
                picture: String(item?.kind === 'inserter' ? item.inserter.hand : 'no inserter'),
                list: listCell('Inserters', number, 'Hand size'),
                detail: await handDetailOf(number),
            });
        }
        return out;
    };
    const expectSnapshot = (
        pic_stack: string, pic_bulk: string,
        list_stack: string, list_bulk: string,
        detail_origin: 'automatic' | 'set',
    ) => [
        { picture: pic_stack, list: list_stack, detail: `${list_stack}, ${detail_origin}` },
        { picture: pic_stack, list: list_stack, detail: `${list_stack}, ${detail_origin}` },
        { picture: pic_stack, list: list_stack, detail: `${list_stack}, ${detail_origin}` },
        { picture: pic_bulk, list: list_bulk, detail: `${list_bulk}, ${detail_origin}` },
    ];
    expect(await snapshot()).toEqual(expectSnapshot(stack, bulk, stack, bulk, origin as 'automatic' | 'set'));

    // Set or replace below capacity (-> 3): List & side panel show 3 immediately while picture keeps last read
    const pending_low = holdRead();
    await clickView('Layout');
    await state(3);
    expect(now().facts.read_state).toBe('reading');
    expect(await panelHandOf(with_row)).toBe('3');
    expect(await panelHandOf(on_ground)).toBe('3');
    await openList('Inserters');
    expect(await snapshot()).toEqual(expectSnapshot(stack, bulk, '3', '3', 'set'));
    await act(async () => { pending_low.fail(); });
    await isRead('failed');
    expect(await snapshot()).toEqual(expectSnapshot(stack, bulk, '3', '3', 'set'));

    // Set or replace above capacity (-> 20): List caps to 16/12 while side panel shows 20 (capped note) and picture keeps last read
    const pending_high = holdRead();
    await clickView('Layout');
    await state(20);
    expect(now().facts.read_state).toBe('reading');
    expect(await panelHandOf(with_row)).toBe('20');
    expect(inSettings().getByText(/Counts as 16/)).not.toBeNull();
    expect(await panelHandOf(on_ground)).toBe('20');
    expect(inSettings().getByText(/Counts as 12/)).not.toBeNull();
    await openList('Inserters');
    expect(await snapshot()).toEqual(expectSnapshot(stack, bulk, '16', '12', 'set'));
    await act(async () => { pending_high.fail(); });
    await isRead('failed');
    expect(await snapshot()).toEqual(expectSnapshot(stack, bulk, '16', '12', 'set'));

    // Clear (-> undefined): List & side panel show researched 16/12 immediately while picture keeps last read
    const pending_clear = holdRead();
    await clickView('Layout');
    await state(undefined);
    expect(now().facts.read_state).toBe('reading');
    expect(await panelHandOf(with_row)).toBe('16');
    expect(await panelHandOf(on_ground)).toBe('12');
    await openList('Inserters');
    expect(await snapshot()).toEqual(expectSnapshot(stack, bulk, '16', '12', 'automatic'));
    await act(async () => { pending_clear.fail(); });
    await isRead('failed');
    expect(await snapshot()).toEqual(expectSnapshot(stack, bulk, '16', '12', 'automatic'));

    // After a successful read, picture, List cell, List details, and side panel all agree
    await clickView('Layout');
    await state(5);
    await isRead('current');
    expect(await panelHandOf(with_row)).toBe('5');
    expect(await panelHandOf(on_ground)).toBe('5');
    await openList('Inserters');
    expect(await snapshot()).toEqual(expectSnapshot('5', '5', '5', '5', 'set'));

    await clickView('Layout');
    await state(undefined);
    await isRead('current');
    expect(await panelHandOf(with_row)).toBe('16');
    expect(await panelHandOf(on_ground)).toBe('12');
    await openList('Inserters');
    expect(await snapshot()).toEqual(expectSnapshot('16', '12', '16', '12', 'automatic'));
});

it('takes nothing from the last read for an entity whose type changed, in the picture and in the List', async () => {
    const build = placedBuild([
        placedAt('infinity-chest', -1.5, 4.5), placedAt('stack-inserter', -0.5, 4.5, 12), placedAt('turbo-transport-belt', 0.5, 4.5, 4), placedAt('turbo-transport-belt', 1.5, 4.5, 4), placedAt('turbo-transport-belt', 2.5, 4.5, 4),
        placedAt('stack-inserter', 1.5, 3.5, 8), placedAt('assembling-machine-3', 1.5, 1.5), placedAt('stack-inserter', 3.5, 1.5, 12), placedAt('steel-chest', 4.5, 1.5),
        placedAt('electric-mining-drill', 50.5, 1.5, 8), placedAt('steel-chest', 50.5, 3.5), placedAt('stack-inserter', 50.5, 4.5), placedAt('steel-furnace', 51, 6),
    ], [[1, IRON_STOCK], [7, { recipe: 'iron-gear-wheel' }], [6, { override_stack_size: 2, use_filters: true, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' }] }]]);
    const first_tile = 3, next_tile = 4, inserter = 6, machine = 7, drill = 10;
    const now = await openBuild(build);
    const isRead = (read_state: string) => waitFor(() => expect(now().facts.read_state).toBe(read_state), SLOW);
    await act(async () => { now().edit(setEntityAdditions([drill], { ore: itemRef('iron-ore'), productivity: 30 })); });
    await isRead('current');
    const boxOf = (number: number) => {
        const item = now().scene.by_key.get(`entity:${number}`);
        if (item?.kind !== 'box') throw new Error(`expected a box ${number}`);
        const { corner, speed, productivity, rate } = item.box;
        return { corner: corner?.name, speed, productivity, rate };
    };
    const inserterIn = (number: number) => {
        const item = now().scene.by_key.get(`entity:${number}`);
        if (item?.kind !== 'inserter') throw new Error(`expected an inserter ${number}`);
        return { filters: item.inserter.filters?.items, hand: item.inserter.hand };
    };
    const pieceOf = (number: number) => now().scene.by_entity.get(number)!;
    const lineOf = (number: number) => now().scene.lines.get(pieceOf(number).line);
    const read_lanes = pieceOf(next_tile).lanes;
    const read_line = lineOf(next_tile)!;
    expect(read_lanes?.some(({ items }) => items.length > 0)).toBe(true);
    expect(read_line.first).toBe(first_tile);
    expect(boxOf(machine)).toMatchObject({ corner: 'iron-gear-wheel', speed: expect.any(Number) });
    expect(boxOf(drill)).toMatchObject({ corner: 'iron-ore', productivity: 30 });
    expect(inserterIn(inserter)).toEqual({ filters: [itemRef('iron-plate')], hand: 2 });

    const shown = async () => {
        const picture = {
            belt: { lanes: pieceOf(first_tile).lanes, shape: pieceOf(first_tile).shape, line: lineOf(first_tile) },
            machine: boxOf(machine), drill: boxOf(drill), inserter: inserterIn(inserter),
        };
        const cellOf = async (table: string, number: number, column: string) => { await openList(table); return listCell(table, number, column); };
        const list = {
            belt: await cellOf('Belts', first_tile, 'Lane 1'), machine: await cellOf('Machines', machine, 'Speed'),
            drill: [await cellOf('Drills', drill, 'Mines'), await cellOf('Drills', drill, 'Productivity')], inserter: await cellOf('Inserters', inserter, 'Hand size'),
        };
        await clickView('Layout');
        return { picture, list };
    };
    const own_only = {
        picture: {
            belt: { lanes: undefined, shape: undefined, line: undefined },
            machine: { corner: 'iron-gear-wheel', speed: undefined, productivity: undefined, rate: undefined },
            drill: { corner: undefined, speed: undefined, productivity: undefined, rate: undefined },
            inserter: { filters: [itemRef('iron-plate')], hand: undefined },
        },
        list: { belt: '—', machine: '—', drill: ['Not selected', '—'], inserter: '—' },
    };
    const waiting = holdRead();
    await act(async () => {
        now().edit(editInOneStep([
            setValues([first_tile], { name: 'express-transport-belt' }), setValues([machine], { name: 'assembling-machine-2' }),
            setValues([inserter], { name: 'bulk-inserter' }), setValues([drill], { name: 'burner-mining-drill' }),
        ]));
    });
    expect(now().facts.read_state).toBe('reading');
    expect(await shown()).toEqual(own_only);
    // the tiles that did not change keep the line of the last read
    expect(pieceOf(next_tile).lanes).toEqual(read_lanes);
    expect(lineOf(next_tile)).toMatchObject({ place: read_line.place, stacks: read_line.stacks });
    await act(async () => { waiting.fail(); });
    await isRead('failed');
    expect(await shown()).toEqual(own_only);

    await act(async () => { now().edit(setValues([inserter], { override_stack_size: 3 })); });
    await isRead('current');
    expect(boxOf(machine)).toMatchObject({ corner: 'iron-gear-wheel', speed: expect.any(Number) });
    expect(inserterIn(inserter).hand).toBe(3);
    expect(pieceOf(first_tile).lanes).toEqual(read_lanes);
});

it('changes the recipe icon and the filters in the picture together with the List, when the read is in', async () => {
    const now = await openBuild(placedBuild([
        placedAt('infinity-chest', -1.5, 1.5), placedAt('stack-inserter', -0.5, 1.5, 12), placedAt('assembling-machine-3', 1.5, 1.5), placedAt('stack-inserter', 3.5, 1.5, 12), placedAt('steel-chest', 4.5, 1.5),
        placedAt('assembling-machine-3', 20.5, 1.5),
    ], [[1, IRON_STOCK], [3, { recipe: 'iron-gear-wheel' }], [2, { use_filters: true, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' }] }]]));
    const shown = () => {
        const filtering = now().scene.by_key.get('entity:2'), idle = now().scene.by_key.get('entity:6');
        const in_list = inserterOf(now(), 2).row!.filters ?? [];
        return { filters: filtering?.kind === 'inserter' ? filtering.inserter.filters?.items ?? [] : null, in_list, idle: idle?.kind === 'box' ? idle.box.corner?.name : null };
    };
    const before = { filters: [itemRef('iron-plate')], in_list: [itemRef('iron-plate')], idle: undefined };
    expect(shown()).toEqual(before);
    const waiting = holdRead();
    await act(async () => { now().edit(editInOneStep([setValues([2], { use_filters: false, filters: undefined }), setValues([6], { recipe: 'iron-stick' })])); });
    expect(shown()).toEqual(before);
    await act(async () => { waiting.answer(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(shown()).toEqual({ filters: [], in_list: [], idle: 'iron-stick' });
});

it('preserves non-counting inserter filter rows and slot indexes when editing a counting filter through the page', async () => {
    const at = (name: string, x: number, y: number, more: Partial<NewEntity> = {}): NewEntity => ({ name, position: { x, y }, ...more });
    let build = emptyLayoutForm(inputs.research)._layout!.build;
    const apply = (edit: ReturnType<typeof placeEntities> | ReturnType<typeof setValues>) => {
        const outcome = edit(build, edit_data);
        if (outcome.kind !== 'edited') throw new Error(outcome.reason);
        build = outcome.build;
    };
    apply(placeEntities([
        at('infinity-chest', 0.5, 0.5),
        at('stack-inserter', 0.5, 1.5, { direction: 0 }),
        at('steel-chest', 0.5, 2.5),
    ]));
    apply(setValues([1], {
        infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false },
    }));
    apply(setValues([2], {
        use_filters: true,
        filter_mode: 'blacklist',
        filters: [
            { index: 2, name: 'iron-plate', quality: 'rare', comparator: '>=' },
            { index: 4, name: 'coal', quality: 'quality-unknown', comparator: '=' },
            { index: 5, name: 'copper-plate', quality: 'normal', comparator: '=' },
        ],
    }));

    const now = await openBuild(build);
    await act(async () => { now().select([2]); });

    // Only the counting row appears in the slot bar (2 of 5 slots are taken by non-counting rows, so 3 slots show)
    expect(inSettings().getByRole('button', { name: 'Filter 1: Copper plate' })).toBeTruthy();
    expect(inSettings().queryByRole('button', { name: /Filter \d+:.*Rare iron/i })).toBeNull();
    expect(inSettings().getByRole('button', { name: 'Add filter 3' })).toBeTruthy();
    expect(inSettings().queryByRole('button', { name: 'Add filter 4' })).toBeNull();

    // Blocking rows are shown apart with item, quality, comparator, reason ("stops the clock"), and their own Remove
    const blocking_box = document.getElementById('layout-settings')?.querySelector('[data-blocking-inserter-filters]') as HTMLElement;
    expect(blocking_box.textContent).toContain('Stops the clock');
    expect(blocking_box.textContent).toMatch(/iron.?plate/i);
    expect(blocking_box.textContent).toContain('>= rare');
    expect(blocking_box.textContent).toContain('Comparator is not = · stops the clock');
    expect(blocking_box.textContent).toContain('coal');
    expect(blocking_box.textContent).toContain('= quality-unknown');
    expect(blocking_box.textContent).toContain('Unknown quality · stops the clock');
    expect(within(blocking_box).getAllByRole('button', { name: 'Remove' })).toHaveLength(2);

    // Replace counting row -> keeps >=, quality-unknown, index 5, and blacklist
    await click(inSettings().getByRole('button', { name: /Filter \d+: Copper plate/ }));
    await pickFilterItem('steel plate', /^Steel plate$/i);
    const after_replace = [
        { index: 2, name: 'iron-plate', quality: 'rare', comparator: '>=' },
        { index: 4, name: 'coal', quality: 'quality-unknown', comparator: '=' },
        { index: 5, name: 'steel-plate', quality: 'normal', comparator: '=' },
    ];
    expect(recordIn(savedBuild(), 2).filters).toEqual(after_replace);
    expect(recordIn(savedBuild(), 2).filter_mode).toBe('blacklist');

    // Add -> takes lowest free index (1), keeps others untouched; 1 Undo restores
    await click(inSettings().getByRole('button', { name: 'Add filter 2' }));
    await pickFilterItem('plastic bar', /^Plastic bar$/i);
    expect(recordIn(savedBuild(), 2).filters).toEqual([
        ...after_replace,
        { index: 1, name: 'plastic-bar', quality: 'normal', comparator: '=' },
    ]);
    await act(async () => { now().undo(); });
    expect(recordIn(savedBuild(), 2).filters).toEqual(after_replace);

    // Reload persists exact rows and check List view matches settings (only steel-plate counts)
    const afterReload = await reloadPage();
    expect(recordIn(savedBuild(), 2).filters).toEqual(after_replace);
    await waitFor(() => expect(inserterOf(afterReload(), 2).row?.filters).toEqual([itemRef('steel-plate')]), SLOW);
    await clickView('List');
    await click(within(editorRoot()).getByRole('button', { name: /^Inserters/ }));
    await waitFor(() => expect(within(editorRoot()).getByRole('table', { name: 'Inserters' })).toBeTruthy(), SLOW);
    const inserters_table = within(editorRoot()).getByRole('table', { name: 'Inserters' });
    expect(inserters_table.textContent).toContain('Block list');
    await clickView('Layout');

    // Remove counting row -> blocking rows remain, panel says it stops the clock (never "automatic filters for the clock"), and Use automatic filters stays offered
    await act(async () => { afterReload().select([2]); });
    await click(inSettings().getByRole('button', { name: 'Filter 1: Steel plate' }));
    const clear_picker = await screen.findByRole('dialog', { name: /Choose an inserter filter/ });
    await click(within(clear_picker).getByRole('button', { name: 'Clear slot' }));
    expect(recordIn(savedBuild(), 2).filters).toEqual([
        { index: 2, name: 'iron-plate', quality: 'rare', comparator: '>=' },
        { index: 4, name: 'coal', quality: 'quality-unknown', comparator: '=' },
    ]);
    expect(inSettings().getByText(/Stops the clock until the filter rows below are removed or replaced\./i)).toBeTruthy();
    expect(inSettings().queryByText(/Automatic filters for the clock/i)).toBeNull();
    expect(inSettings().getByRole('button', { name: 'Use automatic filters' })).toBeTruthy();

    // Use automatic filters removes ALL rows (including non-counting) and mode; 1 Undo restores them
    await click(inSettings().getByRole('button', { name: 'Use automatic filters' }));
    expect(recordIn(savedBuild(), 2)).not.toHaveProperty('filters');
    expect(recordIn(savedBuild(), 2)).not.toHaveProperty('use_filters');
    expect(recordIn(savedBuild(), 2)).not.toHaveProperty('filter_mode');
    await act(async () => { afterReload().undo(); });
    expect(recordIn(savedBuild(), 2).filters).toEqual([
        { index: 2, name: 'iron-plate', quality: 'rare', comparator: '>=' },
        { index: 4, name: 'coal', quality: 'quality-unknown', comparator: '=' },
    ]);
});

it('handles many inserters with non-counting rows, a full inserter, and unanswered/answered circuit-set inserters', async () => {
    const at = (name: string, x: number, y: number, more: Partial<NewEntity> = {}): NewEntity => ({ name, position: { x, y }, ...more });
    let build = emptyLayoutForm(inputs.research)._layout!.build;
    const apply = (edit: ReturnType<typeof placeEntities> | ReturnType<typeof setValues> | ReturnType<typeof setEntityAdditions>) => {
        const outcome = edit(build, edit_data);
        if (outcome.kind !== 'edited') throw new Error(outcome.reason);
        build = outcome.build;
    };
    const xs = [0, 4, 8, 12];
    apply(placeEntities(xs.flatMap(x => [
        at('infinity-chest', x + 0.5, 0.5),
        at('stack-inserter', x + 0.5, 1.5, { direction: 0 }),
        at('steel-chest', x + 0.5, 2.5),
    ])));
    apply(setValues([1, 4, 7, 10], {
        infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false },
    }));
    // Entity 2: ordinary, counting [iron-plate] at index 4 + ignored >= at index 2
    apply(setValues([2], {
        use_filters: true,
        filters: [
            { index: 2, name: 'coal', quality: 'rare', comparator: '>=' },
            { index: 4, name: 'iron-plate', quality: 'normal', comparator: '=' },
        ],
    }));
    // Entity 5: ordinary, full (5 rows: counting [iron-plate] + 4 ignored)
    apply(setValues([5], {
        use_filters: true,
        filters: [
            { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' },
            { index: 2, name: 'coal', quality: 'rare', comparator: '>=' },
            { index: 3, name: 'stone', quality: 'quality-unknown', comparator: '=' },
            { index: 4, comparator: '=' },
            { index: 5, name: 'wood', quality: 'epic', comparator: '<' },
        ],
    }));
    // Entity 8: unanswered circuit-set with counting [iron-plate] + ignored >= (shown WITHOUT Remove)
    apply(setValues([8], {
        use_filters: true,
        filter_mode: 'blacklist',
        filters: [
            { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' },
            { index: 3, name: 'stone', quality: 'rare', comparator: '>=' },
        ],
    }));
    build = withCircuits(build, 8, ['filters']);
    // Entity 11: ordinary, different counting [copper-plate] + no ignored rows
    apply(setValues([11], {
        use_filters: true,
        filters: [{ index: 3, name: 'copper-plate', quality: 'normal', comparator: '=' }],
    }));

    const now = await openBuild(build);

    // Unanswered circuit-set inserter 8 shows blueprint blocking row WITH reason ("stops the clock") and WITHOUT Remove
    await act(async () => { now().select([8]); });
    const wired_blocking = document.getElementById('layout-settings')?.querySelector('[data-blocking-inserter-filters]') as HTMLElement;
    expect(wired_blocking.textContent).toContain('>= rare');
    expect(wired_blocking.textContent).toContain('Comparator is not = · stops the clock');
    expect(within(wired_blocking).queryByRole('button', { name: 'Remove' })).toBeNull();

    // Multi-select [2, 5, 8]: same counting [iron-plate], all 3 stop the clock and entity 5 also has an empty row
    await act(async () => { now().select([2, 5, 8]); });
    expect(document.getElementById('layout-settings')?.querySelector('[data-blocking-inserter-filters]')?.textContent)
        .toBe('3 inserters have filter rows that stop the clock. Remove or replace them to solve.');
    expect(document.getElementById('layout-settings')?.querySelector('[data-ignored-inserter-filters]')?.textContent)
        .toBe('1 inserter has empty filter rows that do not count.');

    // Adding a filter is refused naming the full inserter (Inserter 2 = entity 5), leaving all 3 unchanged
    const snap_before = structuredClone(savedBuild().entities.filter(e => [2, 5, 8].includes(e.entity_number)));
    expect(inSettings().queryByRole('button', { name: 'Add filter 2' })).toBeNull();
    expect(inSettings().getByRole('button', { name: 'Filter 1: Iron plate' })).toBeTruthy();
    expect(savedBuild().entities.filter(e => [2, 5, 8].includes(e.entity_number))).toEqual(snap_before);

    // Replace counting filter across [2, 5, 8] -> succeeds, keeps kept rows on 2 & 5, leaves blueprint untouched on circuit 8
    await click(inSettings().getByRole('button', { name: 'Filter 1: Iron plate' }));
    await pickFilterItem('steel plate', /^Steel plate$/i);
    expect(recordIn(savedBuild(), 2).filters).toEqual([
        { index: 2, name: 'coal', quality: 'rare', comparator: '>=' },
        { index: 4, name: 'steel-plate', quality: 'normal', comparator: '=' },
    ]);
    expect((recordIn(savedBuild(), 5).filters as unknown[])[0]).toEqual({ index: 1, name: 'steel-plate', quality: 'normal', comparator: '=' });
    expect(recordIn(savedBuild(), 5).filters).toHaveLength(5);
    expect(recordIn(savedBuild(), 8).filters).toEqual([
        { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' },
        { index: 3, name: 'stone', quality: 'rare', comparator: '>=' },
    ]);
    expect(recordIn(savedBuild(), 8).circuit_set).toEqual({ filters: [itemRef('steel-plate')] });

    // Once circuit 8 is answered, only 2 of the 3 inserters report blocking rows
    await waitFor(() => expect(now().facts.circuit_filters.get(8)).toBe(true), SLOW);
    expect(document.getElementById('layout-settings')?.querySelector('[data-blocking-inserter-filters]')?.textContent)
        .toBe('2 inserters have filter rows that stop the clock. Remove or replace them to solve.');

    // Answered circuit 8 alone hides blueprint blocking/ignored row warnings
    await act(async () => { now().select([8]); });
    expect(document.getElementById('layout-settings')?.querySelector('[data-blocking-inserter-filters]')).toBeNull();
    expect(document.getElementById('layout-settings')?.querySelector('[data-ignored-inserter-filters]')).toBeNull();

    // Mixed selection [2, 11]: choosing item replaces counting rows only, keeping ignored >= on 2
    await act(async () => { now().select([2, 11]); });
    expect(inSettings().getByText(/Different values across 2 inserters/)).toBeTruthy();
    await click(inSettings().getByRole('button', { name: 'Add filter 1' }));
    await pickFilterItem('plastic bar', /^Plastic bar$/i);
    expect(recordIn(savedBuild(), 2).filters).toEqual([
        { index: 2, name: 'coal', quality: 'rare', comparator: '>=' },
        { index: 4, name: 'plastic-bar', quality: 'normal', comparator: '=' },
    ]);
    expect(recordIn(savedBuild(), 11).filters).toEqual([
        { index: 3, name: 'plastic-bar', quality: 'normal', comparator: '=' },
    ]);

    // 1 Undo restores [2, 11], and reload persists
    await act(async () => { now().undo(); });
    expect(recordIn(savedBuild(), 2).filters).toEqual([
        { index: 2, name: 'coal', quality: 'rare', comparator: '>=' },
        { index: 4, name: 'steel-plate', quality: 'normal', comparator: '=' },
    ]);
    expect(recordIn(savedBuild(), 11).filters).toEqual([
        { index: 3, name: 'copper-plate', quality: 'normal', comparator: '=' },
    ]);
    await reloadPage();
    expect(recordIn(savedBuild(), 2).filters).toEqual([
        { index: 2, name: 'coal', quality: 'rare', comparator: '>=' },
        { index: 4, name: 'steel-plate', quality: 'normal', comparator: '=' },
    ]);
});

it('keeps editing by item when two inserters hold the same counting filters in different slot orders', async () => {
    const at = (name: string, x: number, y: number, more: Partial<NewEntity> = {}): NewEntity => ({ name, position: { x, y }, ...more });
    let build = emptyLayoutForm(inputs.research)._layout!.build;
    const apply = (edit: ReturnType<typeof placeEntities> | ReturnType<typeof setValues>) => {
        const outcome = edit(build, edit_data);
        if (outcome.kind !== 'edited') throw new Error(outcome.reason);
        build = outcome.build;
    };
    apply(placeEntities([
        at('infinity-chest', 0.5, 0.5),
        at('stack-inserter', 0.5, 1.5, { direction: 0 }),
        at('steel-chest', 0.5, 2.5),
        at('infinity-chest', 4.5, 0.5),
        at('stack-inserter', 4.5, 1.5, { direction: 0 }),
        at('steel-chest', 4.5, 2.5),
    ]));
    apply(setValues([1, 4], {
        infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false },
    }));
    // Entity 2 has iron-plate at index 1; entity 5 has iron-plate at index 4
    apply(setValues([2], {
        use_filters: true,
        filters: [{ index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' }],
    }));
    apply(setValues([5], {
        use_filters: true,
        filters: [{ index: 4, name: 'iron-plate', quality: 'normal', comparator: '=' }],
    }));

    const now = await openBuild(build);
    await act(async () => { now().select([2, 5]); });

    // Add copper-plate -> lands at index 2 on entity 2 and index 1 on entity 5 (different index orders!)
    await click(inSettings().getByRole('button', { name: 'Add filter 2' }));
    await pickFilterItem('copper plate', /^Copper plate$/i);
    expect(recordIn(savedBuild(), 2).filters).toEqual([
        { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' },
        { index: 2, name: 'copper-plate', quality: 'normal', comparator: '=' },
    ]);
    expect(recordIn(savedBuild(), 5).filters).toEqual([
        { index: 4, name: 'iron-plate', quality: 'normal', comparator: '=' },
        { index: 1, name: 'copper-plate', quality: 'normal', comparator: '=' },
    ]);

    // Panel still treats them as the same counting filters (NOT "Different values") and shows both slots
    expect(inSettings().queryByText(/Different values/)).toBeNull();
    expect(inSettings().getByRole('button', { name: 'Filter 1: Iron plate' })).toBeTruthy();
    expect(inSettings().getByRole('button', { name: 'Filter 2: Copper plate' })).toBeTruthy();

    // Replacing copper-plate with steel-plate keeps iron-plate at index 1 on entity 2 and index 4 on entity 5
    await click(inSettings().getByRole('button', { name: 'Filter 2: Copper plate' }));
    await pickFilterItem('steel plate', /^Steel plate$/i);
    expect(recordIn(savedBuild(), 2).filters).toEqual([
        { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' },
        { index: 2, name: 'steel-plate', quality: 'normal', comparator: '=' },
    ]);
    expect(recordIn(savedBuild(), 5).filters).toEqual([
        { index: 4, name: 'iron-plate', quality: 'normal', comparator: '=' },
        { index: 1, name: 'steel-plate', quality: 'normal', comparator: '=' },
    ]);

    // Removing steel-plate leaves iron-plate at index 1 on entity 2 and index 4 on entity 5
    await click(inSettings().getByRole('button', { name: 'Filter 2: Steel plate' }));
    const picker = await screen.findByRole('dialog', { name: /Choose an inserter filter/ });
    await click(within(picker).getByRole('button', { name: 'Clear slot' }));
    expect(recordIn(savedBuild(), 2).filters).toEqual([
        { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' },
    ]);
    expect(recordIn(savedBuild(), 5).filters).toEqual([
        { index: 4, name: 'iron-plate', quality: 'normal', comparator: '=' },
    ]);

    // One Undo restores steel-plate at index 2 on entity 2 and index 1 on entity 5
    await act(async () => { now().undo(); });
    expect(recordIn(savedBuild(), 2).filters).toEqual([
        { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' },
        { index: 2, name: 'steel-plate', quality: 'normal', comparator: '=' },
    ]);
    expect(recordIn(savedBuild(), 5).filters).toEqual([
        { index: 4, name: 'iron-plate', quality: 'normal', comparator: '=' },
        { index: 1, name: 'steel-plate', quality: 'normal', comparator: '=' },
    ]);
});

it('blocks Generate for a >= filter row until removed, keeps Block list mode and avoids writing inferred items, refuses losing a 5th inferred item, skips no-op Undo, caps multi-inserter slots, and shrinks multi Hand size label', async () => {
    const at = (name: string, x: number, y: number, more: Partial<NewEntity> = {}): NewEntity => ({ name, position: { x, y }, ...more });
    let build = emptyLayoutForm(inputs.research)._layout!.build;
    const apply = (edit: ReturnType<typeof placeEntities> | ReturnType<typeof setValues>) => {
        const outcome = edit(build, edit_data);
        if (outcome.kind !== 'edited') throw new Error(outcome.reason);
        build = outcome.build;
    };
    // 1 & 2: infinity-chest (iron-plate, copper-plate) -> stack-inserter (2) -> steel-chest
    // with Block list, = iron-plate, >= copper-plate
    apply(placeEntities([
        at('infinity-chest', 0.5, 0.5),
        at('stack-inserter', 0.5, 1.5, { direction: 0 }),
        at('steel-chest', 0.5, 2.5),
        // 3: infinity-chest with 5 loader ingredients -> stack-inserter (5) -> assembling-machine-3 (loader), with 1 kept empty row
        at('infinity-chest', 6.5, 0.5),
        at('stack-inserter', 6.5, 1.5, { direction: 0 }),
        at('assembling-machine-3', 6.5, 3.5),
        // 4: infinity-chest (iron-plate only) -> stack-inserter (8) -> steel-chest (no kept rows)
        at('infinity-chest', 12.5, 0.5),
        at('stack-inserter', 12.5, 1.5, { direction: 0 }),
        at('steel-chest', 12.5, 2.5),
        // 5 & 6: two inserters with copper-plate and 2/1 kept rows
        at('infinity-chest', 18.5, 0.5),
        at('stack-inserter', 18.5, 1.5, { direction: 0 }),
        at('steel-chest', 18.5, 2.5),
        at('infinity-chest', 22.5, 0.5),
        at('stack-inserter', 22.5, 1.5, { direction: 0 }),
        at('steel-chest', 22.5, 2.5),
    ]));
    apply(setValues([1], {
        infinity_settings: {
            filters: [
                { index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' },
                { index: 2, name: 'copper-plate', quality: 'normal', count: 100, mode: 'at-least' },
            ],
            remove_unfiltered_items: false,
        },
    }));
    apply(setValues([2], {
        use_filters: true,
        filter_mode: 'blacklist',
        filters: [
            { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' },
            { index: 2, name: 'copper-plate', quality: 'rare', comparator: '>=' },
        ],
    }));
    apply(setValues([4], {
        infinity_settings: {
            filters: [
                { index: 1, name: 'inserter', quality: 'normal', count: 100, mode: 'at-least' },
                { index: 2, name: 'electronic-circuit', quality: 'normal', count: 100, mode: 'at-least' },
                { index: 3, name: 'iron-gear-wheel', quality: 'normal', count: 100, mode: 'at-least' },
                { index: 4, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' },
                { index: 5, name: 'transport-belt', quality: 'normal', count: 100, mode: 'at-least' },
            ],
            remove_unfiltered_items: false,
        },
    }));
    apply(setValues([6], { recipe: 'loader' }));
    apply(setValues([5], {
        use_filters: true,
        filter_mode: 'whitelist',
        filters: [{ index: 1, comparator: '=' }],
    }));
    apply(setValues([7, 10, 13], {
        infinity_settings: {
            filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }],
            remove_unfiltered_items: false,
        },
    }));
    apply(setValues([11], {
        use_filters: true,
        filters: [
            { index: 1, name: 'copper-plate', quality: 'normal', comparator: '=' },
            { index: 2, name: 'iron-plate', quality: 'rare', comparator: '>=' },
            { index: 3, name: 'coal', quality: 'quality-unknown', comparator: '=' },
        ],
    }));
    apply(setValues([14], {
        use_filters: true,
        filters: [
            { index: 1, name: 'copper-plate', quality: 'normal', comparator: '=' },
            { index: 2, comparator: '=' },
        ],
    }));

    const now = await openBuild(build);

    // Generate is blocked while >= copper-plate is present, and panel says it stops the clock
    await act(async () => { now().select([2]); });
    expect((header().getByRole('button', { name: 'Generate' }) as HTMLButtonElement).disabled).toBe(true);
    const block_box = document.getElementById('layout-settings')?.querySelector('[data-blocking-inserter-filters]') as HTMLElement;
    expect(block_box.textContent).toContain('Stops the clock');
    expect(block_box.textContent).toContain('>= rare');

    // Remove = iron-plate -> Block list stays shown & pressed; choosing an item writes ONLY that item, never inferred items
    await click(inSettings().getByRole('button', { name: 'Filter 1: Iron plate' }));
    const iron_picker = await screen.findByRole('dialog', { name: /Choose an inserter filter/ });
    await click(within(iron_picker).getByRole('button', { name: 'Clear slot' }));
    expect(recordIn(savedBuild(), 2)).toMatchObject({
        filter_mode: 'blacklist',
        filters: [{ index: 2, name: 'copper-plate', quality: 'rare', comparator: '>=' }],
    });
    expect(inSettings().getByRole('button', { name: 'Block list' }).getAttribute('aria-pressed')).toBe('true');
    expect(inSettings().getByText(/Stops the clock until the filter row below is removed or replaced\./i)).toBeTruthy();
    await click(inSettings().getByRole('button', { name: 'Add filter 1' }));
    await pickFilterItem('steel plate', /^Steel plate$/i);
    expect(recordIn(savedBuild(), 2).filters).toEqual([
        { index: 2, name: 'copper-plate', quality: 'rare', comparator: '>=' },
        { index: 1, name: 'steel-plate', quality: 'normal', comparator: '=' },
    ]);
    expect(recordIn(savedBuild(), 2).filter_mode).toBe('blacklist');

    // Remove >= copper-plate -> clears the blocking cause (only = steel-plate remains on entity 2)
    await click(within(document.getElementById('layout-settings')?.querySelector('[data-blocking-inserter-filters]') as HTMLElement).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(now().facts.blockers.paste_causes.filter(c => c.entity_number === 2)).toEqual([]), SLOW);

    // Five inferred items beside one kept empty row: replacing slot 1 refuses (drops none), removing slot 1 keeps the 5th
    await act(async () => { now().select([5]); });
    const snap_5 = structuredClone(recordIn(savedBuild(), 5));
    const undo_before_refusal = now().can_undo;
    await click(inSettings().getByRole('button', { name: /Filter 1:.*\(auto\)/ }));
    await pickFilterItem('plastic bar', /^Plastic bar$/i);
    expect(screen.getAllByText(/does not have enough free filter slots/i).length).toBeGreaterThan(0);
    expect(recordIn(savedBuild(), 5)).toEqual(snap_5);
    expect(now().can_undo).toBe(undo_before_refusal);

    await click(inSettings().getByRole('button', { name: /Filter 1:.*\(auto\)/ }));
    const auto_rm_picker = await screen.findByRole('dialog', { name: /Choose an inserter filter/ });
    await click(within(auto_rm_picker).getByRole('button', { name: 'Clear slot' }));
    expect(recordIn(savedBuild(), 5).filters).toHaveLength(5);
    expect((recordIn(savedBuild(), 5).filters as { name?: string }[]).some(row => row.name === 'transport-belt')).toBe(true);

    // Clearing the only automatic item without kept rows makes NO edit and NO Undo step
    await act(async () => { now().select([8]); });
    const build_before_noop = now().build;
    await click(inSettings().getByRole('button', { name: 'Filter 1: Iron plate (auto)' }));
    const noop_picker = await screen.findByRole('dialog', { name: /Choose an inserter filter/ });
    await click(within(noop_picker).getByRole('button', { name: 'Clear slot' }));
    expect(now().build).toBe(build_before_noop);

    // Many inserters [11, 14]: only 3 slots shown (2 free on entity 11), and Hand size label is shrunk
    await act(async () => { now().select([11, 14]); });
    expect(inSettings().getByRole('button', { name: 'Filter 1: Copper plate' })).toBeTruthy();
    expect(inSettings().getByRole('button', { name: 'Add filter 3' })).toBeTruthy();
    expect(inSettings().queryByRole('button', { name: 'Add filter 4' })).toBeNull();
    const hand_label = inSettings().getByText('Hand size', { selector: 'label' });
    expect(hand_label.getAttribute('data-shrink')).toBe('true');
});

it('handles unanswered circuit inserter rules through the page: Block list excludes nothing inferred, 6-item replace refused, clearing sole auto item saves [], and Clear filters answers [] on kept >= row', async () => {
    const at = (name: string, x: number, y: number, more: Partial<NewEntity> = {}): NewEntity => ({ name, position: { x, y }, ...more });
    let build = emptyLayoutForm(inputs.research)._layout!.build;
    const apply = (edit: ReturnType<typeof placeEntities> | ReturnType<typeof setValues>) => {
        const outcome = edit(build, edit_data);
        if (outcome.kind !== 'edited') throw new Error(outcome.reason);
        build = outcome.build;
    };
    // Case A: electronic-circuit assembler fed by unanswered circuit-set blacklist inserter (2) with only >= rare coal
    // Case B: fusion-reactor-equipment assembler fed by unanswered circuit-set allow-list inserter (5) with no saved rows and all 6 ingredients
    // Case C: iron-gear-wheel assembler fed by unanswered circuit-set allow-list inserter (8) with only iron-plate supplied
    apply(placeEntities([
        at('infinity-chest', 0.5, 0.5),
        at('stack-inserter', 0.5, 1.5, { direction: 0 }),
        at('assembling-machine-3', 0.5, 3.5),
        at('infinity-chest', 8.5, 0.5),
        at('stack-inserter', 8.5, 1.5, { direction: 0 }),
        at('assembling-machine-3', 8.5, 3.5),
        at('infinity-chest', 16.5, 0.5),
        at('stack-inserter', 16.5, 1.5, { direction: 0 }),
        at('assembling-machine-3', 16.5, 3.5),
    ]));
    apply(setValues([1], {
        infinity_settings: {
            filters: [
                { index: 1, name: 'copper-cable', quality: 'normal', count: 100, mode: 'at-least' },
                { index: 2, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' },
            ],
            remove_unfiltered_items: false,
        },
    }));
    apply(setValues([2], {
        use_filters: true,
        filter_mode: 'blacklist',
        filters: [{ index: 1, name: 'coal', quality: 'rare', comparator: '>=' }],
    }));
    apply(setValues([3], { recipe: 'electronic-circuit' }));
    apply(setValues([4], {
        infinity_settings: {
            filters: [
                { index: 1, name: 'fission-reactor-equipment', quality: 'normal', count: 100, mode: 'at-least' },
                { index: 2, name: 'fusion-power-cell', quality: 'normal', count: 100, mode: 'at-least' },
                { index: 3, name: 'tungsten-plate', quality: 'normal', count: 100, mode: 'at-least' },
                { index: 4, name: 'carbon-fiber', quality: 'normal', count: 100, mode: 'at-least' },
                { index: 5, name: 'supercapacitor', quality: 'normal', count: 100, mode: 'at-least' },
                { index: 6, name: 'quantum-processor', quality: 'normal', count: 100, mode: 'at-least' },
            ],
            remove_unfiltered_items: false,
        },
    }));
    apply(setValues([6], { recipe: 'fusion-reactor-equipment' }));
    apply(setValues([7], {
        infinity_settings: {
            filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }],
            remove_unfiltered_items: false,
        },
    }));
    apply(setValues([8], {
        use_filters: true,
        filters: [{ index: 1, name: 'coal', quality: 'rare', comparator: '>=' }],
    }));
    apply(setValues([9], { recipe: 'iron-gear-wheel' }));
    build = withCircuits(build, 2, ['filters']);
    build = withCircuits(build, 5, ['filters']);
    build = withCircuits(build, 8, ['filters']);

    const now = await openBuild(build);

    // Case A: Block list visible and pressed, Clear filters directly answers [], Undo restores null, picking steel-plate writes ONLY steel-plate
    await act(async () => { now().select([2]); });
    expect(document.getElementById('layout-settings')?.querySelector('[data-unused-field="filter_mode"]')).toBeNull();
    expect(inSettings().getByRole('button', { name: 'Block list' }).getAttribute('aria-pressed')).toBe('true');
    await click(inSettings().getByRole('button', { name: 'Clear filters' }));
    expect(recordIn(savedBuild(), 2).circuit_set).toEqual({ filters: [] });
    expect(recordIn(savedBuild(), 2).filters).toEqual([{ index: 1, name: 'coal', quality: 'rare', comparator: '>=' }]);
    expect(recordIn(savedBuild(), 2).filter_mode).toBe('blacklist');
    await act(async () => { now().undo(); });
    expect(recordIn(savedBuild(), 2).circuit_set).toEqual({ filters: null });
    await click(inSettings().getByRole('button', { name: 'Add filter 1' }));
    await pickFilterItem('steel plate', /^Steel plate$/i);
    expect(recordIn(savedBuild(), 2).circuit_set).toEqual({ filters: [itemRef('steel-plate')] });
    expect(recordIn(savedBuild(), 2).filters).toEqual([{ index: 1, name: 'coal', quality: 'rare', comparator: '>=' }]);
    expect(recordIn(savedBuild(), 2).filter_mode).toBe('blacklist');

    // Case B: replacing automatic slot 1 with 6 inferred ingredients is refused without dropping items or changing circuit_set.filters
    await act(async () => { now().select([5]); });
    const undo_before = now().can_undo;
    const snap_5 = structuredClone(recordIn(savedBuild(), 5));
    await click(inSettings().getByRole('button', { name: /Filter 1:.*\(auto\)/ }));
    await pickFilterItem('steel plate', /^Steel plate$/i);
    expect(screen.getAllByText(/does not have enough free filter slots/i).length).toBeGreaterThan(0);
    expect(recordIn(savedBuild(), 5)).toEqual(snap_5);
    expect(recordIn(savedBuild(), 5).circuit_set).toEqual({ filters: null });
    expect(now().can_undo).toBe(undo_before);

    // Case C: clearing the sole automatic iron-plate slot saves [], keeps >= rare coal, clears filter-comparator blocker, and Undo restores null
    await act(async () => { now().select([8]); });
    expect(now().facts.blockers.paste_causes.some(c => c.entity_number === 8 && c.code === 'filter-comparator')).toBe(true);
    await click(inSettings().getByRole('button', { name: 'Filter 1: Iron plate (auto)' }));
    const clear_picker = await screen.findByRole('dialog', { name: /Choose an inserter filter/ });
    await click(within(clear_picker).getByRole('button', { name: 'Clear slot' }));
    expect(recordIn(savedBuild(), 8).circuit_set).toEqual({ filters: [] });
    expect(recordIn(savedBuild(), 8).filters).toEqual([{ index: 1, name: 'coal', quality: 'rare', comparator: '>=' }]);
    await waitFor(() => expect(now().facts.blockers.paste_causes.filter(c => c.entity_number === 8)).toEqual([]), SLOW);
    await act(async () => { now().undo(); });
    expect(recordIn(savedBuild(), 8).circuit_set).toEqual({ filters: null });
});

it('clears front-end supply without showing a stale value in Connections while a read is pending or fails (external and build-filled belts)', async () => {
    const at = (name: string, x: number, y: number, more: Partial<NewEntity> = {}): NewEntity => ({ name, position: { x, y }, ...more });
    let build = emptyLayoutForm(inputs.research)._layout!.build;
    const apply = (edit: ReturnType<typeof placeEntities> | ReturnType<typeof setValues> | ReturnType<typeof setEntityAdditions> | ReturnType<typeof setBeltAdditions>) => {
        const outcome = edit(build, edit_data);
        if (outcome.kind !== 'edited') throw new Error(outcome.reason);
        build = outcome.build;
    };
    // Build-filled front pickup (1..8): infinity chest -> inserter -> gear assembler -> inserter -> belt -> front-pickup inserter (7) -> steel chest
    // External front pickup (9..12): belt (9,10) with stated item -> front-pickup inserter (11) -> steel chest (12)
    apply(placeEntities([
        at('infinity-chest', -5.5, 4.5), // 1
        at('stack-inserter', -4.5, 4.5, { direction: 12 }), // 2
        at('assembling-machine-3', -2.5, 4.5), // 3: gear assembler (build-filled belt source)
        at('stack-inserter', -0.5, 4.5, { direction: 12 }), // 4: drops gears onto belt 5
        at('turbo-transport-belt', 0.5, 4.5, { direction: 4 }), // 5
        at('turbo-transport-belt', 1.5, 4.5, { direction: 4 }), // 6
        at('stack-inserter', 2.5, 4.5, { direction: 12 }), // 7: build-filled front pickup (calculated null)
        at('steel-chest', 3.5, 4.5), // 8
        at('turbo-transport-belt', 0.5, 10.5, { direction: 4 }), // 9
        at('turbo-transport-belt', 1.5, 10.5, { direction: 4 }), // 10
        at('stack-inserter', 2.5, 10.5, { direction: 12 }), // 11: external front pickup (calculated 'kept_fed')
        at('steel-chest', 3.5, 10.5), // 12
    ]));
    apply(setValues([1], {
        infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false },
    }));
    apply(setValues([3], { recipe: 'iron-gear-wheel' }));
    apply(setBeltAdditions(9, { lane_1: { item: itemRef('copper-plate') }, lane_2: { item: null } }));
    apply(setEntityAdditions([7, 11], { front_end_supply: 'moving' }));

    const now = await openBuild(build);
    const readSupplyInList = async (entity_number: number): Promise<string> => {
        await openList('Inserters');
        const label = now().entityOf(entity_number)!.label!;
        const details_btn = screen.getByRole('button', { name: new RegExp(`^Details of ${label}\\b`) });
        if (details_btn.getAttribute('aria-expanded') !== 'true') await click(details_btn);
        const table = screen.getByRole('table', { name: 'Inserters' });
        const dt = within(table).getAllByText('Front-end supply').find(el => el.tagName === 'DT');
        return dt?.nextElementSibling?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    };

    // Case 1: External belt (entity 11, calculated 'kept_fed')
    await act(async () => { now().select([11]); });
    await click(inSettings().getByRole('tab', { name: 'Connections' }));
    expect(inSettings().getByRole('combobox', { name: 'Front-end supply' }).textContent).toBe('Under-fed and moving');

    const pending_ext = holdRead();
    await click(inSettings().getByRole('button', { name: 'Clear supply' }));
    expect(now().facts.read_state).toBe('reading');
    // Side panel (Connections) while pending: immediately shows Full and kept fed (not stale Under-fed and moving)
    expect(inSettings().getByRole('combobox', { name: 'Front-end supply' }).textContent).toBe('Full and kept fed');
    expect(await readSupplyInList(11)).toBe('Full and kept fed, automatic');

    // After read fails: same non-stale Full and kept fed
    await act(async () => { pending_ext.fail(); });
    await waitFor(() => expect(now().facts.read_state).toBe('failed'), SLOW);
    expect(await readSupplyInList(11)).toBe('Full and kept fed, automatic');
    await clickView('Layout');
    expect(inSettings().getByRole('combobox', { name: 'Front-end supply' }).textContent).toBe('Full and kept fed');

    // After successful read: still Full and kept fed
    await act(async () => { now().edit(setValues([11], { override_stack_size: 4 })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now().undo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(inSettings().getByRole('combobox', { name: 'Front-end supply' }).textContent).toBe('Full and kept fed');
    expect(await readSupplyInList(11)).toBe('Full and kept fed, automatic');

    // Case 2: Build-filled belt (entity 7, calculated null)
    await clickView('Layout');
    await act(async () => { now().select([7]); });
    await click(inSettings().getByRole('tab', { name: 'Connections' }));
    expect(inSettings().getByRole('combobox', { name: 'Front-end supply' }).textContent).toBe('Under-fed and moving');

    const pending_built = holdRead();
    await click(inSettings().getByRole('button', { name: 'Clear supply' }));
    expect(now().facts.read_state).toBe('reading');
    // Side panel while pending: immediately shows Not set (not stale Under-fed and moving)
    expect(inSettings().getByRole('combobox', { name: 'Front-end supply' }).textContent).toBe('Not set');
    expect(await readSupplyInList(7)).toBe('Not set');

    // After read fails: same Not set
    await act(async () => { pending_built.fail(); });
    await waitFor(() => expect(now().facts.read_state).toBe('failed'), SLOW);
    expect(await readSupplyInList(7)).toBe('Not set');
    await clickView('Layout');
    expect(inSettings().getByRole('combobox', { name: 'Front-end supply' }).textContent).toBe('Not set');

    // After successful read: still Not set
    await act(async () => { now().edit(setValues([7], { override_stack_size: 4 })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now().undo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(inSettings().getByRole('combobox', { name: 'Front-end supply' }).textContent).toBe('Not set');
    expect(await readSupplyInList(7)).toBe('Not set');
});
