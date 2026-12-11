// @vitest-environment happy-dom
// An inserter's kind and quality through the page: a build file opened, edited in the List row or the edit dialog, and saved
// again. A field left on Automatic stays out of the saved file (other-inserters P8).
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { ConfigSchema } from 'clock-generator/browser';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import factorioData from '../../clock-generator/resources/data-filtered.json?raw';
import { MessageProvider } from './components/Messages';
import { straightTurboPickup } from './test/straightTurboPickup';
import { parseFormConfig } from './worker/formConfig';
import type { EngineQuery, WorkerRequest, WorkerResponse } from './worker/types';
import App from './App';

// File tests use the worker's own parse; Build check tests also send coverage and validation to the real worker.
let buildWorker: ((request: WorkerRequest) => Promise<WorkerResponse>) | undefined;
let nextCoverageRequest = 0;
const validateBuild = vi.fn(async (request: Extract<WorkerRequest, { type: 'validate' }>) => buildWorker!(request));
const planBuild = vi.fn<(request: Extract<WorkerRequest, { type: 'plan' }>) => void>();
vi.mock('./worker/coreClient', () => ({ generationCore: () => Promise.resolve({ module: 'test' }) }));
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
            const response = await buildWorker({ type: 'query', requestId: --nextCoverageRequest, query });
            if (response.type === 'answer') return response.answer;
            throw new Error(response.type === 'query-failed' ? response.message : response.type);
        }
        return new Promise(() => {});
    },
    createSimulationWorker: () => {
        const worker = {
            onmessage: null as null | ((event: { data: WorkerResponse }) => void), onerror: null, terminate() {},
            postMessage(message: WorkerRequest) {
                if (message.type === 'initialize') setTimeout(() => worker.onmessage?.({ data: { type: 'initialized' } }));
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
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    blobs = [];
    // the saved file's text; URL itself stays, for the pictures the page loads
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => { blobs.push(blob as Blob); return 'blob:saved'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    localStorage.clear();
    sessionStorage.clear();
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** Opens a build file through the page's file input and shows the List view. */
async function opened(file: object = FILE): Promise<UserEvent> {
    const { container } = render(<MessageProvider><App /></MessageProvider>);
    const user = userEvent.setup();
    const input = await waitFor(() => { const found = container.querySelector<HTMLInputElement>('input[type="file"]'); expect(found).not.toBeNull(); return found!; });
    fireEvent.change(input, { target: { files: [new File([JSON.stringify(file)], 'build.json')] } });
    await user.click(await screen.findByRole('button', { name: 'List view' }, { timeout: 5000 }));
    await screen.findByRole('button', { name: 'Entity details for Inserter 2' }, { timeout: 5000 });
    return user;
}
/** Save configuration file, read back */
async function saved(user: UserEvent): Promise<SavedInserter[]> {
    await user.click(screen.getAllByRole('button', { name: 'More options' })[0]);
    await user.click(screen.getByRole('menuitem', { name: 'Save configuration file' }));
    await waitFor(() => expect(blobs.length).toBeGreaterThan(0));
    return (JSON.parse(await blobs.at(-1)!.text()) as { inserters: SavedInserter[] }).inserters;
}
async function pick(user: UserEvent, name: string, choice: string) {
    await user.click(screen.getByRole('combobox', { name }));
    await user.click(within(screen.getByRole('listbox')).getByRole('option', { name: choice }));
}
async function openInserterDialog(user: UserEvent, id: number) {
    await user.click(screen.getByRole('button', { name: 'Diagram beta view' }));
    const node = (await screen.findByText(`Inserter ${id}`, { selector: '.react-flow__node *' })).closest('.react-flow__node');
    expect(node).not.toBeNull();
    fireEvent.click(node!);
    return screen.findByRole('dialog', { name: `Inserter ${id}` });
}
// The icon's name and its quality pip. The page's game pictures do not load in the test page and hide themselves once
// their load fails, so the asset is read from the name the icon gives it (InserterKindPicker.test reads the asset itself)
const iconOf = (icon: Element) => [icon.getAttribute('aria-label'), ...[...icon.querySelectorAll('img')].map(img => img.getAttribute('src')).filter(src => src?.includes('/badge-'))];
const rowIcon = (id: number) => iconOf(document.getElementById(`entity-inserter-${id}`)!.querySelector('[role="img"]')!);
const assetOf = (kind: string, grade: string) => [`${kind}, ${grade[0].toUpperCase()}${grade.slice(1)} quality`, `/images/inserter-preview/badge-${grade}.png`];
const keysOf = (row: SavedInserter) => ({ prototype: 'prototype' in row, quality: 'quality' in row });

// each case drives the whole page; under the full suite's load one takes several seconds
describe('a build file whose inserters omit kind and quality', { timeout: 20_000 }, () => {
    it('saves them omitted after an unrelated edit', async () => {
        const user = await opened();
        await user.click(screen.getByRole('button', { name: 'Entity details for Inserter 2' }));
        await user.click(screen.getByRole('checkbox', { name: 'Override stack size, Inserter 2' }));
        const rows = await saved(user);
        expect(rows.map(keysOf)).toEqual([{ prototype: false, quality: false }, { prototype: false, quality: false }]);
        expect(rows[1].stack_size).toBe(16);
    });

    it.each([
        { choice: ['Type, Inserter 2', 'Fast inserter'], saved: { prototype: 'fast-inserter' }, icon: assetOf('Fast inserter', 'legendary') },
        { choice: ['Quality, Inserter 2', 'Rare'], saved: { quality: 'rare' }, icon: assetOf('Stack inserter', 'rare') },
    ])('in the List row, saves $saved with the other field still omitted', async ({ choice, saved: expected, icon }) => {
        const user = await opened();
        await user.click(screen.getByRole('button', { name: 'Entity details for Inserter 2' }));
        await pick(user, choice[0], choice[1]);
        expect(rowIcon(2)).toEqual(icon);
        const rows = await saved(user);
        expect(rows[1]).toStrictEqual({ ...rows[1], ...expected });
        expect(keysOf(rows[1])).toEqual({ prototype: 'prototype' in expected, quality: 'quality' in expected });
        expect(keysOf(rows[0])).toEqual({ prototype: false, quality: false });
    });

    it.each([
        { choice: ['Type, Inserter 2', 'Fast inserter'], saved: { prototype: 'fast-inserter' }, icon: assetOf('Fast inserter', 'legendary') },
        { choice: ['Quality, Inserter 2', 'Rare'], saved: { quality: 'rare' }, icon: assetOf('Stack inserter', 'rare') },
    ])('in the edit dialog with Save, saves $saved with the other field still omitted', async ({ choice, saved: expected, icon }) => {
        const user = await opened();
        const dialog = await openInserterDialog(user, 2);
        await pick(user, choice[0], choice[1]);
        expect(iconOf(document.getElementById('entity-edit-bar')!.querySelector('[role="img"]')!)).toEqual(icon);
        await user.click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Inserter 2' })).toBeNull());
        await user.click(screen.getByRole('button', { name: 'List view' }));
        expect(rowIcon(2)).toEqual(icon);
        const rows = await saved(user);
        expect(rows[1]).toStrictEqual({ ...rows[1], ...expected });
        expect(keysOf(rows[1])).toEqual({ prototype: 'prototype' in expected, quality: 'quality' in expected });
    });

    it('saves an explicit pair, and omits both again after a return to Automatic', async () => {
        const user = await opened();
        await user.click(screen.getByRole('button', { name: 'Entity details for Inserter 2' }));
        await pick(user, 'Type, Inserter 2', 'Bulk inserter');
        await pick(user, 'Quality, Inserter 2', 'Epic');
        expect((await saved(user))[1]).toMatchObject({ prototype: 'bulk-inserter', quality: 'epic' });
        await pick(user, 'Type, Inserter 2', 'Automatic');
        await pick(user, 'Quality, Inserter 2', 'Automatic');
        expect(keysOf((await saved(user))[1])).toEqual({ prototype: false, quality: false });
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
    afterAll(() => { buildWorker = undefined; });
    beforeEach(() => {
        validateBuild.mockClear();
        planBuild.mockClear();
    });

    const type = 'Type, Inserter 1';
    const quality = 'Quality, Inserter 1';
    const override = 'Override stack size, Inserter 1';
    const refusal = /picking up from a belt with an epic long-handed-inserter \(hand 4, belt stack 4, turbo-transport-belt\) is not supported yet/;
    const advisory = 'Belt pickup not tested';
    const buildCheck = () => screen.findByRole('region', { name: 'Build check' });

    describe.each(['List edit', 'dialog Save'] as const)('%s', editor => {
        async function openEditor(user: UserEvent) {
            if (editor === 'dialog Save') {
                const dialog = await openInserterDialog(user, 1);
                return async () => {
                    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
                    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Inserter 1' })).toBeNull());
                    await user.click(screen.getByRole('button', { name: 'List view' }));
                };
            }
            if (!screen.queryByRole('combobox', { name: type })) {
                await user.click(screen.getByRole('button', { name: 'Entity details for Inserter 1' }));
            }
            return async () => {};
        }

        async function checkPasses(user: UserEvent) {
            await user.click(screen.getAllByRole('button', { name: 'More options' })[0]);
            await user.click(screen.getByRole('menuitem', { name: 'Check only' }));
            expect(await screen.findByText('Check passed')).toBeDefined();
        }

        it('shows and clears the Epic long-handed pickup refusal and blocks Generate while it is present', async () => {
            const user = await opened({ format: 1, ...straightTurboPickup(1) });
            const commit = await openEditor(user);
            await pick(user, type, 'Long-handed inserter');
            await pick(user, quality, 'Epic');
            await commit();

            expect(await within(await buildCheck()).findByRole('group', { name: refusal })).toBeDefined();
            expect(within(await buildCheck()).getByText('1 error')).toBeDefined();
            await user.click(screen.getByRole('button', { name: 'Generate', exact: true }));
            expect(validateBuild).not.toHaveBeenCalled();
            expect(planBuild).not.toHaveBeenCalled();

            const commitAgain = await openEditor(user);
            await pick(user, type, 'Automatic');
            await pick(user, quality, 'Automatic');
            await commitAgain();
            await waitFor(() => expect(screen.queryByRole('group', { name: refusal })).toBeNull());
            await checkPasses(user);
            const feeder = validateBuild.mock.lastCall![0].config.inserters[0];
            expect([feeder.prototype, feeder.quality, feeder.stack_size]).toEqual([undefined, undefined, undefined]);
        });

        it('shows and clears the Normal bulk pickup advisory and permits Check with it present', async () => {
            const user = await opened({ format: 1, ...straightTurboPickup(2) });
            const commit = await openEditor(user);
            await pick(user, type, 'Bulk inserter');
            await pick(user, quality, 'Normal');
            await user.click(screen.getByRole('checkbox', { name: override }));
            const hand = screen.getByRole('textbox', { name: 'Stack size' });
            await user.clear(hand);
            await user.type(hand, '11');
            await commit();

            const issue = await within(await buildCheck()).findByRole('group', { name: advisory });
            expect(within(issue).getByRole('button', { name: 'Details' })).toBeDefined();
            expect(within(await buildCheck()).getByText('1 advisory')).toBeDefined();
            await checkPasses(user);
            expect(validateBuild.mock.lastCall![0].config.inserters[0]).toMatchObject({ prototype: 'bulk-inserter', quality: 'normal', stack_size: 11 });
            expect(screen.getByRole('group', { name: advisory })).toBeDefined();

            const commitAgain = await openEditor(user);
            await user.click(screen.getByRole('checkbox', { name: override }));
            await commitAgain();
            await waitFor(() => expect(screen.queryByRole('group', { name: advisory })).toBeNull());
            await checkPasses(user);
            const feeder = validateBuild.mock.lastCall![0].config.inserters[0];
            expect([feeder.prototype, feeder.quality, feeder.stack_size]).toEqual(['bulk-inserter', 'normal', undefined]);
        });
    });
});
