// @vitest-environment happy-dom
// An inserter's kind and quality through the page: a build file opened, edited in the List row or the edit dialog, and saved
// again. A field left on Automatic stays out of the saved file (other-inserters P8).
import { act, fireEvent, render, within } from '@testing-library/react';
import { ConfigSchema } from 'clock-generator/browser';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import factorioData from '../../clock-generator/resources/data-filtered.json?raw';
import { MessageProvider } from './components/Messages';
import './test/mockBuildPanels';
import { straightTurboPickup } from './test/straightTurboPickup';
import { parseFormConfig } from './worker/formConfig';
import type { EngineQuery, WorkerRequest, WorkerResponse } from './worker/types';
import App from './App';

// File tests use the worker's own parse; Build check tests also send coverage and validation to the real worker.
let buildWorker: ((request: WorkerRequest) => Promise<WorkerResponse>) | undefined;
const coverageReplies = new Map<string, Promise<WorkerResponse>>();
let nextCoverageRequest = 0;
const validateBuild = vi.fn(async (request: Extract<WorkerRequest, { type: 'validate' }>) => buildWorker!(request));
const planBuild = vi.fn<(request: Extract<WorkerRequest, { type: 'plan' }>) => void>();
vi.mock('./worker/coreClient', () => ({ generationCore: () => Promise.resolve({ module: 'test' }) }));
vi.mock('./components/ResultsWorkspace', () => ({ ResultsWorkspace: () => null }));
vi.mock('./worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        if (query.kind === 'config-file') {
            const read = parseFormConfig(ConfigSchema, query.config);
            if (!read.success) throw read.error;
            return read.data;
        }
        if (query.kind === 'saved-config') {
            const { format: _format, ...form } = query.config as Record<string, unknown>;
            void _format;
            return { problem: null, form };
        }
        if (query.kind === 'lookups') {
            return { recipeNames: ['iron-gear-wheel'], hiddenRecipes: [], itemNames: ['iron-plate', 'iron-gear-wheel'], resourceNames: [],
                names: { item: { 'fast-inserter': 'Fast inserter', 'stack-inserter': 'Stack inserter', 'bulk-inserter': 'Bulk inserter',
                    inserter: 'Inserter', 'long-handed-inserter': 'Long-handed inserter', 'turbo-transport-belt': 'Turbo transport belt' }, recipe: {} },
                recipes: new Map([['iron-gear-wheel', { ingredients: ['iron-plate'], results: ['iron-gear-wheel'] }]]),
                craftingMachines: { machines: [], recipeCategories: {} } };
        }
        if (query.kind === 'inserter-coverage' && buildWorker) {
            const key = JSON.stringify(query);
            let reply = coverageReplies.get(key);
            if (!reply) {
                reply = buildWorker({ type: 'query', requestId: --nextCoverageRequest, query });
                coverageReplies.set(key, reply);
            }
            const response = await reply;
            if (response.type === 'answer') return response.answer;
            throw new Error(response.type === 'query-failed' ? response.message : response.type);
        }
        return new Promise(() => {});
    },
    createSimulationWorker: () => {
        const worker = {
            onmessage: null as null | ((event: { data: WorkerResponse }) => void), onerror: null, terminate() {},
            postMessage(message: WorkerRequest) {
                if (message.type === 'initialize') queueMicrotask(() => worker.onmessage?.({ data: { type: 'initialized' } }));
                if (message.type === 'validate' && buildWorker) {
                    void validateBuild(message).then(data => worker.onmessage?.({ data }));
                }
                if (message.type === 'plan') planBuild(message);
            },
        };
        return worker;
    },
    loadFactorioData: () => Promise.resolve('{}'),
}));
vi.mock('./utils/resultsStore', () => ({
    openResultsStore: async () => ({ entries: () => [], put: async () => {}, setPick: async () => {} }),
    readShownMarker: () => null, writeShownMarker: () => {},
}));

/** A gear assembler fed from a chest by inserter 1 and emptied into a chest by inserter 2; neither inserter states its kind or quality */
const FILE = {
    format: 1, setpoint: { item: 'iron-gear-wheel', items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: 'iron-gear-wheel', prototype: 'assembling-machine-3', crafting_speed: 1.25, productivity: 0 }],
    belts: [],
    inserters: [
        { id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 } },
        { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 } },
    ],
    chests: [
        { id: 1, type: 'infinity-chest', item_filter: [{ item_name: 'iron-plate', request_count: 100 }] },
        { id: 2, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true },
    ],
};
type SavedInserter = { id: number; prototype?: string; quality?: string; stack_size?: number };

let blobs: Blob[];
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    blobs = [];
    // the saved file's text; URL itself stays, for the pictures the page loads
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => { blobs.push(blob as Blob); return 'blob:saved'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    localStorage.clear();
    sessionStorage.clear();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const row = (id: number) => document.getElementById(`entity-inserter-${id}`)!;
const details = (id: number) => within(row(id)).getByLabelText(`Entity details for Inserter ${id}`);
const header = () => within(document.querySelector('header')!);
const buildPanel = () => within(document.querySelector<HTMLElement>('[data-build-anchor="build"]')!);
const showView = (name: string) => fireEvent.click(buildPanel().getByLabelText(name));
const click = (element: Element) => act(async () => { fireEvent.click(element); });
const openMenu = () => document.querySelector<HTMLElement>('[role="menu"]')!;
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** Opens a build file through the page's file input and shows the List view. */
async function opened(file: object = FILE) {
    const { container } = render(<MessageProvider><App /></MessageProvider>);
    await act(async () => {});
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    await act(async () => { fireEvent.change(input!, { target: { files: [new File([JSON.stringify(file)], 'build.json')] } }); });
    showView('List view');
    expect(details(2)).toBeDefined();
}

async function chooseMenuItem(name: string) {
    fireEvent.click(header().getByLabelText('More options'));
    await click(within(openMenu()).getByText(name));
    await advance(200);
}

/** Save configuration file, read back */
async function saved(): Promise<SavedInserter[]> {
    const previousCount = blobs.length;
    await chooseMenuItem('Save configuration file');
    expect(blobs.length).toBeGreaterThan(previousCount);
    return (JSON.parse(await blobs.at(-1)!.text()) as { inserters: SavedInserter[] }).inserters;
}
function pick(editor: HTMLElement, name: string, choice: string) {
    const select = within(editor).getByLabelText(name, { selector: '[role="combobox"]' });
    fireEvent.mouseDown(select, { button: 0 });
    const list = document.getElementById(select.getAttribute('aria-controls')!)!;
    return click(within(list).getByText(choice));
}
async function openInserterDialog(id: number) {
    const diagram = buildPanel().getByLabelText('Diagram beta view');
    if (diagram.getAttribute('aria-pressed') !== 'true') fireEvent.click(diagram);
    const node = document.querySelector(`.react-flow__node[data-id="inserter-${id}"]`);
    expect(node).not.toBeNull();
    fireEvent.click(node!);
    return within(document.querySelector<HTMLElement>('[data-edits-build]')!).getByRole('dialog', { name: `Inserter ${id}` });
}
async function saveDialog(dialog: HTMLElement, id: number) {
    await click(within(dialog).getByText('Save', { selector: 'button' }));
    await advance(200);
    const editor = document.querySelector<HTMLElement>('[data-edits-build]');
    expect(editor && within(editor).queryByRole('dialog', { name: `Inserter ${id}` })).toBeNull();
}
// The icon's name and its quality pip. The page's game pictures do not load in the test page and hide themselves once
// their load fails, so the asset is read from the name the icon gives it (InserterKindPicker.test reads the asset itself)
const iconOf = (icon: Element) => [icon.getAttribute('aria-label'), ...[...icon.querySelectorAll('img')].map(img => img.getAttribute('src')).filter(src => src?.includes('/badge-'))];
const rowIcon = (id: number) => iconOf(row(id).querySelector('[role="img"]')!);
const assetOf = (kind: string, grade: string) => [`${kind}, ${grade[0].toUpperCase()}${grade.slice(1)} quality`, `/images/inserter-preview/badge-${grade}.png`];
const keysOf = (row: SavedInserter) => ({ prototype: 'prototype' in row, quality: 'quality' in row });

// each case drives the whole page; under the full suite's load one takes several seconds
describe('a build file whose inserters omit kind and quality', { timeout: 20_000 }, () => {
    it('saves them omitted after an unrelated edit', async () => {
        await opened();
        fireEvent.click(details(2));
        fireEvent.click(within(row(2)).getByRole('checkbox', { name: 'Override stack size, Inserter 2' }));
        const rows = await saved();
        expect(rows.map(keysOf)).toEqual([{ prototype: false, quality: false }, { prototype: false, quality: false }]);
        expect(rows[1].stack_size).toBe(16);
    });

    it.each([
        { choice: ['Type, Inserter 2', 'Fast inserter'], saved: { prototype: 'fast-inserter' }, icon: assetOf('Fast inserter', 'legendary') },
        { choice: ['Quality, Inserter 2', 'Rare'], saved: { quality: 'rare' }, icon: assetOf('Stack inserter', 'rare') },
    ])('in the List row, saves $saved with the other field still omitted', async ({ choice, saved: expected, icon }) => {
        await opened();
        fireEvent.click(details(2));
        await pick(row(2), choice[0], choice[1]);
        expect(rowIcon(2)).toEqual(icon);
        const rows = await saved();
        expect(rows[1]).toStrictEqual({ ...rows[1], ...expected });
        expect(keysOf(rows[1])).toEqual({ prototype: 'prototype' in expected, quality: 'quality' in expected });
        expect(keysOf(rows[0])).toEqual({ prototype: false, quality: false });
    });

    it.each([
        { choice: ['Type, Inserter 2', 'Fast inserter'], saved: { prototype: 'fast-inserter' }, icon: assetOf('Fast inserter', 'legendary') },
        { choice: ['Quality, Inserter 2', 'Rare'], saved: { quality: 'rare' }, icon: assetOf('Stack inserter', 'rare') },
    ])('in the edit dialog with Save, saves $saved with the other field still omitted', async ({ choice, saved: expected, icon }) => {
        await opened();
        const dialog = await openInserterDialog(2);
        await pick(dialog, choice[0], choice[1]);
        expect(iconOf(document.getElementById('entity-edit-bar')!.querySelector('[role="img"]')!)).toEqual(icon);
        await saveDialog(dialog, 2);
        showView('List view');
        expect(rowIcon(2)).toEqual(icon);
        const rows = await saved();
        expect(rows[1]).toStrictEqual({ ...rows[1], ...expected });
        expect(keysOf(rows[1])).toEqual({ prototype: 'prototype' in expected, quality: 'quality' in expected });
    });

    it('saves an explicit pair, and omits both again after a return to Automatic', async () => {
        await opened();
        fireEvent.click(details(2));
        await pick(row(2), 'Type, Inserter 2', 'Bulk inserter');
        await pick(row(2), 'Quality, Inserter 2', 'Epic');
        expect((await saved())[1]).toMatchObject({ prototype: 'bulk-inserter', quality: 'epic' });
        await pick(row(2), 'Type, Inserter 2', 'Automatic');
        await pick(row(2), 'Quality, Inserter 2', 'Automatic');
        expect(keysOf((await saved())[1])).toEqual({ prototype: false, quality: false });
    });
});

describe('the Build check after an inserter edit', { timeout: 20_000 }, () => {
    beforeAll(async () => {
        const { coreAssets } = await import('./test/coreWasm');
        const responses = new Map<number | undefined, WorkerResponse>();
        const port = {
            postMessage: (response: WorkerResponse) => responses.set('requestId' in response ? response.requestId : undefined, response),
            onmessage: null as null | ((event: { data: WorkerRequest }) => Promise<void>),
        };
        vi.stubGlobal('self', port);
        try {
            await import('./worker/simulation.worker');
        } finally {
            vi.unstubAllGlobals();
        }
        buildWorker = async data => {
            const key = 'requestId' in data ? data.requestId : undefined;
            await port.onmessage!({ data });
            const response = responses.get(key);
            if (!response) throw new Error(`No worker response for ${data.type}`);
            responses.delete(key);
            return response;
        };
        expect(await buildWorker({ type: 'initialize', factorioData, core: coreAssets })).toEqual({ type: 'initialized' });
    });
    afterAll(() => { buildWorker = undefined; coverageReplies.clear(); });
    beforeEach(() => {
        validateBuild.mockClear();
        planBuild.mockClear();
    });

    const type = 'Type, Inserter 1';
    const quality = 'Quality, Inserter 1';
    const override = 'Override stack size, Inserter 1';
    const refusal = /picking up from a belt with an epic long-handed-inserter \(hand 4, belt stack 4, turbo-transport-belt\) is not supported yet/;
    const advisory = 'Belt pickup not tested';
    const buildCheck = () => document.getElementById('build-validation');
    const issue = (name: string | RegExp) => {
        const panel = buildCheck();
        return panel && within(panel).queryByRole('group', { name });
    };

    describe.each(['List edit', 'dialog Save'] as const)('%s', editor => {
        async function openEditor() {
            if (editor === 'dialog Save') {
                const dialog = await openInserterDialog(1);
                return { fields: dialog, commit: () => saveDialog(dialog, 1) };
            }
            const fields = row(1);
            if (!within(fields).queryByLabelText(type, { selector: '[role="combobox"]' })) fireEvent.click(details(1));
            return { fields, commit: () => advance(200) };
        }

        async function checkPasses() {
            await chooseMenuItem('Check only');
            expect(header().getByText('Check passed')).toBeDefined();
        }

        it('shows and clears the Epic long-handed pickup refusal and blocks Generate while it is present', async () => {
            await opened({ format: 1, ...straightTurboPickup(1) });
            const { fields, commit } = await openEditor();
            await pick(fields, type, 'Long-handed inserter');
            await pick(fields, quality, 'Epic');
            await commit();

            expect(issue(refusal)).not.toBeNull();
            expect(within(buildCheck()!).getByText('1 error')).toBeDefined();
            await click(header().getByText('Generate', { selector: 'button' }));
            expect(validateBuild).not.toHaveBeenCalled();
            expect(planBuild).not.toHaveBeenCalled();

            const reset = await openEditor();
            await pick(reset.fields, type, 'Automatic');
            await pick(reset.fields, quality, 'Automatic');
            await reset.commit();
            expect(issue(refusal)).toBeNull();
            await checkPasses();
            const feeder = validateBuild.mock.lastCall![0].config.inserters[0];
            expect([feeder.prototype, feeder.quality, feeder.stack_size]).toEqual([undefined, undefined, undefined]);
        });

        it('shows and clears the Normal bulk pickup advisory and permits Check with it present', async () => {
            await opened({ format: 1, ...straightTurboPickup(2) });
            const { fields, commit } = await openEditor();
            await pick(fields, type, 'Bulk inserter');
            await pick(fields, quality, 'Normal');
            fireEvent.click(within(fields).getByRole('checkbox', { name: override }));
            const hand = within(fields).getByRole('textbox', { name: 'Stack size' });
            fireEvent.change(hand, { target: { value: '11' } });
            fireEvent.blur(hand);
            await commit();

            expect(within(issue(advisory)!).getByRole('button', { name: 'Details' })).toBeDefined();
            expect(within(buildCheck()!).getByText('1 advisory')).toBeDefined();
            await checkPasses();
            expect(validateBuild.mock.lastCall![0].config.inserters[0]).toMatchObject({ prototype: 'bulk-inserter', quality: 'normal', stack_size: 11 });
            expect(issue(advisory)).not.toBeNull();

            const reset = await openEditor();
            await click(within(reset.fields).getByRole('checkbox', { name: override }));
            await reset.commit();
            expect(issue(advisory)).toBeNull();
            await checkPasses();
            const feeder = validateBuild.mock.lastCall![0].config.inserters[0];
            expect([feeder.prototype, feeder.quality, feeder.stack_size]).toEqual(['bulk-inserter', 'normal', undefined]);
        });
    });
});
