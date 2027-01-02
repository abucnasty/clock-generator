// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { isBlockingQuestion, itemRef, placeEntities, removeEntities, setBeltAdditions, setValues, type LayoutEdit, type NewEntity } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import { EDITOR_PARTS, useEditor, type Editor, type EditorPart } from '@/features/layout-editor';
import { pageWidth } from '@/test/fixtures';
import { cableLayout, layoutBuildOfEntities, withRecord } from '@/test/layoutBuild';
import { planAdmission } from '@/test/planAdmission';
import { pointerHits } from '@/test/pointerHits';
import { startWorker } from '@/test/simulationWorker';
import { buildKey, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import { emptyLayoutForm } from '@/utils/configForm/layoutForm';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 30_000 });
const { edit_data, factorio_data, inputs } = cableLayout(engine);
const SLOW = { timeout: 10_000 };

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
let layout_read_count = 0;
/** What Generate sent to the worker, in order */
let planned: Extract<WorkerRequest, { type: 'plan' }>[] = [];
let beforeRead: () => Promise<void> = async () => {};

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
                    planned.push(structuredClone(message));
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

async function openTab(name: 'General' | 'Lanes' | 'Connections') {
    await click(inSettings().getByRole('tab', { name }));
}

async function chooseSelectOption(scope: ReturnType<typeof within>, label: string, option_text: RegExp | string) {
    const combobox = scope.getByRole('combobox', { name: label });
    await act(async () => { fireEvent.mouseDown(combobox); });
    const listbox = await screen.findByRole('listbox');
    await click(within(listbox).getByRole('option', { name: option_text }));
}

async function pickItemField(scope: ReturnType<typeof within>, label: string | RegExp, query: string, button_name: RegExp) {
    await click(scope.getByRole('button', { name: label }));
    const dialog = await screen.findByRole('dialog', { name: new RegExp(typeof label === 'string' ? label : label.source) });
    const search = within(dialog).getByRole('textbox');
    await act(async () => { fireEvent.change(search, { target: { value: query } }); });
    await click(within(dialog).getByRole('button', { name: button_name }));
    await click(within(dialog).getByRole('button', { name: 'Apply' }));
}

function blockersOf(build: LayoutBuild): string[] {
    const read = engine.readLayoutBuild(build, factorio_data);
    if (read.kind !== 'read') throw new Error(`Expected readable build, got ${read.kind}: ${JSON.stringify(read)}`);
    const blockers: string[] = [];
    for (const q of read.questions) {
        if (q.kind === 'belt-addition' || isBlockingQuestion(q)) blockers.push(`question:${q.key}`);
    }
    for (const c of read.build.stated_contradictions ?? []) blockers.push(`contradiction:${JSON.stringify(c)}`);
    for (const m of read.build.missing_circuit_recipes ?? []) blockers.push(`missing_circuit:${JSON.stringify(m)}`);
    for (const r of read.build.requester_blockers ?? []) blockers.push(`requester:${JSON.stringify(r)}`);
    for (const s of read.build.silo_blockers ?? []) blockers.push(`silo:${JSON.stringify(s)}`);
    for (const p of read.build.paste_causes ?? []) blockers.push(`paste:${JSON.stringify(p)}`);
    return blockers.sort();
}

function canonicalize(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value !== null && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value as Record<string, unknown>)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([k, v]) => [k, canonicalize(v)]),
        );
    }
    return value;
}

function expectExactEntities(actual: LayoutBuild, expected: LayoutBuild['entities']) {
    expect(canonicalize(actual.entities)).toStrictEqual(canonicalize(expected));
}

function withEntity(entities: LayoutBuild['entities'], entity_number: number, update: (entity: Record<string, unknown>) => Record<string, unknown>): LayoutBuild['entities'] {
    return entities.map(entity =>
        entity.entity_number === entity_number ? update(structuredClone(entity) as Record<string, unknown>) as unknown as LayoutBuild['entities'][number] : entity);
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
    planned = [];
    beforeRead = async () => {};
    pageWidth(1280);
    localStorage.clear();
    sessionStorage.clear();
});

afterEach(() => {
    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
});

it('edits a belt and its lanes through General, Lanes, and Connections, preserves tile ownership, Undo, and reloads', async () => {
    // 1: belt tile 1, 2: belt tile 2, 3: belt tile 3 (east), 4: inserter picking from belt 2 into machine 5
    const base = makeBuild([
        at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }), // 1
        at('turbo-transport-belt', 1.5, 0.5, { direction: 4 }), // 2
        at('turbo-transport-belt', 2.5, 0.5, { direction: 4 }), // 3
        at('stack-inserter', 1.5, 1.5, { direction: 0 }), // 4
        at('assembling-machine-3', 1.5, 3.5), // 5
    ], setValues([5], { recipe: 'iron-gear-wheel' }),
    setBeltAdditions(1, { lane_1: { item: itemRef('iron-plate') }, lane_2: { item: null } }));
    const build: LayoutBuild = { ...base, setpoint: { ...base.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 } };

    const now = await openBuild(build);
    await selectEntity(now, 2);

    // General: belt number, role, strategy, no name field, line length, tier change across whole line in 1 edit + 1 Undo
    expect(inSettings().getByRole('heading', { name: 'Belt 1' })).toBeTruthy();
    expect(inSettings().getByText('3 tiles')).toBeTruthy();
    expect(inSettings().getByText('Role')).toBeTruthy();
    await waitFor(() => expect(inSettings().getByText('input belt')).toBeTruthy(), SLOW);
    expect(inSettings().getByText('Strategy')).toBeTruthy();
    expect(inSettings().getByText('Normal')).toBeTruthy();
    await chooseSelectOption(inSettings(), 'Belt type', /Blue/);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect([1, 2, 3].map(n => savedEntity(n).prototype)).toEqual(['express-transport-belt', 'express-transport-belt', 'express-transport-belt']);
    await act(async () => { now().undo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect([1, 2, 3].map(n => savedEntity(n).prototype)).toEqual(['turbo-transport-belt', 'turbo-transport-belt', 'turbo-transport-belt']);

    // Flow direction override + Reset
    await chooseSelectOption(inSettings(), 'Flow direction (the way items pass the copies), Belt 1', /^East$/);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(savedEntity(2).flow_direction).toBe(4);
    await click(inSettings().getByRole('button', { name: /Reset/ }));
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(savedEntity(2).flow_direction).toBeUndefined();

    // Lanes: tile ownership (item stated on tile 1 stays on tile 1 when edited from tile 2)
    await openTab('Lanes');
    const lane1 = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
    expect(lane1.getByText(/Held by/i)).toBeTruthy();
    expect(lane1.getByRole('button', { name: 'tile #1' })).toBeTruthy();
    await pickItemField(lane1, 'Item, Belt 1, lane 1', 'copper plate', /^Copper plate$/i);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect((savedEntity(1).lanes as Record<string, { item?: unknown }>)['1']?.item).toEqual(itemRef('copper-plate'));
    expect(savedEntity(2).lanes).toBeUndefined();

    // Stack size: commits only on Enter/blur, keeps invalid text + error + aria-invalid across tab switches
    const stack_input = lane1.getByRole('spinbutton', { name: 'Stack size, Belt 1, lane 1' });
    await act(async () => { fireEvent.change(stack_input, { target: { value: '5' } }); fireEvent.blur(stack_input); });
    expect(lane1.getByText('Enter a whole number from 1 to 4.')).toBeTruthy();
    expect(stack_input.getAttribute('aria-invalid')).toBe('true');
    expect(savedEntity(2).lanes).toBeUndefined();
    await openTab('General');
    await openTab('Lanes');
    const lane1_after_stack_tab = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
    const stack_after_tab = lane1_after_stack_tab.getByRole('spinbutton', { name: 'Stack size, Belt 1, lane 1' }) as HTMLInputElement;
    expect(stack_after_tab.value).toBe('5');
    expect(stack_after_tab.getAttribute('aria-invalid')).toBe('true');
    expect(lane1_after_stack_tab.getByText('Enter a whole number from 1 to 4.')).toBeTruthy();
    await act(async () => { fireEvent.change(stack_after_tab, { target: { value: '2' } }); fireEvent.keyDown(stack_after_tab, { key: 'Enter' }); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect((savedEntity(2).lanes as Record<string, { stack_size?: number }>)['1']?.stack_size).toBe(2);

    // Supply rate: invalid 1/0 keeps text + error + aria-invalid across tab switches
    const supply_invalid = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement)
        .getByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 1' });
    await act(async () => { fireEvent.change(supply_invalid, { target: { value: '1/0' } }); fireEvent.blur(supply_invalid); });
    expect(supply_invalid.getAttribute('aria-invalid')).toBe('true');
    expect(within(document.querySelector('[data-belt-lane="1"]') as HTMLElement).getByText(/Denominator must be more than 0/i)).toBeTruthy();
    await openTab('General');
    await openTab('Lanes');
    const lane1_after_rate_tab = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
    const supply_input = lane1_after_rate_tab.getByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 1' }) as HTMLInputElement;
    expect(supply_input.value).toBe('1/0');
    expect(supply_input.getAttribute('aria-invalid')).toBe('true');
    expect(lane1_after_rate_tab.getByText(/Denominator must be more than 0/i)).toBeTruthy();

    // Supply rate: typing prefix 1.0 -> 1.05 does NOT commit mid-typing
    await act(async () => { fireEvent.change(supply_input, { target: { value: '1.0' } }); });
    expect((savedEntity(2).lanes as Record<string, { supply_rate?: number }>)['1']?.supply_rate).toBeUndefined();
    await act(async () => { fireEvent.change(supply_input, { target: { value: '1.05' } }); fireEvent.blur(supply_input); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect((savedEntity(2).lanes as Record<string, { supply_rate?: number }>)['1']?.supply_rate).toBe(1.05);

    // Secondary setpoint beats stated lane end WITHOUT clearing lane_end; unused lane_end stands once on its card
    const lane1_sec = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
    await chooseSelectOption(lane1_sec, 'Lane end, Belt 1, lane 1', /^Dead end$/);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect((savedEntity(2).lanes as Record<string, { lane_end?: string }>)['1']?.lane_end).toBe('dead_end');
    // Tile #2 itself holds lane_end, so "Held by tile #2" is NOT shown
    expect(lane1_sec.queryByRole('button', { name: 'tile #2' })).toBeNull();
    const sec_input = lane1_sec.getByRole('spinbutton', { name: 'Secondary setpoint /s, Belt 1, lane 1' });
    await act(async () => { fireEvent.change(sec_input, { target: { value: '16/7' } }); fireEvent.blur(sec_input); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect((savedEntity(2).lanes as Record<string, { lane_end?: string; secondary_setpoint?: number }>)['1']?.lane_end).toBe('dead_end');
    expect((savedEntity(2).lanes as Record<string, { secondary_setpoint?: number }>)['1']?.secondary_setpoint).toBeCloseTo(16 / 7, 10);
    expect(lane1_sec.getByText(/secondary setpoint overrides the lane end/i)).toBeTruthy();
    expect(lane1_sec.queryByRole('combobox', { name: 'Lane end, Belt 1, lane 1' })).toBeNull();

    // Header override count counts only active, non-unused overrides (stack_size, supply_rate — NOT beaten lane_end, NOT item, NOT secondary_setpoint)
    await click(inSettings().getByRole('button', { name: '2 overrides' }));
    const popover = await screen.findByRole('dialog', { name: 'Overrides' });
    expect(within(popover).getByRole('button', { name: 'Lane 1: Stack size' })).toBeTruthy();
    expect(within(popover).getByRole('button', { name: 'Lane 1: Supply rate' })).toBeTruthy();
    expect(within(popover).queryByRole('button', { name: /Lane end/i })).toBeNull();
    await click(within(popover).getByRole('button', { name: 'Lane 1: Supply rate' }));
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Supply rate /s, Belt 1, lane 1'), SLOW);

    // Clearing secondary setpoint lets lane_end count again (combobox returns)
    await click(lane1_sec.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(lane1_sec.queryByText(/secondary setpoint overrides the lane end/i)).toBeNull();
    expect(lane1_sec.getByRole('combobox', { name: 'Lane end, Belt 1, lane 1' })).toBeTruthy();
    expect((savedEntity(2).lanes as Record<string, { lane_end?: string }>)['1']?.lane_end).toBe('dead_end');

    // Empty lane 2 hides Supply rate /s when unstated
    const lane2_empty = within(document.querySelector('[data-belt-lane="2"]') as HTMLElement);
    expect(lane2_empty.queryByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 2' })).toBeNull();

    // Mark as empty preserves supply_rate and shows it once on the unused card (no duplicate input)
    await click(lane1_sec.getByRole('button', { name: 'Mark as empty, Belt 1, lane 1' }));
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect((savedEntity(1).lanes as Record<string, { item?: null }>)['1']?.item).toBeNull();
    expect((savedEntity(2).lanes as Record<string, { supply_rate?: number }>)['1']?.supply_rate).toBe(1.05);
    expect(lane1_sec.getByText(/this lane is set to empty/i)).toBeTruthy();
    expect(lane1_sec.queryByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 1' })).toBeNull();

    // Reload preserves ALL stated fields (empty item, stack_size, supply_rate, lane_end)
    const reloaded = await reloadPage();
    await selectEntity(reloaded, 2);
    await openTab('Lanes');
    const lane1_reloaded = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
    expect(lane1_reloaded.getByText('Set to empty')).toBeTruthy();
    expect((savedEntity(1).lanes as Record<string, { item?: null }>)['1']?.item).toBeNull();
    expect((savedEntity(2).lanes as Record<string, { stack_size?: number; supply_rate?: number; lane_end?: string }>)['1']).toMatchObject({
        stack_size: 2,
        supply_rate: 1.05,
        lane_end: 'dead_end',
    });

    // Restore lane 1 item so the belt has an active connection to Inserter 1 and Machine 1
    await pickItemField(lane1_reloaded, 'Item, Belt 1, lane 1', 'iron plate', /^Iron plate$/i);
    await waitFor(() => expect(reloaded().facts.read_state).toBe('current'), SLOW);
    await openTab('Connections');
    expect(inSettings().getByText(/near lane 2/i)).toBeTruthy();
    expect(inSettings().getAllByRole('button', { name: /Machine 1/ }).length).toBeGreaterThanOrEqual(2);
    await click(inSettings().getByRole('button', { name: /Inserter 1/ }));
    expect(reloaded().selected?.kind).toBe('inserter');
    expect(document.activeElement?.id).toBe('layout-settings');

    // Back to belt -> clicking Machine 1 jumps to the connected machine
    await selectEntity(reloaded, 2);
    await openTab('Connections');
    await click(inSettings().getAllByRole('button', { name: /Machine 1/ })[0]);
    expect(reloaded().selected?.kind).toBe('machine');
    expect(document.activeElement?.id).toBe('layout-settings');

    // Diagram is read-only
    await selectEntity(reloaded, 2);
    await clickView('Diagram');
    expect(inSettings().getByText(/Diagram only shows these/i)).toBeTruthy();

    // Moving camera triggers zero extra layout-read queries
    const before_reads = layout_read_count;
    await act(async () => { reloaded().setCamera({ x: 100, y: 50, zoom: 1.5 }); });
    expect(layout_read_count).toBe(before_reads);
});

it('shows disagreeing tiles with links and settles conflict on the selected tile', async () => {
    const base = makeBuild([
        at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }), // 1
        at('turbo-transport-belt', 1.5, 0.5, { direction: 4 }), // 2
        at('turbo-transport-belt', 2.5, 0.5, { direction: 4 }), // 3
        at('stack-inserter', 1.5, 1.5, { direction: 0 }),
        at('assembling-machine-3', 1.5, 3.5),
    ], setValues([5], { recipe: 'iron-gear-wheel' }),
    setBeltAdditions(1, { lane_1: { item: itemRef('iron-plate') }, lane_2: { item: null } }),
    setBeltAdditions(3, { lane_1: { item: itemRef('copper-plate') } }));
    // Put conflicting values directly on tile 1 and tile 3 for testing conflict display
    const with_conflict: LayoutBuild = {
        ...base,
        entities: base.entities.map(entity =>
            entity.entity_number === 1
                ? { ...entity, lanes: { 1: { item: itemRef('iron-plate'), supply_rate: 10 }, 2: { item: null } } }
                : entity.entity_number === 3
                    ? { ...entity, lanes: { 1: { item: itemRef('iron-plate'), supply_rate: 20 } } }
                    : entity),
    };

    const now = await openBuild(with_conflict);
    await selectEntity(now, 2);
    await openTab('Lanes');
    const banner = within(document.querySelector('[data-belt-conflict="supply_rate"]') as HTMLElement);
    expect(banner.getByText(/Joined tiles disagree/i)).toBeTruthy();
    expect(banner.getByRole('button', { name: 'tile #1' })).toBeTruthy();
    expect(banner.getByRole('button', { name: 'tile #3' })).toBeTruthy();
    expect(banner.getByRole('button', { name: 'Open question' })).toBeTruthy();

    // Settling from tile 2 writes onto tile 2 and clears the conflict
    const lane1 = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
    const supply_input = lane1.getByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 1' });
    await act(async () => { fireEvent.change(supply_input, { target: { value: '15' } }); fireEvent.blur(supply_input); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(document.querySelector('[data-belt-conflict="supply_rate"]')).toBeNull();
    expect((savedEntity(2).lanes as Record<string, { supply_rate?: number }>)['1']?.supply_rate).toBe(15);
    expect((savedEntity(1).lanes as Record<string, { supply_rate?: number }>)['1']?.supply_rate).toBeUndefined();
    expect((savedEntity(3).lanes as Record<string, { supply_rate?: number }>)['1']?.supply_rate).toBeUndefined();
});

type BeltTableStepCheck = (
    label: string,
    update: (entities: LayoutBuild['entities']) => LayoutBuild['entities'],
    expected_blockers?: string[],
) => Promise<void>;

const setBeltTableLane = (
    entities: LayoutBuild['entities'],
    tile: number,
    lane: '1' | '2',
    patch: Record<string, unknown>,
) => withEntity(entities, tile, ent => {
    const lanes = structuredClone((ent.lanes ?? {}) as Record<string, Record<string, unknown>>);
    lanes[lane] = { ...(lanes[lane] ?? {}), ...patch };
    return { ...ent, lanes };
});

const belt_table_cases: {
    kind: string;
    make: () => { build: LayoutBuild; target: number };
    general: (check: BeltTableStepCheck) => Promise<void>;
    expect_initial_strategy?: string;
}[] = [
        {
            kind: 'transport-belt',
            make: () => {
                const b = makeBuild([
                    at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }),
                    at('stack-inserter', 0.5, 1.5, { direction: 0 }),
                    at('assembling-machine-3', 0.5, 3.5),
                ], setValues([3], { recipe: 'iron-gear-wheel' }), setBeltAdditions(1, { lane_1: { item: itemRef('iron-plate') } }));
                return { build: { ...b, setpoint: { ...b.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 2 } }, target: 1 };
            },
            general: async check => {
                await chooseSelectOption(inSettings(), 'Belt type', /Express|Blue/);
                await check('tier -> express', entities => withEntity(entities, 1, ent => ({ ...ent, prototype: 'express-transport-belt' })));
            },
        },
        {
            kind: 'underground-belt',
            make: () => {
                const b = makeBuild([
                    at('turbo-underground-belt', 0.5, 0.5, { direction: 4, type: 'input' }),
                    at('turbo-underground-belt', 2.5, 0.5, { direction: 4, type: 'output' }),
                    at('stack-inserter', 2.5, 1.5, { direction: 0 }),
                    at('assembling-machine-3', 2.5, 3.5),
                ], setValues([4], { recipe: 'iron-gear-wheel' }));
                return { build: { ...b, setpoint: { ...b.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 2 } }, target: 1 };
            },
            general: async check => {
                expect(inSettings().queryByRole('combobox', { name: 'Direction' })).toBeNull();
                expect(inSettings().getByText(/Reverse belt/i)).toBeTruthy();
                await chooseSelectOption(inSettings(), 'Belt type', /Red/);
                await check('tier -> fast', entities =>
                    withEntity(withEntity(entities, 1, ent => ({ ...ent, prototype: 'fast-underground-belt' })), 2, ent => ({ ...ent, prototype: 'fast-underground-belt' })));
            },
        },
        {
            kind: 'splitter',
            make: () => {
                const b = makeBuild([
                    at('turbo-splitter', 0.5, 1.0, { direction: 4 }),
                ]);
                return { build: { ...b, setpoint: { ...b.setpoint, copies: 2 } }, target: 1 };
            },
            general: async check => {
                await chooseSelectOption(inSettings(), 'Belt type', /Blue/);
                await check('tier -> express', entities => withEntity(entities, 1, ent => ({ ...ent, prototype: 'express-splitter' })));
            },
        },
        {
            kind: 'loader',
            make: () => {
                const b = makeBuild([
                    at('turbo-loader', 1.0, 0.5, { direction: 4, type: 'input' }),
                ]);
                return { build: { ...b, setpoint: { ...b.setpoint, copies: 2 } }, target: 1 };
            },
            general: async check => {
                await chooseSelectOption(inSettings(), 'Direction', /Output/);
                await check('loader type -> output + turn 180', entities => withEntity(entities, 1, ent => ({ ...ent, type: 'output', direction: 12 })));
                await chooseSelectOption(inSettings(), 'Belt type', /Red/);
                await check('tier -> fast', entities => withEntity(entities, 1, ent => ({ ...ent, prototype: 'fast-loader' })));
            },
        },
];

it.each(belt_table_cases)('runs a table test for $kind asserting full exact records, real blockers, and reload', async entry => {
    const { build, target } = entry.make();
    let now = await openBuild(build);
    await selectEntity(now, target);
    const before_blockers = blockersOf(savedBuild());
    let expected_entities = structuredClone(savedBuild().entities);
    const check: BeltTableStepCheck = async (label, update, expected_blockers) => {
        expected_entities = update(expected_entities);
        await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
        const after = savedBuild();
        try {
            expectExactEntities(after, expected_entities);
            expect(blockersOf(after)).toEqual(expected_blockers ?? before_blockers);
        } catch (error) {
            throw new Error(`${entry.kind} / ${label}: ${(error as Error).message}`, { cause: error });
        }
    };

    await entry.general(check);

    // Flow direction override, Reset (key deleted), then re-set for reload verification
    await chooseSelectOption(inSettings(), 'Flow direction (the way items pass the copies), Belt 1', /^East$/);
    await check('flow_direction -> 4', entities => withEntity(entities, target, ent => ({ ...ent, flow_direction: 4 })));
    await click(inSettings().queryByRole('button', { name: /Reset/ }) ?? inSettings().getByRole('button', { name: 'Remove' }));
    await check('flow_direction -> reset', entities => withEntity(entities, target, ent => {
        const copy = { ...ent };
        delete copy.flow_direction;
        return copy;
    }));
    await chooseSelectOption(inSettings(), 'Flow direction (the way items pass the copies), Belt 1', /^East$/);
    await check('flow_direction -> 4 (kept)', entities => withEntity(entities, target, ent => ({ ...ent, flow_direction: 4 })));

    // Every common lane edit on every piece kind (verifying no collateral change to the other lane)
    await openTab('Lanes');
    const lane1 = () => within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
    const lane2 = () => within(document.querySelector('[data-belt-lane="2"]') as HTMLElement);

    await pickItemField(lane1(), 'Item, Belt 1, lane 1', 'iron plate', /^Iron plate$/i);
    await check('lane 1 item -> iron-plate', entities => setBeltTableLane(entities, target, '1', { item: itemRef('iron-plate') }));

    const stack1 = lane1().getByRole('spinbutton', { name: 'Stack size, Belt 1, lane 1' });
    await act(async () => { fireEvent.change(stack1, { target: { value: '2' } }); fireEvent.blur(stack1); });
    await check('lane 1 stack_size -> 2', entities => setBeltTableLane(entities, target, '1', { stack_size: 2 }));

    const supply1 = lane1().getByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 1' });
    await act(async () => { fireEvent.change(supply1, { target: { value: '12' } }); fireEvent.blur(supply1); });
    await check('lane 1 supply_rate -> 12', entities => setBeltTableLane(entities, target, '1', { supply_rate: 12 }));

    await chooseSelectOption(lane1(), 'Lane end, Belt 1, lane 1', /^Infinite$/);
    await check('lane 1 lane_end -> infinite', entities => setBeltTableLane(entities, target, '1', { lane_end: 'infinite' }));

    await chooseSelectOption(lane1(), 'Sharing, Belt 1, lane 1', /^Per copy$/);
    await check('lane 1 sharing -> per_copy', entities => setBeltTableLane(entities, target, '1', { sharing: 'per_copy' }));

    await click(lane2().getByRole('button', { name: 'Mark as empty, Belt 1, lane 2' }));
    await check('lane 2 item -> null', entities => setBeltTableLane(entities, target, '2', { item: null }));

    const sec2 = lane2().getByRole('spinbutton', { name: 'Secondary setpoint /s, Belt 1, lane 2' });
    await act(async () => { fireEvent.change(sec2, { target: { value: '3' } }); fireEvent.blur(sec2); });
    await check('lane 2 secondary_setpoint -> 3', entities => setBeltTableLane(entities, target, '2', { secondary_setpoint: 3 }));
    expect(lane2().getByText(/this lane is set to empty/i)).toBeTruthy();

    if (entry.kind === 'transport-belt') {
        await openTab('General');
        expect(inSettings().getByText('Normal')).toBeTruthy();
        expect(inSettings().queryByText('Export')).toBeNull();
    }

    // Reload and verify ALL edited fields (tier, direction, flow_direction, item, empty, stack_size, supply_rate, lane_end, sharing, secondary_setpoint) survive
    now = await reloadPage();
    expectExactEntities(savedBuild(), expected_entities);
    await selectEntity(now, target);
    await openTab('Lanes');
    expect(lane2().getByText('Set to empty')).toBeTruthy();

    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
});

it('handles unknown item name without throwing, open lane-item links, and disabled tiers for loader-1x1', async () => {
    // Unknown item name with valid quality on a lane (accepted by format 3.0)
    // Electronic circuit takes two items (iron plate + copper cable), so leaving lane 2 unstated opens a lane-item question
    const raw_build = makeBuild([
        at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }),
        at('stack-inserter', 0.5, 1.5, { direction: 0 }),
        at('assembling-machine-3', 0.5, 3.5),
    ], setValues([3], { recipe: 'electronic-circuit' }),
    setBeltAdditions(1, { lane_1: { item: itemRef('mod-item', 'normal') } }));
    const now = await openBuild(raw_build);
    await selectEntity(now, 1);
    await openTab('Lanes');
    expect(inSettings().getAllByText(/mod-item/i).length).toBeGreaterThan(0);
    // Lane 2 has no item stated -> waits for an answer with link to question
    const lane2 = within(document.querySelector('[data-belt-lane="2"]') as HTMLElement);
    expect(lane2.getByText(/Waits for an answer/i)).toBeTruthy();
    expect(lane2.getByRole('button', { name: 'Open question' })).toBeTruthy();

    // Clean up unknown item using "Use automatic item"
    const lane1 = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
    await click(lane1.getByRole('button', { name: 'Use automatic item' }));
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(savedEntity(1).lanes).toBeUndefined();

    // Line with loader-1x1 disables higher tiers and names Loader 1x1
    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
    const loader1x1_build = makeBuild([
        at('loader-1x1', 0.5, 0.5, { direction: 4, type: 'input' }),
    ]);
    const nowLoader = await openBuild(loader1x1_build);
    await selectEntity(nowLoader, 1);
    const reasons = document.querySelector('[data-disabled-tier-reasons]')?.textContent ?? '';
    expect(reasons).toMatch(/loader-1x1/i);
    expect(reasons).toMatch(/#1/);
});

it('keeps stated lane values on their holding tile when cut, keeps rapid edits, and reads outside-section belts from whole_rows', async () => {
    // 1..5: 5-tile eastbound belt with supply_rate and item stated on tile 1; machines at x=0.5 and x=4.5 do not overlap
    const base = makeBuild([
        at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }), // 1
        at('turbo-transport-belt', 1.5, 0.5, { direction: 4 }), // 2
        at('turbo-transport-belt', 2.5, 0.5, { direction: 4 }), // 3 (middle tile to cut)
        at('turbo-transport-belt', 3.5, 0.5, { direction: 4 }), // 4
        at('turbo-transport-belt', 4.5, 0.5, { direction: 4 }), // 5
        at('stack-inserter', 0.5, 1.5, { direction: 0 }), // 6
        at('assembling-machine-3', 0.5, 3.5), // 7
        at('stack-inserter', 4.5, 1.5, { direction: 0 }), // 8
        at('assembling-machine-3', 4.5, 3.5), // 9
    ], setValues([7, 9], { recipe: 'iron-gear-wheel' }),
    setBeltAdditions(1, { lane_1: { item: itemRef('iron-plate'), supply_rate: 12 }, lane_2: { item: null } }));
    const build: LayoutBuild = { ...base, setpoint: { ...base.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 } };

    const now = await openBuild(build);
    await selectEntity(now, 5);
    await openTab('Lanes');
    const lane1_before = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
    // Clicking the tile link selects tile #1 and focuses #layout-settings
    await click(lane1_before.getAllByRole('button', { name: 'tile #1' })[0]);
    expect(now().selected?.entity_number).toBe(1);
    expect(document.activeElement?.id).toBe('layout-settings');

    // Two rapid edits in a row without awaiting read both persist
    await act(async () => {
        now().edit(setBeltAdditions(1, { flow_direction: 4 }));
        now().edit(setBeltAdditions(1, { lane_1: { stack_size: 2 } }));
    });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(savedEntity(1).flow_direction).toBe(4);
    expect((savedEntity(1).lanes as Record<string, { stack_size?: number }>)['1']?.stack_size).toBe(2);

    // Cut the belt by removing middle tile #3: statements stay with tile #1 and do NOT appear on tile #5
    await act(async () => { now().edit(removeEntities([3])); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await selectEntity(now, 1);
    await openTab('Lanes');
    expect((savedEntity(1).lanes as Record<string, { supply_rate?: number; stack_size?: number }>)['1']).toMatchObject({ supply_rate: 12, stack_size: 2 });
    await selectEntity(now, 5);
    await openTab('Lanes');
    expect(savedEntity(5).lanes).toBeUndefined();
    expect(within(document.querySelector('[data-belt-lane="1"]') as HTMLElement).queryByRole('button', { name: 'tile #1' })).toBeNull();
});

it('shows outside-section belt Reset values from whole_rows and edits sharing on a 2-copy build', async () => {
    const unit = (dx: number) => [
        at('turbo-transport-belt', dx + 0.5, 0.5, { direction: 4 }),
        at('stack-inserter', dx + 0.5, 1.5, { direction: 0 }),
        at('assembling-machine-3', dx + 0.5, 3.5),
    ];
    const base_no_add = makeBuild([...unit(0), ...unit(10)],
        setValues([3], { recipe: 'iron-gear-wheel' }),
        setValues([6], { recipe: 'copper-cable' }));
    const build_no_add: LayoutBuild = {
        ...base_no_add,
        setpoint: { ...base_no_add.setpoint, item: itemRef('copper-cable'), items_per_second: 1, copies: 1 },
        section: { entities: [4, 5, 6] },
    };
    const nowNoAdd = await openBuild(build_no_add);
    await selectEntity(nowNoAdd, 1);
    expect(inSettings().getByText(/Outside the chosen section/i)).toBeTruthy();
    await waitFor(() => expect(inSettings().getByText('input belt')).toBeTruthy(), SLOW);
    await openTab('Lanes');
    expect(inSettings().queryByText(/not read separately/i)).toBeNull();
    const lane1_no_add = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
    const lane2_no_add = within(document.querySelector('[data-belt-lane="2"]') as HTMLElement);
    expect(lane1_no_add.getAllByText(/Iron plate/i).length).toBeGreaterThan(0);
    expect(lane2_no_add.getAllByText(/Iron plate/i).length).toBeGreaterThan(0);
    expect(lane1_no_add.getByRole('combobox', { name: 'Lane end, Belt 1, lane 1' }).textContent).toMatch(/Dead end/i);
    expect(lane2_no_add.getByRole('combobox', { name: 'Lane end, Belt 1, lane 2' }).textContent).toMatch(/Dead end/i);

    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
    const base = makeBuild([...unit(0), ...unit(10)],
        setValues([3], { recipe: 'iron-gear-wheel' }),
        setValues([6], { recipe: 'copper-cable' }),
        setBeltAdditions(1, { lane_1: { item: itemRef('iron-plate'), lane_end: 'infinite', sharing: 'shared' }, lane_2: { item: null, sharing: 'shared' } }),
        setBeltAdditions(4, { lane_1: { item: itemRef('copper-plate'), sharing: 'shared' }, lane_2: { item: null, sharing: 'shared' } }));
    const build: LayoutBuild = {
        ...base,
        setpoint: { ...base.setpoint, item: itemRef('copper-cable'), items_per_second: 1, copies: 2 },
        section: { entities: [4, 5, 6] },
    };

    const now = await openBuild(build);
    // Belt 1 (tile 1) is outside the chosen section
    await selectEntity(now, 1);
    expect(inSettings().getByText(/Outside the chosen section/i)).toBeTruthy();
    await openTab('Lanes');
    const lane1 = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
    expect(lane1.getByRole('button', { name: 'Reset to Dead end' })).toBeTruthy();

    // Sharing override on 2-copy build persists across reload
    await chooseSelectOption(lane1, 'Sharing, Belt 1, lane 1', /^Per copy$/);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect((savedEntity(1).lanes as Record<string, { sharing?: string }>)['1']?.sharing).toBe('per_copy');
    const reloaded = await reloadPage();
    await selectEntity(reloaded, 1);
    await openTab('Lanes');
    expect((savedEntity(1).lanes as Record<string, { sharing?: string }>)['1']?.sharing).toBe('per_copy');
});

it('edits output_end override and Reset on an unpaired underground entrance', async () => {
    const base = makeBuild([
        at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }), // 1
        at('turbo-transport-belt', 1.5, 0.5, { direction: 4 }), // 2
        at('turbo-transport-belt', 2.5, 0.5, { direction: 4 }), // 3
        at('turbo-underground-belt', 3.5, 0.5, { direction: 4, type: 'input' }), // 4: unpaired entrance
        at('turbo-transport-belt', 1.5, 1.5, { direction: 0 }), // 5: side-load
        at('stack-inserter', 0.5, 1.5, { direction: 12 }), // 6: drops onto side-load
        at('infinity-chest', -0.5, 1.5, { infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 50, mode: 'exactly' }] } }), // 7
    ]);
    const build: LayoutBuild = { ...base, setpoint: { ...base.setpoint, item: itemRef('iron-plate'), items_per_second: 1, copies: 1 } };

    const now = await openBuild(build);
    await selectEntity(now, 4);
    const output_end_box = inSettings().getByRole('combobox', { name: 'Output end' });
    expect(output_end_box).not.toBeNull();
    await chooseSelectOption(inSettings(), 'Output end', /^Shut$/);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(savedEntity(4).output_end).toBe('shut');
    const reloaded = await reloadPage();
    expect(savedEntity(4).output_end).toBe('shut');
    await selectEntity(reloaded, 4);
    await click(inSettings().getByRole('button', { name: /Reset to Drain/i }));
    await waitFor(() => expect(reloaded().facts.read_state).toBe('current'), SLOW);
    expect('output_end' in savedEntity(4)).toBe(false);
});

it('flips loader type and direction together while keeping belt and machine joined', async () => {
    // Belt at (0.5,0.5), 2x1 loader at (2.0,0.5) facing east (belt end left, machine end right), machine at (4.5,0.5)
    const build = makeBuild([
        at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }),
        at('turbo-loader', 2.0, 0.5, { direction: 4, type: 'input' }),
        at('assembling-machine-3', 4.5, 0.5),
    ], setValues([3], { recipe: 'iron-gear-wheel' }));
    const now = await openBuild(build);
    await selectEntity(now, 2);
    await chooseSelectOption(inSettings(), 'Direction', /Output/);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(savedEntity(2)).toMatchObject({ type: 'output', direction: 12, position: { x: 2, y: 0.5 } });
    // One Undo returns both type and direction together
    await act(async () => { now().undo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(savedEntity(2)).toMatchObject({ type: 'input', direction: 4, position: { x: 2, y: 0.5 } });
});

it('disables a tier that breaks another line underground pair and refreshes immediately from open build', async () => {
    const build = makeBuild([
        at('fast-underground-belt', 0.5, 0.5, { direction: 4, type: 'input' }), // 1: red entrance
        at('underground-belt', 1.5, 0.5, { direction: 4, type: 'input' }), // 2: yellow entrance
        at('underground-belt', 3.5, 0.5, { direction: 4, type: 'output' }), // 3: yellow exit
        at('fast-underground-belt', 5.5, 0.5, { direction: 4, type: 'output' }), // 4: red exit
    ]);
    const now = await openBuild(build);
    await selectEntity(now, 2);
    const reasons_before = document.querySelector('[data-disabled-tier-reasons]')?.textContent ?? '';
    expect(reasons_before).toMatch(/Would break underground belt pair/i);
    expect(reasons_before).toMatch(/#1/);
    expect(reasons_before).toMatch(/#4/);
    // Removing the red pair immediately clears the disabled reason from the open build (without waiting for a read)
    await act(async () => { now().edit(removeEntities([1, 4])); });
    expect(document.querySelector('[data-disabled-tier-reasons]')?.textContent ?? '').not.toMatch(/#1/);
});

it('saves typing before Reset or Clear as two Undo steps and saves on real Tab with reload', async () => {
    const user = userEvent.setup();
    const build = makeBuild([
        at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }),
        at('stack-inserter', 0.5, 1.5, { direction: 0 }),
        at('assembling-machine-3', 0.5, 3.5),
    ], setValues([3], { recipe: 'iron-gear-wheel' }),
    setBeltAdditions(1, { lane_1: { item: itemRef('iron-plate'), supply_rate: 12, export_rate: 12, stack_size: 2 }, lane_2: { item: null } }));
    const now = await openBuild({ ...build, setpoint: { ...build.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 } });
    await selectEntity(now, 1);
    await openTab('Lanes');
    const lane1 = () => within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);

    // Supply rate: type 15 over 12, click Reset -> blur saves 15 (step 1), Reset clears (step 2)
    const supply = lane1().getByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 1' });
    const reset_supply = within(document.getElementById('layout-override-belt-lane-1-supply_rate') as HTMLElement).getByRole('button', { name: 'Reset' });
    await act(async () => { (supply as HTMLElement).focus(); fireEvent.change(supply, { target: { value: '15' } }); });
    await act(async () => {
        expect(fireEvent.mouseDown(reset_supply)).toBe(true);
        reset_supply.focus();
    });
    await act(async () => {
        fireEvent.mouseUp(reset_supply);
        fireEvent.click(reset_supply);
    });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect((savedEntity(1).lanes as Record<string, { supply_rate?: number }>)['1']?.supply_rate).toBeUndefined();
    await act(async () => { now().undo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect((savedEntity(1).lanes as Record<string, { supply_rate?: number }>)['1']?.supply_rate).toBe(15);
    await act(async () => { now().undo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect((savedEntity(1).lanes as Record<string, { supply_rate?: number }>)['1']?.supply_rate).toBe(12);

    // Secondary setpoint: type 15 over 12, click Clear -> blur saves 15 (step 1), Clear removes (step 2)
    const sec = lane1().getByRole('spinbutton', { name: 'Secondary setpoint /s, Belt 1, lane 1' });
    const clear_sec = lane1().getByRole('button', { name: 'Clear' });
    await act(async () => { (sec as HTMLElement).focus(); fireEvent.change(sec, { target: { value: '15' } }); });
    await act(async () => {
        expect(fireEvent.mouseDown(clear_sec)).toBe(true);
        clear_sec.focus();
    });
    await act(async () => {
        fireEvent.mouseUp(clear_sec);
        fireEvent.click(clear_sec);
    });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect((savedEntity(1).lanes as Record<string, { secondary_setpoint?: number }>)['1']?.secondary_setpoint).toBeUndefined();
    await act(async () => { now().undo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect((savedEntity(1).lanes as Record<string, { secondary_setpoint?: number }>)['1']?.secondary_setpoint).toBe(15);
    await act(async () => { now().undo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect((savedEntity(1).lanes as Record<string, { secondary_setpoint?: number }>)['1']?.secondary_setpoint).toBe(12);

    // Real userEvent.tab() from all three fields (natural browser order, nothing forced) saves and survives reload
    for (const item of [
        { label: 'Stack size, Belt 1, lane 1', field: 'stack_size', text: '3', expected: 3 },
        { label: 'Supply rate /s, Belt 1, lane 1', field: 'supply_rate', text: '15', expected: 15 },
        { label: 'Secondary setpoint /s, Belt 1, lane 1', field: 'secondary_setpoint', text: '15', expected: 15 },
    ] as const) {
        const input = lane1().getByRole('spinbutton', { name: item.label });
        await user.click(input);
        await user.clear(input);
        await user.type(input, item.text);
        await user.tab();
        await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
        expect((savedEntity(1).lanes as Record<string, Record<string, unknown>>)['1']?.[item.field]).toBe(item.expected);
    }
    await reloadPage();
    const after_reload = (savedEntity(1).lanes as Record<string, Record<string, unknown>>)['1'];
    expect(after_reload?.stack_size).toBe(3);
    expect(after_reload?.supply_rate).toBe(15);
    expect(after_reload?.secondary_setpoint).toBe(15);
});

it('saves a valid typed draft before another field Reset/Clear/Remove and before its own holder link, and reloads', async () => {
    const pressReal = (target: HTMLElement) => {
        expect(fireEvent.mouseDown(target)).toBe(true);
        target.focus();
        fireEvent.mouseUp(target);
        fireEvent.click(target);
    };
    const base = makeBuild([
        at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }), // 1 holds statements
        at('turbo-transport-belt', 1.5, 0.5, { direction: 4 }), // 2 selected
        at('stack-inserter', 1.5, 1.5, { direction: 0 }),
        at('assembling-machine-3', 1.5, 3.5),
    ], setValues([4], { recipe: 'iron-gear-wheel' }),
    setBeltAdditions(1, {
        lane_1: { item: itemRef('iron-plate'), stack_size: 2, supply_rate: 12, export_rate: 12, lane_end: 'infinite' },
        lane_2: { item: null },
    }));
    const now = await openBuild({ ...base, setpoint: { ...base.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 } });
    await selectEntity(now, 2);
    await openTab('Lanes');
    const lane1 = () => within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);

    // Case 1: supply 12 -> 15, then click another field's Reset (stack), Clear (secondary setpoint), and Remove (unused lane end)
    const supply = lane1().getByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 1' });
    const stack_reset = within(document.getElementById('layout-override-belt-lane-1-stack_size') as HTMLElement).getByRole('button', { name: /Reset/ });
    await act(async () => { (supply as HTMLElement).focus(); fireEvent.change(supply, { target: { value: '15' } }); });
    await act(async () => { pressReal(stack_reset); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect((savedEntity(1).lanes as Record<string, { supply_rate?: number; stack_size?: number }>)['1']?.supply_rate).toBe(15);
    expect((savedEntity(1).lanes as Record<string, { stack_size?: number }>)['1']?.stack_size).toBeUndefined();

    // Also Remove on unused lane_end and Clear on secondary setpoint
    const supply2 = lane1().getByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 1' });
    const end_remove = within(document.getElementById('layout-override-belt-lane-1-lane_end') as HTMLElement).getByRole('button', { name: 'Remove' });
    await act(async () => { (supply2 as HTMLElement).focus(); fireEvent.change(supply2, { target: { value: '16' } }); });
    await act(async () => { pressReal(end_remove); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect((savedEntity(1).lanes as Record<string, { supply_rate?: number }>)['1']?.supply_rate).toBe(16);
    expect((savedEntity(1).lanes as Record<string, { lane_end?: string }>)['1']?.lane_end).toBeUndefined();

    const supply3 = lane1().getByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 1' });
    const sec_clear = within(document.getElementById('layout-override-belt-lane-1-secondary_setpoint') as HTMLElement).getByRole('button', { name: 'Clear' });
    await act(async () => { (supply3 as HTMLElement).focus(); fireEvent.change(supply3, { target: { value: '17' } }); });
    await act(async () => { pressReal(sec_clear); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect((savedEntity(1).lanes as Record<string, { supply_rate?: number }>)['1']?.supply_rate).toBe(17);
    expect((savedEntity(1).lanes as Record<string, { secondary_setpoint?: number }>)['1']?.secondary_setpoint).toBeUndefined();

    // Case 2: stack 2 on tile #1, select #2, type 3, click stack's own "Held by tile #1" link -> selection moves to #1, reload gives 3 and supply 17
    await act(async () => { now().undo(); now().undo(); now().undo(); now().undo(); now().undo(); now().undo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    const stack_box = within(document.getElementById('layout-override-belt-lane-1-stack_size') as HTMLElement);
    const stack_input = stack_box.getByRole('spinbutton', { name: 'Stack size, Belt 1, lane 1' });
    const stack_holder = stack_box.getByRole('button', { name: 'tile #1' });
    await act(async () => { (stack_input as HTMLElement).focus(); fireEvent.change(stack_input, { target: { value: '3' } }); });
    await act(async () => { pressReal(stack_holder); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(now().selected?.entity_number).toBe(1);
    await reloadPage();
    expect((savedEntity(1).lanes as Record<string, { stack_size?: number }>)['1']?.stack_size).toBe(3);
});

it('commits each typed field draft on Mark as empty through the page and reloads (exhaustive control matrix runs in BeltDraftBlur.test.tsx)', async () => {
    const pressLikeBrowser = (input: Element, target: Element) => {
        const down_not_cancelled = fireEvent.mouseDown(target);
        if (down_not_cancelled || document.activeElement !== input) fireEvent.blur(input);
        fireEvent.mouseUp(target);
        fireEvent.click(target);
    };
    const typed_fields = [
        { field: 'stack_size' as const, label: 'Stack size, Belt 1, lane 1', from: 2, to_text: '3', to: 3 },
        { field: 'supply_rate' as const, label: 'Supply rate /s, Belt 1, lane 1', from: 12, to_text: '15', to: 15 },
        { field: 'secondary_setpoint' as const, label: 'Secondary setpoint /s, Belt 1, lane 1', from: 12, to_text: '15', to: 15 },
    ];
    for (const typed of typed_fields) {
        const base = makeBuild([
            at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }),
            at('turbo-transport-belt', 1.5, 0.5, { direction: 4 }),
            at('stack-inserter', 1.5, 1.5, { direction: 0 }),
            at('assembling-machine-3', 1.5, 3.5),
        ], setValues([4], { recipe: 'iron-gear-wheel' }),
        setBeltAdditions(1, { lane_1: { item: itemRef('iron-plate') }, lane_2: { item: null } }),
        setBeltAdditions(2, { lane_1: { [typed.field === 'secondary_setpoint' ? 'export_rate' : typed.field]: typed.from } }));
        const build: LayoutBuild = { ...base, setpoint: { ...base.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 } };
        const now = await openBuild(build);
        await selectEntity(now, 2);
        await openTab('Lanes');
        const lane1 = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
        const input = lane1.getByRole('spinbutton', { name: typed.label });
        await act(async () => { fireEvent.focus(input); fireEvent.change(input, { target: { value: typed.to_text } }); });
        const mark_empty = lane1.getByRole('button', { name: 'Mark as empty, Belt 1, lane 1' });
        await act(async () => { pressLikeBrowser(input, mark_empty); });
        await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
        expect((savedEntity(2).lanes as Record<string, Record<string, unknown>>)['1']?.[typed.field]).toBe(typed.to);
        expect((savedEntity(1).lanes as Record<string, { item?: unknown }>)['1']?.item).toBeNull();
        // Undo 1 reverts Mark as empty; Undo 2 reverts the typed value
        await act(async () => { now().undo(); });
        await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
        expect((savedEntity(2).lanes as Record<string, Record<string, unknown>>)['1']?.[typed.field]).toBe(typed.to);
        await act(async () => { now().undo(); });
        await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
        expect((savedEntity(2).lanes as Record<string, Record<string, unknown>>)['1']?.[typed.field]).toBe(typed.from);
        // Redo both and reload
        await act(async () => { now().redo(); now().redo(); });
        await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
        await reloadPage();
        expect((savedEntity(2).lanes as Record<string, Record<string, unknown>>)['1']?.[typed.field]).toBe(typed.to);
        expect((savedEntity(1).lanes as Record<string, { item?: unknown }>)['1']?.item).toBeNull();
        cleanup();
        (EDITOR_PARTS as EditorPart[]).length = own_parts;
    }
});

it('shows Reset to 1 and restores 1 on an outside-section gear output belt with stack size overridden to 2', async () => {
    const base = makeBuild([
        at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }), // 1: iron-plate input belt
        at('stack-inserter', 0.5, 1.5, { direction: 0 }), // 2
        at('assembling-machine-3', 0.5, 3.5), // 3: gear assembler
        at('fast-inserter', 0.5, 5.5, { direction: 0 }), // 4: regular inserter drops gears (stack size 1!)
        at('turbo-transport-belt', 0.5, 6.5, { direction: 4 }), // 5: gear output belt (outside section)
        at('turbo-transport-belt', 10.5, 0.5, { direction: 4 }), // 6: copper-plate input belt (chosen section)
        at('stack-inserter', 10.5, 1.5, { direction: 0 }), // 7
        at('assembling-machine-3', 10.5, 3.5), // 8: copper-cable assembler (chosen section)
    ], setValues([3], { recipe: 'iron-gear-wheel' }),
    setValues([8], { recipe: 'copper-cable' }),
    setBeltAdditions(1, { lane_1: { item: itemRef('iron-plate') }, lane_2: { item: null } }),
    setBeltAdditions(6, { lane_1: { item: itemRef('copper-plate') }, lane_2: { item: null } }));
    const build: LayoutBuild = {
        ...base,
        setpoint: { ...base.setpoint, item: itemRef('copper-cable'), items_per_second: 1, copies: 1 },
        section: { entities: [6, 7, 8] },
    };
    const now = await openBuild(build);
    await selectEntity(now, 5);
    await openTab('Lanes');
    const lane2 = () => within(document.querySelector('[data-belt-lane="2"]') as HTMLElement);
    const stack_input = lane2().getByRole('spinbutton', { name: 'Stack size, Belt 2, lane 2' }) as HTMLInputElement;
    expect(stack_input.value).toBe('1');
    await act(async () => { fireEvent.change(stack_input, { target: { value: '2' } }); fireEvent.blur(stack_input); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    const reset_btn = lane2().getByRole('button', { name: 'Reset to 1' });
    await click(reset_btn);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(savedEntity(5).lanes).toBeUndefined();
    expect((lane2().getByRole('spinbutton', { name: 'Stack size, Belt 2, lane 2' }) as HTMLInputElement).value).toBe('1');
});

function holdBeltRead(): { answer: () => void; fail: () => void } {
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

function beltLaneFactsInDetails(lane_num: 1 | 2): Record<string, string> {
    const table = screen.getByRole('table', { name: 'Belts' });
    const section = within(table).getByRole('region', { name: `Lane ${lane_num}` });
    const out: Record<string, string> = {};
    for (const dt of section.querySelectorAll('dt')) {
        const key = dt.textContent?.trim() ?? '';
        const val = dt.nextElementSibling?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
        out[key] = val;
    }
    return out;
}

async function openBeltDetails(belt_label: RegExp) {
    await clickView('List');
    if (screen.queryByRole('table', { name: 'Belts' }) === null) {
        await click(screen.getByRole('button', { name: /^Belts \(/ }));
    }
    const details_btn = screen.getByRole('button', { name: belt_label });
    if (details_btn.getAttribute('aria-expanded') !== 'true') await click(details_btn);
}

it('clears input and output lane_end without stale values while a read is pending or fails, keeping unstated defaults', async () => {
    const base = makeBuild([
        at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }), // 1: input belt (calculated dead_end)
        at('stack-inserter', 0.5, 1.5, { direction: 0 }), // 2
        at('assembling-machine-3', 0.5, 3.5), // 3: gear assembler
        at('stack-inserter', 0.5, 5.5, { direction: 0 }), // 4
        at('turbo-transport-belt', 0.5, 6.5, { direction: 4 }), // 5: output belt (no pickups -> calculated lane_end null)
    ], setValues([3], { recipe: 'iron-gear-wheel' }),
    setBeltAdditions(1, { lane_1: { item: itemRef('iron-plate'), lane_end: 'infinite' }, lane_2: { item: null } }),
    setBeltAdditions(5, { lane_2: { lane_end: 'dead_end' } }));

    const single_build: LayoutBuild = {
        ...base,
        setpoint: { ...base.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    };
    const now = await openBuild(single_build);

    // Input belt (entity 1, lane 1): clear 'infinite' -> calculated 'dead_end'
    await openBeltDetails(/^Details of Belt 1\b/);
    await waitFor(() => expect(document.querySelector('[data-input-lanes]')?.textContent).toContain('1 dead end · 1 infinite'), SLOW);
    await clickView('Layout');
    await selectEntity(now, 1);
    await openTab('Lanes');
    const lane1 = () => within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
    expect(lane1().getByRole('combobox', { name: 'Lane end, Belt 1, lane 1' }).textContent).toBe('Infinite');

    const pending_input = holdBeltRead();
    await act(async () => { now().edit(setBeltAdditions(1, { lane_1: { lane_end: undefined } })); });
    expect(now().facts.read_state).toBe('reading');
    expect(lane1().getByRole('combobox', { name: 'Lane end, Belt 1, lane 1' }).textContent).toContain('Dead end');
    await openBeltDetails(/^Details of Belt 1\b/);
    expect(beltLaneFactsInDetails(1)['Lane end']).toBe('Dead end automatic');
    expect(document.querySelector('[data-input-lanes]')?.textContent).toContain('2 dead ends · 0 infinite');

    await act(async () => { pending_input.fail(); });
    await waitFor(() => expect(now().facts.read_state).toBe('failed'), SLOW);
    expect(beltLaneFactsInDetails(1)['Lane end']).toBe('Dead end automatic');
    expect(document.querySelector('[data-input-lanes]')?.textContent).toContain('2 dead ends · 0 infinite');
    await clickView('Layout');
    expect(lane1().getByRole('combobox', { name: 'Lane end, Belt 1, lane 1' }).textContent).toContain('Dead end');

    await act(async () => { now().edit(setBeltAdditions(1, { lane_1: { supply_rate: 10 } })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now().undo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(lane1().getByRole('combobox', { name: 'Lane end, Belt 1, lane 1' }).textContent).toContain('Dead end');
    await openBeltDetails(/^Details of Belt 1\b/);
    expect(beltLaneFactsInDetails(1)['Lane end']).toBe('Dead end automatic');
    expect(document.querySelector('[data-input-lanes]')?.textContent).toContain('2 dead ends · 0 infinite');

    // Re-select Infinite after the clear via the real Lanes dropdown: pending -> failed -> reread
    await clickView('Layout');
    const pending_reselect = holdBeltRead();
    await chooseSelectOption(lane1(), 'Lane end, Belt 1, lane 1', /^Infinite$/);
    expect(now().facts.read_state).toBe('reading');
    expect(lane1().getByRole('combobox', { name: 'Lane end, Belt 1, lane 1' }).textContent).toBe('Infinite');
    await openBeltDetails(/^Details of Belt 1\b/);
    expect(beltLaneFactsInDetails(1)['Lane end']).toBe('Infinite');
    expect(document.querySelector('[data-input-lanes]')?.textContent).toContain('1 dead end · 1 infinite');

    await act(async () => { pending_reselect.fail(); });
    await waitFor(() => expect(now().facts.read_state).toBe('failed'), SLOW);
    expect(beltLaneFactsInDetails(1)['Lane end']).toBe('Infinite');
    expect(document.querySelector('[data-input-lanes]')?.textContent).toContain('1 dead end · 1 infinite');
    await clickView('Layout');
    expect(lane1().getByRole('combobox', { name: 'Lane end, Belt 1, lane 1' }).textContent).toBe('Infinite');

    await act(async () => { now().edit(setBeltAdditions(1, { lane_1: { supply_rate: 10 } })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now().undo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await openBeltDetails(/^Details of Belt 1\b/);
    expect(beltLaneFactsInDetails(1)['Lane end']).toBe('Infinite');
    expect(document.querySelector('[data-input-lanes]')?.textContent).toContain('1 dead end · 1 infinite');

    // Direct replacement Infinite -> Dead end via the real Lanes dropdown: pending -> failed -> reread
    await clickView('Layout');
    const pending_replace = holdBeltRead();
    await chooseSelectOption(lane1(), 'Lane end, Belt 1, lane 1', /^Dead end$/);
    expect(now().facts.read_state).toBe('reading');
    expect(lane1().getByRole('combobox', { name: 'Lane end, Belt 1, lane 1' }).textContent).toBe('Dead end');
    await openBeltDetails(/^Details of Belt 1\b/);
    expect(beltLaneFactsInDetails(1)['Lane end']).toBe('Dead end');
    expect(document.querySelector('[data-input-lanes]')?.textContent).toContain('2 dead ends · 0 infinite');

    await act(async () => { pending_replace.fail(); });
    await waitFor(() => expect(now().facts.read_state).toBe('failed'), SLOW);
    expect(beltLaneFactsInDetails(1)['Lane end']).toBe('Dead end');
    expect(document.querySelector('[data-input-lanes]')?.textContent).toContain('2 dead ends · 0 infinite');
    await clickView('Layout');
    expect(lane1().getByRole('combobox', { name: 'Lane end, Belt 1, lane 1' }).textContent).toBe('Dead end');

    await act(async () => { now().edit(setBeltAdditions(1, { lane_1: { supply_rate: 10 } })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now().undo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await openBeltDetails(/^Details of Belt 1\b/);
    expect(beltLaneFactsInDetails(1)['Lane end']).toBe('Dead end');
    expect(document.querySelector('[data-input-lanes]')?.textContent).toContain('2 dead ends · 0 infinite');

    // Output belt (entity 5, lane 2): clear 'dead_end' -> hidden in List, Not set in Lanes while pending/failed, Infinite default after read
    await clickView('Layout');
    await selectEntity(now, 5);
    await openTab('Lanes');
    const lane2 = () => within(document.querySelector('[data-belt-lane="2"]') as HTMLElement);
    expect(lane2().getByRole('combobox', { name: 'Lane end, Belt 2, lane 2' }).textContent).toBe('Dead end');

    const pending_output = holdBeltRead();
    await act(async () => { now().edit(setBeltAdditions(5, { lane_2: { lane_end: undefined } })); });
    expect(now().facts.read_state).toBe('reading');
    expect(lane2().getByRole('combobox', { name: 'Lane end, Belt 2, lane 2' }).textContent).toBe('Not set');
    await openBeltDetails(/^Details of Belt 2\b/);
    expect(beltLaneFactsInDetails(2)['Lane end']).toBeUndefined();

    await act(async () => { pending_output.fail(); });
    await waitFor(() => expect(now().facts.read_state).toBe('failed'), SLOW);
    expect(beltLaneFactsInDetails(2)['Lane end']).toBeUndefined();
    await clickView('Layout');
    expect(lane2().getByRole('combobox', { name: 'Lane end, Belt 2, lane 2' }).textContent).toBe('Not set');

    await act(async () => { now().edit(setBeltAdditions(5, { lane_2: { supply_rate: 10 } })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now().undo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(lane2().getByRole('combobox', { name: 'Lane end, Belt 2, lane 2' }).textContent).toContain('Infinite');
    await openBeltDetails(/^Details of Belt 2\b/);
    expect(beltLaneFactsInDetails(2)['Lane end']).toBeUndefined();
});

it('clears single-copy and multi-copy lane sharing without stale values while a read is pending or fails', async () => {
    // Part A: single copy (copies: 1) -> clearing stated 'per_copy' hides Sharing in List and Lanes immediately
    const single_base = makeBuild([
        at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }), // 1
        at('stack-inserter', 0.5, 1.5, { direction: 0 }), // 2
        at('assembling-machine-3', 0.5, 3.5), // 3
    ], setValues([3], { recipe: 'iron-gear-wheel' }),
    setBeltAdditions(1, { lane_1: { item: itemRef('iron-plate'), sharing: 'per_copy' }, lane_2: { item: null } }));
    const now1 = await openBuild({
        ...single_base,
        setpoint: { ...single_base.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    });
    await selectEntity(now1, 1);
    await openTab('Lanes');
    const singleLane1 = () => within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
    expect(singleLane1().getByRole('combobox', { name: 'Sharing, Belt 1, lane 1' }).textContent).toBe('Per copy');

    const pending_single = holdBeltRead();
    await act(async () => { now1().edit(setBeltAdditions(1, { lane_1: { sharing: undefined } })); });
    expect(now1().facts.read_state).toBe('reading');
    expect(singleLane1().queryByRole('combobox', { name: 'Sharing, Belt 1, lane 1' })).toBeNull();
    await openBeltDetails(/^Details of Belt 1\b/);
    expect(beltLaneFactsInDetails(1)['Sharing']).toBeUndefined();

    await act(async () => { pending_single.fail(); });
    await waitFor(() => expect(now1().facts.read_state).toBe('failed'), SLOW);
    expect(beltLaneFactsInDetails(1)['Sharing']).toBeUndefined();

    await act(async () => { now1().edit(setBeltAdditions(1, { lane_1: { supply_rate: 10 } })); });
    await waitFor(() => expect(now1().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now1().undo(); });
    await waitFor(() => expect(now1().facts.read_state).toBe('current'), SLOW);
    expect(beltLaneFactsInDetails(1)['Sharing']).toBeUndefined();

    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;

    // Part B: two identical units placed on one shared belt -> geometry infers 'shared' -> override 'per_copy' -> clear
    const multi_base = makeBuild([
        at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }), // 1
        at('turbo-transport-belt', 1.5, 0.5, { direction: 4 }), // 2
        at('turbo-transport-belt', 2.5, 0.5, { direction: 4 }), // 3
        at('turbo-transport-belt', 3.5, 0.5, { direction: 4 }), // 4
        at('turbo-transport-belt', 4.5, 0.5, { direction: 4 }), // 5
        at('turbo-transport-belt', 5.5, 0.5, { direction: 4 }), // 6
        at('stack-inserter', 1.5, 1.5, { direction: 0 }), // 7
        at('assembling-machine-3', 1.5, 3.5), // 8
        at('stack-inserter', 5.5, 1.5, { direction: 0 }), // 9
        at('assembling-machine-3', 5.5, 3.5), // 10
    ], setValues([8, 10], { recipe: 'iron-gear-wheel' }),
    setBeltAdditions(1, { lane_1: { item: itemRef('iron-plate'), sharing: 'per_copy' }, lane_2: { item: null } }));
    const now2 = await openBuild({
        ...multi_base,
        setpoint: { ...multi_base.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 2 },
    });
    await openBeltDetails(/^Details of Belt 1\b/);
    await waitFor(() => expect(document.querySelector('[data-belt-role]')?.textContent).toBe('input belt · each copy has its own'), SLOW);
    await clickView('Layout');
    await selectEntity(now2, 1);
    expect(inSettings().getByText('input belt · each copy has its own')).not.toBeNull();
    await openTab('Lanes');
    const multiLane1 = () => within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
    expect(multiLane1().getByRole('combobox', { name: 'Sharing, Belt 1, lane 1' }).textContent).toBe('Per copy');

    const pending_sharing = holdBeltRead();
    await act(async () => { now2().edit(setBeltAdditions(1, { lane_1: { sharing: undefined } })); });
    expect(now2().facts.read_state).toBe('reading');
    expect(multiLane1().getByRole('combobox', { name: 'Sharing, Belt 1, lane 1' }).textContent).toContain('Shared');
    await openTab('General');
    await waitFor(() => expect(inSettings().getByText('input belt · the 2 copies share it')).not.toBeNull(), SLOW);
    expect(now2().facts.read_state).toBe('reading');
    await openBeltDetails(/^Details of Belt 1\b/);
    expect(beltLaneFactsInDetails(1)['Sharing']).toBe('Shared automatic');
    expect(document.querySelector('[data-belt-role]')?.textContent).toBe('input belt · the 2 copies share it');
    expect(now2().facts.read_state).toBe('reading');

    await act(async () => { pending_sharing.fail(); });
    await waitFor(() => expect(now2().facts.read_state).toBe('failed'), SLOW);
    expect(beltLaneFactsInDetails(1)['Sharing']).toBe('Shared automatic');
    expect(document.querySelector('[data-belt-role]')?.textContent).toBe('input belt · the 2 copies share it');
    await clickView('Layout');
    expect(inSettings().getByText('input belt · the 2 copies share it')).not.toBeNull();
    await openTab('Lanes');
    expect(multiLane1().getByRole('combobox', { name: 'Sharing, Belt 1, lane 1' }).textContent).toContain('Shared');

    await act(async () => { now2().edit(setBeltAdditions(1, { lane_1: { supply_rate: 10 } })); });
    await waitFor(() => expect(now2().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now2().undo(); });
    await waitFor(() => expect(now2().facts.read_state).toBe('current'), SLOW);
    expect(multiLane1().getByRole('combobox', { name: 'Sharing, Belt 1, lane 1' }).textContent).toContain('Shared');
    await openTab('General');
    await waitFor(() => expect(inSettings().getByText('input belt · the 2 copies share it')).not.toBeNull(), SLOW);
    await openBeltDetails(/^Details of Belt 1\b/);
    expect(beltLaneFactsInDetails(1)['Sharing']).toBe('Shared automatic');
    expect(document.querySelector('[data-belt-role]')?.textContent).toBe('input belt · the 2 copies share it');

    // Re-select Per copy after the clear via the real Lanes dropdown: pending -> failed -> reread
    await clickView('Layout');
    await openTab('Lanes');
    const pending_reselect_sharing = holdBeltRead();
    await chooseSelectOption(multiLane1(), 'Sharing, Belt 1, lane 1', /^Per copy$/);
    expect(now2().facts.read_state).toBe('reading');
    expect(multiLane1().getByRole('combobox', { name: 'Sharing, Belt 1, lane 1' }).textContent).toBe('Per copy');
    await openTab('General');
    await waitFor(() => expect(inSettings().getByText('input belt · each copy has its own')).not.toBeNull(), SLOW);
    expect(now2().facts.read_state).toBe('reading');
    await openBeltDetails(/^Details of Belt 1\b/);
    expect(beltLaneFactsInDetails(1)['Sharing']).toBe('Per copy');
    expect(document.querySelector('[data-belt-role]')?.textContent).toBe('input belt · each copy has its own');

    await act(async () => { pending_reselect_sharing.fail(); });
    await waitFor(() => expect(now2().facts.read_state).toBe('failed'), SLOW);
    expect(beltLaneFactsInDetails(1)['Sharing']).toBe('Per copy');
    expect(document.querySelector('[data-belt-role]')?.textContent).toBe('input belt · each copy has its own');
    await clickView('Layout');
    expect(inSettings().getByText('input belt · each copy has its own')).not.toBeNull();
    await openTab('Lanes');
    expect(multiLane1().getByRole('combobox', { name: 'Sharing, Belt 1, lane 1' }).textContent).toBe('Per copy');

    await act(async () => { now2().edit(setBeltAdditions(1, { lane_1: { supply_rate: 10 } })); });
    await waitFor(() => expect(now2().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now2().undo(); });
    await waitFor(() => expect(now2().facts.read_state).toBe('current'), SLOW);
    await openTab('General');
    await waitFor(() => expect(inSettings().getByText('input belt · each copy has its own')).not.toBeNull(), SLOW);
    await openBeltDetails(/^Details of Belt 1\b/);
    expect(beltLaneFactsInDetails(1)['Sharing']).toBe('Per copy');
    expect(document.querySelector('[data-belt-role]')?.textContent).toBe('input belt · each copy has its own');

    // Direct replacement Per copy -> Shared via the real Lanes dropdown: pending -> failed -> reread
    await clickView('Layout');
    await openTab('Lanes');
    const pending_replace_sharing = holdBeltRead();
    await chooseSelectOption(multiLane1(), 'Sharing, Belt 1, lane 1', /^Shared$/);
    expect(now2().facts.read_state).toBe('reading');
    expect(multiLane1().getByRole('combobox', { name: 'Sharing, Belt 1, lane 1' }).textContent).toBe('Shared');
    await openTab('General');
    await waitFor(() => expect(inSettings().getByText('input belt · the 2 copies share it')).not.toBeNull(), SLOW);
    expect(now2().facts.read_state).toBe('reading');
    await openBeltDetails(/^Details of Belt 1\b/);
    expect(beltLaneFactsInDetails(1)['Sharing']).toBe('Shared');
    expect(document.querySelector('[data-belt-role]')?.textContent).toBe('input belt · the 2 copies share it');

    await act(async () => { pending_replace_sharing.fail(); });
    await waitFor(() => expect(now2().facts.read_state).toBe('failed'), SLOW);
    expect(beltLaneFactsInDetails(1)['Sharing']).toBe('Shared');
    expect(document.querySelector('[data-belt-role]')?.textContent).toBe('input belt · the 2 copies share it');
    await clickView('Layout');
    expect(inSettings().getByText('input belt · the 2 copies share it')).not.toBeNull();
    await openTab('Lanes');
    expect(multiLane1().getByRole('combobox', { name: 'Sharing, Belt 1, lane 1' }).textContent).toBe('Shared');

    await act(async () => { now2().edit(setBeltAdditions(1, { lane_1: { supply_rate: 10 } })); });
    await waitFor(() => expect(now2().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now2().undo(); });
    await waitFor(() => expect(now2().facts.read_state).toBe('current'), SLOW);
    await openTab('General');
    await waitFor(() => expect(inSettings().getByText('input belt · the 2 copies share it')).not.toBeNull(), SLOW);
    await openBeltDetails(/^Details of Belt 1\b/);
    expect(beltLaneFactsInDetails(1)['Sharing']).toBe('Shared');
    expect(document.querySelector('[data-belt-role]')?.textContent).toBe('input belt · the 2 copies share it');

    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;

    // Part C: multi-copy without copy_offset (asked sharing -> calculated: none) keeps last read until reread opens the question
    const now3 = await openBuild({
        ...single_base,
        setpoint: { ...single_base.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 2 },
    });
    await openBeltDetails(/^Details of Belt 1\b/);
    await waitFor(() => expect(document.querySelector('[data-belt-role]')?.textContent).toBe('input belt · each copy has its own'), SLOW);
    await clickView('Layout');
    await selectEntity(now3, 1);
    await openTab('Lanes');
    const askedLane1 = () => within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
    expect(askedLane1().getByRole('combobox', { name: 'Sharing, Belt 1, lane 1' }).textContent).toBe('Per copy');

    const pending_asked = holdBeltRead();
    await act(async () => { now3().edit(setBeltAdditions(1, { lane_1: { sharing: undefined } })); });
    expect(now3().facts.read_state).toBe('reading');
    expect(askedLane1().getByRole('combobox', { name: 'Sharing, Belt 1, lane 1' }).textContent).toContain('Per copy');
    await openTab('General');
    expect(inSettings().getByText('input belt · each copy has its own')).not.toBeNull();
    await openBeltDetails(/^Details of Belt 1\b/);
    expect(beltLaneFactsInDetails(1)['Sharing']).toBe('Per copy automatic');
    expect(document.querySelector('[data-belt-role]')?.textContent).toBe('input belt · each copy has its own');

    await act(async () => { pending_asked.fail(); });
    await waitFor(() => expect(now3().facts.read_state).toBe('failed'), SLOW);
    expect(beltLaneFactsInDetails(1)['Sharing']).toBe('Per copy automatic');
    expect(document.querySelector('[data-belt-role]')?.textContent).toBe('input belt · each copy has its own');
});

it('preserves reader input-lane counts, Details, and belt Role when lane_end or sharing statements are unused or untouched', async () => {
    // Case 1: secondary setpoint wins over stated lane_end: 'dead_end' -> reader keeps 1 dead end · 1 infinite across current, pending, failed, and reread
    const export_base = makeBuild([
        at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }), // 1
        at('turbo-transport-belt', 1.5, 0.5, { direction: 4 }), // 2
        at('stack-inserter', 1.5, 1.5, { direction: 0 }), // 3
        at('assembling-machine-3', 1.5, 3.5), // 4
    ], setValues([4], { recipe: 'iron-gear-wheel' }),
    setBeltAdditions(1, {
        lane_1: { item: itemRef('iron-plate'), export_rate: 12, lane_end: 'dead_end' },
        lane_2: { item: null },
    }));
    const now1 = await openBuild({
        ...export_base,
        setpoint: { ...export_base.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    });
    const assertExportReader = () => {
        expect(document.querySelector('[data-input-lanes]')?.textContent).toContain('1 dead end · 1 infinite');
        expect(document.querySelector('[data-belt-role]')?.textContent).toBe('input belt');
        expect(beltLaneFactsInDetails(1)['Lane end']).toBeUndefined();
        expect(beltLaneFactsInDetails(1)['Consumed']).toBe('12/s');
    };
    await openBeltDetails(/^Details of Belt 1\b/);
    await waitFor(assertExportReader, SLOW);
    await clickView('Layout');
    await selectEntity(now1, 1);
    expect(inSettings().getByText('input belt')).not.toBeNull();

    const pending_export = holdBeltRead();
    await act(async () => { now1().edit(setBeltAdditions(1, { lane_1: { lane_end: undefined } })); });
    expect(now1().facts.read_state).toBe('reading');
    expect(inSettings().getByText('input belt')).not.toBeNull();
    await openBeltDetails(/^Details of Belt 1\b/);
    assertExportReader();

    await act(async () => { pending_export.fail(); });
    await waitFor(() => expect(now1().facts.read_state).toBe('failed'), SLOW);
    assertExportReader();
    await clickView('Layout');
    expect(inSettings().getByText('input belt')).not.toBeNull();

    await act(async () => { now1().edit(setBeltAdditions(1, { lane_1: { supply_rate: 10 } })); });
    await waitFor(() => expect(now1().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now1().undo(); });
    await waitFor(() => expect(now1().facts.read_state).toBe('current'), SLOW);
    expect(inSettings().getByText('input belt')).not.toBeNull();
    await openBeltDetails(/^Details of Belt 1\b/);
    assertExportReader();

    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;

    // Case 2: splitter ignores stated lane_end and sharing -> reader keeps Unknown automatic, Shared automatic, 2 unknown, and shared Role
    // across current, pending/failed/reread clear, and pending/failed/reread re-statement
    const splitter_base = makeBuild([
        at('turbo-splitter', 0.5, 0, { direction: 4 }), // 1
        at('stack-inserter', 0.5, 1.5, { direction: 0 }), // 2
        at('assembling-machine-3', 0.5, 3.5), // 3
    ], setValues([3], { recipe: 'iron-gear-wheel' }),
    setBeltAdditions(1, {
        lane_1: { item: itemRef('iron-plate'), sharing: 'per_copy', lane_end: 'infinite' },
        lane_2: { item: null },
    }));
    const now2 = await openBuild({
        ...splitter_base,
        setpoint: { ...splitter_base.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 2 },
    });
    const assertSplitterReader = () => {
        expect(document.querySelector('[data-belt-role]')?.textContent).toBe('input belt · the 2 copies share it');
        expect(document.querySelector('[data-input-lanes]')?.textContent).toContain('0 dead ends · 0 infinite · 2 unknown');
        expect(beltLaneFactsInDetails(1)['Lane end']).toBe('Unknown automatic');
        expect(beltLaneFactsInDetails(1)['Sharing']).toBe('Shared automatic');
    };
    await openBeltDetails(/^Details of Belt 1\b/);
    await waitFor(assertSplitterReader, SLOW);
    await clickView('Layout');
    await selectEntity(now2, 1);
    expect(inSettings().getByText('input belt · the 2 copies share it')).not.toBeNull();

    // Clear unused splitter overrides: pending -> failed -> reread all keep reader facts
    const pending_splitter_clear = holdBeltRead();
    await act(async () => { now2().edit(setBeltAdditions(1, { lane_1: { sharing: undefined, lane_end: undefined } })); });
    expect(now2().facts.read_state).toBe('reading');
    expect(inSettings().getByText('input belt · the 2 copies share it')).not.toBeNull();
    await openBeltDetails(/^Details of Belt 1\b/);
    assertSplitterReader();

    await act(async () => { pending_splitter_clear.fail(); });
    await waitFor(() => expect(now2().facts.read_state).toBe('failed'), SLOW);
    assertSplitterReader();
    await clickView('Layout');
    expect(inSettings().getByText('input belt · the 2 copies share it')).not.toBeNull();

    await act(async () => { now2().edit(setBeltAdditions(1, { lane_1: { supply_rate: 10 } })); });
    await waitFor(() => expect(now2().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now2().undo(); });
    await waitFor(() => expect(now2().facts.read_state).toBe('current'), SLOW);
    expect(inSettings().getByText('input belt · the 2 copies share it')).not.toBeNull();
    await openBeltDetails(/^Details of Belt 1\b/);
    assertSplitterReader();

    // Re-stating lane_end and sharing on the splitter leaves reader facts untouched while pending, failed, and after reread
    await clickView('Layout');
    const pending_splitter_restate = holdBeltRead();
    await act(async () => { now2().edit(setBeltAdditions(1, { lane_1: { sharing: 'per_copy', lane_end: 'infinite' } })); });
    expect(now2().facts.read_state).toBe('reading');
    expect(inSettings().getByText('input belt · the 2 copies share it')).not.toBeNull();
    await openBeltDetails(/^Details of Belt 1\b/);
    assertSplitterReader();

    await act(async () => { pending_splitter_restate.fail(); });
    await waitFor(() => expect(now2().facts.read_state).toBe('failed'), SLOW);
    assertSplitterReader();
    await clickView('Layout');
    expect(inSettings().getByText('input belt · the 2 copies share it')).not.toBeNull();

    await act(async () => { now2().edit(setBeltAdditions(1, { lane_1: { supply_rate: 10 } })); });
    await waitFor(() => expect(now2().facts.read_state).toBe('current'), SLOW);
    await act(async () => { now2().undo(); });
    await waitFor(() => expect(now2().facts.read_state).toBe('current'), SLOW);
    expect(inSettings().getByText('input belt · the 2 copies share it')).not.toBeNull();
    await openBeltDetails(/^Details of Belt 1\b/);
    assertSplitterReader();
});

it('settles lane_end and sharing conflicts immediately across Lanes, Details, Role, General, and input count while keeping standing conflicts as on master', async () => {
    // Part A: lane_end conflict (tile 1 = dead_end, tile 3 = infinite) -> test standing conflict, settling to Infinite, and settling to Dead end
    const makeLaneEndConflictBuild = (): LayoutBuild => {
        const base = makeBuild([
            at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }), // 1
            at('turbo-transport-belt', 1.5, 0.5, { direction: 4 }), // 2
            at('turbo-transport-belt', 2.5, 0.5, { direction: 4 }), // 3
            at('stack-inserter', 1.5, 1.5, { direction: 0 }), // 4
            at('assembling-machine-3', 1.5, 3.5), // 5
        ], setValues([5], { recipe: 'iron-gear-wheel' }));
        return {
            ...base,
            setpoint: { ...base.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
            entities: base.entities.map(entity =>
                entity.entity_number === 1
                    ? { ...entity, lanes: { 1: { item: itemRef('iron-plate'), lane_end: 'dead_end' }, 2: { item: null } } }
                    : entity.entity_number === 3
                        ? { ...entity, lanes: { 1: { lane_end: 'infinite' } } }
                        : entity),
        };
    };

    for (const pick of [
        { option: /^Infinite$/, label: 'Infinite', count: '1 dead end · 1 infinite' },
        { option: /^Dead end$/, label: 'Dead end', count: '2 dead ends · 0 infinite' },
    ] as const) {
        const now = await openBuild(makeLaneEndConflictBuild());
        await openBeltDetails(/^Details of Belt 1\b/);
        await waitFor(() => expect(document.querySelector('[data-input-lanes]')?.textContent).toContain('2 dead ends · 0 infinite'), SLOW);
        // Standing conflict stays as on master (Details shows Dead end without automatic, count keeps reader default)
        expect(beltLaneFactsInDetails(1)['Lane end']).toBe('Dead end');
        expect(document.querySelector('[data-belt-role]')?.textContent).toBe('input belt');

        await clickView('Layout');
        await selectEntity(now, 2);
        expect(inSettings().getByText('input belt')).not.toBeNull();
        await openTab('Lanes');
        expect(document.querySelector('[data-belt-conflict="lane_end"]')).not.toBeNull();
        const lane1 = () => within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);

        const pending = holdBeltRead();
        await chooseSelectOption(lane1(), 'Lane end, Belt 1, lane 1', pick.option);
        expect(now().facts.read_state).toBe('reading');
        expect(lane1().getByRole('combobox', { name: 'Lane end, Belt 1, lane 1' }).textContent).toBe(pick.label);
        await openTab('General');
        expect(inSettings().getByText('input belt')).not.toBeNull();
        await openBeltDetails(/^Details of Belt 1\b/);
        expect(beltLaneFactsInDetails(1)['Lane end']).toBe(pick.label);
        expect(document.querySelector('[data-input-lanes]')?.textContent).toContain(pick.count);
        expect(document.querySelector('[data-belt-role]')?.textContent).toBe('input belt');

        await act(async () => { pending.fail(); });
        await waitFor(() => expect(now().facts.read_state).toBe('failed'), SLOW);
        expect(beltLaneFactsInDetails(1)['Lane end']).toBe(pick.label);
        expect(document.querySelector('[data-input-lanes]')?.textContent).toContain(pick.count);
        await clickView('Layout');
        expect(inSettings().getByText('input belt')).not.toBeNull();
        await openTab('Lanes');
        expect(lane1().getByRole('combobox', { name: 'Lane end, Belt 1, lane 1' }).textContent).toBe(pick.label);

        await act(async () => { now().edit(setBeltAdditions(2, { lane_1: { supply_rate: 10 } })); });
        await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
        await act(async () => { now().undo(); });
        await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
        expect(document.querySelector('[data-belt-conflict="lane_end"]')).toBeNull();
        expect(lane1().getByRole('combobox', { name: 'Lane end, Belt 1, lane 1' }).textContent).toBe(pick.label);
        await openBeltDetails(/^Details of Belt 1\b/);
        expect(beltLaneFactsInDetails(1)['Lane end']).toBe(pick.label);
        expect(document.querySelector('[data-input-lanes]')?.textContent).toContain(pick.count);

        cleanup();
        (EDITOR_PARTS as EditorPart[]).length = own_parts;
    }

    // Part B: sharing conflict (2-copy shared belt, tile 1 = shared, tile 6 = per_copy) -> test standing conflict, settling to Per copy, and settling to Shared
    const makeSharingConflictBuild = (): LayoutBuild => {
        const base = makeBuild([
            at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }), // 1
            at('turbo-transport-belt', 1.5, 0.5, { direction: 4 }), // 2
            at('turbo-transport-belt', 2.5, 0.5, { direction: 4 }), // 3
            at('turbo-transport-belt', 3.5, 0.5, { direction: 4 }), // 4
            at('turbo-transport-belt', 4.5, 0.5, { direction: 4 }), // 5
            at('turbo-transport-belt', 5.5, 0.5, { direction: 4 }), // 6
            at('stack-inserter', 1.5, 1.5, { direction: 0 }), // 7
            at('assembling-machine-3', 1.5, 3.5), // 8
            at('stack-inserter', 5.5, 1.5, { direction: 0 }), // 9
            at('assembling-machine-3', 5.5, 3.5), // 10
        ], setValues([8, 10], { recipe: 'iron-gear-wheel' }));
        return {
            ...base,
            setpoint: { ...base.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 2 },
            entities: base.entities.map(entity =>
                entity.entity_number === 1
                    ? { ...entity, lanes: { 1: { item: itemRef('iron-plate'), sharing: 'shared' }, 2: { item: null } } }
                    : entity.entity_number === 6
                        ? { ...entity, lanes: { 1: { sharing: 'per_copy' } } }
                        : entity),
        };
    };

    for (const pick of [
        { option: /^Per copy$/, label: 'Per copy', role: 'input belt · each copy has its own' },
        { option: /^Shared$/, label: 'Shared', role: 'input belt · the 2 copies share it' },
    ] as const) {
        const now = await openBuild(makeSharingConflictBuild());
        await openBeltDetails(/^Details of Belt 1\b/);
        await waitFor(() => expect(document.querySelector('[data-belt-role]')?.textContent).toBe('input belt · the 2 copies share it'), SLOW);
        // Standing conflict stays as on master (Details shows Shared without automatic, Role keeps reader default)
        expect(beltLaneFactsInDetails(1)['Sharing']).toBe('Shared');
        expect(document.querySelector('[data-input-lanes]')?.textContent).toContain('2 dead ends · 0 infinite');

        await clickView('Layout');
        await selectEntity(now, 2);
        expect(inSettings().getByText('input belt · the 2 copies share it')).not.toBeNull();
        await openTab('Lanes');
        expect(document.querySelector('[data-belt-conflict="sharing"]')).not.toBeNull();
        const lane1 = () => within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);

        const pending = holdBeltRead();
        await chooseSelectOption(lane1(), 'Sharing, Belt 1, lane 1', pick.option);
        expect(now().facts.read_state).toBe('reading');
        expect(lane1().getByRole('combobox', { name: 'Sharing, Belt 1, lane 1' }).textContent).toBe(pick.label);
        await openTab('General');
        await waitFor(() => expect(inSettings().getByText(pick.role)).not.toBeNull(), SLOW);
        expect(now().facts.read_state).toBe('reading');
        await openBeltDetails(/^Details of Belt 1\b/);
        expect(beltLaneFactsInDetails(1)['Sharing']).toBe(pick.label);
        expect(document.querySelector('[data-belt-role]')?.textContent).toBe(pick.role);
        expect(document.querySelector('[data-input-lanes]')?.textContent).toContain('2 dead ends · 0 infinite');

        await act(async () => { pending.fail(); });
        await waitFor(() => expect(now().facts.read_state).toBe('failed'), SLOW);
        expect(beltLaneFactsInDetails(1)['Sharing']).toBe(pick.label);
        expect(document.querySelector('[data-belt-role]')?.textContent).toBe(pick.role);
        await clickView('Layout');
        expect(inSettings().getByText(pick.role)).not.toBeNull();
        await openTab('Lanes');
        expect(lane1().getByRole('combobox', { name: 'Sharing, Belt 1, lane 1' }).textContent).toBe(pick.label);

        await act(async () => { now().edit(setBeltAdditions(2, { lane_1: { supply_rate: 10 } })); });
        await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
        await act(async () => { now().undo(); });
        await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
        expect(document.querySelector('[data-belt-conflict="sharing"]')).toBeNull();
        expect(lane1().getByRole('combobox', { name: 'Sharing, Belt 1, lane 1' }).textContent).toBe(pick.label);
        await openTab('General');
        await waitFor(() => expect(inSettings().getByText(pick.role)).not.toBeNull(), SLOW);
        await openBeltDetails(/^Details of Belt 1\b/);
        expect(beltLaneFactsInDetails(1)['Sharing']).toBe(pick.label);
        expect(document.querySelector('[data-belt-role]')?.textContent).toBe(pick.role);

        cleanup();
        (EDITOR_PARTS as EditorPart[]).length = own_parts;
    }
});

it('keeps the secondary setpoint of a lane after another entity is edited and the page is loaded again, and generates with it', async () => {
    const holds = (item: string) => ({ infinity_settings: { filters: [{ index: 1, name: item, quality: 'normal', count: 100, mode: 'at-least' }] } });
    const placed = (entity_number: number, name: string, x: number, y: number, more: object = {}) => ({ entity_number, name, position: { x, y }, ...more });
    // machine 3 drops gears onto the far lane, 2, of belt 5; machine 7 takes some back for the science packs it makes, and 1 a second leaves
    const build = withRecord(layoutBuildOfEntities(engine, factorio_data, inputs.research, [
        placed(1, 'infinity-chest', 0.5, -5.5, holds('iron-plate')),
        placed(2, 'bulk-inserter', 0.5, -4.5, { direction: 0 }),
        placed(3, 'assembling-machine-3', 0.5, -2.5, { recipe: 'iron-gear-wheel' }),
        placed(4, 'bulk-inserter', 0.5, -0.5, { direction: 0 }),
        placed(5, 'turbo-transport-belt', 0.5, 0.5, { direction: 4 }),
        placed(6, 'bulk-inserter', 0.5, 1.5, { direction: 0 }),
        placed(7, 'assembling-machine-3', 0.5, 3.5, { recipe: 'automation-science-pack' }),
        placed(8, 'infinity-chest', -2.5, 3.5, holds('copper-plate')),
        placed(9, 'bulk-inserter', -1.5, 3.5, { direction: 12 }),
        placed(10, 'bulk-inserter', 2.5, 3.5, { direction: 12 }),
        placed(11, 'infinity-chest', 3.5, 3.5, { infinity_settings: { filters: [], remove_unfiltered_items: true } }),
    ], { item: itemRef('automation-science-pack'), items_per_second: 0.1 }), 5, { lanes: { 2: { secondary_setpoint: 1 } } });
    const savedRate = () => (savedEntity(5).lanes as Record<string, { secondary_setpoint?: number }>)['2']?.secondary_setpoint;

    const now = await openBuild(build);
    expect(savedRate()).toBe(1);
    await act(async () => { now().edit(setValues([6], { override_stack_size: 4 })); });
    await waitFor(() => expect(savedEntity(6).override_stack_size).toBe(4), SLOW);
    expect(savedRate()).toBe(1);

    const reloaded = await reloadPage();
    await selectEntity(reloaded, 5);
    await openTab('Lanes');
    const field = within(document.querySelector('[data-belt-lane="2"]') as HTMLElement).getByRole('spinbutton', { name: 'Secondary setpoint /s, Belt 1, lane 2' }) as HTMLInputElement;
    expect(field.value).toBe('1');

    const generate = () => header().getByRole('button', { name: 'Generate' }) as HTMLButtonElement;
    await waitFor(() => expect(generate().disabled).toBe(false), SLOW);
    await click(generate());
    await waitFor(() => expect(planned).toHaveLength(1), SLOW);
    const { belts } = planned[0].config;
    expect(belts.map(({ strategy, lanes }) => ({ strategy, rates: lanes.map(lane => 'consumption_per_second' in lane ? lane.consumption_per_second : undefined) })))
        .toEqual([{ strategy: 'export', rates: [undefined, 1] }]);
});
