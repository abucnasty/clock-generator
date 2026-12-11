// @vitest-environment happy-dom
// An inserter's kind and quality through the page: a build file opened, edited in the List row or the edit dialog, and saved
// again. A field left on Automatic stays out of the saved file (other-inserters P8).
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { ConfigSchema } from 'clock-generator/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageProvider } from './components/Messages';
import { parseFormConfig } from './worker/formConfig';
import App from './App';

// The page with no engine but its file reading: a build file is read with the worker's own parse, the lookups know the
// build's names, the workers start at once, and every other question is never answered
vi.mock('./worker/coreClient', () => ({ generationCore: () => Promise.resolve({ module: 'test' }) }));
vi.mock('./worker/engineClient', () => ({
    askEngine: async (query: { kind: string; config?: Record<string, unknown> }) => {
        if (query.kind === 'config-file') {
            const read = parseFormConfig(ConfigSchema, query.config);
            if (!read.success) throw read.error;
            return read.data;
        }
        if (query.kind === 'saved-config') {
            const { format: _format, ...form } = query.config!;
            void _format;
            return { problem: null, form };
        }
        if (query.kind === 'lookups') {
            return { recipeNames: ['iron-gear-wheel'], hiddenRecipes: [], itemNames: ['iron-plate', 'iron-gear-wheel'], resourceNames: [],
                names: { item: { 'fast-inserter': 'Fast inserter', 'stack-inserter': 'Stack inserter', 'bulk-inserter': 'Bulk inserter',
                    inserter: 'Inserter', 'long-handed-inserter': 'Long-handed inserter' }, recipe: {} },
                recipes: new Map([['iron-gear-wheel', { ingredients: ['iron-plate'], results: ['iron-gear-wheel'] }]]),
                craftingMachines: { machines: [], recipeCategories: {} } };
        }
        return new Promise(() => {});
    },
    createSimulationWorker: () => {
        const worker = {
            onmessage: null as null | ((event: { data: unknown }) => void), onerror: null, terminate() {},
            postMessage(message: { type: string }) { if (message.type === 'initialize') setTimeout(() => worker.onmessage?.({ data: { type: 'initialized' } })); },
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

/** Opens the page, opens FILE through its build file input, and shows the List view */
async function opened(): Promise<UserEvent> {
    const { container } = render(<MessageProvider><App /></MessageProvider>);
    const user = userEvent.setup();
    const input = await waitFor(() => { const found = container.querySelector<HTMLInputElement>('input[type="file"]'); expect(found).not.toBeNull(); return found!; });
    fireEvent.change(input, { target: { files: [new File([JSON.stringify(FILE)], 'build.json')] } });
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
        await user.click(screen.getByRole('button', { name: 'Diagram beta view' }));
        const node = await waitFor(() => {
            const found = [...document.querySelectorAll<HTMLElement>('.react-flow__node')].find(it => it.textContent?.includes('Inserter 2'));
            expect(found).toBeDefined();
            return found!;
        });
        fireEvent.click(node);
        const dialog = await screen.findByRole('dialog', { name: 'Inserter 2' });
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
