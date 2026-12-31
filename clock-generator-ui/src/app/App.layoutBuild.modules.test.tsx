// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { FactorioData, ImportInputs, LayoutBuild } from 'clock-generator/browser';
import {
    beaconReachIn,
    isBlockingQuestion,
    placeEntities,
    type LayoutEdit,
    type NewEntity,
} from 'clock-generator/light';
import dataJson from 'clock-generator/resources/data-filtered.json?raw';
import allResearch from 'clock-generator/test-data/import/parts/all-research.json';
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
import { LAYOUT_TILE_PX } from '@/utils/layoutBounds';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 30_000 });
const factorio_data = JSON.parse(dataJson) as FactorioData;
const { edit_data } = cableLayout(engine);
const { profile, template, bonuses } = allResearch as ImportInputs['research'];
const research = { profile, template, bonuses };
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
const settingsEl = () => document.getElementById('layout-settings')!;
const inSettings = () => within(settingsEl());
const click = (element: Element) => act(async () => { fireEvent.click(element); });
const clickView = (label: 'Layout' | 'List' | 'Diagram') =>
    click(within(screen.getByRole('group', { name: 'How the build is shown' })).getByRole('button', { name: label }));
const savedBuild = () => JSON.parse(localStorage.getItem(buildKey(sessionStorage.getItem(TAB_BUILD_KEY)!)) ?? '{}') as LayoutBuild;
const savedEntity = (entity_number: number) => {
    const found = savedBuild().entities.find(entity => entity.entity_number === entity_number);
    if (found === undefined) throw new Error(`missing saved entity ${entity_number}`);
    return found as Record<string, unknown>;
};

const at = (name: string, x: number, y: number, more: Partial<NewEntity> = {}): NewEntity => ({ name, position: { x, y }, ...more });

function makeBuild(entities: NewEntity[], ...edits: LayoutEdit[]): LayoutBuild {
    const start = emptyLayoutForm(research)._layout!.build;
    const placed = placeEntities(entities)(start, edit_data);
    if (placed.kind === 'refused') throw new Error(placed.reason);
    return edits.reduce((open, edit) => {
        const outcome = edit(open, edit_data);
        if (outcome.kind === 'refused') throw new Error(outcome.reason);
        return outcome.build;
    }, placed.build);
}

function buildFromPaste(entities: Record<string, unknown>[], options: { research?: ImportInputs['research']; items_per_second?: number } = {}): LayoutBuild {
    const bp = { blueprint: { item: 'blueprint', version: 562949954076673, entities, wires: [] } } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0];
    const text = engine.encodeBlueprintFileBrowser(bp);
    const inputs: ImportInputs = { research: options.research ?? research, answers: {}, setpoint: { copies: 1 } };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    const stored = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second: options.items_per_second ?? 10 });
    if ('kind' in stored) throw new Error(stored.problem);
    return stored;
}

function bpItem(name: string, inventory: number, slots: { slot: number; quality?: string; count?: number }[]) {
    const by_quality = new Map<string, { stack: number; count?: number }[]>();
    for (const { slot, quality = 'normal', count } of slots) {
        by_quality.set(quality, [...(by_quality.get(quality) ?? []), { stack: slot, ...(count !== undefined && { count }) }]);
    }
    return [...by_quality.entries()].map(([quality, in_inventory]) => ({
        id: { name, ...(quality !== 'normal' && { quality }) },
        items: { in_inventory: in_inventory.map(entry => ({ inventory, ...entry })) },
    }));
}

function readBuild(build: LayoutBuild) {
    const read = engine.readLayoutBuild(build, factorio_data);
    if (read.kind !== 'read') throw new Error(`read failed: ${JSON.stringify(read)}`);
    return read;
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

async function openTab(label: string) {
    await click(inSettings().getByRole('tab', { name: label }));
}

async function pickInDialog(trigger: HTMLElement, item_name: RegExp | string, quality?: string) {
    await click(trigger);
    const dialog = await screen.findByRole('dialog');
    const search = within(dialog).getByRole('textbox', { name: 'Search items' });
    const term = typeof item_name === 'string' ? item_name : item_name.source.replace(/\\|\^|\$/g, '');
    await act(async () => { fireEvent.change(search, { target: { value: term } }); });
    await click(within(dialog).getByRole('button', { name: item_name }));
    if (quality !== undefined) {
        await click(within(dialog).getByRole('radio', { name: new RegExp(`^${quality}$`, 'i') }));
    }
    await click(within(dialog).getByRole('button', { name: /^(Apply|Fill|Confirm)/i }));
}

async function chooseSelectOption(scope: ReturnType<typeof within>, label: string, option_text: RegExp | string) {
    const combobox = scope.getByRole('combobox', { name: label });
    await act(async () => { fireEvent.mouseDown(combobox); });
    const listbox = await screen.findByRole('listbox');
    await click(within(listbox).getByRole('option', { name: option_text }));
}

async function clickPicture(now: Editor, ...tiles: [x: number, y: number][]) {
    const surface = document.querySelector('[data-route-surface]')!;
    const { x: left, y: top, zoom } = now.picture()!.camera();
    const point = ([x, y]: [number, number]) => ({ clientX: left + x * zoom * LAYOUT_TILE_PX, clientY: top + y * zoom * LAYOUT_TILE_PX, button: 0, pointerId: 1 });
    await act(async () => {
        fireEvent.pointerDown(surface, point(tiles[0]));
        for (const tile of tiles.slice(1)) fireEvent.pointerMove(surface, point(tile));
        fireEvent.pointerUp(surface, point(tiles.at(-1)!));
    });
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
    localStorage.clear();
    sessionStorage.clear();
    layout_read_count = 0;
    pageWidth(1280);
});
afterEach(() => {
    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
});

function expectRecordDelta(before: Record<string, unknown>, after: Record<string, unknown>, changed_keys: readonly string[]) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
        if (changed_keys.includes(key)) continue;
        expect(after[key], `unexpected change on field ${key}`).toEqual(before[key]);
    }
}

it('edits modules on machine, drill, silo, and beacon through the page, checking each delta, blocker, and paste equality', async () => {
    const start = makeBuild([
        at('assembling-machine-3', 1.5, 1.5, { recipe: 'iron-gear-wheel' }), // 1
        at('infinity-chest', 1.5, -1.5, {
            infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false },
        }), // 2
        at('stack-inserter', 1.5, -0.5, { direction: 0 }), // 3
        at('stack-inserter', 1.5, 3.5, { direction: 0 }), // 4
        at('steel-chest', 1.5, 4.5), // 5
        at('beacon', 5.5, 1.5), // 6
        at('beacon', 5.5, 4.5), // 7: second beacon of mixed quality
        at('electric-mining-drill', 15.5, 1.5, { direction: 8 }), // 8
        at('steel-chest', 15.5, 3.5), // 9
        at('rocket-silo', 30.5, 4.5), // 10
        at('stack-inserter', 30.5, 9.5, { direction: 0 }), // 11
        at('infinity-chest', 30.5, 10.5, {
            infinity_settings: { filters: [{ index: 1, name: 'processing-unit', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false },
        }), // 12
    ]);
    const now = await openBuild(start);
    const blockingCount = (build: LayoutBuild) =>
        readBuild(build).questions.filter(q => q.kind === 'belt-addition' || isBlockingQuestion(q)).length;
    const base_blockers = blockingCount(savedBuild());

    // Machine 1: set slot 1 (productivity 3), fill all slots (speed 3 rare), clear slot 2
    await selectEntity(now, 1);
    await openTab('Effects');
    // Empty slot picker says "Choose a module" with no dead clear button; Fill all slots says "Fill all 4 module slots" with no dead clear button
    await click(inSettings().getByRole('button', { name: 'Module slot 1' }));
    const single_dialog = await screen.findByRole('dialog');
    expect(within(single_dialog).getByText('Choose a module')).toBeTruthy();
    expect(within(single_dialog).queryByRole('button', { name: /Clear/i })).toBeNull();
    await act(async () => { fireEvent.keyDown(single_dialog, { key: 'Escape' }); });

    await click(inSettings().getByRole('button', { name: 'Fill all slots' }));
    const fill_dialog = await screen.findByRole('dialog');
    expect(within(fill_dialog).getByText('Fill all 4 module slots')).toBeTruthy();
    expect(within(fill_dialog).queryByText('Set the filter')).toBeNull();
    expect(within(fill_dialog).queryByRole('button', { name: /Clear/i })).toBeNull();
    await act(async () => { fireEvent.keyDown(fill_dialog, { key: 'Escape' }); });

    let prev = savedEntity(1);
    await pickInDialog(inSettings().getByRole('button', { name: 'Module slot 1' }), /Productivity module 3/i);
    await waitFor(() => expect(savedEntity(1).modules).toEqual([{ name: 'productivity-module-3' }]), SLOW);
    expectRecordDelta(prev, savedEntity(1), ['modules']);
    expect(blockingCount(savedBuild())).toBe(base_blockers);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    // Screen reader name includes slot number and module via description
    const slot1 = inSettings().getByRole('button', { name: 'Module slot 1' });
    expect(slot1.getAttribute('aria-describedby')).toBeTruthy();

    // Fill all slots in one Undo step
    prev = savedEntity(1);
    await pickInDialog(inSettings().getByRole('button', { name: 'Fill all slots' }), /Speed module 3/i, 'Rare');
    await waitFor(() => expect(savedEntity(1).modules).toEqual([
        { name: 'speed-module-3', quality: 'rare' },
        { name: 'speed-module-3', quality: 'rare' },
        { name: 'speed-module-3', quality: 'rare' },
        { name: 'speed-module-3', quality: 'rare' },
    ]), SLOW);
    expectRecordDelta(prev, savedEntity(1), ['modules']);
    expect(blockingCount(savedBuild())).toBe(base_blockers);
    await act(async () => { now().undo(); });
    await waitFor(() => expect(savedEntity(1).modules).toEqual([{ name: 'productivity-module-3' }]), SLOW);
    await act(async () => { now().redo(); });
    await waitFor(() => expect(savedEntity(1).modules).toHaveLength(4), SLOW);

    // Clear slot 2 -> slots 0, 2, 3 remain
    prev = savedEntity(1);
    await click(inSettings().getByRole('button', { name: 'Clear Module slot 2' }));
    await waitFor(() => expect(savedEntity(1).modules).toEqual([
        { name: 'speed-module-3', quality: 'rare' },
        null,
        { name: 'speed-module-3', quality: 'rare' },
        { name: 'speed-module-3', quality: 'rare' },
    ]), SLOW);
    expectRecordDelta(prev, savedEntity(1), ['modules']);
    expect(blockingCount(savedBuild())).toBe(base_blockers);

    // Beacon 6: change quality to Legendary, set slot 1 speed 3 legendary, slot 2 efficiency 3 normal
    await selectEntity(now, 6);
    prev = savedEntity(6);
    await chooseSelectOption(inSettings(), 'Beacon quality', /Legendary/);
    await waitFor(() => expect(savedEntity(6).quality).toBe('legendary'), SLOW);
    expectRecordDelta(prev, savedEntity(6), ['quality']);
    expect(blockingCount(savedBuild())).toBe(base_blockers);
    expect(inSettings().getByText('250%')).toBeTruthy();

    prev = savedEntity(6);
    await pickInDialog(inSettings().getByRole('button', { name: 'Module slot 1' }), /Speed module 3/i, 'Legendary');
    await waitFor(() => expect(savedEntity(6).modules).toEqual([{ name: 'speed-module-3', quality: 'legendary' }]), SLOW);
    expectRecordDelta(prev, savedEntity(6), ['modules']);
    expect(blockingCount(savedBuild())).toBe(base_blockers);

    prev = savedEntity(6);
    await pickInDialog(inSettings().getByRole('button', { name: 'Module slot 2' }), /Efficiency module 3/i);
    await waitFor(() => expect(savedEntity(6).modules).toEqual([
        { name: 'speed-module-3', quality: 'legendary' },
        { name: 'efficiency-module-3' },
    ]), SLOW);
    expectRecordDelta(prev, savedEntity(6), ['modules']);
    expect(blockingCount(savedBuild())).toBe(base_blockers);
    // Beacon does NOT offer productivity modules
    await click(inSettings().getByRole('button', { name: 'Module slot 1' }));
    const beacon_dialog = await screen.findByRole('dialog');
    await act(async () => { fireEvent.change(within(beacon_dialog).getByRole('textbox', { name: 'Search items' }), { target: { value: 'productivity' } }); });
    expect(within(beacon_dialog).queryByRole('button', { name: /Productivity module/i })).toBeNull();
    await act(async () => { fireEvent.keyDown(beacon_dialog, { key: 'Escape' }); });

    // Beacon 7: Rare with speed 3 rare (mixed quality beacons on Machine 1!)
    await selectEntity(now, 7);
    prev = savedEntity(7);
    await chooseSelectOption(inSettings(), 'Beacon quality', /Rare/);
    await waitFor(() => expect(savedEntity(7).quality).toBe('rare'), SLOW);
    expectRecordDelta(prev, savedEntity(7), ['quality']);
    expect(blockingCount(savedBuild())).toBe(base_blockers);
    prev = savedEntity(7);
    await pickInDialog(inSettings().getByRole('button', { name: 'Fill all slots' }), /Speed module 3/i, 'Rare');
    await waitFor(() => expect(savedEntity(7).modules).toEqual([
        { name: 'speed-module-3', quality: 'rare' },
        { name: 'speed-module-3', quality: 'rare' },
    ]), SLOW);
    expectRecordDelta(prev, savedEntity(7), ['modules']);
    expect(blockingCount(savedBuild())).toBe(base_blockers);

    // Drill 8: fill all slots with speed 3
    await selectEntity(now, 8);
    prev = savedEntity(8);
    await pickInDialog(inSettings().getByRole('button', { name: 'Fill all slots' }), /Speed module 3/i);
    await waitFor(() => expect(savedEntity(8).modules).toEqual([
        { name: 'speed-module-3' },
        { name: 'speed-module-3' },
        { name: 'speed-module-3' },
    ]), SLOW);
    expectRecordDelta(prev, savedEntity(8), ['modules']);
    expect(blockingCount(savedBuild())).toBe(base_blockers);

    // Rocket silo 10: set slot 1 productivity 3
    await selectEntity(now, 10);
    prev = savedEntity(10);
    await pickInDialog(inSettings().getByRole('button', { name: 'Module slot 1' }), /Productivity module 3/i);
    await waitFor(() => expect(savedEntity(10).modules).toEqual([{ name: 'productivity-module-3' }]), SLOW);
    expectRecordDelta(prev, savedEntity(10), ['modules']);
    expect(blockingCount(savedBuild())).toBe(base_blockers);

    // Equality with a fresh paste of the exact same entities & modules
    const edited_read = readBuild(savedBuild());
    const pasted_build = buildFromPaste([
        { entity_number: 1, name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 }, recipe: 'iron-gear-wheel', items: bpItem('speed-module-3', 4, [{ slot: 0, quality: 'rare' }, { slot: 2, quality: 'rare' }, { slot: 3, quality: 'rare' }]) },
        { entity_number: 2, name: 'infinity-chest', position: { x: 1.5, y: -1.5 }, infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
        { entity_number: 3, name: 'stack-inserter', position: { x: 1.5, y: -0.5 }, direction: 0 },
        { entity_number: 4, name: 'stack-inserter', position: { x: 1.5, y: 3.5 }, direction: 0 },
        { entity_number: 5, name: 'steel-chest', position: { x: 1.5, y: 4.5 } },
        { entity_number: 6, name: 'beacon', position: { x: 5.5, y: 1.5 }, quality: 'legendary', items: [...bpItem('speed-module-3', 1, [{ slot: 0, quality: 'legendary' }]), ...bpItem('efficiency-module-3', 1, [{ slot: 1 }])] },
        { entity_number: 7, name: 'beacon', position: { x: 5.5, y: 4.5 }, quality: 'rare', items: bpItem('speed-module-3', 1, [{ slot: 0, quality: 'rare' }, { slot: 1, quality: 'rare' }]) },
        { entity_number: 8, name: 'electric-mining-drill', position: { x: 15.5, y: 1.5 }, direction: 8, items: bpItem('speed-module-3', 2, [{ slot: 0 }, { slot: 1 }, { slot: 2 }]) },
        { entity_number: 9, name: 'steel-chest', position: { x: 15.5, y: 3.5 } },
        { entity_number: 10, name: 'rocket-silo', position: { x: 30.5, y: 4.5 }, items: bpItem('productivity-module-3', 4, [{ slot: 0 }]) },
        { entity_number: 11, name: 'stack-inserter', position: { x: 30.5, y: 9.5 }, direction: 0 },
        { entity_number: 12, name: 'infinity-chest', position: { x: 30.5, y: 10.5 }, infinity_settings: { filters: [{ index: 1, name: 'processing-unit', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
    ]);
    const pasted_read = readBuild(pasted_build);
    expect(edited_read.build.speeds).toEqual(pasted_read.build.speeds);
    expect(edited_read.build.machines).toEqual(pasted_read.build.machines);
    expect(edited_read.build.drills).toEqual(pasted_read.build.drills);
    expect(edited_read.build.chests.find(c => c.type === 'rocket-silo')).toEqual(pasted_read.build.chests.find(c => c.type === 'rocket-silo'));

    // Reload persistence
    const afterReload = await reloadPage();
    expect(savedEntity(6).quality).toBe('legendary');
    expect(savedEntity(6).modules).toEqual([
        { name: 'speed-module-3', quality: 'legendary' },
        { name: 'efficiency-module-3' },
    ]);
    expect(afterReload().facts.reaches.get(6)).toContain(1);
});

it('keeps typed speed and productivity overrides winning and updates calculated Reset after module edits', async () => {
    const start = makeBuild([
        at('assembling-machine-3', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
        at('infinity-chest', 1.5, -1.5, {
            infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false },
        }),
        at('stack-inserter', 1.5, -0.5, { direction: 0 }),
        at('stack-inserter', 1.5, 3.5, { direction: 0 }),
        at('steel-chest', 1.5, 4.5),
    ]);
    const now = await openBuild(start);
    await selectEntity(now, 1);

    const speed_input = inSettings().getByLabelText(/Crafting speed/i);
    const prod_input = inSettings().getByLabelText(/Productivity/i);
    await act(async () => { fireEvent.change(speed_input, { target: { value: '9' } }); fireEvent.blur(speed_input); });
    await act(async () => { fireEvent.change(prod_input, { target: { value: '75' } }); fireEvent.blur(prod_input); });
    await waitFor(() => expect(inSettings().getByText('Reset to 1.25×')).toBeTruthy(), SLOW);
    await waitFor(() => expect(inSettings().getByText('Reset to 0%')).toBeTruthy(), SLOW);

    // Add 1 productivity module 3 (+10% prod, -15% speed -> 1.25 * 0.85 = 1.0625x)
    await openTab('Effects');
    await pickInDialog(inSettings().getByRole('button', { name: 'Module slot 1' }), /Productivity module 3/i);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(inSettings().getByText('Override: 9×')).toBeTruthy();
    expect(inSettings().getByText('Override: 75%')).toBeTruthy();

    await openTab('General');
    await waitFor(() => expect(inSettings().getByText('Reset to 1.06×')).toBeTruthy(), SLOW);
    await waitFor(() => expect(inSettings().getByText('Reset to 10%')).toBeTruthy(), SLOW);
    expect(savedEntity(1).overrides).toEqual({ crafting_speed: 9, productivity: 75 });
});

it('preserves unknown modules, unknown qualities, blueprint_rest keys, and unusual module requests, checking delta and blockers per edit', async () => {
    const start = buildFromPaste([
        {
            entity_number: 1,
            name: 'assembling-machine-3',
            position: { x: 1.5, y: 1.5 },
            recipe: 'iron-gear-wheel',
            modules: ['extra'],
            item_requests: ['keep'],
            custom_keep: 42,
            items: [
                { id: { name: 'mod-speed-99', quality: 'mod-quality' }, items: { in_inventory: [{ inventory: 4, stack: 0, count: 1 }] } },
                { id: { name: 'speed-module-2' }, items: { in_inventory: [{ inventory: 4, stack: 0, count: 2 }] } },
                { id: { name: 'efficiency-module' }, items: { in_inventory: [{ inventory: 1, stack: 0, count: 1 }] } },
            ],
        },
        { entity_number: 2, name: 'beacon', position: { x: 5.5, y: 1.5 }, quality: 'mod-beacon-quality' },
        {
            entity_number: 3,
            name: 'beacon',
            position: { x: 9.5, y: 1.5 },
            items: [
                { id: { name: 'speed-module-2' }, items: { in_inventory: [{ inventory: 1, stack: 0, count: 2 }] } },
            ],
        },
    ]);
    const now = await openBuild(start);
    const blockingCount = (build: LayoutBuild) =>
        readBuild(build).questions.filter(q => q.kind === 'belt-addition' || isBlockingQuestion(q)).length;
    const base_blockers = blockingCount(savedBuild());

    await selectEntity(now, 1);
    await openTab('Effects');

    expect(settingsEl().querySelector('[data-unknown-module]')).not.toBeNull();
    expect(settingsEl().querySelector('[data-unknown-module-quality]')).not.toBeNull();
    expect(settingsEl().querySelector('[data-unusual-module-notice]')?.textContent).toContain('This entity has unusual module requests.');
    expect(settingsEl().querySelector('[data-clock-counts-modules]')?.textContent).toContain('The clock counts:');
    // Unusual case shows no per-slot or per-request counted/not-counted/requested words
    expect(settingsEl().querySelector('[data-module-requested]')).toBeNull();
    expect(settingsEl().querySelector('[data-unusual-module-requests]')?.textContent).not.toMatch(/counted/i);
    // speed-module-2 (inventory 4, stack 0) belongs to real slot 1 (not a separate line); only efficiency-module (inventory 1) is listed separately.
    expect(settingsEl().querySelector('[data-slot-multiple]')?.textContent).toContain('Speed module 2');
    expect(inSettings().getAllByRole('button', { name: /^Remove request/ })).toHaveLength(1);
    expect(savedEntity(1).blueprint_rest).toEqual({ modules: ['extra'], item_requests: ['keep'], custom_keep: 42 });

    // Edit slot 2 — whole record delta is only `modules`, blueprint_rest untouched, blockers unchanged
    let prev = savedEntity(1);
    await pickInDialog(inSettings().getByRole('button', { name: 'Module slot 2' }), /Speed module 3/i);
    await waitFor(() => expect(savedEntity(1).modules).toEqual([
        { name: 'mod-speed-99', quality: 'mod-quality', count: 1 },
        { name: 'speed-module-3' },
    ]), SLOW);
    expectRecordDelta(prev, savedEntity(1), ['modules']);
    expect(savedEntity(1).blueprint_rest).toEqual({ modules: ['extra'], item_requests: ['keep'], custom_keep: 42 });
    expect(blockingCount(savedBuild())).toBe(base_blockers);

    // Remove only the efficiency-module request — whole record delta is only `item_requests`, blueprint_rest untouched, blockers unchanged
    prev = savedEntity(1);
    await click(inSettings().getByRole('button', { name: /Remove request Efficiency module/i }));
    await waitFor(() => expect((savedEntity(1).item_requests as { item: { name: string } }[]).map(r => r.item.name)).toEqual(['speed-module-2']), SLOW);
    expectRecordDelta(prev, savedEntity(1), ['item_requests']);
    expect(savedEntity(1).blueprint_rest).toEqual({ modules: ['extra'], item_requests: ['keep'], custom_keep: 42 });
    expect(blockingCount(savedBuild())).toBe(base_blockers);

    // Unusual beacon tells the user where the modules that count show
    await selectEntity(now, 3);
    expect(settingsEl().querySelector('[data-unusual-module-notice]')?.textContent).toContain('This entity has unusual module requests.');
    expect(settingsEl().querySelector('[data-clock-counts-modules]')?.textContent).toContain('The modules that count show under Effects of the machines it reaches.');

    // Unknown quality beacon renders cleanly without throwing and ties slot status note via aria-describedby
    await selectEntity(now, 1);
    await openTab('Effects');
    const slot1_btn = inSettings().getByRole('button', { name: 'Module slot 1' });
    const described_ids = (slot1_btn.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    expect(described_ids.map(id => document.getElementById(id)?.textContent ?? '').join(' ')).toContain('Unknown or disallowed module');

    await selectEntity(now, 2);
    expect(settingsEl().querySelector('[data-unknown-beacon-quality]')?.textContent).toContain('mod-beacon-quality');
    prev = savedEntity(2);
    await pickInDialog(inSettings().getByRole('button', { name: 'Module slot 1' }), /Speed module 3/i);
    await waitFor(() => expect(savedEntity(2).modules).toEqual([{ name: 'speed-module-3' }]), SLOW);
    expectRecordDelta(prev, savedEntity(2), ['modules']);
    expect(blockingCount(savedBuild())).toBe(base_blockers);
});

it('places, moves, and removes a beacon through the page, matching paste speeds, staying read-only in Diagram, and making zero reads on camera pan', async () => {
    const start = makeBuild([
        at('assembling-machine-3', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
        at('steel-chest', 3.5, 3.5),
        at('stack-inserter', 3.5, 2.5, { direction: 0 }),
    ]);
    const now = await openBuild(start);
    const machine_speed_base = readBuild(savedBuild()).build.machines[0].crafting_speed;

    // Open Add entity -> Beacons group is last (after Drills) -> Beacon tool
    await click(within(document.querySelector('[data-layout-editor]')!).getByRole('button', { name: 'Add entity' }));
    const add_group = within(screen.getByRole('group', { name: 'Add entity' }));
    const group_labels = add_group.getAllByRole('button').map(button => button.textContent?.trim());
    expect(group_labels.at(-1)).toBe('Beacons');
    expect(group_labels.indexOf('Beacons')).toBeGreaterThan(group_labels.indexOf('Drills'));
    await click(add_group.getByRole('button', { name: 'Beacons' }));
    await click(within(screen.getByRole('group', { name: 'Beacons' })).getByRole('button', { name: 'Beacon' }));
    expect(now().tool).toBe('place:beacon');

    // Place beacon through the active Add entity -> Beacons -> Beacon tool by clicking the picture
    // Chest and inserter inside the supply area are NOT counted or listed.
    const reach_at_near = beaconReachIn(now().build, now().edit_data!, { name: 'beacon', position: { x: 5.5, y: 1.5 } });
    expect(reach_at_near?.reaches).toEqual([1]);
    await clickPicture(now(), [5.5, 1.5]);
    await waitFor(() => expect(savedBuild().entities.some(e => e.entity_number === 4)).toBe(true), SLOW);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);

    await selectEntity(now, 4);
    expect(settingsEl().querySelector('[data-beacon-reaches]')?.textContent).toContain('Machines in range (1)');
    expect(settingsEl().querySelector('[data-beacon-reaches]')?.textContent).not.toMatch(/chest|inserter/i);
    await pickInDialog(inSettings().getByRole('button', { name: 'Fill all slots' }), /Speed module 3/i);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    const placed_paste = buildFromPaste([
        { entity_number: 1, name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 }, recipe: 'iron-gear-wheel' },
        { entity_number: 2, name: 'steel-chest', position: { x: 3.5, y: 3.5 } },
        { entity_number: 3, name: 'stack-inserter', position: { x: 3.5, y: 2.5 }, direction: 0 },
        { entity_number: 4, name: 'beacon', position: { x: 5.5, y: 1.5 }, items: bpItem('speed-module-3', 1, [{ slot: 0 }, { slot: 1 }]) },
    ]);
    expect(readBuild(savedBuild()).build.speeds).toEqual(readBuild(placed_paste).build.speeds);
    expect(readBuild(savedBuild()).build.machines[0].crafting_speed).toBeGreaterThan(machine_speed_base);

    // Machines in range link focuses #layout-settings and selects the machine
    await click(within(settingsEl().querySelector('[data-beacon-reaches]')!).getByRole('button', { name: /Machine 1/i }));
    await waitFor(() => expect(now().selected?.entity_number).toBe(1), SLOW);
    expect(document.activeElement).toBe(settingsEl());

    // Zero extra layout-read queries on camera pan
    const reads_before_pan = layout_read_count;
    await act(async () => {
        now().setCamera({ x: 100, y: 50, zoom: 1.5 });
        now().setCamera({ x: 120, y: 70, zoom: 1.6 });
    });
    expect(layout_read_count).toBe(reads_before_pan);

    // Diagram mode is read-only
    await clickView('Diagram');
    await selectEntity(now, 4);
    expect(inSettings().getByRole('button', { name: 'Fill all slots' })).toHaveProperty('disabled', true);
    await clickView('Layout');

    // Move beacon out of range (to x = 15.5) via the toolbar Move tool -> reaches nothing, speed returns to base, matches paste
    const reach_at_far = beaconReachIn(now().build, now().edit_data!, { name: 'beacon', position: { x: 15.5, y: 1.5 } }, new Set([4]));
    expect(reach_at_far?.reaches).toEqual([]);
    await selectEntity(now, 4);
    await click(within(document.querySelector('[data-layout-editor]')!).getByRole('button', { name: /^Move$/ }));
    expect(now().tool).toBe('move');
    await clickPicture(now(), [15.5, 1.5]);
    await waitFor(() => expect(savedEntity(4).position).toEqual({ x: 15.5, y: 1.5 }), SLOW);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(settingsEl().querySelector('[data-beacon-reaches]')?.textContent).toContain('Machines in range (0)');
    expect(readBuild(savedBuild()).build.machines[0].crafting_speed).toBe(machine_speed_base);
    const moved_paste = buildFromPaste([
        { entity_number: 1, name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 }, recipe: 'iron-gear-wheel' },
        { entity_number: 2, name: 'steel-chest', position: { x: 3.5, y: 3.5 } },
        { entity_number: 3, name: 'stack-inserter', position: { x: 3.5, y: 2.5 }, direction: 0 },
        { entity_number: 4, name: 'beacon', position: { x: 15.5, y: 1.5 }, items: bpItem('speed-module-3', 1, [{ slot: 0 }, { slot: 1 }]) },
    ]);
    expect(readBuild(savedBuild()).build.speeds).toEqual(readBuild(moved_paste).build.speeds);

    // Remove beacon via toolbar Remove button -> beacon gone, machine unaffected, matches paste
    await selectEntity(now, 4);
    await click(within(document.querySelector('[data-layout-editor]')!).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(savedBuild().entities.some(e => e.entity_number === 4)).toBe(false), SLOW);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(now().facts.reaches.has(4)).toBe(false);
    expect(readBuild(savedBuild()).build.machines[0].crafting_speed).toBe(machine_speed_base);
    const removed_paste = buildFromPaste([
        { entity_number: 1, name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 }, recipe: 'iron-gear-wheel' },
        { entity_number: 2, name: 'steel-chest', position: { x: 3.5, y: 3.5 } },
        { entity_number: 3, name: 'stack-inserter', position: { x: 3.5, y: 2.5 }, direction: 0 },
    ]);
    expect(readBuild(savedBuild()).build.speeds).toEqual(readBuild(removed_paste).build.speeds);
});

it('handles malformed blueprint_rest.items, zero-slot clear, and quality changes with duplicate requests', async () => {
    const start = buildFromPaste([
        {
            entity_number: 1,
            name: 'assembling-machine-3',
            position: { x: 1.5, y: 1.5 },
            recipe: 'iron-gear-wheel',
            items: [
                { id: { name: 'speed-module' }, items: { in_inventory: [{ inventory: 4, stack: 0 }] } },
                { id: { name: 'coal' }, items: { in_inventory: [{ inventory: 1, stack: 0.5 }] } },
            ],
        },
        {
            entity_number: 2,
            name: 'assembling-machine-1',
            position: { x: 6.5, y: 1.5 },
            recipe: 'iron-gear-wheel',
            items: [{ id: { name: 'speed-module' }, items: { in_inventory: [{ inventory: 4, stack: 0 }] } }],
        },
        {
            entity_number: 3,
            name: 'assembling-machine-2',
            position: { x: 11.5, y: 1.5 },
            recipe: 'iron-gear-wheel',
            items: [
                { id: { name: 'productivity-module' }, items: { in_inventory: [{ inventory: 4, stack: 0 }, { inventory: 4, stack: 1 }] } },
                { id: { name: 'speed-module-3' }, items: { in_inventory: [{ inventory: 4, stack: 1, count: 1 }] } },
            ],
        },
    ]);
    const now = await openBuild(start);

    // 1. Raw blueprint_rest.items disables edits and preserves both speed-module and coal
    await selectEntity(now, 1);
    await openTab('Effects');
    expect(settingsEl().querySelector('[data-raw-blueprint-items]')).not.toBeNull();
    expect(inSettings().getByRole('button', { name: 'Fill all slots' })).toHaveProperty('disabled', true);
    expect((savedEntity(1).blueprint_rest as Record<string, unknown>).items).toHaveLength(2);

    // 2. Zero-slot assembling-machine-1 removes its extra stored speed-module cleanly via its Remove button
    await selectEntity(now, 2);
    await openTab('Effects');
    await click(inSettings().getByRole('button', { name: 'Remove module slot 1' }));
    await waitFor(() => expect(savedEntity(2)).not.toHaveProperty('modules'), SLOW);

    // 3. Full assembling-machine-2 with duplicate request on real slot 2 shows unusual notice + reader own_modules + slot-multiple note and allows changing quality to Rare
    await selectEntity(now, 3);
    await openTab('Effects');
    expect(settingsEl().querySelector('[data-unusual-module-notice]')?.textContent).toContain('This entity has unusual module requests.');
    expect(settingsEl().querySelector('[data-clock-counts-modules]')?.textContent).toMatch(/The clock counts:\s*2 × Productivity module/i);
    expect(settingsEl().querySelector('[data-slot-multiple]')?.textContent).toContain('Speed module 3');
    await openTab('General');
    await chooseSelectOption(inSettings(), 'Machine quality', /Rare/);
    await waitFor(() => expect(savedEntity(3).quality).toBe('rare'), SLOW);
});

it('removes an extra stored module without touching a separately listed out-of-range request until its own Remove', async () => {
    const start = buildFromPaste([
        {
            entity_number: 1,
            name: 'assembling-machine-2',
            position: { x: 1.5, y: 1.5 },
            recipe: 'iron-gear-wheel',
            items: [
                { id: { name: 'speed-module-3' }, items: { in_inventory: [{ inventory: 4, stack: 2, count: 1 }] } },
                { id: { name: 'productivity-module-3' }, items: { in_inventory: [{ inventory: 4, stack: 2, count: 1 }] } },
            ],
        },
    ]);
    const now = await openBuild(start);
    const original = structuredClone(savedEntity(1));
    await selectEntity(now, 1);
    await openTab('Effects');

    // Extra stored module and out-of-range request are two separate lines, each with Remove
    await click(inSettings().getByRole('button', { name: 'Remove module slot 3' }));
    await waitFor(() => expect(savedEntity(1)).not.toHaveProperty('modules'), SLOW);
    expect(savedEntity(1).item_requests).toEqual(original.item_requests);
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(readBuild(savedBuild()).build.machines[0].crafting_speed).toBe(0.6375);
    expect(readBuild(savedBuild()).build.machines[0].productivity).toBe(10);

    // Undo restores both entries
    await act(async () => { now().undo(); });
    await waitFor(() => expect(savedEntity(1)).toEqual(original), SLOW);

    // Removing the request separately keeps the extra stored speed module
    await click(inSettings().getByRole('button', { name: /Remove request Productivity module 3/i }));
    await waitFor(() => expect(savedEntity(1)).not.toHaveProperty('item_requests'), SLOW);
    expect(savedEntity(1).modules).toEqual(original.modules);
});

it('clears and fills colliding module slots cleanly in one Undo step matching paste, and highlights beacons only for receivers', async () => {
    const start = buildFromPaste([
        {
            entity_number: 1,
            name: 'assembling-machine-3',
            position: { x: 1.5, y: 1.5 },
            recipe: 'iron-gear-wheel',
            items: [
                { id: { name: 'speed-module-3' }, items: { in_inventory: [{ inventory: 4, stack: 0, count: 1 }] } },
                { id: { name: 'productivity-module-3' }, items: { in_inventory: [{ inventory: 4, stack: 0, count: 1 }] } },
            ],
        },
        { entity_number: 2, name: 'steel-chest', position: { x: 3.5, y: 3.5 } },
        { entity_number: 3, name: 'beacon', position: { x: 5.5, y: 1.5 } },
        { entity_number: 4, name: 'rocket-silo', position: { x: 13.5, y: 4.5 } },
    ]);
    const now = await openBuild(start);
    const original_machine = structuredClone(savedEntity(1));

    // Steel chest gets NO beacon highlight; rocket silo still DOES
    const beaconLayerOf = (editor: Editor) =>
        EDITOR_PARTS.flatMap(part => part.layers ?? []).find(layer => layer.key === 'beacon-reach')!.layerOf(editor);
    await selectEntity(now, 2);
    expect(beaconLayerOf(now())).toBeNull();
    await selectEntity(now, 4);
    expect(beaconLayerOf(now())).not.toBeNull();

    // Colliding slot 1 names both modules
    await selectEntity(now, 1);
    await openTab('Effects');
    const multiple_note = settingsEl().querySelector('[data-slot-multiple]')?.textContent ?? '';
    expect(multiple_note).toContain('Holds more than one module:');
    expect(multiple_note).toContain('Speed module 3');
    expect(multiple_note).toContain('Productivity module 3');

    // Clear once removes BOTH the stored module and the colliding request, leaving slot 1 empty
    await click(inSettings().getByRole('button', { name: 'Clear Module slot 1' }));
    await waitFor(() => expect(savedEntity(1)).not.toHaveProperty('modules'), SLOW);
    expect(savedEntity(1)).not.toHaveProperty('item_requests');
    expect(settingsEl().querySelector('[data-unusual-module-notice]')).toBeNull();
    expect(settingsEl().querySelector('[data-unusual-module-requests]')).toBeNull();
    expect((inSettings().getByRole('button', { name: 'Module slot 1' }) as HTMLTextAreaElement).value).toBe('');
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(readBuild(savedBuild()).build.machines[0].crafting_speed).toBe(1.25);

    // One Undo restores the exact original colliding record
    await act(async () => { now().undo(); });
    await waitFor(() => expect(savedEntity(1)).toEqual(original_machine), SLOW);

    // Fill all slots replaces both colliding entries in one Undo step and matches a fresh 4-speed paste (3.75x, 0%)
    await pickInDialog(inSettings().getByRole('button', { name: 'Fill all slots' }), /Speed module 3/i);
    await waitFor(() => expect(savedEntity(1).modules).toEqual([
        { name: 'speed-module-3' },
        { name: 'speed-module-3' },
        { name: 'speed-module-3' },
        { name: 'speed-module-3' },
    ]), SLOW);
    expect(savedEntity(1)).not.toHaveProperty('item_requests');
    const filled_paste = buildFromPaste([
        { entity_number: 1, name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 }, recipe: 'iron-gear-wheel', items: bpItem('speed-module-3', 4, [{ slot: 0 }, { slot: 1 }, { slot: 2 }, { slot: 3 }]) },
        { entity_number: 2, name: 'steel-chest', position: { x: 3.5, y: 3.5 } },
        { entity_number: 3, name: 'beacon', position: { x: 5.5, y: 1.5 } },
        { entity_number: 4, name: 'rocket-silo', position: { x: 13.5, y: 4.5 } },
    ]);
    expect(readBuild(savedBuild()).build.speeds).toEqual(readBuild(filled_paste).build.speeds);
    expect(readBuild(savedBuild()).build.machines[0].crafting_speed).toBe(3.75);
    expect(readBuild(savedBuild()).build.machines[0].productivity).toBe(0);

    // One Undo restores the exact original colliding record
    await act(async () => { now().undo(); });
    await waitFor(() => expect(savedEntity(1)).toEqual(original_machine), SLOW);
});
