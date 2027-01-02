// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { EnableControlMode, itemRef, type SetpointRate } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import { EDITOR_PARTS, useEditor, type Editor, type EditorPart } from '@/features/layout-editor';
import { pageWidth } from '@/test/fixtures';
import { cableLayout, layoutBuildOfEntities, recordIn, seedLayoutBuild, seedLayoutBuilds, withRecord } from '@/test/layoutBuild';
import { pointerHits } from '@/test/pointerHits';
import { startWorker } from '@/test/simulationWorker';
import { buildKey, LIBRARY_KEY, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import { ELEMENT_IDS } from '@/utils/firstProblem';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 30_000 });
const SLOW = { timeout: 10_000 };

const { build: cableBuild, factorio_data, inputs: cable_inputs } = cableLayout(engine);

const at = (entity_number: number, name: string, x: number, y: number, fields: object = {}) => ({
    entity_number, name, position: { x, y }, ...fields,
});
const supply = (item: string) => ({
    infinity_settings: { filters: [{ index: 1, name: item, quality: 'normal', count: 100, mode: 'at-least' }] },
});
const sink = { infinity_settings: { filters: [], remove_unfiltered_items: true } };

/** Single-machine chest-to-chest gear Layout build whose crafting speed gives a fractional max (121.33/s -> "Use 121/s"). */
const gear_base: LayoutBuild = layoutBuildOfEntities(
    engine,
    factorio_data,
    cable_inputs.research,
    [
        at(1, 'infinity-chest', 0.5, 0.5, supply('iron-plate')),
        at(2, 'bulk-inserter', 1.5, 0.5, { direction: 12 }),
        at(3, 'assembling-machine-3', 3.5, 0.5, { recipe: 'iron-gear-wheel' }),
        at(4, 'bulk-inserter', 5.5, 0.5, { direction: 12 }),
        at(5, 'infinity-chest', 6.5, 0.5, sink),
    ],
    { item: itemRef('iron-gear-wheel'), items_per_second: 10, copies: 1 },
);
const gearFast = (items_per_second: SetpointRate): LayoutBuild => {
    const fast = withRecord(gear_base, 3, { overrides: { crafting_speed: 60.665 } });
    return { ...fast, setpoint: { ...fast.setpoint, items_per_second } };
};

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
let queryGate: ((query: EngineQuery) => Promise<void>) | null = null;

async function queryWorker(query: EngineQuery): Promise<unknown> {
    if (queryGate) await queryGate(query);
    const response = await worker({ type: 'query', requestId: 1, query: structuredClone(query) });
    if (response.type !== 'answer') throw new Error((response as { message: string }).message);
    return structuredClone(response.answer);
}

const own_parts = EDITOR_PARTS.length;
let seen_editor: Editor | null = null;

vi.mock('@/utils/previewBuild', () => ({ IS_PREVIEW_BUILD: false }));
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: (query: EngineQuery) => queryWorker(query),
    createSimulationWorker: () => {
        const port = {
            onmessage: null as null | ((event: { data: WorkerResponse }) => void),
            onerror: null,
            terminate() {},
            postMessage(message: WorkerRequest) {
                if (message.type === 'initialize') queueMicrotask(() => port.onmessage?.({ data: { type: 'initialized' } }));
                else if (message.type === 'validate') void worker(message).then(data => port.onmessage?.({ data }));
            },
        };
        return port;
    },
    loadFactorioData: async () => '{}',
}));
vi.mock('./pageResults', () => ({
    page_results: {
        open: async () => ({ entries: () => [], put: async () => {}, updateMatching: async () => false, setPick: async () => {} }),
        readShownMarker: () => null,
        writeShownMarker: () => {},
    },
}));

const blobs: Blob[] = [];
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
    pageWidth(1280);
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/');
    queryGate = null;
    seen_editor = null;
    blobs.length = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { blobs.push(blob as Blob); return 'blob:saved'; });
    vi.stubGlobal('fetch', () => new Promise(() => {}));
});

afterEach(() => {
    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    pageWidth(1024);
});

const click = (element: Element) => act(async () => { fireEvent.click(element); });
const header = () => within(document.querySelector('header')!);
const inLayout = () => within(document.querySelector<HTMLElement>('[data-layout-editor]')!);
const inSettings = () => within(document.getElementById('layout-settings')!);
const savedBuild = (id = sessionStorage.getItem(TAB_BUILD_KEY)!) => JSON.parse(localStorage.getItem(buildKey(id))!) as LayoutBuild;

async function openLayoutPage(): Promise<() => Editor> {
    seen_editor = null;
    function Probe() { seen_editor = useEditor(); return null; }
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
    (EDITOR_PARTS as EditorPart[]).push({ key: 'probe', overlays: [{ key: 'probe', content: Probe }] } as EditorPart);
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => {
        expect(seen_editor?.facts.read_state).toBe('current');
        expect(document.getElementById(ELEMENT_IDS.targetRate)).not.toBeNull();
    }, SLOW);
    return () => seen_editor!;
}

describe('enable rule draft opened from the Layout view', () => {
    it('keeps the edited rule through a returning layout-read and asks before discarding it', async () => {
        seedLayoutBuild(gear_base);
        const now = await openLayoutPage();

        // Hold the next layout-read so it returns while the enable-rule modal has unsaved edits.
        let releaseRead!: () => void;
        let read_held = false;
        queryGate = async query => {
            if (query.kind === 'layout-read' && !read_held) {
                read_held = true;
                await new Promise<void>(resolve => { releaseRead = resolve; });
            }
        };

        // Trigger a background layout-read via a setpoint change, then immediately select inserter 2 and open Enabled override.
        const rate = screen.getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' });
        await act(async () => { fireEvent.change(rate, { target: { value: '2' } }); });
        await waitFor(() => expect(read_held).toBe(true), SLOW);

        await act(async () => { now().select([2]); });
        await click(inSettings().getByRole('button', { name: /Enabled: Automatic/ }));
        const dialog = await screen.findByRole('dialog', { name: /Enabled override/ }, SLOW);

        // Edit the rule in the dialog while the layout-read is still in flight.
        await click(within(dialog).getByLabelText(/Always on/));
        expect(within(dialog).getByLabelText<HTMLInputElement>(/Always on/).checked).toBe(true);

        // Release the layout-read: the open draft must stay intact.
        await act(async () => { releaseRead(); });
        await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
        expect(within(dialog).getByLabelText<HTMLInputElement>(/Always on/).checked).toBe(true);

        // Closing via the close button asks before discarding the unsaved draft; Keep editing preserves it.
        await click(within(dialog).getByRole('button', { name: 'Close' }));
        const confirm = await screen.findByRole('dialog', { name: /Discard changes to .*rule\?/ }, SLOW);
        await click(within(confirm).getByRole('button', { name: 'Keep editing' }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: /Discard changes/ })).toBeNull(), SLOW);
        expect(within(dialog).getByLabelText<HTMLInputElement>(/Always on/).checked).toBe(true);

        // Save persists the edited rule into the Layout build.
        await click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(inSettings().getByRole('button', { name: /Enabled: Always on/ })).toBeTruthy(), SLOW);
        expect(recordIn(savedBuild(), 2).overrides?.enable_control).toEqual({ mode: EnableControlMode.ALWAYS });
    });
});

describe('Layout Undo of setpoint fractions, highest rounded offer, and typing after Undo', () => {
    const offer = () => screen.findByRole('button', { name: 'Use 121/s' }, SLOW);
    const rateField = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' });
    const layoutUndo = () => click(inLayout().getByRole('button', { name: 'Undo' }));

    it('brings back the fraction that stood there before Use 121/s', async () => {
        seedLayoutBuild(gearFast({ numerator: 2000, denominator: 7 }));
        await openLayoutPage();
        const field = rateField();
        expect(field.value).toBe('2000/7');

        await click(await offer());
        expect(field.value).toBe('121');
        expect(savedBuild().setpoint.items_per_second).toBe(121);

        await layoutUndo();
        expect(field.value).toBe('2000/7');
        expect(savedBuild().setpoint.items_per_second).toEqual({ numerator: 2000, denominator: 7 });
        expect(await offer()).toBeDefined();
    });

    it.each([['500', '500'], ['2000/14', '1000/7']])('brings back %s, typed just before Use 121/s without leaving the field, as %s', async (typed, restored) => {
        seedLayoutBuild(gearFast(300));
        await openLayoutPage();
        const field = rateField();
        await offer();

        act(() => field.focus());
        await act(async () => { fireEvent.change(field, { target: { value: typed } }); });
        await click(await offer());
        expect(field.value).toBe('121');
        expect(document.activeElement).toBe(field);

        await layoutUndo();
        expect(field.value).toBe(restored);
    });

    it('keeps what is typed right after Use 121/s as a step of its own', async () => {
        seedLayoutBuild(gearFast(300));
        await openLayoutPage();
        const field = rateField();

        await click(await offer());
        expect(field.value).toBe('121');

        await act(async () => { fireEvent.change(field, { target: { value: '12' } }); });
        expect(field.value).toBe('12');

        await layoutUndo();
        expect(field.value).toBe('121');
    });

    it('keeps what is typed right after Undo as a step of its own without joining the earlier edit', async () => {
        seedLayoutBuild(gearFast(10));
        await openLayoutPage();
        const field = rateField();

        act(() => field.focus());
        await act(async () => { fireEvent.change(field, { target: { value: '20' } }); });
        await act(async () => { fireEvent.blur(field); });
        await act(async () => { fireEvent.change(field, { target: { value: '30' } }); });

        await layoutUndo();
        expect(field.value).toBe('20');

        // Typing again right after Undo must not merge into the earlier 10 -> 20 step.
        await act(async () => { fireEvent.change(field, { target: { value: '25' } }); });
        expect(field.value).toBe('25');

        await layoutUndo();
        expect(field.value).toBe('20');

        await layoutUndo();
        expect(field.value).toBe('10');
    });
});

describe('Undo of Delete build on a Layout build', () => {
    it('brings the whole Layout build, its overrides, and its stored record back', async () => {
        const edited_gear = withRecord(gearFast(42), 2, { override_stack_size: 6 });
        const expected_json = JSON.stringify(edited_gear);
        seedLayoutBuilds([
            { id: 'gear-build', name: 'Gear line', build: edited_gear },
            { id: 'cable-build', name: 'Cable line', build: cableBuild(4) },
        ], 'gear-build');
        await openLayoutPage();

        await click(header().getByText('Gear line'));
        const menu = within(await waitFor(() => document.querySelector<HTMLElement>('[role="menu"]')!, SLOW));
        await click(menu.getByText('Delete build'));

        await waitFor(() => expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe('cable-build'), SLOW);
        expect(localStorage.getItem(buildKey('gear-build'))).toBeNull();

        const toast = document.querySelector<HTMLElement>('[data-message]')!;
        expect(toast).not.toBeNull();
        await click(within(toast).getByRole('button', { name: 'Undo' }));

        await waitFor(() => expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe('gear-build'), SLOW);
        await waitFor(() => expect(seen_editor?.facts.read_state).toBe('current'), SLOW);
        expect((document.getElementById(ELEMENT_IDS.targetRate) as HTMLInputElement).value).toBe('42');
        expect(JSON.parse(localStorage.getItem(buildKey('gear-build'))!)).toEqual(JSON.parse(expected_json));
        expect(recordIn(savedBuild('gear-build'), 2).override_stack_size).toBe(6);
        expect(recordIn(savedBuild('gear-build'), 3).overrides?.crafting_speed).toBe(60.665);
    });
});

describe('refused build kept with full storage', () => {
    it('keeps a refused build untouched byte for byte, opens a new id, and still downloads and removes it when storage is full', async () => {
        const { research, setpoint } = cableBuild(4);
        const draft = {
            format: 3,
            blueprint: { item: 'blueprint', entities: [{ entity_number: 1, name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 }, recipe: 'copper-cable' }] },
            setpoint,
            research,
            additions: { entities: { 1: { crafting_speed: 12.5 } } },
            numbers: { machines: { 1: 1 } },
        };
        const draft_text = `${JSON.stringify({ ...draft, name: 'Kabel' }, null, 3)}\n`;
        localStorage.setItem(LIBRARY_KEY, JSON.stringify({
            version: 1,
            builds: [{ id: 'draft', name: 'Old draft', item: null, createdAt: 1, openedAt: 100 }],
        }));
        localStorage.setItem(buildKey('draft'), draft_text);
        sessionStorage.setItem(TAB_BUILD_KEY, 'draft');

        const setItem = Storage.prototype.setItem;
        const quota = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
            if (this === localStorage) throw new DOMException('QuotaExceededError', 'QuotaExceededError');
            return setItem.call(this, key, value);
        });

        render(<MessageProvider><App /></MessageProvider>);
        await waitFor(() => expect(header().getByText('Paste from Factorio')).toBeTruthy(), SLOW);

        const open_id = sessionStorage.getItem(TAB_BUILD_KEY)!;
        expect(open_id).not.toBe('draft');
        expect(localStorage.getItem(buildKey('draft'))).toBe(draft_text);

        await click(header().getByText('Untitled build'));
        const menu = within(await waitFor(() => document.querySelector<HTMLElement>('[role="menu"]')!, SLOW));
        await click(menu.getByLabelText('Download Old draft'));
        expect(new Uint8Array(await blobs[0].arrayBuffer())).toEqual(new TextEncoder().encode(draft_text));
        expect(localStorage.getItem(buildKey('draft'))).toBe(draft_text);

        await click(header().getByText('Untitled build'));
        const menu_again = within(await waitFor(() => document.querySelector<HTMLElement>('[role="menu"]')!, SLOW));
        await click(menu_again.getByLabelText('Remove Old draft'));
        expect(localStorage.getItem(buildKey('draft'))).toBeNull();
        quota.mockRestore();
    });
});
