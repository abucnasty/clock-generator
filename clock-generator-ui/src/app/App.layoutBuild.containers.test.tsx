// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { isBlockingQuestion, itemRef, placeEntities, setEntityAdditions, setValues, type LayoutEdit, type NewEntity } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import type * as Configuration from '@/features/configuration';
import { EDITOR_PARTS, useEditor, type Editor, type EditorPart } from '@/features/layout-editor';
import { pageWidth } from '@/test/fixtures';
import { cableLayout } from '@/test/layoutBuild';
import { planAdmission } from '@/test/planAdmission';
import { pointerHits } from '@/test/pointerHits';
import { startWorker } from '@/test/simulationWorker';
import { buildKey, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import { emptyLayoutForm, layoutForm } from '@/utils/configForm/layoutForm';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 30_000 });
const { edit_data, inputs } = cableLayout(engine);
const SLOW = { timeout: 10_000 };

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
let layout_read_count = 0;
let beforeRead: () => Promise<void> = async () => {};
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
        if (query.kind === 'layout-read') {
            layout_read_count += 1;
            await beforeRead();
        }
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
const inSettings = () => within(document.getElementById('layout-settings')!);
const click = (element: Element) => act(async () => { fireEvent.click(element); });
const clickView = (label: 'Layout' | 'List' | 'Diagram') => click(within(screen.getByRole('group', { name: 'How the build is shown' })).getByRole('button', { name: label }));
const savedBuild = () => JSON.parse(localStorage.getItem(buildKey(sessionStorage.getItem(TAB_BUILD_KEY)!)) ?? '{}') as LayoutBuild;
const savedEntity = (entity_number: number) => {
    const found = savedBuild().entities.find(entity => entity.entity_number === entity_number);
    if (found === undefined) throw new Error(`missing saved entity ${entity_number}`);
    return found as Record<string, unknown>;
};

function chestOf(editor: Editor, number: number) {
    const entity = editor.entityOf(number);
    if (entity?.kind !== 'chest') throw new Error(`expected chest ${number}`);
    return entity;
}
function drillOf(editor: Editor, number: number) {
    const entity = editor.entityOf(number);
    if (entity?.kind !== 'drill') throw new Error(`expected drill ${number}`);
    return entity;
}

const at = (name: string, x: number, y: number, more: Partial<NewEntity> = {}): NewEntity => ({ name, position: { x, y }, ...more });
function makeBuild(entities: NewEntity[], ...edits: LayoutEdit[]): LayoutBuild {
    const start = emptyLayoutForm(inputs.research)._layout!.build;
    const placed = placeEntities(entities)(start, edit_data);
    if (placed.kind === 'refused') throw new Error(placed.reason);
    return edits.reduce((open, edit) => {
        const outcome = edit(open, edit_data);
        if (outcome.kind === 'refused') throw new Error(outcome.reason);
        return outcome.build;
    }, placed.build);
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

async function selectEntity(now: () => Editor, entity_number: number) {
    await act(async () => { now().select([entity_number]); });
    await waitFor(() => expect(document.getElementById('layout-settings')).not.toBeNull(), SLOW);
}

async function chooseSelectOption(scope: ReturnType<typeof within>, label: string, option_text: RegExp | string) {
    const combobox = scope.getByRole('combobox', { name: label });
    await act(async () => { fireEvent.mouseDown(combobox); });
    const listbox = await screen.findByRole('listbox');
    await click(within(listbox).getByRole('option', { name: option_text }));
}

async function selectOptionNames(scope: ReturnType<typeof within>, label: string): Promise<string[]> {
    const combobox = scope.getByRole('combobox', { name: label });
    await act(async () => { fireEvent.mouseDown(combobox); });
    const listbox = await screen.findByRole('listbox');
    const names = within(listbox).getAllByRole('option').map(option => option.textContent?.trim() ?? '');
    await act(async () => { fireEvent.keyDown(listbox, { key: 'Escape' }); });
    return names;
}

async function pickItemField(scope: ReturnType<typeof within>, label: string | RegExp, query: string, button_name: RegExp) {
    await click(scope.getByRole('button', { name: label }));
    const dialog = await screen.findByRole('dialog', { name: new RegExp(label) });
    const search = within(dialog).getByRole('textbox');
    await act(async () => { fireEvent.change(search, { target: { value: query } }); });
    await click(within(dialog).getByRole('button', { name: button_name }));
    await click(within(dialog).getByRole('button', { name: 'Apply' }));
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
}, 30_000);

beforeEach(() => {
    pointerHits();
    layout_read_count = 0;
    beforeRead = async () => {};
    pageWidth(1280);
    localStorage.clear();
    sessionStorage.clear();
});

afterEach(() => {
    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
});

it('warns on an unsupplied chest and empty requester chest, locks requester picker to normal quality, validates slot limits, and persists across reload', async () => {
    const build = makeBuild([
        at('steel-chest', 1.5, -0.5), // 1: unsupplied chest
        at('stack-inserter', 1.5, 0.5, { direction: 0 }), // 2: takes from 1 into 3
        at('assembling-machine-3', 1.5, 2.5), // 3: iron-gear-wheel
        at('stack-inserter', 1.5, 4.5, { direction: 0 }), // 4: takes from 3 into 5
        at('steel-chest', 1.5, 5.5), // 5: output chest
    ], setValues([3], { recipe: 'iron-gear-wheel' }));

    const now = await openBuild(build);
    await selectEntity(now, 1);

    // Unsupplied warning is shown as text (no shortcut button) from the read
    const unsupplied_card = document.querySelector('[data-unsupplied-chest]') as HTMLElement;
    expect(unsupplied_card).not.toBeNull();
    expect(within(unsupplied_card).queryByRole('button', { name: 'Switch to requester chest' })).toBeNull();
    expect(inSettings().getByText(/This chest needs a supply/)).toBeTruthy();

    // Slot limit validation: 99 (> 48) is refused at edit, 10 saves, 0 saves and warns
    const slot_input = inSettings().getByRole('spinbutton', { name: 'Slot limit' }) as HTMLInputElement;
    await act(async () => { fireEvent.change(slot_input, { target: { value: '99' } }); });
    expect(inSettings().getByText('Enter at most 48.')).toBeTruthy();
    expect(chestOf(now(), 1).stated.slot_limit).toBeUndefined();

    await act(async () => { fireEvent.change(slot_input, { target: { value: '10' } }); });
    expect(chestOf(now(), 1).stated.slot_limit).toBe(10);

    await act(async () => { fireEvent.change(slot_input, { target: { value: '0' } }); });
    expect(chestOf(now(), 1).stated.slot_limit).toBe(0);
    expect(document.querySelector('[data-zero-slots]')).not.toBeNull();

    // Emptying and blurring clears slot_limit
    await act(async () => { fireEvent.change(slot_input, { target: { value: '' } }); });
    await act(async () => { fireEvent.blur(slot_input); });
    expect(chestOf(now(), 1).stated.slot_limit).toBeUndefined();
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);

    // Change Type to Requester chest -> still unsupplied until a requested item is added
    await chooseSelectOption(inSettings(), 'Type', /Requester chest/);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(document.querySelector('[data-unsupplied-chest]')?.textContent).toMatch(/no active requested item/i);

    // Request picker locks quality to Normal when adding and replacing
    await click(inSettings().getByRole('button', { name: 'Configure filter 1' }));
    const add_dialog = await screen.findByRole('dialog', { name: 'Choose a chest filter' });
    expect((within(add_dialog).getByRole('radio', { name: 'Rare' }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(add_dialog).getByText(/normal-quality items/i)).toBeTruthy();
    await act(async () => { fireEvent.change(within(add_dialog).getByRole('textbox', { name: 'Search items' }), { target: { value: 'iron plate' } }); });
    await click(within(add_dialog).getByRole('button', { name: /^Iron plate$/i }));
    await click(within(add_dialog).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(now().entityOf(1)).toMatchObject({ prototype: 'requester-chest', stated: { requests: [itemRef('iron-plate')] } });
    expect(document.querySelector('[data-unsupplied-chest]')).toBeNull();

    // Opening the existing request slot also locks quality to Normal, and clearing the last request restores the supply warning
    await click(inSettings().getByRole('button', { name: /Filter 1: Iron plate/i }));
    const edit_dialog = await screen.findByRole('dialog', { name: 'Choose a chest filter' });
    expect((within(edit_dialog).getByRole('radio', { name: 'Rare' }) as HTMLButtonElement).disabled).toBe(true);
    await click(within(edit_dialog).getByRole('button', { name: 'Clear slot' }));
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(document.querySelector('[data-unsupplied-chest]')?.textContent).toMatch(/no active requested item/i);

    // Undo restores Iron plate and removes the warning; redo + reload keeps the warning
    await act(async () => { now().undo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(document.querySelector('[data-unsupplied-chest]')).toBeNull();
    await act(async () => { now().redo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    const reloadedEmpty = await reloadPage();
    await selectEntity(reloadedEmpty, 1);
    expect(document.querySelector('[data-unsupplied-chest]')?.textContent).toMatch(/no active requested item/i);

    // Re-add Iron plate, switch Type back to Steel chest, and Remove unused requests cleanly
    await click(inSettings().getByRole('button', { name: 'Configure filter 1' }));
    const readd_dialog = await screen.findByRole('dialog', { name: 'Choose a chest filter' });
    await act(async () => { fireEvent.change(within(readd_dialog).getByRole('textbox', { name: 'Search items' }), { target: { value: 'iron plate' } }); });
    await click(within(readd_dialog).getByRole('button', { name: /^Iron plate$/i }));
    await click(within(readd_dialog).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(reloadedEmpty().facts.read_state).toBe('current'), SLOW);
    await chooseSelectOption(inSettings(), 'Type', /Steel chest/);
    expect(reloadedEmpty().entityOf(1)?.prototype).toBe('steel-chest');
    const unused_req = document.querySelector('[data-unused-field="requests"]')!;
    expect(unused_req).not.toBeNull();
    await click(within(unused_req as HTMLElement).getByRole('button', { name: 'Remove' }));
    expect(document.querySelector('[data-unused-field="requests"]')).toBeNull();
    expect(chestOf(reloadedEmpty(), 1).stated.requests).toBeUndefined();
    await act(async () => { reloadedEmpty().undo(); });
    expect(chestOf(reloadedEmpty(), 1).stated.requests).toEqual([itemRef('iron-plate')]);
    await act(async () => { reloadedEmpty().undo(); });
    expect(reloadedEmpty().entityOf(1)?.prototype).toBe('requester-chest');
});

it('edits infinity chest filters and removal, warns when stock is 0, removes unused infinity settings after type switch, and persists across reload', async () => {
    const build = makeBuild([
        at('infinity-chest', 1.5, -0.5), // 1
        at('stack-inserter', 1.5, 0.5, { direction: 0 }), // 2
        at('assembling-machine-3', 1.5, 2.5), // 3
    ], setValues([3], { recipe: 'iron-gear-wheel' }));

    const now = await openBuild(build);
    await selectEntity(now, 1);

    // Zero-stock infinity chest with an outgoing inserter warns that it needs a supply
    expect(document.querySelector('[data-unsupplied-chest]')).not.toBeNull();

    // Toggle "Also remove unfiltered items"
    const checkbox = inSettings().getByRole('checkbox', { name: 'Also remove unfiltered items' });
    await click(checkbox);
    expect(chestOf(now(), 1).stated.infinity).toEqual({ stock: [], remove_unfiltered_items: true });

    // Add an infinity stock filter via ChestFilterSlotSelector -> clears unsupplied warning
    await click(inSettings().getByRole('button', { name: 'Configure filter 1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Choose a chest filter' });
    const search = within(dialog).getByRole('textbox', { name: /Search/i });
    await act(async () => { fireEvent.change(search, { target: { value: 'iron plate' } }); });
    await click(within(dialog).getByRole('button', { name: /Iron plate/i }));
    const qty = within(dialog).getByRole('spinbutton', { name: 'Stock to maintain' });
    await act(async () => { fireEvent.change(qty, { target: { value: '50' } }); });
    await click(within(dialog).getByRole('button', { name: 'Apply' }));

    expect(chestOf(now(), 1).stated.infinity).toEqual({
        stock: [{ item: itemRef('iron-plate'), count: 50 }],
        remove_unfiltered_items: true,
    });
    await waitFor(() => expect(document.querySelector('[data-unsupplied-chest]')).toBeNull(), SLOW);

    const reloaded = await reloadPage();
    expect(chestOf(reloaded(), 1).stated.infinity).toEqual({
        stock: [{ item: itemRef('iron-plate'), count: 50 }],
        remove_unfiltered_items: true,
    });

    // Switching infinity chest to steel chest flags unused infinity settings and clicking Remove clears them
    await selectEntity(reloaded, 1);
    await chooseSelectOption(inSettings(), 'Type', /Steel chest/);
    const unused_inf = document.querySelector('[data-unused-field="infinity"]')!;
    expect(unused_inf).not.toBeNull();
    await click(within(unused_inf as HTMLElement).getByRole('button', { name: 'Remove' }));
    expect(document.querySelector('[data-unused-field="infinity"]')).toBeNull();
    expect(chestOf(reloaded(), 1).stated.infinity).toBeUndefined();
});

it('handles cargo wagon quality slot scaling, red bar, behind-bar filters, shared free slots warning, and 3-state contents with validation and post-filter conflict', async () => {
    const build = makeBuild([
        at('cargo-wagon', 4.5, 4.5, { orientation: 0 }), // 1: wagon
        at('electric-mining-drill', 1.5, 3.5, { direction: 4 }), // 2: drops east into wagon
        at('electric-mining-drill', 1.5, 6.5, { direction: 4 }), // 3: drops east into wagon
        at('stack-inserter', 6.5, 4.5, { direction: 12 }), // 4: takes from wagon into machine
        at('assembling-machine-3', 8.5, 4.5), // 5
    ],
    setEntityAdditions([2], { ore: itemRef('iron-ore') }),
    setEntityAdditions([3], { ore: itemRef('copper-ore') }),
    setValues([5], { recipe: 'iron-gear-wheel' }),
    );

    const now = await openBuild(build);
    await selectEntity(now, 1);

    // Shared free slots warning from validation_issues (two ores in one wagon with free slots)
    await waitFor(() => expect(document.querySelector('[data-shared-slots-warning]')).not.toBeNull(), SLOW);

    // Slot grid has 40 slots for normal cargo wagon (from edit_data)
    const grid = inSettings().getByRole('group', { name: /inventory filters/ });
    expect(within(grid).getAllByRole('button')).toHaveLength(40);

    // Upgrading quality to legendary scales slots to 100 from game data
    await chooseSelectOption(inSettings(), 'Quality', /Legendary/);
    expect(within(inSettings().getByRole('group', { name: /inventory filters/ })).getAllByRole('button')).toHaveLength(100);

    // Set red bar to 10 and filter slot 12 -> behind-bar filter stays saved and is named as not counted
    const bar_input = inSettings().getByRole('spinbutton', { name: 'Slot limit (red bar)' });
    await act(async () => { fireEvent.change(bar_input, { target: { value: '10' } }); });
    await act(async () => { now().edit(setValues([1], { inventory: { bar: 10, filters: [{ index: 12, name: 'iron-ore', quality: 'normal', comparator: '=' }] } })); });
    await waitFor(() => expect(document.querySelector('[data-behind-limit-filters]')).not.toBeNull(), SLOW);

    // Starting contents: rule note + 3 states
    expect(inSettings().getByText(/Everything it holds when the clock starts\. It is not refilled\. Leave it unset if you do not know\./)).toBeTruthy();
    expect(document.querySelector('[data-contents-state="not-stated"]')).not.toBeNull();

    // Mark as empty -> stated empty []
    await click(inSettings().getByRole('button', { name: 'Mark as empty' }));
    expect(document.querySelector('[data-contents-state="empty"]')).not.toBeNull();
    expect(chestOf(now(), 1).stated.contents).toEqual([]);

    // Add item -> refuse slot behind red bar (11) and refuse count over stack (51 > 50 for iron-ore)
    await click(inSettings().getByRole('button', { name: 'Add item' }));
    await act(async () => { fireEvent.change(inSettings().getByRole('spinbutton', { name: 'New contents slot' }), { target: { value: '11' } }); });
    await pickItemField(inSettings(), 'New contents item', 'iron ore', /Iron ore/i);
    await click(inSettings().getByRole('button', { name: 'Save item' }));
    expect(document.querySelector('[data-contents-add-error]')?.textContent).toMatch(/behind the slot limit/);

    await act(async () => { fireEvent.change(inSettings().getByRole('spinbutton', { name: 'New contents slot' }), { target: { value: '1' } }); });
    await act(async () => { fireEvent.change(inSettings().getByRole('spinbutton', { name: 'New contents count' }), { target: { value: '51' } }); });
    await click(inSettings().getByRole('button', { name: 'Save item' }));
    expect(document.querySelector('[data-contents-add-error]')?.textContent).toMatch(/At most 50 fit/);

    // Valid count (25) saves
    await act(async () => { fireEvent.change(inSettings().getByRole('spinbutton', { name: 'New contents count' }), { target: { value: '25' } }); });
    await click(inSettings().getByRole('button', { name: 'Save item' }));
    expect(document.querySelector('[data-contents-state="items"]')).not.toBeNull();
    expect(chestOf(now(), 1).stated.contents).toEqual([{ slot: 1, item: itemRef('iron-ore'), count: 25 }]);

    // Editing slot 1 -> 3 -> 10 stays in draft while typing and commits on Enter without unmounting
    const row_slot_input = inSettings().getByRole('spinbutton', { name: 'Contents slot 1' }) as HTMLInputElement;
    row_slot_input.focus();
    await act(async () => { fireEvent.change(row_slot_input, { target: { value: '3' } }); });
    expect(document.activeElement).toBe(row_slot_input);
    expect(chestOf(now(), 1).stated.contents).toEqual([{ slot: 1, item: itemRef('iron-ore'), count: 25 }]);
    await act(async () => { fireEvent.change(row_slot_input, { target: { value: '1' } }); });
    expect(document.activeElement).toBe(row_slot_input);
    await act(async () => { fireEvent.change(row_slot_input, { target: { value: '10' } }); });
    expect(document.activeElement).toBe(row_slot_input);
    await act(async () => { fireEvent.keyDown(row_slot_input, { key: 'Enter' }); });
    expect(chestOf(now(), 1).stated.contents).toEqual([{ slot: 10, item: itemRef('iron-ore'), count: 25 }]);
    // Move back to slot 1 on blur to test post-filter conflict
    await act(async () => { fireEvent.change(row_slot_input, { target: { value: '1' } }); });
    await act(async () => { fireEvent.blur(row_slot_input); });
    expect(chestOf(now(), 1).stated.contents).toEqual([{ slot: 1, item: itemRef('iron-ore'), count: 25 }]);

    // Filtering slot 1 to copper-ore afterwards is NOT refused; contents stay saved and name the conflict
    await act(async () => {
        now().edit(setValues([1], { inventory: { bar: 10, filters: [{ index: 1, name: 'copper-ore', quality: 'normal', comparator: '=' }] } }));
    });
    expect(chestOf(now(), 1).stated.contents).toEqual([{ slot: 1, item: itemRef('iron-ore'), count: 25 }]);
    expect(document.querySelector('[data-contents-problem]')?.textContent).toMatch(/filtered to Copper ore/);

    // Clear statement returns to not-stated, Undo restores items
    await click(inSettings().getByRole('button', { name: 'Clear statement' }));
    expect(document.querySelector('[data-contents-state="not-stated"]')).not.toBeNull();
    await act(async () => { now().undo(); });
    expect(document.querySelector('[data-contents-state="items"]')).not.toBeNull();
});

it('edits rocket silo recipe quality, blocked automatic requests, remove_cargo, contents, and speed/productivity overrides with head links and Reset', async () => {
    const build = makeBuild([
        at('rocket-silo', 4.5, 4.5), // 1
        at('stack-inserter', 4.5, 9.5, { direction: 8 }), // 2: drops north into silo from infinity chest
        at('infinity-chest', 4.5, 10.5, { infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } }), // 3
    ], setValues([1], { use_transitional_requests: true }));

    const now = await openBuild(build);
    await selectEntity(now, 1);

    // Blocked silo warning shown in Layout names the checkbox (never the Factorio paste instruction)
    expect(document.querySelector('[data-silo-blocker]')).not.toBeNull();
    expect(document.getElementById('layout-settings')?.textContent).toMatch(/Uncheck "Automatic requests from space platforms"/);
    expect(document.getElementById('layout-settings')?.textContent).not.toMatch(/Switch the setting off in Factorio/);
    const auto_req = inSettings().getByRole('checkbox', { name: 'Automatic requests from space platforms' });
    expect((auto_req as HTMLInputElement).checked).toBe(true);
    await click(auto_req);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(document.querySelector('[data-silo-blocker]')).toBeNull();

    // Recipe quality round-trips and persists across reload
    await chooseSelectOption(inSettings(), 'Recipe quality', /Rare/);
    expect(chestOf(now(), 1).stated.recipe_quality).toBe('rare');

    // remove_cargo 3 states: Auto -> Keep in silo (false) -> check Reset shows calculated speed with remove_cargo: false -> Remove continuously (true)
    await click(inSettings().getByRole('button', { name: 'Keep in silo' }));
    expect(chestOf(now(), 1).stated.remove_cargo).toBe(false);

    // Overrides under Used for the clock: typing 1.05 char-by-char preserves intermediate "1.0" prefix
    const prod_input = inSettings().getByRole('spinbutton', { name: 'Productivity (%)' }) as HTMLInputElement;
    const speed_input = inSettings().getByRole('spinbutton', { name: 'Crafting speed' }) as HTMLInputElement;
    await act(async () => { fireEvent.change(speed_input, { target: { value: '1' } }); });
    await act(async () => { fireEvent.change(speed_input, { target: { value: '1.' } }); });
    expect(speed_input.value).toBe('1.');
    await act(async () => { fireEvent.change(speed_input, { target: { value: '1.0' } }); });
    expect(speed_input.value).toBe('1.0');
    await act(async () => { fireEvent.change(speed_input, { target: { value: '1.05' } }); });
    expect(speed_input.value).toBe('1.05');
    expect(chestOf(now(), 1).stated.crafting_speed).toBe(1.05);

    await act(async () => { fireEvent.change(prod_input, { target: { value: '25' } }); });
    await act(async () => { fireEvent.change(speed_input, { target: { value: '2.5' } }); });
    expect(chestOf(now(), 1).stated).toMatchObject({ remove_cargo: false, productivity: 25, crafting_speed: 2.5 });

    // With remove_cargo: false and stated crafting_speed, Reset names the calculated speed (1×)
    await waitFor(() => expect(within(document.getElementById('layout-override-crafting_speed')!).getByRole('button', { name: 'Reset to 1×' })).toBeTruthy(), SLOW);

    // Switch remove_cargo to Remove continuously (true)
    await click(inSettings().getByRole('button', { name: 'Remove continuously' }));
    expect(chestOf(now(), 1).stated.remove_cargo).toBe(true);

    // Head shows "2 overrides" and clicking Crafting speed jumps focus to the input
    const override_chip = inSettings().getByRole('button', { name: '2 overrides' });
    await click(override_chip);
    const popover = await screen.findByRole('dialog', { name: 'Overrides' });
    await click(within(popover).getByRole('button', { name: 'Crafting speed' }));
    await waitFor(() => expect(document.activeElement).toBe(speed_input), SLOW);

    // Emptying speed and blurring resets to calculated in 1 Undo step
    await act(async () => { fireEvent.change(speed_input, { target: { value: '' } }); });
    await act(async () => { fireEvent.blur(speed_input); });
    expect(chestOf(now(), 1).stated.crafting_speed).toBeUndefined();

    // Reset link on Productivity names the calculated value and clears it
    const reset_prod = await waitFor(() => inSettings().getByRole('button', { name: /^Reset to \d+(\.\d+)?%$/ }), SLOW);
    await click(reset_prod);
    expect(chestOf(now(), 1).stated.productivity).toBeUndefined();

    // Reload preserves recipe_quality & remove_cargo
    const reloaded = await reloadPage();
    expect(chestOf(reloaded(), 1).stated).toMatchObject({
        recipe_quality: 'rare',
        remove_cargo: true,
    });
});

it('edits mining drill type, ore, speed bonus, productivity, and Auto enable rule with head links, Connections, drafts, and zero queries on camera move', async () => {
    const build = makeBuild([
        at('electric-mining-drill', 1.5, 1.5, { direction: 8 }), // 1: drops south onto steel-chest (1.5, 3.5)
        at('steel-chest', 1.5, 3.5), // 2
        at('stack-inserter', 1.5, 4.5, { direction: 0 }), // 3: takes iron-ore from 2 into furnace 4
        at('electric-furnace', 1.5, 6.5), // 4: smelts iron-ore -> iron-plate
        at('electric-mining-drill', 11.5, 1.5, { direction: 8 }), // 5: second drill for Copy from
        at('steel-chest', 11.5, 3.5), // 6
        at('stack-inserter', 11.5, 4.5, { direction: 0 }), // 7
        at('electric-furnace', 11.5, 6.5), // 8
    ],
    setEntityAdditions([1], { ore: itemRef('iron-ore') }),
    setEntityAdditions([5], { ore: itemRef('iron-ore'), enable_control: { mode: 'ALWAYS' } }),
    );

    const now = await openBuild(build);
    await selectEntity(now, 1);

    // Speed bonus & productivity overrides: char-by-char typing "1.05" keeps "1.0" prefix without collapsing
    const speed_input = inSettings().getByRole('spinbutton', { name: 'Mining speed bonus (%)' }) as HTMLInputElement;
    const prod_input = inSettings().getByRole('spinbutton', { name: 'Productivity (%)' }) as HTMLInputElement;
    await act(async () => { fireEvent.change(speed_input, { target: { value: '1' } }); });
    await act(async () => { fireEvent.change(speed_input, { target: { value: '1.' } }); });
    await act(async () => { fireEvent.change(speed_input, { target: { value: '1.0' } }); });
    expect(speed_input.value).toBe('1.0');
    await act(async () => { fireEvent.change(speed_input, { target: { value: '1.05' } }); });
    expect(drillOf(now(), 1).stated.speed_bonus).toBeCloseTo(0.0105, 6);
    await act(async () => { fireEvent.change(speed_input, { target: { value: '50' } }); });
    await act(async () => { fireEvent.change(prod_input, { target: { value: '30' } }); });
    expect(drillOf(now(), 1).stated).toMatchObject({ speed_bonus: 0.5, productivity: 30 });

    // Enable rule starts as Auto, can be changed to Always on via modal, and Reset to Auto clears it
    const enabled_btn = inSettings().getByRole('button', { name: 'Enabled: Automatic' });
    await click(enabled_btn);
    const modal = await screen.findByRole('dialog');
    await click(within(modal).getByRole('radio', { name: /Always on/i }));
    await click(within(modal).getByRole('button', { name: 'Save' }));
    expect(drillOf(now(), 1).stated.enable_control).toEqual({ mode: 'ALWAYS' });

    // Head shows "3 overrides" and links to Productivity, Speed bonus, Enabled
    await click(inSettings().getByRole('button', { name: '3 overrides' }));
    const popover = await screen.findByRole('dialog', { name: 'Overrides' });
    expect(within(popover).getByRole('button', { name: 'Productivity' })).toBeTruthy();
    expect(within(popover).getByRole('button', { name: 'Speed bonus' })).toBeTruthy();
    await click(within(popover).getByRole('button', { name: 'Enabled' }));
    await waitFor(() => expect(document.activeElement).toBe(inSettings().getByRole('button', { name: 'Enabled: Always on' })), SLOW);

    // Reset Enabled back to Auto
    await click(inSettings().getByRole('button', { name: 'Reset to Automatic' }));
    expect(drillOf(now(), 1).stated.enable_control).toBeUndefined();

    // Unfinished draft text ("-") survives entity switch and is pruned on Undo
    await act(async () => { fireEvent.change(speed_input, { target: { value: '-' } }); });
    await selectEntity(now, 2);
    await selectEntity(now, 1);
    expect((inSettings().getByRole('spinbutton', { name: 'Mining speed bonus (%)' }) as HTMLInputElement).value).toBe('-');

    // Camera move triggers zero extra layout-read queries
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    const reads_before = layout_read_count;
    await act(async () => { now().setCamera({ x: 120, y: 80, zoom: 1.5 }); });
    await act(async () => { now().setCamera({ x: 240, y: 120, zoom: 2 }); });
    expect(layout_read_count).toBe(reads_before);

    // Connections tab shows Drop target link -> clicking selects Chest 1
    await click(inSettings().getByRole('tab', { name: 'Connections' }));
    const target_link = inSettings().getByRole('button', { name: /Chest 1/ });
    await click(target_link);
    expect(now().selected?.entity_number).toBe(2);

    // Diagram is read-only
    await clickView('Diagram');
    expect(inSettings().getByText(/The Diagram only shows these/)).toBeTruthy();
    const before_diagram_edit = now().build;
    await act(async () => { now().edit(setValues([2], { bar: 5 })); });
    expect(now().build).toBe(before_diagram_edit);

    // Reload keeps drill overrides
    const reloaded = await reloadPage();
    expect(drillOf(reloaded(), 1).stated).toMatchObject({
        ore: itemRef('iron-ore'),
        speed_bonus: 0.5,
        productivity: 30,
    });
});

it('keeps settings and Connections outside a chosen section, handles rapid edits, tryEdit, car-to-tank switch, and rowless entities', async () => {
    const build = makeBuild([
        // Section A: drill 1 -> chest 2 -> inserter 3 -> furnace 4
        at('electric-mining-drill', 1.5, 1.5, { direction: 8 }), // 1
        at('steel-chest', 1.5, 3.5), // 2
        at('stack-inserter', 1.5, 4.5, { direction: 0 }), // 3
        at('electric-furnace', 1.5, 6.5), // 4
        // Section B: car 5 -> inserter 6 -> furnace 7
        at('car', 20.5, 3.5, { orientation: 0 }), // 5
        at('stack-inserter', 20.5, 5.5, { direction: 0 }), // 6
        at('electric-furnace', 20.5, 7.5), // 7
        // Rowless untouched chest 8
        at('steel-chest', 35.5, 3.5), // 8
    ],
    setEntityAdditions([1], { ore: itemRef('iron-ore'), speed_bonus: 0.2 }),
    setEntityAdditions([5], { contents: [{ slot: 1, item: itemRef('iron-ore'), count: 10 }] }),
    );

    const now = await openBuild(build);
    // Choose only section B (entities 5, 6, 7), excluding drill 1 and chest 2
    await act(async () => { now().edit((open) => ({ kind: 'edited', build: { ...open, section: { entities: [5, 6, 7] } }, placed: [], belt_notices: [] })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);

    // Excluded drill 1 keeps calculated defaults, named Reset ("Reset to 0%"), and Connections via whole_rows
    await selectEntity(now, 1);
    expect(document.querySelector('[data-unused-field="speed_bonus"]')).toBeNull();
    await waitFor(() => expect(within(document.getElementById('layout-override-speed_bonus')!).getByRole('button', { name: 'Reset to 0%' })).toBeTruthy(), SLOW);
    expect((inSettings().getByRole('spinbutton', { name: 'Productivity (%)' }) as HTMLInputElement).value).not.toBe('');
    await click(inSettings().getByRole('tab', { name: 'Connections' }));
    expect(inSettings().getByRole('button', { name: /Chest 1/ })).toBeTruthy();

    // Car 5 with stated contents (10 iron-ore) and no refill still warns that it needs a supply (contents are no lasting supply)
    await selectEntity(now, 5);
    await click(inSettings().getByRole('tab', { name: 'General' }));
    expect(document.querySelector('[data-unsupplied-chest]')).not.toBeNull();
    await chooseSelectOption(inSettings(), 'Type', /Tank/);
    expect(now().entityOf(5)?.prototype).toBe('tank');

    await act(async () => {
        now().edit(setValues([5], { quality: 'rare' }));
        now().edit(setEntityAdditions([5], { contents: [{ slot: 2, item: itemRef('copper-ore'), count: 15 }] }));
    });
    expect(now().entityOf(5)).toMatchObject({ quality: 'rare', stated: { contents: [{ slot: 2, item: itemRef('copper-ore'), count: 15 }] } });
    const preview = now().tryEdit(setEntityAdditions([5], { contents: [] }));
    expect(preview?.kind).toBe('edited');
    expect(chestOf(now(), 5).stated.contents).toEqual([{ slot: 2, item: itemRef('copper-ore'), count: 15 }]);

    // Rowless untouched chest 8 shows left-out note and stays editable
    await selectEntity(now, 8);
    expect(inSettings().getByText(/no inserter takes from it/i)).toBeTruthy();
    await click(inSettings().getByRole('tab', { name: 'Connections' }));
    expect(inSettings().getByText(/Left out of the clock/)).toBeTruthy();
});

it('flags wagon stated contents as unused when fed from a chest with unknown contents, and counts them once that inserter is filtered', async () => {
    const build = makeBuild([
        at('steel-chest', -3.5, -1.5), // 1: unknown contents
        at('stack-inserter', -2.5, -1.5, { direction: 12 }), // 2: feeds wagon from chest 1
        at('cargo-wagon', 0.5, -1.5, { orientation: 0.25 }), // 3: wagon with stated contents
        at('stack-inserter', 3.5, -1.5, { direction: 12 }), // 4: feeds furnace from wagon 3
        at('electric-furnace', 5.5, -1.5), // 5
    ], setEntityAdditions([3], { contents: [{ slot: 1, item: itemRef('iron-ore'), count: 5 }] }));

    const now = await openBuild(build);
    await selectEntity(now, 3);

    // Unknown incoming feed from steel chest 1 marks wagon's stated contents as not used
    await waitFor(() => expect(document.querySelector('[data-unused-field="contents"]')).not.toBeNull(), SLOW);
    expect(inSettings().getByText(/Starting contents: Not used by this build\./)).toBeTruthy();

    // Closing the unknown feed by filtering inserter 2 makes the wagon's stated contents count
    await act(async () => {
        now().edit(setValues([2], {
            use_filters: true,
            filters: [{ index: 1, name: 'iron-ore', quality: 'normal', comparator: '=' }],
        }));
    });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await waitFor(() => expect(document.querySelector('[data-unused-field="contents"]')).toBeNull(), SLOW);
    expect(chestOf(now(), 3).row).toMatchObject({
        type: 'cargo-wagon',
        contents: [{ slot: 1, item: itemRef('iron-ore'), count: 5 }],
    });
});

it('preserves untouched requester sections, trash_not_requested, blocking requests with per-row Remove, and wagon >=/quality-unknown filters across Undo and reload', async () => {
    const build = makeBuild([
        // 1: requester with two active sections (iron 5, copper 50), trash_not_requested, and a blocking >= calcite row
        at('requester-chest', 1.5, -0.5, {
            request_filters: {
                trash_not_requested: true,
                sections: [
                    { index: 1, group: 'first', filters: [
                        { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=', count: 5 },
                        { index: 2, name: 'calcite', quality: 'normal', comparator: '>=', count: 10 },
                    ] },
                    { index: 2, group: 'second', filters: [
                        { index: 1, name: 'copper-plate', quality: 'normal', comparator: '=', count: 50 },
                    ] },
                ],
            },
        }),
        at('stack-inserter', 1.5, 0.5, { direction: 0 }), // 2
        at('assembling-machine-3', 1.5, 2.5), // 3
        // 4: cargo wagon with bar=10, slot 1 rare iron-ore >=, slot 2 quality-unknown, slot 12 exact copper-ore (behind limit)
        at('cargo-wagon', 12.5, 3.5, {
            orientation: 0,
            inventory: {
                bar: 10,
                filters: [
                    { index: 1, name: 'iron-ore', quality: 'rare', comparator: '>=' },
                    { index: 2, name: 'coal', quality: 'quality-unknown', comparator: '=' },
                    { index: 12, name: 'copper-ore', quality: 'normal', comparator: '=' },
                ],
            },
        }),
        at('stack-inserter', 14.5, 3.5, { direction: 12 }), // 5
        at('assembling-machine-3', 16.5, 3.5), // 6
    ], setValues([3], { recipe: 'iron-gear-wheel' }), setValues([6], { recipe: 'iron-gear-wheel' }));

    const now = await openBuild(build);

    // --- Case A: Requester blocking >= calcite row is shown with its own Remove (NOT hidden under ignored-requests),
    // and removing iron-plate preserves copper-plate's section 2 (count 50, group 'second') and trash_not_requested ---
    await selectEntity(now, 1);
    expect(document.querySelector('[data-ignored-requests]')).toBeNull();
    const blocking_box = document.querySelector('[data-blocking-requests]') as HTMLElement;
    expect(blocking_box).not.toBeNull();
    expect(blocking_box.textContent).toMatch(/Calcite/);
    expect(blocking_box.textContent).toMatch(/comparator >=/);
    expect(blocking_box.textContent).toMatch(/stops the clock/);

    // Remove the blocking >= calcite row
    await click(within(blocking_box).getByRole('button', { name: 'Remove' }));
    expect(document.querySelector('[data-blocking-requests]')).toBeNull();

    // Remove iron-plate (filter 1) via ChestFilterSlotSelector -> copper-plate stays in section 2 with count 50
    await click(inSettings().getByRole('button', { name: /Filter 1: Iron plate/i }));
    const iron_dialog = await screen.findByRole('dialog', { name: 'Choose a chest filter' });
    await click(within(iron_dialog).getByRole('button', { name: 'Clear slot' }));

    type StoredReq = { request_filters?: { trash_not_requested?: boolean; sections?: { index?: number; group?: string; filters?: { name?: string; count?: number; comparator?: string }[] }[] } };
    const after_rm_iron = savedBuild().entities.find(entity => entity.entity_number === 1) as StoredReq;
    expect(after_rm_iron.request_filters?.trash_not_requested).toBe(true);
    expect(after_rm_iron.request_filters?.sections?.[1]).toEqual({
        index: 2,
        group: 'second',
        filters: [{ index: 1, name: 'copper-plate', quality: 'normal', comparator: '=', count: 50 }],
    });

    // Remove copper-plate (last active request) -> keeps trash_not_requested and empty filters list, and shows Slot limit
    await click(inSettings().getByRole('button', { name: /Filter 1: Copper plate/i }));
    const copper_dialog = await screen.findByRole('dialog', { name: 'Choose a chest filter' });
    await click(within(copper_dialog).getByRole('button', { name: 'Clear slot' }));
    const after_rm_last = savedBuild().entities.find(entity => entity.entity_number === 1) as StoredReq;
    expect(after_rm_last.request_filters?.trash_not_requested).toBe(true);
    expect(after_rm_last.request_filters?.sections?.[1]?.filters).toEqual([]);
    expect(inSettings().getByRole('spinbutton', { name: 'Slot limit' })).toBeTruthy();

    // Undo restores copper-plate with its count 50 in section 2
    await act(async () => { now().undo(); });
    const after_undo = savedBuild().entities.find(entity => entity.entity_number === 1) as StoredReq;
    expect(after_undo.request_filters?.sections?.[1]?.filters).toEqual([
        { index: 1, name: 'copper-plate', quality: 'normal', comparator: '=', count: 50 },
    ]);

    // --- Case B: Wagon behind-limit Remove preserves slot 1 (>=) and slot 2 (quality-unknown),
    // and quality-unknown in slot 2 is not enforced against starting contents ---
    await selectEntity(now, 4);
    expect(document.querySelector('[data-inexact-slot-filters]')).not.toBeNull();
    const behind_box = document.querySelector('[data-behind-limit-filters]') as HTMLElement;
    expect(behind_box).not.toBeNull();
    await click(within(behind_box).getByRole('button', { name: 'Remove' }));
    expect(document.querySelector('[data-behind-limit-filters]')).toBeNull();

    type StoredWagon = { inventory?: { bar?: number; filters?: { index?: number; name?: string; quality?: string; comparator?: string }[] } };
    const after_rm_12 = savedBuild().entities.find(entity => entity.entity_number === 4) as StoredWagon;
    expect(after_rm_12.inventory).toEqual({
        bar: 10,
        filters: [
            { index: 1, name: 'iron-ore', quality: 'rare', comparator: '>=' },
            { index: 2, name: 'coal', quality: 'quality-unknown', comparator: '=' },
        ],
    });

    // Adding iron-plate starting contents to slot 2 succeeds because quality-unknown filter is ignored by the engine
    await click(inSettings().getByRole('button', { name: 'Add item' }));
    await act(async () => { fireEvent.change(inSettings().getByRole('spinbutton', { name: 'New contents slot' }), { target: { value: '2' } }); });
    await pickItemField(inSettings(), 'New contents item', 'iron plate', /Iron plate/i);
    await act(async () => { fireEvent.change(inSettings().getByRole('spinbutton', { name: 'New contents count' }), { target: { value: '10' } }); });
    await click(inSettings().getByRole('button', { name: 'Save item' }));
    expect(document.querySelector('[data-contents-add-error]')).toBeNull();
    expect(chestOf(now(), 4).stated.contents).toEqual([{ slot: 2, item: itemRef('iron-plate'), count: 10 }]);

    // Reload preserves all saved edits and untouched filters byte for byte
    const reloaded = await reloadPage();
    const reloaded_wagon = savedBuild().entities.find(entity => entity.entity_number === 4) as StoredWagon;
    expect(reloaded_wagon.inventory).toEqual({
        bar: 10,
        filters: [
            { index: 1, name: 'iron-ore', quality: 'rare', comparator: '>=' },
            { index: 2, name: 'coal', quality: 'quality-unknown', comparator: '=' },
        ],
    });
    expect(chestOf(reloaded(), 4).stated.contents).toEqual([{ slot: 2, item: itemRef('iron-plate'), count: 10 }]);
});

const STRANGE_VARIANTS = [
    { label: 'unknown quality', item: 'iron-plate', quality: 'quality-unknown', is_bad_quality: true },
    { label: 'mod quality', item: 'iron-plate', quality: 'mod-quality', is_bad_quality: true },
    { label: 'unknown item', item: 'mod-item', quality: 'normal', is_bad_quality: false },
] as const;

it.each(STRANGE_VARIANTS)(
    'opens all nine container and drill kinds cleanly with $label and keeps the strange row untouched when editing another row',
    async ({ item, quality, is_bad_quality }) => {
        const strange_module = { name: is_bad_quality ? 'speed-module-3' : item, quality };
        const strange_req = { index: 1, name: item, quality, comparator: '=', count: 25 };
        const strange_inf = { index: 1, name: item, quality, count: 25, mode: 'exactly' };
        const strange_slot = { index: 1, name: item, quality, comparator: '=' };
        const base = makeBuild([
            at('steel-chest', 0.5, 0.5), // 1
            at('requester-chest', 20.5, 0.5), // 2
            at('buffer-chest', 40.5, 0.5), // 3
            at('infinity-chest', 60.5, 0.5), // 4
            at('car', 80.5, 0.5), // 5
            at('tank', 100.5, 0.5), // 6
            at('cargo-wagon', 120.5, 0.5, { orientation: 0 }), // 7
            at('rocket-silo', 140.5, 4.5), // 8
            at('electric-mining-drill', 160.5, 1.5, { direction: 8 }), // 9
            at('steel-chest', 160.5, 3.5), // 10: drill target so drill 9 has a row
            at('assembling-machine-3', 180.5, 1.5), // 11: machine with strange module
            at('beacon', 180.5, 4.5), // 12: beacon reaching machine 11 with strange module
        ], setValues([11], { recipe: 'iron-gear-wheel' }));
        const patched = structuredClone(base) as unknown as { entities: Record<string, unknown>[] };
        if (is_bad_quality) {
            for (const ent of [...patched.entities.slice(0, 9), patched.entities[10], patched.entities[11]]) ent.quality = quality;
            patched.entities[7].recipe_quality = quality;
        }
        patched.entities[0].request_filters = { sections: [{ index: 1, filters: [strange_req] }] };
        patched.entities[1].request_filters = {
            sections: [{
                index: 1,
                filters: [strange_req, { index: 2, name: 'copper-plate', quality: 'normal', comparator: '=', count: 50 }],
            }],
        };
        patched.entities[2].request_filters = { sections: [{ index: 1, filters: [strange_req] }] };
        patched.entities[3].infinity_settings = {
            remove_unfiltered_items: false,
            filters: [strange_inf, { index: 2, name: 'copper-plate', quality: 'normal', count: 50, mode: 'at-least' }],
        };
        patched.entities[4].trunk_inventory = { filters: [strange_slot] };
        patched.entities[5].trunk_inventory = { filters: [strange_slot] };
        patched.entities[6].inventory = { filters: [strange_slot] };
        patched.entities[7].modules = [strange_module]; // rocket-silo modules
        patched.entities[8].modules = [strange_module]; // drill modules
        patched.entities[10].modules = [strange_module]; // machine modules
        patched.entities[11].modules = [strange_module]; // beacon modules
        if (!is_bad_quality) {
            // User-stated additions (`contents`, `ore`) accept unknown mod items at normal quality
            patched.entities[4].contents = [{ slot: 1, item: { name: item, quality }, count: 5 }];
            patched.entities[5].contents = [{ slot: 1, item: { name: item, quality }, count: 5 }];
            patched.entities[6].contents = [{ slot: 1, item: { name: item, quality }, count: 5 }];
            patched.entities[7].contents = [{ item: { name: item, quality }, count: 5 }];
            patched.entities[8].ore = { name: item, quality };
        } else {
            patched.entities[8].ore = { name: 'iron-ore', quality: 'normal' };
        }

        const now = await openBuild(patched as unknown as LayoutBuild);
        const stored = (n: number) => savedBuild().entities.find(entity => entity.entity_number === n) as Record<string, unknown>;

        // Machine + beacon with unknown/mod quality modules calculate the exact same crafting speed as normal modules
        const normal_ref_base = makeBuild([
            at('assembling-machine-3', 180.5, 1.5),
            at('beacon', 180.5, 4.5),
        ], setValues([1], { recipe: 'iron-gear-wheel' }));
        const normal_ref = structuredClone(normal_ref_base) as unknown as { entities: Record<string, unknown>[] };
        if (is_bad_quality) {
            normal_ref.entities[0].modules = [{ name: 'speed-module-3', quality: 'normal' }];
            normal_ref.entities[1].modules = [{ name: 'speed-module-3', quality: 'normal' }];
        }
        const ref_read = engine.readLayoutBuild(normal_ref as unknown as LayoutBuild, cableLayout(engine).factorio_data);
        if (ref_read.kind !== 'read') throw new Error(JSON.stringify(ref_read));
        const ref_form = layoutForm(normal_ref as unknown as LayoutBuild, ref_read);
        const machine_ent = now().entityOf(11);
        expect(machine_ent?.kind === 'machine' ? machine_ent.row?.crafting_speed : null).toBe(ref_form.machines[0].crafting_speed);
        // Selecting both the machine and the beacon opens cleanly without throwing, and editing machine productivity keeps strange modules/quality
        await selectEntity(now, 12);
        await selectEntity(now, 11);
        await act(async () => { fireEvent.change(inSettings().getByRole('spinbutton', { name: 'Productivity (%)' }), { target: { value: '15' } }); });
        expect((stored(11).overrides as { productivity?: number }).productivity).toBe(15);
        if (is_bad_quality) expect(stored(11).quality).toBe(quality);
        expect(stored(11).modules).toEqual([strange_module]);
        expect(stored(12).modules).toEqual([strange_module]);

        // 1. steel-chest: opens cleanly; editing slot_limit keeps quality and strange request_filters untouched
        await selectEntity(now, 1);
        await act(async () => { fireEvent.change(inSettings().getByRole('spinbutton', { name: 'Slot limit' }), { target: { value: '12' } }); });
        expect(stored(1).bar).toBe(12);
        if (is_bad_quality) expect(stored(1).quality).toBe(quality);
        expect((stored(1).request_filters as { sections: { filters: unknown[] }[] }).sections[0].filters[0]).toEqual(strange_req);

        // 2. requester-chest: opens cleanly with blocking request shown; replacing copper-plate keeps strange row untouched
        await selectEntity(now, 2);
        expect(document.querySelector('[data-blocking-requests]')).not.toBeNull();
        await click(inSettings().getByRole('button', { name: /Filter 1: Copper plate/i }));
        const req_dialog = await screen.findByRole('dialog', { name: 'Choose a chest filter' });
        await click(within(req_dialog).getByRole('button', { name: 'Clear slot' }));
        expect((stored(2).request_filters as { sections: { filters: unknown[] }[] }).sections[0].filters).toEqual([strange_req]);

        // 3. buffer-chest: opens cleanly; editing slot_limit keeps quality and strange request_filters untouched
        await selectEntity(now, 3);
        await act(async () => { fireEvent.change(inSettings().getByRole('spinbutton', { name: 'Slot limit' }), { target: { value: '8' } }); });
        expect(stored(3).bar).toBe(8);
        if (is_bad_quality) expect(stored(3).quality).toBe(quality);
        expect((stored(3).request_filters as { sections: { filters: unknown[] }[] }).sections[0].filters[0]).toEqual(strange_req);

        // 4. infinity-chest: opens cleanly; removing copper-plate stock keeps strange infinity row untouched
        await selectEntity(now, 4);
        if (is_bad_quality) expect(document.querySelector('[data-ignored-infinity]')?.textContent).toContain(quality);
        await click(inSettings().getByRole('button', { name: /Filter \d+: Copper plate/i }));
        const inf_dialog = await screen.findByRole('dialog', { name: 'Choose a chest filter' });
        await click(within(inf_dialog).getByRole('button', { name: 'Clear slot' }));
        expect((stored(4).infinity_settings as { filters: unknown[] }).filters).toEqual([strange_inf]);

        // 5, 6, 7. car, tank, cargo-wagon: open cleanly; painting slot 2 keeps slot 1 strange filter and contents untouched
        for (const [num, inv_key] of [[5, 'trunk_inventory'], [6, 'trunk_inventory'], [7, 'inventory']] as const) {
            await selectEntity(now, num);
            if (is_bad_quality) expect(document.querySelector('[data-inexact-slot-filters]')?.textContent).toContain(quality);
            await pickItemField(inSettings(), /Filter item,/i, 'stone', /^Stone$/i);
            await click(inSettings().getByRole('button', { name: /^Slot 2:/i }));
            const inv = stored(num)[inv_key] as { filters: unknown[] };
            expect(inv.filters[0]).toEqual(strange_slot);
            expect(inv.filters[1]).toEqual({ index: 2, name: 'stone', quality: 'normal', comparator: '=' });
            if (!is_bad_quality) expect(stored(num).contents).toEqual([{ slot: 1, item: { name: item, quality }, count: 5 }]);
        }

        // 8. rocket-silo: opens cleanly; toggling Remove continuously keeps quality, recipe_quality, modules, and contents untouched
        await selectEntity(now, 8);
        await click(inSettings().getByRole('button', { name: 'Remove continuously' }));
        expect(stored(8).remove_cargo).toBe(true);
        if (is_bad_quality) {
            expect(stored(8).quality).toBe(quality);
            expect(stored(8).recipe_quality).toBe(quality);
        }
        expect(stored(8).modules).toEqual([strange_module]);
        if (!is_bad_quality) expect(stored(8).contents).toEqual([{ item: { name: item, quality }, count: 5 }]);

        // 9. electric-mining-drill: opens cleanly; editing speed_bonus keeps quality, modules, and ore untouched
        await selectEntity(now, 9);
        await act(async () => { fireEvent.change(inSettings().getByRole('spinbutton', { name: 'Mining speed bonus (%)' }), { target: { value: '25' } }); });
        expect((stored(9).overrides as { speed_bonus?: number }).speed_bonus).toBeCloseTo(0.25, 6);
        if (is_bad_quality) expect(stored(9).quality).toBe(quality);
        expect(stored(9).modules).toEqual([strange_module]);
        if (!is_bad_quality) expect(stored(9).ore).toEqual({ name: item, quality });
    },
);

it('keeps Generate enabled when a rocket silo is marked empty, blocks with plain words when items are stated, and commits silo count on Enter in one Undo step', async () => {
    const build = makeBuild([
        at('infinity-chest', 1.5, -2.5, { infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }), // 1
        at('stack-inserter', 1.5, -1.5, { direction: 0 }), // 2
        at('assembling-machine-3', 1.5, 0.5), // 3
        at('stack-inserter', 1.5, 2.5, { direction: 0 }), // 4
        at('rocket-silo', 1.5, 7.5), // 5
    ], setValues([3], { recipe: 'iron-gear-wheel' }));
    const with_setpoint: LayoutBuild = {
        ...build,
        setpoint: { ...build.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    };

    const now = await openBuild(with_setpoint);
    const generateButton = () => header().getByRole('button', { name: 'Generate' }) as HTMLButtonElement;
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);

    // Mark rocket silo as empty -> contents: [] stays saved, config omits contents, and Generate remains enabled
    await selectEntity(now, 5);
    await click(inSettings().getByRole('button', { name: 'Mark as empty' }));
    expect(chestOf(now(), 5).stated.contents).toEqual([]);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    const empty_read = page.layout?.read;
    expect(empty_read?.kind === 'read' && empty_read.status === 'ready' ? empty_read.config.chests?.find(c => c.type === 'rocket-silo') : null).not.toHaveProperty('contents');
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);

    // Adding starting contents to the silo shows plain-words refusal at the contents and keeps contents on config
    await click(inSettings().getByRole('button', { name: 'Add item' }));
    await pickItemField(inSettings(), 'New contents item', 'iron gear', /Iron gear wheel/i);
    await act(async () => { fireEvent.change(inSettings().getByRole('spinbutton', { name: 'New contents count' }), { target: { value: '5' } }); });
    await click(inSettings().getByRole('button', { name: 'Save item' }));
    expect(document.querySelector('[data-silo-contents-blocker]')?.textContent).toMatch(/No clock can be made from a rocket silo with starting contents/);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    const items_read = page.layout?.read;
    expect(items_read?.kind === 'read' && items_read.status === 'ready' ? items_read.config.chests?.find(c => c.type === 'rocket-silo') : null).toMatchObject({
        contents: [{ item: itemRef('iron-gear-wheel'), count: 5 }],
    });

    // Editing silo count 5 -> "2" -> "25" does not save while typing and commits in one Undo step on Enter
    const count_input = inSettings().getByRole('spinbutton', { name: 'Contents count 1' }) as HTMLInputElement;
    await act(async () => { fireEvent.change(count_input, { target: { value: '2' } }); });
    expect(chestOf(now(), 5).stated.contents).toEqual([{ item: itemRef('iron-gear-wheel'), count: 5 }]);
    await act(async () => { fireEvent.change(count_input, { target: { value: '25' } }); });
    expect(chestOf(now(), 5).stated.contents).toEqual([{ item: itemRef('iron-gear-wheel'), count: 5 }]);
    await act(async () => { fireEvent.keyDown(count_input, { key: 'Enter' }); });
    expect(chestOf(now(), 5).stated.contents).toEqual([{ item: itemRef('iron-gear-wheel'), count: 25 }]);
    await act(async () => { now().undo(); });
    expect(chestOf(now(), 5).stated.contents).toEqual([{ item: itemRef('iron-gear-wheel'), count: 5 }]);

    // Mark as empty again re-enables Generate
    await click(inSettings().getByRole('button', { name: 'Mark as empty' }));
    expect(document.querySelector('[data-silo-contents-blocker]')).toBeNull();
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
});

it('commits vehicle contents slot and count on Enter or blur, reverting refused 5->12 and 50->200 entries with reasons and saving valid edits in one Undo step', async () => {
    const build = makeBuild([
        at('cargo-wagon', 4.5, 4.5, { orientation: 0 }), // 1
    ], setEntityAdditions([1], {
        contents: [
            { slot: 5, item: itemRef('iron-plate'), count: 50 },
            { slot: 12, item: itemRef('copper-plate'), count: 10 },
        ],
    }));

    const now = await openBuild(build);
    await selectEntity(now, 1);

    // Slot 5 -> "1" (free) -> "12" (taken) -> Enter refuses 12, restores 5 (does not move to slot 1), and names reason
    const slot_input = inSettings().getByRole('spinbutton', { name: 'Contents slot 1' }) as HTMLInputElement;
    await act(async () => { fireEvent.change(slot_input, { target: { value: '1' } }); });
    expect(chestOf(now(), 1).stated.contents).toEqual([
        { slot: 5, item: itemRef('iron-plate'), count: 50 },
        { slot: 12, item: itemRef('copper-plate'), count: 10 },
    ]);
    await act(async () => { fireEvent.change(slot_input, { target: { value: '12' } }); });
    expect(document.querySelector('[data-contents-problem]')?.textContent).toMatch(/Slot 12 already has starting contents/);
    await act(async () => { fireEvent.keyDown(slot_input, { key: 'Enter' }); });
    expect(slot_input.value).toBe('5');
    expect(document.querySelector('[data-contents-problem]')?.textContent).toMatch(/Slot 12 already has starting contents/);
    expect(chestOf(now(), 1).stated.contents).toEqual([
        { slot: 5, item: itemRef('iron-plate'), count: 50 },
        { slot: 12, item: itemRef('copper-plate'), count: 10 },
    ]);

    // Count 50 -> "2" -> "20" -> "200" (iron-plate stack is 100) -> blur refuses 200, restores 50 (does not save 2 or 20), and names reason
    const count_input = inSettings().getByRole('spinbutton', { name: 'Contents count 1' }) as HTMLInputElement;
    await act(async () => { fireEvent.change(count_input, { target: { value: '2' } }); });
    await act(async () => { fireEvent.change(count_input, { target: { value: '20' } }); });
    expect(chestOf(now(), 1).stated.contents).toEqual([
        { slot: 5, item: itemRef('iron-plate'), count: 50 },
        { slot: 12, item: itemRef('copper-plate'), count: 10 },
    ]);
    await act(async () => { fireEvent.change(count_input, { target: { value: '200' } }); });
    expect(document.querySelector('[data-contents-problem]')?.textContent).toMatch(/At most 100 fit in one slot/);
    await act(async () => { fireEvent.blur(count_input); });
    expect(count_input.value).toBe('50');
    expect(document.querySelector('[data-contents-problem]')?.textContent).toMatch(/At most 100 fit in one slot/);
    expect(chestOf(now(), 1).stated.contents).toEqual([
        { slot: 5, item: itemRef('iron-plate'), count: 50 },
        { slot: 12, item: itemRef('copper-plate'), count: 10 },
    ]);

    // Valid multi-digit count edit (50 -> "7" -> "75" -> blur) commits in one Undo step
    await act(async () => { fireEvent.change(count_input, { target: { value: '7' } }); });
    await act(async () => { fireEvent.change(count_input, { target: { value: '75' } }); });
    await act(async () => { fireEvent.blur(count_input); });
    expect(chestOf(now(), 1).stated.contents).toEqual([
        { slot: 5, item: itemRef('iron-plate'), count: 75 },
        { slot: 12, item: itemRef('copper-plate'), count: 10 },
    ]);
    await act(async () => { now().undo(); });
    expect(chestOf(now(), 1).stated.contents).toEqual([
        { slot: 5, item: itemRef('iron-plate'), count: 50 },
        { slot: 12, item: itemRef('copper-plate'), count: 10 },
    ]);
});

it('does not offer Switch to requester chest for non-normal inferred items and explains loader-fed chests accurately', async () => {
    const build = makeBuild([
        // Group A: unsupplied steel chest holding rare iron-plate (inferred from rare iron-gear-wheel recipe)
        at('steel-chest', 1.5, -0.5), // 1
        at('stack-inserter', 1.5, 0.5, { direction: 0 }), // 2
        at('assembling-machine-3', 1.5, 2.5), // 3
        // Group B: steel chest filled only by an input turbo-loader
        at('turbo-transport-belt', 18.5, 0.5, { direction: 4 }), // 4
        at('turbo-loader', 20, 0.5, { direction: 4, type: 'input' }), // 5
        at('steel-chest', 21.5, 0.5), // 6
        at('stack-inserter', 21.5, 1.5, { direction: 0 }), // 7
        at('assembling-machine-3', 21.5, 3.5), // 8
    ],
    setValues([3], { recipe: 'iron-gear-wheel', recipe_quality: 'rare' }),
    setValues([8], { recipe: 'iron-gear-wheel' }));

    const now = await openBuild(build);

    // Group A: rare item -> no Switch to requester chest button; explains normal-quality limit and alternatives
    await selectEntity(now, 1);
    const rare_card = document.querySelector('[data-unsupplied-chest]') as HTMLElement;
    expect(rare_card).not.toBeNull();
    expect(within(rare_card).queryByRole('button', { name: 'Switch to requester chest' })).toBeNull();
    expect(rare_card.textContent).toMatch(/normal-quality items/i);
    expect(rare_card.textContent).toMatch(/infinity chest/i);

    // Group B: loader-fed chest -> explains that a loader is not modelled as a supply and does not suggest requester chest
    await selectEntity(now, 6);
    const loader_card = document.querySelector('[data-unsupplied-chest]') as HTMLElement;
    expect(loader_card).not.toBeNull();
    expect(within(loader_card).queryByRole('button', { name: 'Switch to requester chest' })).toBeNull();
    expect(loader_card.textContent).toMatch(/A loader fills this chest, which is not modelled as a supply in the clock\./);
    expect(loader_card.textContent).not.toMatch(/nothing puts items in|requester chest/i);
});

type ReadSnapshot = {
    blockers: number;
    config_null: boolean;
    silo_contents_refusal: boolean;
};

function readSnapshot(): ReadSnapshot {
    const read = page.layout?.read;
    if (read?.kind !== 'read') return { blockers: 1, config_null: true, silo_contents_refusal: false };
    const { build, questions } = read;
    const config = read.status === 'ready' ? read.config : null;
    const blockers = (build.missing_circuit_recipes?.length ?? 0)
        + (build.requester_blockers?.length ?? 0)
        + (build.silo_blockers?.length ?? 0)
        + (build.unsourced_chests?.length ?? 0)
        + (build.paste_causes?.length ?? 0)
        + (build.stated_contradictions?.length ?? 0)
        + questions.filter(q => q.kind === 'belt-addition' || isBlockingQuestion(q)).length;
    const silo_contents_refusal = (config?.chests ?? []).some(c => c.type === 'rocket-silo' && 'contents' in c && c.contents !== undefined);
    return { blockers, config_null: config === null, silo_contents_refusal };
}

type CheckEdit = (
    label: string,
    verify: (record: Record<string, unknown>) => void,
    expected_notice?: RegExp,
    notice_scope?: 'settings' | 'document',
) => Promise<void>;

/**
 * Whole-panel edit table: runs every edit each container or drill panel permits through the real read, verifies the
 * saved record actually changed as expected (or stayed unchanged with a reason when refused), and checks that no edit
 * introduces an unannounced blocker or config refusal.
 */
it.each([
    {
        kind: 'steel-chest',
        make: () => {
            const b = makeBuild([
                at('infinity-chest', 1.5, -2.5, { infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }), // 1
                at('stack-inserter', 1.5, -1.5, { direction: 0 }), // 2
                at('steel-chest', 1.5, -0.5), // 3: target
                at('stack-inserter', 1.5, 0.5, { direction: 0 }), // 4
                at('assembling-machine-3', 1.5, 2.5), // 5
                at('stack-inserter', 1.5, 4.5, { direction: 0 }), // 6
                at('infinity-chest', 1.5, 5.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }), // 7
            ], setValues([5], { recipe: 'iron-gear-wheel' }));
            return { build: { ...b, setpoint: { ...b.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 } }, target: 3 };
        },
        steps: async (_now: () => Editor, check: CheckEdit) => {
            await chooseSelectOption(inSettings(), 'Quality', /Rare/);
            await check('quality -> rare', r => expect(r.quality).toBe('rare'));
            const slot_input = inSettings().getByRole('spinbutton', { name: 'Slot limit' });
            await act(async () => { fireEvent.change(slot_input, { target: { value: '12' } }); });
            await check('slot_limit -> 12', r => expect(r.bar).toBe(12));
            await act(async () => { fireEvent.change(slot_input, { target: { value: '0' } }); });
            await check('slot_limit -> 0', r => expect(r.bar).toBe(0), /0 slots open/);
            await click(inSettings().getByRole('button', { name: /Use all 48 slots/i }));
            await check('slot_limit -> unset', r => expect(r.bar).toBeUndefined());
            // Every offered chest Type in SWITCHABLE_CHEST_PROTOTYPES succeeds in clear space
            for (const [label, prototype] of [
                [/Wooden chest/, 'wooden-chest'],
                [/Iron chest/, 'iron-chest'],
                [/Passive provider chest/, 'passive-provider-chest'],
                [/Active provider chest/, 'active-provider-chest'],
                [/Storage chest/, 'storage-chest'],
                [/Buffer chest/, 'buffer-chest'],
                [/Requester chest/, 'requester-chest'],
            ] as const) {
                await chooseSelectOption(inSettings(), 'Type', label);
                await check(`type -> ${prototype}`, r => expect(r.prototype).toBe(prototype));
            }
            // Adding a request on a requester chest that has an incoming feed blocks the clock, named right on the entity
            await click(inSettings().getByRole('button', { name: 'Configure filter 1' }));
            const req_d = await screen.findByRole('dialog', { name: 'Choose a chest filter' });
            await act(async () => { fireEvent.change(within(req_d).getByRole('textbox', { name: 'Search items' }), { target: { value: 'iron plate' } }); });
            await click(within(req_d).getByRole('button', { name: /^Iron plate$/i }));
            await click(within(req_d).getByRole('button', { name: 'Apply' }));
            await check('add request with incoming feed', r => {
                const sections = (r.request_filters as { sections?: { filters?: { name?: string }[] }[] } | undefined)?.sections;
                expect(sections?.[0]?.filters?.[0]?.name).toBe('iron-plate');
            }, /items also go into this chest/i);
            await click(inSettings().getByRole('button', { name: /Filter 1: Iron plate/i }));
            await click(within(await screen.findByRole('dialog', { name: 'Choose a chest filter' })).getByRole('button', { name: 'Clear slot' }));
            await check('clear request on incoming-fed requester', r => {
                const sections = (r.request_filters as { sections?: { filters?: unknown[] }[] } | undefined)?.sections;
                expect(sections?.[0]?.filters).toEqual([]);
            });
            for (const [label, prototype] of [
                [/Linked chest/, 'linked-chest'],
                [/Bottomless chest/, 'bottomless-chest'],
                [/Infinity chest/, 'infinity-chest'],
                [/Steel chest/, 'steel-chest'],
            ] as const) {
                await chooseSelectOption(inSettings(), 'Type', label);
                await check(`type -> ${prototype}`, r => expect(r.prototype).toBe(prototype));
            }
        },
    },
    {
        kind: 'requester-chest',
        make: () => {
            const b = makeBuild([
                at('requester-chest', 1.5, -0.5, { request_filters: { sections: [{ index: 1, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', comparator: '=', count: 100 }] }] } }), // 1
                at('stack-inserter', 1.5, 0.5, { direction: 0 }), // 2
                at('assembling-machine-3', 1.5, 2.5), // 3
                at('stack-inserter', 1.5, 4.5, { direction: 0 }), // 4
                at('infinity-chest', 1.5, 5.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }), // 5
            ], setValues([3], { recipe: 'iron-gear-wheel' }));
            return { build: { ...b, setpoint: { ...b.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 } }, target: 1 };
        },
        steps: async (_now: () => Editor, check: CheckEdit) => {
            const filtersOf = (r: Record<string, unknown>) =>
                ((r.request_filters as { sections?: { filters?: { name?: string }[] }[] } | undefined)?.sections?.[0]?.filters ?? []).map(f => f.name);
            await chooseSelectOption(inSettings(), 'Quality', /Rare/);
            await check('quality -> rare', r => expect(r.quality).toBe('rare'));
            // Add second request (normal only)
            await click(inSettings().getByRole('button', { name: 'Configure filter 2' }));
            const d1 = await screen.findByRole('dialog', { name: 'Choose a chest filter' });
            await act(async () => { fireEvent.change(within(d1).getByRole('textbox', { name: 'Search items' }), { target: { value: 'copper plate' } }); });
            await click(within(d1).getByRole('button', { name: /^Copper plate$/i }));
            await click(within(d1).getByRole('button', { name: 'Apply' }));
            await check('add request copper-plate', r => expect(filtersOf(r)).toEqual(['iron-plate', 'copper-plate']));
            // Replace second request
            await click(inSettings().getByRole('button', { name: /Filter 2: Copper plate/i }));
            const d2 = await screen.findByRole('dialog', { name: 'Choose a chest filter' });
            await act(async () => { fireEvent.change(within(d2).getByRole('textbox', { name: 'Search items' }), { target: { value: 'stone' } }); });
            await click(within(d2).getByRole('button', { name: /^Stone$/i }));
            await click(within(d2).getByRole('button', { name: 'Apply' }));
            await check('replace request stone', r => expect(filtersOf(r)).toEqual(['iron-plate', 'stone']));
            // Remove both requests -> last remove warns unsupplied
            await click(inSettings().getByRole('button', { name: /Filter 2: Stone/i }));
            await click(within(await screen.findByRole('dialog', { name: 'Choose a chest filter' })).getByRole('button', { name: 'Clear slot' }));
            await check('remove second request', r => expect(filtersOf(r)).toEqual(['iron-plate']));
            await click(inSettings().getByRole('button', { name: /Filter 1: Iron plate/i }));
            await click(within(await screen.findByRole('dialog', { name: 'Choose a chest filter' })).getByRole('button', { name: 'Clear slot' }));
            await check('remove last request', r => expect(filtersOf(r)).toEqual([]), /no active requested item/i);
        },
    },
    {
        kind: 'buffer-chest',
        make: () => {
            const b = makeBuild([
                at('infinity-chest', 1.5, -2.5, { infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }),
                at('stack-inserter', 1.5, -1.5, { direction: 0 }),
                at('buffer-chest', 1.5, -0.5), // 3
                at('stack-inserter', 1.5, 0.5, { direction: 0 }),
                at('assembling-machine-3', 1.5, 2.5),
                at('stack-inserter', 1.5, 4.5, { direction: 0 }),
                at('infinity-chest', 1.5, 5.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
            ], setValues([5], { recipe: 'iron-gear-wheel' }));
            return { build: { ...b, setpoint: { ...b.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 } }, target: 3 };
        },
        steps: async (_now: () => Editor, check: CheckEdit) => {
            await chooseSelectOption(inSettings(), 'Quality', /Epic/);
            await check('quality -> epic', r => expect(r.quality).toBe('epic'));
            await act(async () => { fireEvent.change(inSettings().getByRole('spinbutton', { name: 'Slot limit' }), { target: { value: '8' } }); });
            await check('slot_limit -> 8', r => expect(r.bar).toBe(8));
            await chooseSelectOption(inSettings(), 'Type', /Steel chest/);
            await check('type -> steel-chest', r => expect(r.prototype).toBe('steel-chest'));
        },
    },
    {
        kind: 'infinity-chest',
        make: () => {
            const b = makeBuild([
                at('infinity-chest', 1.5, -0.5, { infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }), // 1
                at('stack-inserter', 1.5, 0.5, { direction: 0 }),
                at('assembling-machine-3', 1.5, 2.5),
                at('stack-inserter', 1.5, 4.5, { direction: 0 }),
                at('infinity-chest', 1.5, 5.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
            ], setValues([3], { recipe: 'iron-gear-wheel' }));
            return { build: { ...b, setpoint: { ...b.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 } }, target: 1 };
        },
        steps: async (_now: () => Editor, check: CheckEdit) => {
            const infOf = (r: Record<string, unknown>) => r.infinity_settings as { remove_unfiltered_items?: boolean; filters?: { name?: string }[] } | undefined;
            await chooseSelectOption(inSettings(), 'Quality', /Rare/);
            await check('quality -> rare', r => expect(r.quality).toBe('rare'));
            await click(inSettings().getByRole('checkbox', { name: /Also remove unfiltered items/i }));
            await check('toggle remove_unfiltered_items -> true', r => expect(infOf(r)?.remove_unfiltered_items).toBe(true));
            await click(inSettings().getByRole('button', { name: 'Configure filter 2' }));
            const d1 = await screen.findByRole('dialog', { name: 'Choose a chest filter' });
            await act(async () => { fireEvent.change(within(d1).getByRole('textbox', { name: 'Search items' }), { target: { value: 'copper plate' } }); });
            await click(within(d1).getByRole('button', { name: /^Copper plate$/i }));
            await click(within(d1).getByRole('button', { name: 'Apply' }));
            await check('add infinity filter copper-plate', r => expect(infOf(r)?.filters?.map(f => f.name)).toEqual(['iron-plate', 'copper-plate']));
            await click(inSettings().getByRole('button', { name: /Filter 2: Copper plate/i }));
            await click(within(await screen.findByRole('dialog', { name: 'Choose a chest filter' })).getByRole('button', { name: 'Clear slot' }));
            await check('remove second infinity filter', r => expect(infOf(r)?.filters?.map(f => f.name)).toEqual(['iron-plate']));
            await click(inSettings().getByRole('button', { name: /Filter 1: Iron plate/i }));
            await click(within(await screen.findByRole('dialog', { name: 'Choose a chest filter' })).getByRole('button', { name: 'Clear slot' }));
            await check('remove last infinity filter', r => expect(infOf(r)?.filters).toEqual([]), /its settings supply nothing/i);
        },
    },
    {
        kind: 'car',
        make: () => {
            const b = makeBuild([
                at('infinity-chest', 1.5, -2.5, { infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }),
                at('stack-inserter', 1.5, -1.5, { direction: 0 }),
                at('car', 1.5, 0.5, { orientation: 0 }), // 3
                at('stack-inserter', 1.5, 2.5, { direction: 0 }),
                at('assembling-machine-3', 1.5, 4.5),
                at('stack-inserter', 1.5, 6.5, { direction: 0 }),
                at('infinity-chest', 1.5, 7.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
            ], setValues([5], { recipe: 'iron-gear-wheel' }));
            return { build: { ...b, setpoint: { ...b.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 } }, target: 3 };
        },
        steps: async (_now: () => Editor, check: CheckEdit) => {
            expect(await selectOptionNames(inSettings(), 'Type')).toEqual(['Car', 'Tank']);
            await chooseSelectOption(inSettings(), 'Quality', /Rare/);
            await check('quality -> rare', r => expect(r.quality).toBe('rare'));
            await pickItemField(inSettings(), /Filter item,/i, 'iron plate', /^Iron plate$/i);
            await click(inSettings().getByRole('button', { name: /^Slot 1:/i }));
            await check('set slot 1 filter', r => expect((r.trunk_inventory as { filters?: { index?: number; name?: string }[] } | undefined)?.filters).toMatchObject([{ index: 1, name: 'iron-plate' }]));
            await click(inSettings().getByRole('button', { name: 'Clear filters' }));
            await check('clear slot filters', r => expect((r.trunk_inventory as { filters?: unknown[] } | undefined)?.filters).toEqual([]));
            await click(inSettings().getByRole('button', { name: 'Mark as empty' }));
            await check('contents -> empty', r => expect(r.contents).toEqual([]));
            await click(inSettings().getByRole('button', { name: 'Add item' }));
            await pickItemField(inSettings(), 'New contents item', 'iron plate', /^Iron plate$/i);
            await click(inSettings().getByRole('button', { name: 'Save item' }));
            await check('contents -> add item', r => expect(r.contents).toEqual([{ slot: 1, item: itemRef('iron-plate'), count: 1 }]));
            await click(inSettings().getByRole('button', { name: 'Clear statement' }));
            await check('contents -> clear', r => expect(r.contents).toBeUndefined());
            await chooseSelectOption(inSettings(), 'Type', /Tank/);
            await check('type -> tank', r => expect(r.prototype).toBe('tank'));
            await chooseSelectOption(inSettings(), 'Type', /Car/);
            await check('type -> car', r => expect(r.prototype).toBe('car'));
        },
    },
    {
        kind: 'tank',
        make: () => {
            const b = makeBuild([
                at('infinity-chest', 1.5, -2.5, { infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }),
                at('stack-inserter', 1.5, -1.5, { direction: 0 }),
                at('tank', 1.5, 0.5, { orientation: 0 }), // 3
                at('stack-inserter', 1.5, 2.5, { direction: 0 }),
                at('assembling-machine-3', 1.5, 4.5),
                at('stack-inserter', 1.5, 6.5, { direction: 0 }),
                at('infinity-chest', 1.5, 7.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
            ], setValues([5], { recipe: 'iron-gear-wheel' }));
            return { build: { ...b, setpoint: { ...b.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 } }, target: 3 };
        },
        steps: async (_now: () => Editor, check: CheckEdit) => {
            await chooseSelectOption(inSettings(), 'Quality', /Epic/);
            await check('quality -> epic', r => expect(r.quality).toBe('epic'));
            await pickItemField(inSettings(), /Filter item,/i, 'iron plate', /^Iron plate$/i);
            await click(inSettings().getByRole('button', { name: /^Slot 1:/i }));
            await check('set slot 1 filter', r => expect((r.trunk_inventory as { filters?: { index?: number; name?: string }[] } | undefined)?.filters).toMatchObject([{ index: 1, name: 'iron-plate' }]));
            await click(inSettings().getByRole('button', { name: 'Mark as empty' }));
            await check('contents -> empty', r => expect(r.contents).toEqual([]));
            await chooseSelectOption(inSettings(), 'Type', /Car/);
            await check('type -> car', r => expect(r.prototype).toBe('car'));
        },
    },
    {
        kind: 'cargo-wagon',
        make: () => {
            const b = makeBuild([
                at('infinity-chest', 1.5, -3.5, { infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }),
                at('stack-inserter', 1.5, -2.5, { direction: 0 }),
                at('cargo-wagon', 1.5, 1.5, { orientation: 0 }), // 3
                at('stack-inserter', 1.5, 5.5, { direction: 0 }),
                at('assembling-machine-3', 1.5, 7.5),
                at('stack-inserter', 1.5, 9.5, { direction: 0 }),
                at('infinity-chest', 1.5, 10.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
            ], setValues([5], { recipe: 'iron-gear-wheel' }));
            return { build: { ...b, setpoint: { ...b.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 } }, target: 3 };
        },
        steps: async (_now: () => Editor, check: CheckEdit) => {
            const invOf = (r: Record<string, unknown>) => r.inventory as { bar?: number; filters?: { index?: number; name?: string }[] } | undefined;
            await chooseSelectOption(inSettings(), 'Quality', /Legendary/);
            await check('quality -> legendary', r => expect(r.quality).toBe('legendary'));
            const bar_input = inSettings().getByRole('spinbutton', { name: 'Slot limit (red bar)' });
            await act(async () => { fireEvent.change(bar_input, { target: { value: '10' } }); });
            await check('red bar -> 10', r => expect(invOf(r)?.bar).toBe(10));
            await act(async () => { fireEvent.change(bar_input, { target: { value: '0' } }); });
            await check('red bar -> 0', r => expect(invOf(r)?.bar).toBe(0), /behind the slot limit/i);
            await click(inSettings().getByRole('button', { name: /Use all 100 slots/i }));
            await check('red bar -> unset', r => expect(invOf(r)?.bar).toBeUndefined());
            await pickItemField(inSettings(), /Filter item,/i, 'iron plate', /^Iron plate$/i);
            await click(inSettings().getByRole('button', { name: /^Slot 1:/i }));
            await check('set slot 1 filter', r => expect(invOf(r)?.filters).toMatchObject([{ index: 1, name: 'iron-plate' }]));
            await click(inSettings().getByRole('button', { name: 'Mark as empty' }));
            await check('contents -> empty', r => expect(r.contents).toEqual([]));
            await click(inSettings().getByRole('button', { name: 'Add item' }));
            await pickItemField(inSettings(), 'New contents item', 'iron plate', /^Iron plate$/i);
            await click(inSettings().getByRole('button', { name: 'Save item' }));
            await check('contents -> add item', r => expect(r.contents).toEqual([{ slot: 1, item: itemRef('iron-plate'), count: 1 }]));
            await click(inSettings().getByRole('button', { name: 'Clear statement' }));
            await check('contents -> clear', r => expect(r.contents).toBeUndefined());
        },
    },
    {
        kind: 'rocket-silo',
        make: () => {
            const b = makeBuild([
                at('infinity-chest', 1.5, -2.5, { infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }),
                at('stack-inserter', 1.5, -1.5, { direction: 0 }),
                at('assembling-machine-3', 1.5, 0.5),
                at('stack-inserter', 1.5, 2.5, { direction: 0 }),
                at('rocket-silo', 1.5, 7.5), // 5
            ], setValues([3], { recipe: 'iron-gear-wheel' }));
            return { build: { ...b, setpoint: { ...b.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 } }, target: 5 };
        },
        steps: async (_now: () => Editor, check: CheckEdit) => {
            const ovOf = (r: Record<string, unknown>) => r.overrides as { productivity?: number; crafting_speed?: number } | undefined;
            await chooseSelectOption(inSettings(), 'Quality', /Rare/);
            await check('quality -> rare', r => expect(r.quality).toBe('rare'));
            await chooseSelectOption(inSettings(), 'Recipe quality', /Rare/);
            await check('recipe_quality -> rare', r => expect(r.recipe_quality).toBe('rare'));
            const auto_cb = inSettings().getByRole('checkbox', { name: 'Automatic requests from space platforms' });
            await click(auto_cb);
            await check('automatic requests -> on', r => expect(r.use_transitional_requests).toBe(true), /Uncheck "Automatic requests from space platforms"/);
            await click(auto_cb);
            await check('automatic requests -> off', r => expect(r.use_transitional_requests).toBeUndefined());
            await click(inSettings().getByRole('button', { name: 'Keep in silo' }));
            await check('remove_cargo -> false', r => expect(r.remove_cargo).toBe(false));
            await click(inSettings().getByRole('button', { name: 'Remove continuously' }));
            await check('remove_cargo -> true', r => expect(r.remove_cargo).toBe(true));
            await click(inSettings().getByRole('button', { name: 'Automatic' }));
            await check('remove_cargo -> auto', r => expect(r.remove_cargo).toBeUndefined());
            await click(inSettings().getByRole('button', { name: 'Mark as empty' }));
            await check('contents -> empty', r => expect(r.contents).toEqual([]));
            await click(inSettings().getByRole('button', { name: 'Add item' }));
            await pickItemField(inSettings(), 'New contents item', 'iron gear', /Iron gear wheel/i);
            await click(inSettings().getByRole('button', { name: 'Save item' }));
            await check('contents -> with items', r => expect(r.contents).toEqual([{ item: itemRef('iron-gear-wheel'), count: 1 }]), /No clock can be made from a rocket silo with starting contents/);
            await click(inSettings().getByRole('button', { name: 'Clear statement' }));
            await check('contents -> clear', r => expect(r.contents).toBeUndefined());
            await act(async () => { fireEvent.change(inSettings().getByRole('spinbutton', { name: 'Productivity (%)' }), { target: { value: '20' } }); });
            await check('productivity -> 20', r => expect(ovOf(r)?.productivity).toBe(20));
            await click(within(document.getElementById('layout-override-productivity')!).getByRole('button', { name: /Reset/ }));
            await check('productivity -> reset', r => expect(ovOf(r)?.productivity).toBeUndefined());
            await act(async () => { fireEvent.change(inSettings().getByRole('spinbutton', { name: 'Crafting speed' }), { target: { value: '2' } }); });
            await check('crafting_speed -> 2', r => expect(ovOf(r)?.crafting_speed).toBe(2));
            await click(within(document.getElementById('layout-override-crafting_speed')!).getByRole('button', { name: /Reset/ }));
            await check('crafting_speed -> reset', r => expect(ovOf(r)?.crafting_speed).toBeUndefined());
        },
    },
    {
        kind: 'electric-mining-drill',
        make: () => {
            const b = makeBuild([
                at('electric-mining-drill', 1.5, 1.5, { direction: 8 }), // 1
                at('steel-chest', 1.5, 3.5),
                at('stack-inserter', 1.5, 4.5, { direction: 0 }),
                at('electric-furnace', 1.5, 6.5),
                at('stack-inserter', 1.5, 8.5, { direction: 0 }),
                at('infinity-chest', 1.5, 9.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
            ], setEntityAdditions([1], { ore: itemRef('iron-ore') }));
            return { build: { ...b, setpoint: { ...b.setpoint, item: itemRef('iron-plate'), items_per_second: 1, copies: 1 } }, target: 1 };
        },
        steps: async (_now: () => Editor, check: CheckEdit) => {
            const ovOf = (r: Record<string, unknown>) => r.overrides as { speed_bonus?: number; productivity?: number; enable_control?: { mode?: string } } | undefined;
            // All three drill types are offered
            expect(await selectOptionNames(inSettings(), 'Drill type')).toEqual(['Electric mining drill', 'Burner mining drill', 'Big mining drill']);
            // With the chest directly in front of the 3×3 drill, switching to 5×5 big-mining-drill is refused as occupied
            await chooseSelectOption(inSettings(), 'Drill type', /Big mining drill/);
            await check('type -> big-mining-drill refused when chest blocks 5x5 footprint', r => expect(r.prototype).toBe('electric-mining-drill'), /Something else stands there\./, 'document');
            await chooseSelectOption(inSettings(), 'Quality', /Rare/);
            await check('quality -> rare', r => expect(r.quality).toBe('rare'));
            await pickItemField(inSettings(), 'Mined resource', 'copper ore', /^Copper ore$/i);
            await check('ore -> copper-ore', r => expect(r.ore).toEqual(itemRef('copper-ore')));
            await pickItemField(inSettings(), 'Mined resource', 'iron ore', /^Iron ore$/i);
            await check('ore -> iron-ore', r => expect(r.ore).toEqual(itemRef('iron-ore')));
            await act(async () => { fireEvent.change(inSettings().getByRole('spinbutton', { name: 'Mining speed bonus (%)' }), { target: { value: '50' } }); });
            await check('speed_bonus -> 50%', r => expect(ovOf(r)?.speed_bonus).toBe(0.5));
            await act(async () => { fireEvent.change(inSettings().getByRole('spinbutton', { name: 'Mining speed bonus (%)' }), { target: { value: '-90' } }); });
            await check('speed_bonus -> -90% refused', r => expect(ovOf(r)?.speed_bonus).toBe(0.5), /Enter -80 or more\./);
            await click(within(document.getElementById('layout-override-speed_bonus')!).getByRole('button', { name: /Reset/ }));
            await check('speed_bonus -> reset', r => expect(ovOf(r)?.speed_bonus).toBeUndefined());
            await act(async () => { fireEvent.change(inSettings().getByRole('spinbutton', { name: 'Productivity (%)' }), { target: { value: '30' } }); });
            await check('productivity -> 30%', r => expect(ovOf(r)?.productivity).toBe(30));
            await click(within(document.getElementById('layout-override-productivity')!).getByRole('button', { name: /Reset/ }));
            await check('productivity -> reset', r => expect(ovOf(r)?.productivity).toBeUndefined());
            await click(inSettings().getByRole('button', { name: 'Enabled: Automatic' }));
            const modal = await screen.findByRole('dialog');
            await click(within(modal).getByRole('radio', { name: /Always on/i }));
            await click(within(modal).getByRole('button', { name: 'Save' }));
            await check('enable_control -> Always on', r => expect(ovOf(r)?.enable_control).toMatchObject({ mode: 'ALWAYS' }));
            await click(inSettings().getByRole('button', { name: 'Reset to Automatic' }));
            await check('enable_control -> Automatic', r => expect(ovOf(r)?.enable_control).toBeUndefined());
            await click(inSettings().getByRole('button', { name: 'Use automatic ore' }));
            await check('ore -> automatic (unanswered asks drill-ore question)', r => expect(r.ore).toBeUndefined(), /Open question:.*mines/i);
        },
    },
    {
        kind: 'big-mining-drill',
        make: () => {
            const b = makeBuild([
                at('big-mining-drill', 1.5, 1.5, { direction: 8 }), // 1: 5x5 clear around it, drops into chest at (1.5, 4.5)
                at('steel-chest', 1.5, 4.5),
                at('stack-inserter', 1.5, 5.5, { direction: 0 }),
                at('electric-furnace', 1.5, 7.5),
                at('stack-inserter', 1.5, 9.5, { direction: 0 }),
                at('infinity-chest', 1.5, 10.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
            ], setEntityAdditions([1], { ore: itemRef('iron-ore') }));
            return { build: { ...b, setpoint: { ...b.setpoint, item: itemRef('iron-plate'), items_per_second: 1, copies: 1 } }, target: 1 };
        },
        steps: async (now: () => Editor, check: CheckEdit) => {
            expect(await selectOptionNames(inSettings(), 'Drill type')).toEqual(['Electric mining drill', 'Burner mining drill', 'Big mining drill']);
            await chooseSelectOption(inSettings(), 'Drill type', /Electric mining drill/);
            await check('type -> electric-mining-drill in clear space', r => {
                expect(r.prototype).toBe('electric-mining-drill');
                expect(r.position).toEqual({ x: 1.5, y: 1.5 });
            }, /Left out: it drops into nothing the site reads\./);
            await chooseSelectOption(inSettings(), 'Drill type', /Big mining drill/);
            await check('type -> big-mining-drill in clear space', r => {
                expect(r.prototype).toBe('big-mining-drill');
                expect(r.position).toEqual({ x: 1.5, y: 1.5 });
            });
            // Undo restores electric-mining-drill cleanly, and reload persists it
            await act(async () => { now().undo(); });
            await check('undo restores electric-mining-drill', r => {
                expect(r.prototype).toBe('electric-mining-drill');
                expect(r.position).toEqual({ x: 1.5, y: 1.5 });
            }, /Left out: it drops into nothing the site reads\./);
            const reloaded = await reloadPage();
            await selectEntity(reloaded, 1);
            expect(savedEntity(1).prototype).toBe('electric-mining-drill');
            expect(inSettings().getByRole('combobox', { name: 'Drill type' }).textContent).toMatch(/Electric mining drill/);
        },
    },
    {
        kind: 'burner-mining-drill',
        make: () => {
            const b = makeBuild([
                at('burner-mining-drill', 1, 2, { direction: 8 }), // 1: 2x2 even-sized, drops south onto (1.5, 3.5)
                at('steel-chest', 1.5, 3.5),
                at('stack-inserter', 1.5, 4.5, { direction: 0 }),
                at('electric-furnace', 1.5, 6.5),
                at('stack-inserter', 1.5, 8.5, { direction: 0 }),
                at('infinity-chest', 1.5, 9.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
            ], setEntityAdditions([1], { ore: itemRef('iron-ore') }));
            return { build: { ...b, setpoint: { ...b.setpoint, item: itemRef('iron-plate'), items_per_second: 1, copies: 1 } }, target: 1 };
        },
        steps: async (_now: () => Editor, check: CheckEdit) => {
            // Burner mining drill (2x2) offers all three drill types and shifts cleanly onto the grid
            expect(await selectOptionNames(inSettings(), 'Drill type')).toEqual(['Electric mining drill', 'Burner mining drill', 'Big mining drill']);
            expect(inSettings().queryByText(/To use a drill of another size/i)).toBeNull();
            await chooseSelectOption(inSettings(), 'Drill type', /Electric mining drill/);
            await check('type -> electric-mining-drill shifts onto grid', r => {
                expect(r.prototype).toBe('electric-mining-drill');
                expect(r.position).toEqual({ x: 1.5, y: 1.5 });
            });
            await chooseSelectOption(inSettings(), 'Quality', /Rare/);
            await check('quality -> rare', r => { expect(r.quality).toBe('rare'); });
            await pickItemField(inSettings(), 'Mined resource', 'copper ore', /^Copper ore$/i);
            await check('ore -> copper-ore', r => { expect(r.ore).toEqual(itemRef('copper-ore')); });
            // Reload persists the new type, shifted position, quality, and ore
            const afterGrow = await reloadPage();
            await selectEntity(afterGrow, 1);
            expect(savedEntity(1)).toMatchObject({ prototype: 'electric-mining-drill', position: { x: 1.5, y: 1.5 }, quality: 'rare', ore: itemRef('copper-ore') });
            // Switch back to burner-mining-drill (keeps dropping onto the chest at (1.5, 3.5) -> centre (1, 2)), then Undo restores electric-mining-drill in one step
            await chooseSelectOption(inSettings(), 'Drill type', /Burner mining drill/);
            await waitFor(() => expect(afterGrow().facts.read_state).toBe('current'), SLOW);
            expect(savedEntity(1)).toMatchObject({ prototype: 'burner-mining-drill', position: { x: 1, y: 2 } });
            await act(async () => { afterGrow().undo(); });
            await waitFor(() => expect(afterGrow().facts.read_state).toBe('current'), SLOW);
            expect(savedEntity(1)).toMatchObject({ prototype: 'electric-mining-drill', position: { x: 1.5, y: 1.5 } });
            // Switch back to burner-mining-drill and verify quality and ore edits work on the burner prototype too
            await chooseSelectOption(inSettings(), 'Drill type', /Burner mining drill/);
            await waitFor(() => expect(afterGrow().facts.read_state).toBe('current'), SLOW);
            await chooseSelectOption(inSettings(), 'Quality', /Epic/);
            await waitFor(() => expect(afterGrow().facts.read_state).toBe('current'), SLOW);
            expect(savedEntity(1).quality).toBe('epic');
            await pickItemField(inSettings(), 'Mined resource', 'iron ore', /^Iron ore$/i);
            await waitFor(() => expect(afterGrow().facts.read_state).toBe('current'), SLOW);
            expect(savedEntity(1).ore).toEqual(itemRef('iron-ore'));
        },
    },
])('whole-panel edit check ($kind): every permitted edit updates the saved record with no unannounced blocker or config refusal', async ({ make, steps }) => {
    const { build, target } = make();
    const now = await openBuild(build);
    await selectEntity(now, target);
    const baseline = readSnapshot();
    expect(baseline).toEqual({ blockers: 0, config_null: false, silo_contents_refusal: false });

    const check: CheckEdit = async (label, verify, expected_notice, notice_scope = 'settings') => {
        await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
        verify(savedEntity(target));
        const after = readSnapshot();
        const text = notice_scope === 'document'
            ? (document.body.textContent ?? '')
            : (document.getElementById('layout-settings')?.textContent ?? '');
        const has_new_problem = after.blockers > baseline.blockers || after.config_null || after.silo_contents_refusal;
        if (has_new_problem) {
            expect(expected_notice, `${label} introduced unexpected blocker/refusal: ${JSON.stringify(after)}`).toBeDefined();
            expect(text, `${label} must name the problem in the panel`).toMatch(expected_notice!);
        } else if (expected_notice !== undefined) {
            expect(text, `${label} should display its notice`).toMatch(expected_notice);
        }
    };

    await steps(now, check);
});

function holdContainerRead(): { answer: () => void; fail: () => void } {
    let settle!: { answer: () => void; fail: () => void };
    const gate = new Promise<void>((resolve, reject) => {
        settle = { answer: resolve, fail: () => reject(new Error('read failed in test')) };
    });
    beforeRead = () => gate;
    return {
        answer: () => { beforeRead = async () => {}; settle.answer(); },
        fail: () => { beforeRead = async () => {}; settle.fail(); },
    };
}

async function chestRowSettingsText(entity_number: number): Promise<string> {
    await clickView('List');
    if (screen.queryByRole('table', { name: 'Chests' }) === null) {
        await click(screen.getByRole('button', { name: /^Chests \(/ }));
    }
    const table = screen.getByRole('table', { name: 'Chests' });
    const at_col = within(table).getAllByRole('columnheader').findIndex(header => header.textContent === 'Settings');
    return table.querySelector(`[data-entity-row="entity:${entity_number}"]`)!.children[at_col].textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

it('clears silo remove_cargo without stale text in General or Connections while pending or failed, keeping explicit false', async () => {
    const build = makeBuild([
        at('infinity-chest', 0.5, 10.5), // 1
        at('stack-inserter', 0.5, 9.5, { direction: 8 }), // 2
        at('rocket-silo', 0.5, 4.5), // 3: end-of-line -> auto remove_cargo = true
        at('infinity-chest', 20.5, 10.5), // 4
        at('stack-inserter', 20.5, 9.5, { direction: 8 }), // 5
        at('rocket-silo', 20.5, 4.5), // 6: has outgoing inserter 7 -> auto remove_cargo = false
        at('stack-inserter', 20.5, -0.5, { direction: 8 }), // 7
        at('steel-chest', 20.5, -1.5), // 8
    ], setValues([1, 4], {
        infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false },
    }),
    setEntityAdditions([3], { remove_cargo: false }),
    setEntityAdditions([6], { remove_cargo: true }));

    const now = await openBuild(build);

    // Explicit false on end-of-line silo 3 stays Keep in silo
    await selectEntity(now, 3);
    expect(inSettings().getByText('Cargo stays in the silo even at the end of a line.')).toBeTruthy();
    await click(inSettings().getByRole('tab', { name: 'Connections' }));
    expect(inSettings().getByText('Kept in silo')).toBeTruthy();
    await click(inSettings().getByRole('tab', { name: 'General' }));
    expect(await chestRowSettingsText(3)).toContain('Starts empty');

    // Clear remove_cargo (false -> auto true) on silo 3
    await clickView('Layout');
    const pending_silo3 = holdContainerRead();
    await click(inSettings().getByRole('button', { name: 'Automatic' }));
    expect(now().facts.read_state).toBe('reading');
    expect(inSettings().getByText('Automatic: cargo is taken out continuously (end of line). No launch is modelled.')).toBeTruthy();
    await click(inSettings().getByRole('tab', { name: 'Connections' }));
    expect(inSettings().getByText('Removed continuously')).toBeTruthy();
    expect(await chestRowSettingsText(3)).toContain('Cargo is taken out continuously');

    await act(async () => { pending_silo3.fail(); });
    await waitFor(() => expect(now().facts.read_state).toBe('failed'), SLOW);
    expect(await chestRowSettingsText(3)).toContain('Cargo is taken out continuously');
    await clickView('Layout');
    expect(inSettings().getByText('Removed continuously')).toBeTruthy();
    await click(inSettings().getByRole('tab', { name: 'General' }));
    expect(inSettings().getByText('Automatic: cargo is taken out continuously (end of line). No launch is modelled.')).toBeTruthy();

    await act(async () => { now().edit(setEntityAdditions([3], { crafting_speed: 2 })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now().undo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(inSettings().getByText('Automatic: cargo is taken out continuously (end of line). No launch is modelled.')).toBeTruthy();

    // Non-end-of-line silo 6: clear remove_cargo (true -> auto false)
    await selectEntity(now, 6);
    expect(inSettings().getByText('The silo never fills up, so the clock is for the production alone. No launch is modelled.')).toBeTruthy();
    const pending_silo6 = holdContainerRead();
    await click(inSettings().getByRole('button', { name: 'Automatic' }));
    expect(now().facts.read_state).toBe('reading');
    expect(inSettings().getByText('Automatic: cargo stays in the silo.')).toBeTruthy();
    await click(inSettings().getByRole('tab', { name: 'Connections' }));
    expect(inSettings().getByText('Kept in silo')).toBeTruthy();
    expect(await chestRowSettingsText(6)).toContain('Starts empty');

    await act(async () => { pending_silo6.fail(); });
    await waitFor(() => expect(now().facts.read_state).toBe('failed'), SLOW);
    expect(await chestRowSettingsText(6)).toContain('Starts empty');
    await clickView('Layout');
    expect(inSettings().getByText('Kept in silo')).toBeTruthy();
    await click(inSettings().getByRole('tab', { name: 'General' }));
    expect(inSettings().getByText('Automatic: cargo stays in the silo.')).toBeTruthy();

    await act(async () => { now().edit(setEntityAdditions([6], { crafting_speed: 2 })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now().undo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(inSettings().getByText('Automatic: cargo stays in the silo.')).toBeTruthy();
});

it('clears silo recipe_quality back to Normal in List while pending or failed', async () => {
    const build = makeBuild([
        at('infinity-chest', 0.5, 10.5), // 1
        at('stack-inserter', 0.5, 9.5, { direction: 8 }), // 2
        at('rocket-silo', 0.5, 4.5), // 3
    ], setValues([1], {
        infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false },
    }),
    setValues([3], { recipe_quality: 'rare' }));

    const now = await openBuild(build);
    await selectEntity(now, 3);
    expect(inSettings().getByRole('combobox', { name: 'Recipe quality' }).textContent).toBe('Rare');
    expect(await chestRowSettingsText(3)).toContain('Recipe quality: Rare');

    await clickView('Layout');
    const pending = holdContainerRead();
    await chooseSelectOption(inSettings(), 'Recipe quality', /^Normal$/);
    expect(now().facts.read_state).toBe('reading');
    expect(inSettings().getByRole('combobox', { name: 'Recipe quality' }).textContent).toBe('Normal');
    expect(await chestRowSettingsText(3)).toContain('Recipe quality: Normal');

    await act(async () => { pending.fail(); });
    await waitFor(() => expect(now().facts.read_state).toBe('failed'), SLOW);
    expect(await chestRowSettingsText(3)).toContain('Recipe quality: Normal');

    await act(async () => { now().edit(setEntityAdditions([3], { crafting_speed: 2 })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now().undo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(await chestRowSettingsText(3)).toContain('Recipe quality: Normal');
});

it('clears buffer chest slot_limit back to full slots in List while pending or failed, keeping explicit zero', async () => {
    const build = makeBuild([
        at('infinity-chest', 0.5, 2.5), // 1
        at('stack-inserter', 0.5, 1.5, { direction: 8 }), // 2
        at('steel-chest', 0.5, 0.5), // 3: steel buffer chest (48 slots)
    ], setValues([1], {
        infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false },
    }),
    setValues([3], { bar: 10 }));

    const now = await openBuild(build);
    await selectEntity(now, 3);
    expect((inSettings().getByRole('spinbutton', { name: 'Slot limit' }) as HTMLInputElement).value).toBe('10');
    expect(await chestRowSettingsText(3)).toBe('Storage size 10');

    await clickView('Layout');
    const pending = holdContainerRead();
    await click(inSettings().getByRole('button', { name: 'Use all 48 slots' }));
    expect(now().facts.read_state).toBe('reading');
    expect((inSettings().getByRole('spinbutton', { name: 'Slot limit' }) as HTMLInputElement).value).toBe('');
    expect(await chestRowSettingsText(3)).toBe('Storage size 48');
    const details_btn = screen.getByRole('button', { name: new RegExp(`^Details of ${now().entityOf(3)!.label!}\\b`) });
    await click(details_btn);
    const chest_table = screen.getByRole('table', { name: 'Chests' });
    const size_dt = within(chest_table).getAllByText('Storage size').find(el => el.tagName === 'DT');
    expect(size_dt?.nextElementSibling?.textContent?.trim()).toBe('48');

    await act(async () => { pending.fail(); });
    await waitFor(() => expect(now().facts.read_state).toBe('failed'), SLOW);
    expect(await chestRowSettingsText(3)).toBe('Storage size 48');

    // Explicit 0 while pending preserves 0 (does not replace 0 with 48)
    await clickView('Layout');
    const pending_zero = holdContainerRead();
    await act(async () => { now().edit(setValues([3], { bar: 0 })); });
    expect((inSettings().getByRole('spinbutton', { name: 'Slot limit' }) as HTMLInputElement).value).toBe('0');
    expect(await chestRowSettingsText(3)).toBe('Storage size 0');
    await act(async () => { pending_zero.answer(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now().undo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(await chestRowSettingsText(3)).toBe('Storage size 48');
});

it('shows unsourced and removing containers as blocking problems in the Layout view until supplied', async () => {
    const wagon_build = makeBuild([
        at('cargo-wagon', 0, 1.5, { orientation: 0 }), // 1: emptied, nothing fills it
        at('stack-inserter', 1.5, 1.5, { direction: 12 }), // 2
        at('assembling-machine-3', 3.5, 1.5), // 3
        at('stack-inserter', 5.5, 1.5, { direction: 12 }), // 4
        at('infinity-chest', 6.5, 1.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }), // 5
    ], setValues([3], { recipe: 'iron-gear-wheel' }));
    const wagonNow = await openBuild({
        ...wagon_build,
        setpoint: { ...wagon_build.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    });
    expect(wagonNow().build_state.kind).toBe('problems');
    expect(document.body.textContent).toMatch(/Cargo wagon 1 is emptied, and nothing in the build puts items into it\./);
    await selectEntity(wagonNow, 1);
    expect(inSettings().getByText(/Cargo wagon 1 is emptied, and nothing in the build puts items into it\./)).toBeTruthy();

    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
    localStorage.clear();
    sessionStorage.clear();

    const removing_build = makeBuild([
        at('infinity-chest', 1.5, -0.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }), // 1: removes everything
        at('stack-inserter', 1.5, 0.5, { direction: 0 }), // 2
        at('assembling-machine-3', 1.5, 2.5), // 3
        at('stack-inserter', 1.5, 4.5, { direction: 0 }), // 4
        at('infinity-chest', 1.5, 5.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }), // 5
    ], setValues([3], { recipe: 'iron-gear-wheel' }));
    const removingNow = await openBuild({
        ...removing_build,
        setpoint: { ...removing_build.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    });
    expect(removingNow().build_state.kind).toBe('problems');
    expect(document.body.textContent).toMatch(/Infinity chest 1 is emptied, but its settings supply nothing\./);
    await selectEntity(removingNow, 1);
    expect(document.querySelector('[data-unsupplied-chest]')?.textContent).toMatch(/its settings supply nothing/i);
    expect(document.querySelector('[data-unsupplied-chest]')?.textContent).toMatch(/use an ordinary chest in its place/i);
});

it('refuses a loader-only-fed chest with a loader message and keeps at-most 100 on the page and after reload', async () => {
    const loader_build = makeBuild([
        at('turbo-transport-belt', -2.5, 1.5, { direction: 4 }),
        at('turbo-transport-belt', -1.5, 1.5, { direction: 4 }),
        at('turbo-loader', 0, 1.5, { direction: 4, type: 'input' }),
        at('steel-chest', 1.5, 1.5), // 4: filled only by the loader
        at('stack-inserter', 2.5, 1.5, { direction: 12 }),
        at('assembling-machine-3', 4.5, 1.5),
        at('stack-inserter', 6.5, 1.5, { direction: 12 }),
        at('infinity-chest', 7.5, 1.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
    ], setValues([6], { recipe: 'iron-gear-wheel' }));
    const loaderNow = await openBuild({
        ...loader_build,
        setpoint: { ...loader_build.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    });
    expect(loaderNow().build_state.kind).toBe('problems');
    expect(document.body.textContent).toMatch(/only a loader fills it\. Loaders are not modelled as a supply\. Replace the loader with an inserter, or use an infinity chest that supplies its item\./);

    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
    localStorage.clear();
    sessionStorage.clear();

    const at_most_build = makeBuild([
        at('infinity-chest', 1.5, -0.5, {
            infinity_settings: {
                remove_unfiltered_items: false,
                filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-most' }],
            },
        }), // 1
        at('stack-inserter', 1.5, 0.5, { direction: 0 }),
        at('assembling-machine-3', 1.5, 2.5),
        at('stack-inserter', 1.5, 4.5, { direction: 0 }),
        at('infinity-chest', 1.5, 5.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
    ], setValues([3], { recipe: 'iron-gear-wheel' }));
    const atMostNow = await openBuild({
        ...at_most_build,
        setpoint: { ...at_most_build.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    });
    expect(atMostNow().build_state.kind).toBe('problems');
    expect(document.body.textContent).toMatch(/Infinity chest 1 is emptied, but its "at most" filter supplies nothing\./);
    await selectEntity(atMostNow, 1);
    expect(document.querySelector('[data-unsupplied-chest]')?.textContent).toMatch(/its "at most" filter supplies nothing/i);
    expect(document.querySelector('[data-unsupplied-chest]')?.textContent).toMatch(/use an ordinary chest in its place/i);
    expect(document.querySelector('[data-at-most-infinity]')?.textContent).toMatch(/Iron plate: at most 100/);
    expect(savedEntity(1).infinity_settings).toEqual({
        remove_unfiltered_items: false,
        filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-most' }],
    });
    // Reload keeps "at-most 100" intact in storage and on the page.
    const reloaded = await reloadPage();
    await selectEntity(reloaded, 1);
    expect(document.querySelector('[data-at-most-infinity]')?.textContent).toMatch(/Iron plate: at most 100/);
    expect(savedEntity(1).infinity_settings).toEqual({
        remove_unfiltered_items: false,
        filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-most' }],
    });
});

it('shows exact rocket-silo continuous-removal text and closed-slots text in Layout view', async () => {
    // Fed rocket silo with continuous cargo removal and a taking inserter keeps the exact silo refusal.
    const silo_build = makeBuild([
        at('infinity-chest', -5.5, 4.5, { infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }),
        at('stack-inserter', -4.5, 4.5, { direction: 12 }),
        at('rocket-silo', 0.5, 4.5), // 3
        at('stack-inserter', 5.5, 4.5, { direction: 12 }),
        at('assembling-machine-3', 7.5, 4.5), // 5
        at('stack-inserter', 9.5, 4.5, { direction: 12 }),
        at('infinity-chest', 10.5, 4.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
    ], setValues([5], { recipe: 'iron-gear-wheel' }), setEntityAdditions([3], { remove_cargo: true }));
    const siloNow = await openBuild({
        ...silo_build,
        setpoint: { ...silo_build.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    });
    await waitFor(() => expect(siloNow().build_state.kind).toBe('problems'), SLOW);
    expect(document.body.textContent).toMatch(/Turn off continuous cargo removal for this rocket silo\./);
    expect(document.body.textContent).not.toMatch(/Set a count above 0/);

    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
    localStorage.clear();
    sessionStorage.clear();

    // Steel chest with bar 0 shows the closed-slots text instead of asking to add an inserter.
    const bar_zero_build = makeBuild([
        at('steel-chest', 1.5, -0.5, { bar: 0 }), // 1
        at('stack-inserter', 1.5, 0.5, { direction: 0 }),
        at('assembling-machine-3', 1.5, 2.5), // 3
        at('stack-inserter', 1.5, 4.5, { direction: 0 }),
        at('infinity-chest', 1.5, 5.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
    ], setValues([3], { recipe: 'iron-gear-wheel' }));
    const barZeroNow = await openBuild({
        ...bar_zero_build,
        setpoint: { ...bar_zero_build.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    });
    expect(barZeroNow().build_state.kind).toBe('problems');
    expect(document.body.textContent).toMatch(/all of its slots are closed so nothing can enter it\./);
    await selectEntity(barZeroNow, 1);
    expect(document.querySelector('[data-unsupplied-chest]')?.textContent).toMatch(/all of its slots are closed/i);
});

it('shows the real reason in Layout view when a chest is filled only by an unsimulated or unknown source', async () => {
    const only = (name: string) => ({
        use_filters: true,
        filter_mode: 'whitelist' as const,
        filters: [{ index: 1, name, quality: 'normal', comparator: '=' }],
    });
    // Two-item steel chest (entity 5, Chest 3) -> filtered inserter -> steel chest (entity 7, Chest 4) -> belt -> machine.
    const two_item_build = makeBuild([
        at('infinity-chest', -2.5, -0.5, { infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }), // 1 (Chest 1)
        at('stack-inserter', -2.5, 0.5, { direction: 0 }), // 2
        at('infinity-chest', -2.5, 3.5, { infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'copper-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }), // 3 (Chest 2)
        at('stack-inserter', -2.5, 2.5, { direction: 8 }), // 4
        at('steel-chest', -2.5, 1.5), // 5 (Chest 3, two items -> not simulated)
        at('stack-inserter', -1.5, 1.5, { direction: 12, ...only('iron-plate') }), // 6
        at('steel-chest', -0.5, 1.5), // 7 (Chest 4, emptied)
        at('stack-inserter', 0.5, 1.5, { direction: 12, ...only('iron-plate') }), // 8
        at('turbo-transport-belt', 1.5, 3.5, { direction: 0 }), // 9
        at('turbo-transport-belt', 1.5, 2.5, { direction: 0 }), // 10
        at('turbo-transport-belt', 1.5, 1.5, { direction: 0 }), // 11
        at('turbo-transport-belt', 1.5, 0.5, { direction: 0 }), // 12
        at('turbo-transport-belt', 1.5, -0.5, { direction: 0 }), // 13
        at('stack-inserter', 2.5, 1.5, { direction: 12 }), // 14
        at('assembling-machine-3', 4.5, 1.5), // 15
        at('stack-inserter', 6.5, 1.5, { direction: 12 }), // 16
        at('infinity-chest', 7.5, 1.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }), // 17
    ], setValues([15], { recipe: 'iron-gear-wheel' }));
    const twoItemNow = await openBuild({
        ...two_item_build,
        setpoint: { ...two_item_build.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    });
    expect(twoItemNow().build_state.kind).toBe('problems');
    expect(document.body.textContent).toMatch(/Chest 4 is emptied, and Chest 3 is not simulated\. Use an infinity chest that supplies its item\./);
    await selectEntity(twoItemNow, 7);
    expect(document.querySelector('[data-unsupplied-chest]')?.textContent).toMatch(/Inserters take from it, and Chest 3 is not simulated\. Use an infinity chest that supplies its item\./);

    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
    localStorage.clear();
    sessionStorage.clear();

    // Unknown source (agricultural tower) -> inserter -> steel chest (entity 2, Chest 1) -> belt -> machine.
    const tower_placed = makeBuild([
        at('stack-inserter', -0.5, 1.5, { direction: 12 }), // 1
        at('steel-chest', 0.5, 1.5), // 2 (Chest 1)
        at('stack-inserter', 1.5, 1.5, { direction: 12, ...only('iron-plate') }), // 3
        at('turbo-transport-belt', 2.5, 3.5, { direction: 0 }), // 4
        at('turbo-transport-belt', 2.5, 2.5, { direction: 0 }), // 5
        at('turbo-transport-belt', 2.5, 1.5, { direction: 0 }), // 6
        at('turbo-transport-belt', 2.5, 0.5, { direction: 0 }), // 7
        at('turbo-transport-belt', 2.5, -0.5, { direction: 0 }), // 8
        at('stack-inserter', 3.5, 1.5, { direction: 12 }), // 9
        at('assembling-machine-3', 5.5, 1.5), // 10
        at('stack-inserter', 7.5, 1.5, { direction: 12 }), // 11
        at('infinity-chest', 8.5, 1.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }), // 12
    ], setValues([10], { recipe: 'iron-gear-wheel' }));
    const tower_build: LayoutBuild = {
        ...tower_placed,
        entities: [
            { kind: 'other', entity_number: 99, prototype: 'agricultural-tower', position: { x: -2.5, y: 1.5 }, direction: 0 },
            ...tower_placed.entities,
        ],
    };
    const towerNow = await openBuild({
        ...tower_build,
        setpoint: { ...tower_build.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    });
    expect(towerNow().build_state.kind).toBe('problems');
    expect(document.body.textContent).toMatch(/Chest 1 is emptied, and the inserter that should fill it takes from a place where the clock generator knows no source\. Use an infinity chest that supplies its item\./);
    await selectEntity(towerNow, 2);
    expect(document.querySelector('[data-unsupplied-chest]')?.textContent).toMatch(/Inserters take from it, and the inserter that should fill it takes from a place where the clock generator knows no source\. Use an infinity chest that supplies its item\./);

    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
    localStorage.clear();
    sessionStorage.clear();

    // Non-supplying infinity chest fed by an input loader: settings reason must win in both problem list and panel.
    const loader_inf_build = makeBuild([
        at('turbo-transport-belt', -3.5, 1.5, { direction: 4 }), // 1
        at('turbo-loader', -2, 1.5, { direction: 4, type: 'input' }), // 2
        at('infinity-chest', -0.5, 1.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }), // 3 (Infinity chest 1)
        at('stack-inserter', 0.5, 1.5, { direction: 12 }), // 4
        at('assembling-machine-3', 2.5, 1.5), // 5
        at('stack-inserter', 4.5, 1.5, { direction: 12 }), // 6
        at('infinity-chest', 5.5, 1.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }), // 7
    ], setValues([5], { recipe: 'iron-gear-wheel' }));
    const loaderInfNow = await openBuild({
        ...loader_inf_build,
        setpoint: { ...loader_inf_build.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    });
    expect(loaderInfNow().build_state.kind).toBe('problems');
    expect(document.body.textContent).toMatch(/Infinity chest 1 is emptied, but its settings supply nothing\./);
    await selectEntity(loaderInfNow, 3);
    expect(document.querySelector('[data-unsupplied-chest]')?.textContent).toMatch(/its settings supply nothing/i);
    expect(document.querySelector('[data-unsupplied-chest]')?.textContent).not.toMatch(/loader fills this chest/i);

    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
    localStorage.clear();
    sessionStorage.clear();

    // Closed-slot steel chest outside the chosen section must keep its real reason in the panel.
    const two_section_build = makeBuild([
        // Section A (valid gears unit, chosen)
        at('infinity-chest', -0.5, 1.5, { infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }), // 1
        at('stack-inserter', 0.5, 1.5, { direction: 12 }), // 2
        at('assembling-machine-3', 2.5, 1.5), // 3
        at('stack-inserter', 4.5, 1.5, { direction: 12 }), // 4
        at('infinity-chest', 5.5, 1.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }), // 5
        // Section B (excluded, closed-slots steel chest)
        at('steel-chest', -0.5, 11.5, { bar: 0 }), // 6
        at('stack-inserter', 0.5, 11.5, { direction: 12 }), // 7
        at('assembling-machine-3', 2.5, 11.5), // 8
        at('stack-inserter', 4.5, 11.5, { direction: 12 }), // 9
        at('infinity-chest', 5.5, 11.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }), // 10
    ], setValues([3, 8], { recipe: 'iron-gear-wheel' }));
    const sectionNow = await openBuild({
        ...two_section_build,
        section: { entities: [1, 2, 3, 4, 5] },
        setpoint: { ...two_section_build.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    });
    await selectEntity(sectionNow, 6);
    expect(document.querySelector('[data-unsupplied-chest]')?.textContent).toMatch(/all of its slots are closed/i);
});
