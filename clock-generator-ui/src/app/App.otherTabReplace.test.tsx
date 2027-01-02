// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { itemRef } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import { core_assets } from '@/test/coreWasm';
import { cableLayout, layoutBuildOfEntities, seedLayoutBuild } from '@/test/layoutBuild';
import { pointerHits } from '@/test/pointerHits';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import {
    buildKey,
    CHANGED_ELSEWHERE_MESSAGE,
    CHANGED_ELSEWHERE_UNSAVED_MESSAGE,
    DELETED_ELSEWHERE_MESSAGE,
    LEGACY_BUILD_KEY,
    LIBRARY_KEY,
    LOAD_OTHER_TAB_LABEL,
    NEW_BUILD_NOT_SAVED_MESSAGE,
    PREVIOUS_DELETED_MESSAGE,
    PREVIOUS_STAYS_MESSAGE,
    TAB_BUILD_KEY,
    UNSAVED_BUILD_STAYS_MESSAGE,
    type LibraryIndex,
} from '@/utils/buildLibrary';
import { emptyLayoutForm } from '@/utils/configForm/layoutForm';
import type { EngineAnswers, EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';
import { startingResearch } from './startingResearch';

vi.setConfig({ testTimeout: 30_000 });

const { build: cableBuild, text: cable_text, factorio_data, inputs: cable_inputs } = cableLayout(engine);
const SLOW = { timeout: 10_000 };

const steel_build: LayoutBuild = layoutBuildOfEntities(
    engine,
    factorio_data,
    cable_inputs.research,
    [
        { entity_number: 1, name: 'infinity-chest', position: { x: 0.5, y: 0.5 }, infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }] } },
        { entity_number: 2, name: 'bulk-inserter', position: { x: 1.5, y: 0.5 }, direction: 12 },
        { entity_number: 3, name: 'electric-furnace', position: { x: 3.5, y: 0.5 }, recipe: 'steel-plate' },
        { entity_number: 4, name: 'bulk-inserter', position: { x: 5.5, y: 0.5 }, direction: 12 },
        { entity_number: 5, name: 'infinity-chest', position: { x: 6.5, y: 0.5 }, infinity_settings: { filters: [], remove_unfiltered_items: true } },
    ],
    { item: itemRef('steel-plate'), items_per_second: 15, copies: 1 },
);
const gear_build: LayoutBuild = layoutBuildOfEntities(
    engine,
    factorio_data,
    cable_inputs.research,
    [
        { entity_number: 1, name: 'infinity-chest', position: { x: 0.5, y: 0.5 }, infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }] } },
        { entity_number: 2, name: 'bulk-inserter', position: { x: 1.5, y: 0.5 }, direction: 12 },
        { entity_number: 3, name: 'assembling-machine-3', position: { x: 3.5, y: 0.5 }, recipe: 'iron-gear-wheel' },
        { entity_number: 4, name: 'bulk-inserter', position: { x: 5.5, y: 0.5 }, direction: 12 },
        { entity_number: 5, name: 'infinity-chest', position: { x: 6.5, y: 0.5 }, infinity_settings: { filters: [], remove_unfiltered_items: true } },
    ],
    { item: itemRef('iron-gear-wheel'), items_per_second: 10, copies: 1 },
);

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;

vi.mock('@/utils/previewBuild', () => ({ IS_PREVIEW_BUILD: false }));
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => queryWorker(query),
    createSimulationWorker: () => {
        const port = {
            onmessage: null as null | ((event: { data: WorkerResponse }) => void),
            onerror: null,
            terminate() {},
            postMessage(message: WorkerRequest) {
                if (message.type === 'initialize') queueMicrotask(() => port.onmessage?.({ data: { type: 'initialized' } }));
            },
        };
        return port;
    },
    loadFactorioData: async () => '{}',
}));
vi.mock('./pageResults', () => ({
    page_results: {
        open: async () => ({ entries: () => [], put: async () => {}, updateMatching: async () => false, setPick: async () => {} }),
        readShownMarker: () => null, writeShownMarker: () => {},
    },
}));

beforeAll(async () => {
    const responses = new Map<number | undefined, WorkerResponse>();
    const port = {
        postMessage: (response: WorkerResponse) => responses.set('requestId' in response ? response.requestId : undefined, response),
        onmessage: null as null | ((event: { data: WorkerRequest }) => Promise<void>),
    };
    vi.stubGlobal('self', port);
    try {
        await import('@/worker/simulation.worker');
    } finally {
        vi.unstubAllGlobals();
    }
    let last: Promise<unknown> = Promise.resolve();
    worker = data => {
        const answer = last.then(async () => {
            const key = 'requestId' in data ? data.requestId : undefined;
            await port.onmessage!({ data });
            const response = responses.get(key);
            if (!response) throw new Error(`No worker response for ${data.type}`);
            responses.delete(key);
            return response;
        });
        last = answer.catch(() => {});
        return answer;
    };
    expect(await worker({ type: 'initialize', factorioData, core: core_assets })).toEqual({ type: 'initialized' });
});

let next_query_id = 0;
async function queryWorker<K extends EngineQuery['kind']>(query: Extract<EngineQuery, { kind: K }>): Promise<EngineAnswers[K]> {
    const response = await worker({ type: 'query', requestId: --next_query_id, query });
    if (response.type !== 'answer') throw new Error(JSON.stringify(response));
    return structuredClone(response.answer) as EngineAnswers[K];
}

const MANIFEST = [
    {
        id: 'grenade',
        file: 'grenade-layout.json',
        item: itemRef('grenade'),
        items_per_second: 240,
        copies: 1,
        machines: 1,
        inserters: 2,
        belts: 1,
        chests: 1,
    },
];

const header = () => within(document.querySelector('header')!);
const click = (el: Element) => act(async () => { fireEvent.click(el); });
const messageText = () => document.querySelector('[data-message]')?.textContent ?? '';
const activeBuildId = () => sessionStorage.getItem(TAB_BUILD_KEY)!;

async function mountApp() {
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => expect(header().queryByText('Generate', { selector: 'button' })).not.toBeNull(), SLOW);
}

function otherTabText() {
    return JSON.stringify(steel_build);
}

async function setupUntouchedLayout() {
    const id = 'untouched-layout';
    seedLayoutBuild(emptyLayoutForm(startingResearch())._layout!.build, { id, name: null });
    await mountApp();
    await waitFor(() => expect(document.querySelector('[data-layout-editor]')).not.toBeNull(), SLOW);
    return activeBuildId();
}

function saveFromOtherTab(id: string, told: boolean): string {
    const tab_a_text = otherTabText();
    const key = buildKey(id);
    const old_value = localStorage.getItem(key);
    localStorage.setItem(key, tab_a_text);
    const stored_index = localStorage.getItem(LIBRARY_KEY);
    const index: LibraryIndex = stored_index
        ? JSON.parse(stored_index) as LibraryIndex
        : { version: 1, builds: [{ id, name: null, item: null, createdAt: 1, openedAt: 1 }] };
    const updated = {
        ...index,
        builds: index.builds.some(b => b.id === id)
            ? index.builds.map(b => b.id === id ? { ...b, item: itemRef('steel-plate') } : b)
            : [...index.builds, { id, name: null, item: itemRef('steel-plate'), createdAt: 1, openedAt: 1 }],
    };
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(updated));
    if (told) {
        act(() => {
            window.dispatchEvent(new StorageEvent('storage', { key, oldValue: old_value, newValue: tab_a_text, storageArea: window.localStorage }));
        });
    }
    return tab_a_text;
}

type WayIn = 'paste' | 'file-layout' | 'example-layout' | 'card-layout';

async function runWayIn(way: WayIn) {
    if (way === 'paste') {
        vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(cable_text);
        await click(header().getByText('Paste from Factorio', { selector: 'button' }));
        await waitFor(() => expect(messageText()).toMatch(/Blueprint opened\.|Opened as a new build\./), SLOW);
        return;
    }
    if (way === 'file-layout') {
        const text = JSON.stringify(cableBuild());
        const file = { name: 'file-layout.json', text: async () => text } as unknown as File;
        const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
        await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
        await waitFor(() => expect((document.getElementById('target-items-per-second') as HTMLInputElement)?.value).toBe('4'), SLOW);
        return;
    }
    if (way === 'example-layout') {
        const layout_json = JSON.stringify(cableBuild());
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(MANIFEST) };
            return { ok: true, status: 200, text: async () => layout_json };
        }));
        await click(header().getByLabelText('More options'));
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Try an example…'));
        const dialog = await screen.findByRole('dialog', { name: 'Try an example' }, SLOW);
        await within(dialog).findByRole('button', { name: /Grenade/ }, SLOW);
        await click(within(dialog).getByRole('button', { name: /Grenade/ }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
        await waitFor(() => expect((document.getElementById('target-items-per-second') as HTMLInputElement)?.value).toBe('4'), SLOW);
        return;
    }
    // card-layout: open Getting started when the intro card is not already shown
    if (!screen.queryByRole('button', { name: 'Build by hand' })) {
        await click(header().getByLabelText('More options'));
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Getting started'));
    }
    await click(screen.getByRole('button', { name: 'Build by hand' }));
}

beforeEach(() => {
    pointerHits();
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/');
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const OTHER_TAB_CASES: readonly { way: WayIn; told: boolean }[] =
    (['paste', 'file-layout', 'example-layout', 'card-layout'] as const).flatMap(way =>
        ([true, false] as const).map(told => ({ way, told })),
    );

describe('do not overwrite another tab build when an untouched build is replaced', () => {
    it.each(OTHER_TAB_CASES)('$way on untouched layout (told=$told) keeps other tab build byte-for-byte and opens beside', async ({ way, told }) => {
        const start_id = await setupUntouchedLayout();
        const tab_a_text = saveFromOtherTab(start_id, told);
        if (told) await waitFor(() => expect(messageText()).toContain(CHANGED_ELSEWHERE_MESSAGE), SLOW);

        await runWayIn(way);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });

        expect(activeBuildId()).not.toBe(start_id);
        expect(localStorage.getItem(buildKey(start_id))).toBe(tab_a_text);
        const index = JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as { builds: { id: string; item: { name: string } | null }[] };
        expect(index.builds.find(b => b.id === start_id)?.item?.name).toBe('steel-plate');
        expect(messageText()).toContain(PREVIOUS_STAYS_MESSAGE);
    });

    it('keeps another tab save intact even when pressing Undo of Delete build', async () => {
        const saved_id = 'undo-base';
        seedLayoutBuild(gear_build, { id: saved_id, name: 'Original' });
        await mountApp();
        expect(activeBuildId()).toBe(saved_id);

        await click(header().getByRole('button', { name: /Build: Original/ }));
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Delete build'));
        await waitFor(() => expect(activeBuildId()).not.toBe(saved_id), SLOW);

        // Another tab edits and saves `saved_id` after this tab deleted it
        const tab_a_text = saveFromOtherTab(saved_id, false);

        // Pressing Undo returns to `saved_id` without overwriting Tab A's saved bytes or index entry
        const undo_btn = within(document.querySelector<HTMLElement>('[data-message]')!).getByRole('button', { name: 'Undo' });
        await click(undo_btn);
        await waitFor(() => expect(activeBuildId()).toBe(saved_id), SLOW);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });

        expect(localStorage.getItem(buildKey(saved_id))).toBe(tab_a_text);
        const index = JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as { builds: { id: string; item: { name: string } | null }[] };
        expect(index.builds.find(b => b.id === saved_id)?.item?.name).toBe('steel-plate');
    });

    it('Undo of Delete after another build opened and another tab saved the deleted one again does not say an edit is unsaved or block switching', async () => {
        const deleted_id = 'undo-deleted';
        const other_id = 'undo-other';
        localStorage.setItem(buildKey(deleted_id), JSON.stringify(gear_build));
        localStorage.setItem(buildKey(other_id), JSON.stringify(cableBuild()));
        localStorage.setItem(LIBRARY_KEY, JSON.stringify({
            version: 1,
            builds: [
                { id: deleted_id, name: 'Original', item: itemRef('iron-gear-wheel'), createdAt: 1, openedAt: 20 },
                { id: other_id, name: 'Other', item: itemRef('copper-cable'), createdAt: 2, openedAt: 10 },
            ],
        }));
        sessionStorage.setItem(TAB_BUILD_KEY, deleted_id);
        await mountApp();
        expect(activeBuildId()).toBe(deleted_id);

        await click(header().getByRole('button', { name: /Build: Original/ }));
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Delete build'));
        await waitFor(() => expect(activeBuildId()).toBe(other_id), SLOW);

        // Another tab saves a newer build under the deleted id before Undo
        const tab_a_text = saveFromOtherTab(deleted_id, false);

        const undo_btn = within(document.querySelector<HTMLElement>('[data-message]')!).getByRole('button', { name: 'Undo' });
        await click(undo_btn);
        await waitFor(() => expect(activeBuildId()).toBe(deleted_id), SLOW);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });

        expect(localStorage.getItem(buildKey(deleted_id))).toBe(tab_a_text);
        expect(messageText()).toContain(CHANGED_ELSEWHERE_MESSAGE);
        expect(messageText()).not.toContain(CHANGED_ELSEWHERE_UNSAVED_MESSAGE);

        // Nothing was edited here, so switching back to Other is not blocked
        await click(header().getByRole('button', { name: /^Build: / }));
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByRole('menuitemradio', { name: /Other/ }));
        await waitFor(() => expect(activeBuildId()).toBe(other_id), SLOW);
        expect(messageText()).not.toContain(UNSAVED_BUILD_STAYS_MESSAGE);
        expect(localStorage.getItem(buildKey(deleted_id))).toBe(tab_a_text);
    });

    it.each([false, true] as const)('paste replaces in place with Undo when another tab saved the same empty build on a first visit (told=%s)', async (told) => {
        const empty_text = serializeConfig(emptyLayoutForm(startingResearch()));
        // Tab A just ran openLibrary on a first visit (writing LIBRARY_KEY, not yet saving the empty build)
        localStorage.setItem(LIBRARY_KEY, JSON.stringify({ version: 1, builds: [{ id: 'default', name: null, item: null, createdAt: 1, openedAt: 1 }] }));
        const getItem = localStorage.getItem.bind(localStorage);
        let saw_stored_read = false;
        const getSpy = vi.spyOn(localStorage, 'getItem').mockImplementation((key) => {
            const value = getItem(key);
            if (!saw_stored_read && key === LEGACY_BUILD_KEY && value === null) {
                saw_stored_read = true;
                // Tab A's effect writes the identical empty build right after Tab B's initial read returned null
                localStorage.setItem(LEGACY_BUILD_KEY, empty_text);
                return null;
            }
            return value;
        });
        try {
            await mountApp();
            await waitFor(() => expect(document.querySelector('[data-layout-editor]')).not.toBeNull(), SLOW);
        } finally {
            getSpy.mockRestore();
        }
        const start_id = activeBuildId();
        expect(localStorage.getItem(buildKey(start_id))).toBe(empty_text);
        if (told) {
            act(() => {
                window.dispatchEvent(new StorageEvent('storage', {
                    key: buildKey(start_id),
                    oldValue: null,
                    newValue: empty_text,
                    storageArea: window.localStorage,
                }));
            });
            await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        }
        expect(messageText()).not.toContain(CHANGED_ELSEWHERE_MESSAGE);

        await runWayIn('paste');
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });

        expect(activeBuildId()).toBe(start_id);
        expect(messageText()).not.toContain(PREVIOUS_STAYS_MESSAGE);
        const undo_btn = within(document.querySelector<HTMLElement>('[data-message]')!).getByRole('button', { name: 'Undo' });
        expect(undo_btn).not.toBeNull();
    });

    it.each([
        { with_text_edit: false, told: false },
        { with_text_edit: false, told: true },
        { with_text_edit: true, told: false },
    ])('Undo after opening a named file keeps a rename made in another tab (with_text_edit=$with_text_edit, told=$told)', async ({ with_text_edit, told }) => {
        const start_id = await setupUntouchedLayout();
        const named_json = JSON.stringify({ ...cableBuild(), name: 'Named cable file' });
        const file = { name: 'named-cable.json', text: async () => named_json } as unknown as File;
        const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
        await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
        await waitFor(() => expect((document.getElementById('target-items-per-second') as HTMLInputElement)?.value).toBe('4'), SLOW);
        expect(activeBuildId()).toBe(start_id);

        // Another tab renames the build (and optionally saves new build text too)
        const current_index = JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as LibraryIndex;
        const renamed_index = JSON.stringify({
            ...current_index,
            builds: current_index.builds.map(b => b.id === start_id ? { ...b, name: 'Renamed in other tab' } : b),
        });
        localStorage.setItem(LIBRARY_KEY, renamed_index);
        let tab_a_text: string | null = null;
        if (with_text_edit) {
            tab_a_text = otherTabText();
            localStorage.setItem(buildKey(start_id), tab_a_text);
        }
        if (told) {
            act(() => {
                window.dispatchEvent(new StorageEvent('storage', { key: LIBRARY_KEY, newValue: renamed_index, storageArea: window.localStorage }));
            });
            await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        }

        const undo_btn = within(document.querySelector<HTMLElement>('[data-message]')!).getByRole('button', { name: 'Undo' });
        await click(undo_btn);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });

        const saved_index = JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as LibraryIndex;
        expect(saved_index.builds.find(b => b.id === start_id)?.name).toBe('Renamed in other tab');
        expect(header().getByRole('button', { name: /Build: Renamed in other tab/ })).toBeTruthy();
        if (tab_a_text !== null) {
            expect(localStorage.getItem(buildKey(start_id))).toBe(tab_a_text);
        }
    });

    it.each(['paste', 'file-layout', 'example-layout'] as const)(
        'without another tab save, %s still replaces an untouched Layout build in place with Undo',
        async (way) => {
            const start_id = await setupUntouchedLayout();

            await runWayIn(way);
            await act(async () => { await Promise.resolve(); await Promise.resolve(); });

            expect(activeBuildId()).toBe(start_id);
            const msg_el = document.querySelector<HTMLElement>('[data-message]');
            expect(msg_el).not.toBeNull();
            expect(within(msg_el!).getByRole('button', { name: 'Undo' })).not.toBeNull();
        },
    );

    const NAMED_UNDO_CASES = (['file-layout', 'example-layout'] as const).flatMap(way =>
        ([true, false] as const).map(told => ({ way, told })),
    );

    it.each(NAMED_UNDO_CASES)(
        'Undo after named $way replaced an untouched build in place keeps another tab save intact (told=$told)',
        async ({ way, told }) => {
            const start_id = await setupUntouchedLayout();

            if (way === 'file-layout') {
                const named_json = JSON.stringify({ ...cableBuild(), name: 'Named cable file' });
                const file = { name: 'named-cable.json', text: async () => named_json } as unknown as File;
                const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
                await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
                await waitFor(() => expect((document.getElementById('target-items-per-second') as HTMLInputElement)?.value).toBe('4'), SLOW);
            } else {
                const named_json = JSON.stringify({ ...cableBuild(), name: 'Named cable example' });
                vi.stubGlobal('fetch', vi.fn(async (url: string) => {
                    if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(MANIFEST) };
                    return { ok: true, status: 200, text: async () => named_json };
                }));
                await click(header().getByLabelText('More options'));
                await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Try an example…'));
                const dialog = await screen.findByRole('dialog', { name: 'Try an example' }, SLOW);
                await within(dialog).findByRole('button', { name: /Grenade/ }, SLOW);
                await click(within(dialog).getByRole('button', { name: /Grenade/ }));
                await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
                await waitFor(() => expect((document.getElementById('target-items-per-second') as HTMLInputElement)?.value).toBe('4'), SLOW);
            }

            expect(activeBuildId()).toBe(start_id);
            await waitFor(() => expect(localStorage.getItem(buildKey(start_id))).not.toBeNull(), SLOW);
            const undo_msg = document.querySelector<HTMLElement>('[data-message]')!;
            expect(within(undo_msg).getByRole('button', { name: 'Undo' })).not.toBeNull();

            // Another tab saves its own work under the same id
            const tab_a_text = saveFromOtherTab(start_id, told);

            if (told) {
                await waitFor(() => expect(messageText()).toContain(CHANGED_ELSEWHERE_MESSAGE), SLOW);
                await act(async () => {
                    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
                });
                await act(async () => { await Promise.resolve(); await Promise.resolve(); });
                expect(localStorage.getItem(buildKey(start_id))).toBe(tab_a_text);
            } else {
                await click(within(document.querySelector<HTMLElement>('[data-message]')!).getByRole('button', { name: 'Undo' }));
                await act(async () => { await Promise.resolve(); await Promise.resolve(); });
                expect(localStorage.getItem(buildKey(start_id))).toBe(tab_a_text);
                await waitFor(() => {
                    const text = messageText();
                    expect(text.includes(CHANGED_ELSEWHERE_UNSAVED_MESSAGE) || text.includes(CHANGED_ELSEWHERE_MESSAGE)).toBe(true);
                    expect(screen.getByRole('button', { name: LOAD_OTHER_TAB_LABEL })).toBeTruthy();
                }, SLOW);
                expect(localStorage.getItem(buildKey(start_id))).toBe(tab_a_text);
            }
        },
    );

});

describe('deleted elsewhere does not falsely say the previous build stays in Your builds', () => {
    const BESIDE_WAYS = ['new-build', 'paste', 'file-layout', 'example-layout', 'card-layout'] as const;
    const DELETE_CASES = BESIDE_WAYS.flatMap(way => ([true, false] as const).map(told => ({ way, told })));

    it.each(DELETE_CASES)('$way after another tab deleted the open build (told=$told) says nothing false in the message', async ({ way, told }) => {
        const start_id = 'saved-open';
        seedLayoutBuild(steel_build, { id: start_id, name: 'My build' });
        const text = localStorage.getItem(buildKey(start_id))!;
        await mountApp();

        // Another tab deletes the open build
        localStorage.removeItem(buildKey(start_id));
        localStorage.setItem(LIBRARY_KEY, JSON.stringify({ version: 1, builds: [] }));
        if (told) {
            act(() => {
                window.dispatchEvent(new StorageEvent('storage', { key: buildKey(start_id), oldValue: text, newValue: null, storageArea: window.localStorage }));
            });
            await waitFor(() => expect(messageText()).toContain(DELETED_ELSEWHERE_MESSAGE), SLOW);
        }

        if (way === 'new-build') {
            await click(header().getByRole('button', { name: /Build: My build/i }));
            await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('New build'));
        } else if (way === 'example-layout') {
            const layout_json = JSON.stringify(cableBuild());
            vi.stubGlobal('fetch', vi.fn(async (url: string) => {
                if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(MANIFEST) };
                return { ok: true, status: 200, text: async () => layout_json };
            }));
            await click(header().getByLabelText('More options'));
            await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Try an example…'));
            const dialog = await screen.findByRole('dialog', { name: 'Try an example' }, SLOW);
            expect(dialog.textContent).not.toContain('Your current build is not lost');
            expect(dialog.textContent).toContain('was deleted in another tab');
            await within(dialog).findByRole('button', { name: /Grenade/ }, SLOW);
            await click(within(dialog).getByRole('button', { name: /Grenade/ }));
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
            await waitFor(() => expect((document.getElementById('target-items-per-second') as HTMLInputElement)?.value).toBe('4'), SLOW);
        } else {
            await runWayIn(way);
        }
        await waitFor(() => expect(activeBuildId()).not.toBe(start_id), SLOW);

        expect(localStorage.getItem(buildKey(start_id))).toBeNull();
        const index = JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as { builds: { id: string }[] };
        expect(index.builds.some(b => b.id === start_id)).toBe(false);
        expect(messageText()).toContain(PREVIOUS_DELETED_MESSAGE);
        expect(messageText()).not.toContain('stays in Your builds');
    });

    it.each([true, false] as const)('Try an example updates when another tab restores a deleted build while the dialog is open (told=%s)', async (told) => {
        const start_id = 'saved-open';
        seedLayoutBuild(steel_build, { id: start_id, name: 'My build' });
        const text = localStorage.getItem(buildKey(start_id))!;
        const index_with = localStorage.getItem(LIBRARY_KEY)!;
        await mountApp();

        // Another tab deletes the open build
        localStorage.removeItem(buildKey(start_id));
        localStorage.setItem(LIBRARY_KEY, JSON.stringify({ version: 1, builds: [] }));
        if (told) {
            act(() => {
                window.dispatchEvent(new StorageEvent('storage', { key: buildKey(start_id), oldValue: text, newValue: null, storageArea: window.localStorage }));
            });
            await waitFor(() => expect(messageText()).toContain(DELETED_ELSEWHERE_MESSAGE), SLOW);
        }

        const layout_json = JSON.stringify(cableBuild());
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(MANIFEST) };
            return { ok: true, status: 200, text: async () => layout_json };
        }));
        await click(header().getByLabelText('More options'));
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Try an example…'));
        const dialog = await screen.findByRole('dialog', { name: 'Try an example' }, SLOW);
        expect(dialog.textContent).toContain('was deleted in another tab');
        await within(dialog).findByRole('button', { name: /Grenade/ }, SLOW);

        // Another tab clicks Undo, restoring the build text and index while the dialog stays open
        localStorage.setItem(buildKey(start_id), text);
        localStorage.setItem(LIBRARY_KEY, index_with);
        act(() => {
            window.dispatchEvent(new StorageEvent('storage', { key: buildKey(start_id), oldValue: null, newValue: text, storageArea: window.localStorage }));
            window.dispatchEvent(new StorageEvent('storage', { key: LIBRARY_KEY, oldValue: JSON.stringify({ version: 1, builds: [] }), newValue: index_with, storageArea: window.localStorage }));
        });

        await waitFor(() => {
            expect(dialog.textContent).not.toContain('was deleted in another tab');
            expect(dialog.textContent).not.toContain('is not in Your builds');
            expect(dialog.textContent).toContain('Your current build is not lost');
        }, SLOW);

        await click(within(dialog).getByRole('button', { name: /Grenade/ }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
        await waitFor(() => expect(activeBuildId()).not.toBe(start_id), SLOW);

        expect(localStorage.getItem(buildKey(start_id))).toBe(text);
        expect(messageText()).toContain(PREVIOUS_STAYS_MESSAGE);
    });

    it('Try an example updates when another tab deletes the open build while the dialog is open', async () => {
        const start_id = 'saved-open';
        seedLayoutBuild(steel_build, { id: start_id, name: 'My build' });
        const text = localStorage.getItem(buildKey(start_id))!;
        await mountApp();

        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(MANIFEST) };
            return { ok: true, status: 200, text: async () => JSON.stringify(cableBuild()) };
        }));
        await click(header().getByLabelText('More options'));
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Try an example…'));
        const dialog = await screen.findByRole('dialog', { name: 'Try an example' }, SLOW);
        expect(dialog.textContent).toContain('Your current build is not lost');

        // Another tab deletes the open build while the dialog stays open
        localStorage.removeItem(buildKey(start_id));
        localStorage.setItem(LIBRARY_KEY, JSON.stringify({ version: 1, builds: [] }));
        act(() => {
            window.dispatchEvent(new StorageEvent('storage', { key: buildKey(start_id), oldValue: text, newValue: null, storageArea: window.localStorage }));
        });

        await waitFor(() => {
            expect(dialog.textContent).not.toContain('Your current build is not lost');
            expect(dialog.textContent).toContain('was deleted in another tab');
        }, SLOW);
    });

    it('refuses cleanly on full storage when a build by hand opens beside another tab build', async () => {
        const start_id = await setupUntouchedLayout();
        const tab_a_text = saveFromOtherTab(start_id, false);
        const setItem = localStorage.setItem.bind(localStorage);
        const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((k, v) => {
            if (k === LEGACY_BUILD_KEY || k.startsWith('clock-generator-build:') || k === LIBRARY_KEY) throw new DOMException('quota', 'QuotaExceededError');
            setItem(k, v);
        });
        try {
            await runWayIn('card-layout');
            await act(async () => { await Promise.resolve(); await Promise.resolve(); });

            expect(activeBuildId()).toBe(start_id);
            expect(localStorage.getItem(buildKey(start_id))).toBe(tab_a_text);
            expect(messageText()).toContain(NEW_BUILD_NOT_SAVED_MESSAGE);
        } finally {
            spy.mockRestore();
        }
    });
});
