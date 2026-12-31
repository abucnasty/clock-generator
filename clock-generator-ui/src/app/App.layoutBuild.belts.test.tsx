// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { isBlockingQuestion, itemRef, placeEntities, removeEntities, setBeltAdditions, setValues, type LayoutEdit, type NewEntity } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import { EDITOR_PARTS, useEditor, type Editor, type EditorPart } from '@/features/layout-editor';
import { pageWidth } from '@/test/fixtures';
import { cableLayout } from '@/test/layoutBuild';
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

vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        if (query.kind === 'layout-read') layout_read_count += 1;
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

function diffEntities(before: LayoutBuild, after: LayoutBuild): Record<number, Record<string, unknown>> {
    const before_by_num = new Map(before.entities.map(e => [e.entity_number, e as Record<string, unknown>]));
    const after_by_num = new Map(after.entities.map(e => [e.entity_number, e as Record<string, unknown>]));
    const out: Record<number, Record<string, unknown>> = {};
    for (const [num, after_ent] of after_by_num) {
        const before_ent = before_by_num.get(num) ?? {};
        const keys = new Set([...Object.keys(before_ent), ...Object.keys(after_ent)]);
        const changed: Record<string, unknown> = {};
        for (const key of keys) {
            if (JSON.stringify(before_ent[key]) !== JSON.stringify(after_ent[key])) {
                changed[key] = after_ent[key];
            }
        }
        if (Object.keys(changed).length > 0) out[num] = changed;
    }
    return out;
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
    expect(inSettings().getByText('Strategy')).toBeTruthy();
    expect(inSettings().getByText('Normal')).toBeTruthy();
    await chooseSelectOption(inSettings(), 'Line tier', /Blue/);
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

    // Secondary setpoint beats stated lane end WITHOUT clearing lane_end
    const lane1_sec = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
    await chooseSelectOption(lane1_sec, 'Lane end, Belt 1, lane 1', /^Dead end$/);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect((savedEntity(2).lanes as Record<string, { lane_end?: string }>)['1']?.lane_end).toBe('dead_end');
    const sec_input = lane1_sec.getByRole('spinbutton', { name: 'Secondary setpoint /s, Belt 1, lane 1' });
    await act(async () => { fireEvent.change(sec_input, { target: { value: '16/7' } }); fireEvent.blur(sec_input); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect((savedEntity(2).lanes as Record<string, { lane_end?: string; secondary_setpoint?: number }>)['1']?.lane_end).toBe('dead_end');
    expect((savedEntity(2).lanes as Record<string, { secondary_setpoint?: number }>)['1']?.secondary_setpoint).toBeCloseTo(16 / 7, 10);
    expect(lane1_sec.getByText(/secondary setpoint overrides the lane end/i)).toBeTruthy();

    // Clearing secondary setpoint lets lane_end count again
    await click(lane1_sec.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(lane1_sec.queryByText(/secondary setpoint overrides the lane end/i)).toBeNull();
    expect((savedEntity(2).lanes as Record<string, { lane_end?: string }>)['1']?.lane_end).toBe('dead_end');

    // Mark as empty preserves supply_rate and marks it unused
    await click(lane1_sec.getByRole('button', { name: 'Mark as empty, Belt 1, lane 1' }));
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect((savedEntity(1).lanes as Record<string, { item?: null }>)['1']?.item).toBeNull();
    expect((savedEntity(2).lanes as Record<string, { supply_rate?: number }>)['1']?.supply_rate).toBe(1.05);
    expect(lane1_sec.getByText(/this lane is stated as empty/i)).toBeTruthy();

    // Reload preserves ALL stated fields (empty item, stack_size, supply_rate, lane_end)
    const reloaded = await reloadPage();
    await selectEntity(reloaded, 2);
    await openTab('Lanes');
    const lane1_reloaded = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
    expect(lane1_reloaded.getByText('Stated as empty')).toBeTruthy();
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

it('runs a table test over belt, underground belt, splitter, and loader asserting exact record deltas and real blockers', async () => {
    type StepCheck = (label: string, expected_diff: Record<number, Record<string, unknown>>, expected_blockers?: string[]) => Promise<void>;
    const cases: { kind: string; make: () => { build: LayoutBuild; target: number }; steps: (now: () => Editor, check: StepCheck) => Promise<void> }[] = [
        {
            kind: 'transport-belt',
            make: () => {
                const b = makeBuild([
                    at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }),
                    at('stack-inserter', 0.5, 1.5, { direction: 0 }),
                    at('assembling-machine-3', 0.5, 3.5),
                ], setValues([3], { recipe: 'iron-gear-wheel' }), setBeltAdditions(1, { lane_1: { item: itemRef('iron-plate') }, lane_2: { item: null } }));
                return { build: { ...b, setpoint: { ...b.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 } }, target: 1 };
            },
            steps: async (_now, check) => {
                await chooseSelectOption(inSettings(), 'Line tier', /Express|Blue/);
                await check('tier -> express', { 1: { prototype: 'express-transport-belt' } });
                await chooseSelectOption(inSettings(), 'Flow direction (the way items pass the copies), Belt 1', /^East$/);
                await check('flow_direction -> 4', { 1: { flow_direction: 4 } });
                await click(inSettings().getByRole('button', { name: /Reset/ }));
                await check('flow_direction -> reset', { 1: { flow_direction: undefined } });
                await openTab('Lanes');
                const lane1 = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
                const stack1 = lane1.getByRole('spinbutton', { name: 'Stack size, Belt 1, lane 1' });
                await act(async () => { fireEvent.change(stack1, { target: { value: '2' } }); fireEvent.blur(stack1); });
                await check('lane 1 stack_size -> 2', { 1: { lanes: { 1: { item: itemRef('iron-plate'), stack_size: 2 }, 2: { item: null } } } });
                const supply1 = lane1.getByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 1' });
                await act(async () => { fireEvent.change(supply1, { target: { value: '12' } }); fireEvent.blur(supply1); });
                await check('lane 1 supply_rate -> 12', { 1: { lanes: { 1: { item: itemRef('iron-plate'), stack_size: 2, supply_rate: 12 }, 2: { item: null } } } });
                await chooseSelectOption(lane1, 'Lane end, Belt 1, lane 1', /^Infinite$/);
                await check('lane 1 lane_end -> infinite', { 1: { lanes: { 1: { item: itemRef('iron-plate'), stack_size: 2, supply_rate: 12, lane_end: 'infinite' }, 2: { item: null } } } });
                // Secondary setpoint on empty lane 2 keeps effective Strategy as Normal on General
                const lane2 = within(document.querySelector('[data-belt-lane="2"]') as HTMLElement);
                const sec2 = lane2.getByRole('spinbutton', { name: 'Secondary setpoint /s, Belt 1, lane 2' });
                await act(async () => { fireEvent.change(sec2, { target: { value: '3' } }); fireEvent.blur(sec2); });
                await check('lane 2 secondary_setpoint -> 3', { 1: { lanes: { 1: { item: itemRef('iron-plate'), stack_size: 2, supply_rate: 12, lane_end: 'infinite' }, 2: { item: null, secondary_setpoint: 3 } } } });
                expect(lane2.getByText(/this lane is stated as empty/i)).toBeTruthy();
                await openTab('General');
                expect(inSettings().getByText('Normal')).toBeTruthy();
                expect(inSettings().queryByText('Export')).toBeNull();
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
                return { build: { ...b, setpoint: { ...b.setpoint, item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 } }, target: 1 };
            },
            steps: async (_now, check) => {
                expect(inSettings().queryByRole('combobox', { name: 'Direction' })).toBeNull();
                expect(inSettings().getByText(/Reverse belt/i)).toBeTruthy();
                await chooseSelectOption(inSettings(), 'Line tier', /Red/);
                await check('tier -> fast', { 1: { prototype: 'fast-underground-belt' }, 2: { prototype: 'fast-underground-belt' } });
                await chooseSelectOption(inSettings(), 'Flow direction (the way items pass the copies), Belt 1', /^East$/);
                await check('flow_direction -> 4', { 1: { flow_direction: 4 } });
                await openTab('Lanes');
                const lane1 = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
                await click(lane1.getByRole('button', { name: 'Mark as empty, Belt 1, lane 1' }));
                await check('lane 1 item -> null', { 1: { lanes: { 1: { item: null } } } });
            },
        },
        {
            kind: 'splitter',
            make: () => {
                const b = makeBuild([
                    at('turbo-splitter', 0.5, 1.0, { direction: 4 }),
                ]);
                return { build: b, target: 1 };
            },
            steps: async (_now, check) => {
                await chooseSelectOption(inSettings(), 'Line tier', /Blue/);
                await check('tier -> express', { 1: { prototype: 'express-splitter' } });
                await chooseSelectOption(inSettings(), 'Flow direction (the way items pass the copies), Belt 1', /^East$/);
                await check('flow_direction -> 4', { 1: { flow_direction: 4 } });
                await openTab('Lanes');
                const lane1 = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
                const stack1 = lane1.getByRole('spinbutton', { name: 'Stack size, Belt 1, lane 1' });
                await act(async () => { fireEvent.change(stack1, { target: { value: '2' } }); fireEvent.blur(stack1); });
                await check('lane 1 stack_size -> 2', { 1: { lanes: { 1: { stack_size: 2 } } } });
            },
        },
        {
            kind: 'loader',
            make: () => {
                const b = makeBuild([
                    at('turbo-loader', 1.0, 0.5, { direction: 4, type: 'input' }),
                ]);
                return { build: b, target: 1 };
            },
            steps: async (_now, check) => {
                await chooseSelectOption(inSettings(), 'Direction', /Output/);
                await check('loader type -> output', { 1: { type: 'output' } });
                await chooseSelectOption(inSettings(), 'Line tier', /Red/);
                await check('tier -> fast', { 1: { prototype: 'fast-loader' } });
                await openTab('Lanes');
                const lane2 = within(document.querySelector('[data-belt-lane="2"]') as HTMLElement);
                await click(lane2.getByRole('button', { name: 'Mark as empty, Belt 1, lane 2' }));
                await check('lane 2 item -> null', { 1: { lanes: { 2: { item: null } } } });
            },
        },
    ];

    for (const entry of cases) {
        const { build, target } = entry.make();
        const now = await openBuild(build);
        await selectEntity(now, target);
        const before_blockers = blockersOf(savedBuild());
        let step_before = savedBuild();
        await entry.steps(now, async (label, expected_diff, expected_blockers) => {
            await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
            const after = savedBuild();
            try {
                expect(diffEntities(step_before, after)).toEqual(expected_diff);
                expect(blockersOf(after)).toEqual(expected_blockers ?? before_blockers);
            } catch (error) {
                throw new Error(`${entry.kind} / ${label}: ${(error as Error).message}`, { cause: error });
            }
            step_before = after;
        });
        cleanup();
        (EDITOR_PARTS as EditorPart[]).length = own_parts;
    }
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
    await click(inSettings().getByRole('button', { name: /Reset to Drain/i }));
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(savedEntity(4).output_end).toBeUndefined();
});
