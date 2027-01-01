// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import { ConfigSchema } from 'clock-generator/browser';
import { itemRef } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import grenadeSample from 'clock-generator/resources/config-samples/intermediates/grenade/grenade-240-fills-belt-exactly.json?raw';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import { core_assets } from '@/test/coreWasm';
import { belt, build, infinityChest, inserter, machine } from '@/test/fixtures';
import { cableLayout } from '@/test/layoutBuild';
import { encodeShareLink } from '@/test/shareLink';
import {
    buildKey,
    CHANGED_ELSEWHERE_MESSAGE,
    CHANGED_ELSEWHERE_UNSAVED_MESSAGE,
    DELETED_ELSEWHERE_MESSAGE,
    LEGACY_BUILD_KEY,
    LIBRARY_KEY,
    LOAD_OTHER_TAB_LABEL,
    NEW_BUILD_NOT_SAVED_MESSAGE,
    OPENED_AFTER_DELETE_MESSAGE,
    OPENED_BESIDE_MESSAGE,
    STORAGE_FULL_MESSAGE,
    TAB_BUILD_KEY,
    type LibraryIndex,
} from '@/utils/buildLibrary';
import { parseFormConfig } from '@/utils/configForm/formConfig';
import { emptyLayoutForm } from '@/utils/configForm/layoutForm';
import type { EngineAnswers, EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';
import { startingResearch } from './startingResearch';

vi.setConfig({ testTimeout: 30_000 });

const { build: cableBuild, text: cable_text } = cableLayout(engine);
const SLOW = { timeout: 10_000 };

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;

vi.mock('@/utils/previewBuild', () => ({ IS_PREVIEW_BUILD: false }));
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        if (query.kind === 'config-file') {
            const read = parseFormConfig(ConfigSchema, query.config);
            if (!read.success) throw read.error;
            return read.data;
        }
        if (query.kind === 'saved-config') {
            const { format: _f, ...form } = query.config as Record<string, unknown>;
            void _f;
            return { problem: null, form };
        }
        if (
            query.kind === 'lookups'
            || query.kind === 'layout-read'
            || query.kind === 'pasted-blueprint'
            || query.kind === 'stored-blueprint'
            || query.kind === 'layout-of-paste'
            || query.kind === 'inserter-coverage'
            || query.kind === 'target-rate-max'
            || query.kind === 'machine-facts'
        ) {
            return queryWorker(query);
        }
        return new Promise(() => {});
    },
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
    worker = async data => {
        const key = 'requestId' in data ? data.requestId : undefined;
        await port.onmessage!({ data });
        const response = responses.get(key);
        if (!response) throw new Error(`No worker response for ${data.type}`);
        responses.delete(key);
        return response;
    };
    expect(await worker({ type: 'initialize', factorioData, core: core_assets })).toEqual({ type: 'initialized' });
});

let next_query_id = 0;
async function queryWorker<K extends EngineQuery['kind']>(query: Extract<EngineQuery, { kind: K }>): Promise<EngineAnswers[K]> {
    const response = await worker({ type: 'query', requestId: --next_query_id, query });
    if (response.type !== 'answer') throw new Error(JSON.stringify(response));
    return response.answer as EngineAnswers[K];
}

const MANIFEST = [
    {
        id: 'grenade',
        file: 'grenade.json',
        item: itemRef('grenade'),
        items_per_second: 240,
        copies: 1,
        machines: 1,
        inserters: 2,
        belts: 1,
        chests: 1,
        layout: { file: 'grenade-layout.json', copies: 1, machines: 1, inserters: 2, belts: 1, chests: 1 },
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
    return serializeConfig(build({
        setpoint: { item: itemRef('steel-plate'), items_per_second: 15, copies: 1 },
        machines: [machine(1)], belts: [belt(1)], chests: [infinityChest(1)],
        inserters: [inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }), inserter(2)],
    }));
}

async function setupUntouchedBuild(kind: 'form' | 'layout') {
    if (kind === 'layout') {
        const id = 'untouched-layout';
        const empty_layout = emptyLayoutForm(startingResearch());
        const text = serializeConfig(empty_layout);
        localStorage.setItem(buildKey(id), text);
        localStorage.setItem(LIBRARY_KEY, JSON.stringify({
            version: 1,
            builds: [{ id, name: null, item: null, createdAt: 1, openedAt: 1 }],
        }));
        sessionStorage.setItem(TAB_BUILD_KEY, id);
    }
    await mountApp();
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

type WayIn = 'paste-form' | 'paste-layout' | 'file-form' | 'file-layout' | 'example-form' | 'example-layout' | 'shared' | 'card-layout';

async function runWayIn(way: WayIn) {
    if (way === 'paste-form' || way === 'paste-layout') {
        vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(cable_text);
        await click(header().getByText('Paste from Factorio', { selector: 'button' }));
        const dialog = await screen.findByRole('dialog', {}, SLOW);
        const btn_name = way === 'paste-form' ? 'Import Selected' : 'Edit in the Layout view';
        const btn = within(dialog).getByRole('button', { name: btn_name }) as HTMLButtonElement;
        await waitFor(() => expect(btn.disabled).toBe(false), SLOW);
        await click(btn);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
        return;
    }
    if (way === 'file-form' || way === 'file-layout') {
        const text = way === 'file-form' ? grenadeSample : JSON.stringify(cableBuild());
        const file = { name: `${way}.json`, text: async () => text } as unknown as File;
        const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
        await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
        if (way === 'file-form') await waitFor(() => expect((document.getElementById('target-item') as HTMLInputElement)?.value).toContain('Grenade'), SLOW);
        else await waitFor(() => expect((document.getElementById('target-items-per-second') as HTMLInputElement)?.value).toBe('4'), SLOW);
        return;
    }
    if (way === 'example-form' || way === 'example-layout') {
        const layout_json = JSON.stringify(cableBuild());
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(MANIFEST) };
            if (url.includes('layout')) return { ok: true, status: 200, text: async () => layout_json };
            return { ok: true, status: 200, text: async () => grenadeSample };
        }));
        await click(header().getByLabelText('More options'));
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Try an example…'));
        const dialog = await screen.findByRole('dialog', { name: 'Try an example' }, SLOW);
        await within(dialog).findByRole('button', { name: /Grenade/ }, SLOW);
        if (way === 'example-layout') await click(within(dialog).getByRole('radio', { name: 'Layout view' }));
        await click(within(dialog).getByRole('button', { name: /Grenade/ }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
        if (way === 'example-form') await waitFor(() => expect((document.getElementById('target-item') as HTMLInputElement)?.value).toContain('Grenade'), SLOW);
        else await waitFor(() => expect((document.getElementById('target-items-per-second') as HTMLInputElement)?.value).toBe('4'), SLOW);
        return;
    }
    if (way === 'shared') {
        const parsed = ConfigSchema.parse(JSON.parse(grenadeSample));
        const link = await encodeShareLink({ name: 'Shared Grenade', config: parsed }, '');
        act(() => {
            window.history.replaceState(null, '', link);
            window.dispatchEvent(new HashChangeEvent('hashchange'));
        });
        const dialog = await screen.findByRole('dialog', {}, SLOW);
        await click(within(dialog).getByRole('button', { name: 'Open build' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
        return;
    }
    // card-layout: open Getting started when the intro card is not already shown (e.g. Layout or filled build)
    if (!screen.queryByRole('button', { name: 'Build in the Layout view' })) {
        await click(header().getByLabelText('More options'));
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Getting started'));
    }
    await click(screen.getByRole('button', { name: 'Build in the Layout view' }));
}

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/');
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const OTHER_TAB_CASES: readonly { way: WayIn; start: 'form' | 'layout'; told: boolean }[] = [
    ...(['paste-form', 'paste-layout', 'file-form', 'file-layout', 'example-form', 'example-layout', 'shared', 'card-layout'] as const).flatMap(way =>
        ([true, false] as const).flatMap(told =>
            (['form', 'layout'] as const).map(start => ({ way, start, told })),
        ),
    ),
];

describe('do not overwrite another tab build when an untouched build is replaced', () => {
    it.each(OTHER_TAB_CASES)('$way on untouched $start (told=$told) keeps other tab build byte-for-byte and opens beside', async ({ way, start, told }) => {
        const start_id = await setupUntouchedBuild(start);
        const tab_a_text = saveFromOtherTab(start_id, told);
        if (told) await waitFor(() => expect(messageText()).toContain(CHANGED_ELSEWHERE_MESSAGE), SLOW);

        await runWayIn(way);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });

        expect(activeBuildId()).not.toBe(start_id);
        expect(localStorage.getItem(buildKey(start_id))).toBe(tab_a_text);
        const index = JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as { builds: { id: string; item: { name: string } | null }[] };
        expect(index.builds.find(b => b.id === start_id)?.item?.name).toBe('steel-plate');
        expect(messageText()).toContain(OPENED_BESIDE_MESSAGE);
    });

    it('keeps another tab save intact even when pressing Undo after opening a shared link', async () => {
        const start_id = await setupUntouchedBuild('form');
        // No other tab save yet -> shared link replaces in place or adds with Undo. Seed a saved build first so shared adds beside with Undo.
        cleanup();
        localStorage.clear();
        sessionStorage.clear();
        const saved_id = 'shared-undo-base';
        const initial_text = serializeConfig(build({
            setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 10, copies: 1 },
            machines: [machine(1)], belts: [belt(1)], chests: [infinityChest(1)],
            inserters: [inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }), inserter(2)],
        }));
        localStorage.setItem(buildKey(saved_id), initial_text);
        localStorage.setItem(LIBRARY_KEY, JSON.stringify({
            version: 1,
            builds: [{ id: saved_id, name: 'Original', item: itemRef('iron-gear-wheel'), createdAt: 1, openedAt: 1 }],
        }));
        sessionStorage.setItem(TAB_BUILD_KEY, saved_id);
        await mountApp();
        expect(activeBuildId()).toBe(saved_id);
        expect(start_id).toBeTruthy();

        await runWayIn('shared');
        await waitFor(() => expect(activeBuildId()).not.toBe(saved_id), SLOW);

        // Another tab edits and saves `saved_id` while the shared link is open in this tab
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

    it.each(['paste-form', 'paste-layout', 'file-form', 'file-layout', 'example-form', 'example-layout', 'shared', 'card-layout'] as const)(
        'without another tab save, %s still replaces an untouched form build in place with Undo',
        async (way) => {
            const start_id = await setupUntouchedBuild('form');

            await runWayIn(way);
            await act(async () => { await Promise.resolve(); await Promise.resolve(); });

            expect(activeBuildId()).toBe(start_id);
            const msg_el = document.querySelector<HTMLElement>('[data-message]');
            expect(msg_el).not.toBeNull();
            expect(within(msg_el!).getByRole('button', { name: 'Undo' })).not.toBeNull();
        },
    );

    it.each(['paste-layout', 'file-form', 'example-layout', 'shared'] as const)(
        'without another tab save, %s still replaces an untouched Layout build in place with Undo',
        async (way) => {
            const start_id = await setupUntouchedBuild('layout');

            await runWayIn(way);
            await act(async () => { await Promise.resolve(); await Promise.resolve(); });

            expect(activeBuildId()).toBe(start_id);
            const msg_el = document.querySelector<HTMLElement>('[data-message]');
            expect(msg_el).not.toBeNull();
            expect(within(msg_el!).getByRole('button', { name: 'Undo' })).not.toBeNull();
        },
    );

    const NAMED_UNDO_CASES = (['file-layout', 'example-layout', 'shared'] as const).flatMap(way =>
        ([true, false] as const).map(told => ({ way, told })),
    );

    it.each(NAMED_UNDO_CASES)(
        'Undo after named $way replaced an untouched build in place keeps another tab save intact (told=$told)',
        async ({ way, told }) => {
            const start_id = await setupUntouchedBuild('form');

            // Replace the untouched build in place with a named build
            if (way === 'file-layout') {
                const named_json = JSON.stringify({ ...cableBuild(), name: 'Named cable file' });
                const file = { name: 'named-cable.json', text: async () => named_json } as unknown as File;
                const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
                await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
                await waitFor(() => expect((document.getElementById('target-items-per-second') as HTMLInputElement)?.value).toBe('4'), SLOW);
            } else if (way === 'example-layout') {
                const named_json = JSON.stringify({ ...cableBuild(), name: 'Named cable example' });
                vi.stubGlobal('fetch', vi.fn(async (url: string) => {
                    if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(MANIFEST) };
                    if (url.includes('layout')) return { ok: true, status: 200, text: async () => named_json };
                    return { ok: true, status: 200, text: async () => grenadeSample };
                }));
                await click(header().getByLabelText('More options'));
                await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Try an example…'));
                const dialog = await screen.findByRole('dialog', { name: 'Try an example' }, SLOW);
                await within(dialog).findByRole('button', { name: /Grenade/ }, SLOW);
                await click(within(dialog).getByRole('radio', { name: 'Layout view' }));
                await click(within(dialog).getByRole('button', { name: /Grenade/ }));
                await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
                await waitFor(() => expect((document.getElementById('target-items-per-second') as HTMLInputElement)?.value).toBe('4'), SLOW);
            } else {
                await runWayIn('shared');
            }

            expect(activeBuildId()).toBe(start_id);
            await waitFor(() => expect(localStorage.getItem(buildKey(start_id))).not.toBeNull(), SLOW);
            const undo_msg = document.querySelector<HTMLElement>('[data-message]')!;
            expect(within(undo_msg).getByRole('button', { name: 'Undo' })).not.toBeNull();

            // Another tab saves its own work under the same id
            const tab_a_text = saveFromOtherTab(start_id, told);

            if (told) {
                // Conflict banner replaces the Undo offer; keyboard Undo cannot overwrite Tab A
                await waitFor(() => expect(messageText()).toContain(CHANGED_ELSEWHERE_MESSAGE), SLOW);
                await act(async () => {
                    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
                });
                await act(async () => { await Promise.resolve(); await Promise.resolve(); });
                expect(localStorage.getItem(buildKey(start_id))).toBe(tab_a_text);
            } else {
                // User clicks Undo before any storage notice arrived: must NOT overwrite Tab A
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

    it.each([true, false] as const)(
        'single-tab full storage: Undo of a shared link over a touched build with an unsaved edit never falsely blames another tab (still_full=%s)',
        async (still_full) => {
            const start_id = 'saved-open';
            const v1 = otherTabText();
            localStorage.setItem(buildKey(start_id), v1);
            localStorage.setItem(LIBRARY_KEY, JSON.stringify({
                version: 1,
                builds: [{ id: start_id, name: 'My build', item: itemRef('steel-plate'), createdAt: 1, openedAt: 1 }],
            }));
            sessionStorage.setItem(TAB_BUILD_KEY, start_id);
            await mountApp();

            const setItem = localStorage.setItem.bind(localStorage);
            let block_storage = true;
            const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((k, v) => {
                if (block_storage && (k === LEGACY_BUILD_KEY || k.startsWith('clock-generator-build:') || k === LIBRARY_KEY)) {
                    throw new DOMException('quota', 'QuotaExceededError');
                }
                setItem(k, v);
            });
            try {
                // Make an edit while storage is full -> unsaved edit held in memory, v1 stays in storage
                const rate_input = document.getElementById('target-items-per-second') as HTMLInputElement;
                await act(async () => { fireEvent.change(rate_input, { target: { value: '20' } }); });
                await waitFor(() => expect(messageText()).toContain(STORAGE_FULL_MESSAGE), SLOW);
                expect(localStorage.getItem(buildKey(start_id))).toBe(v1);

                // Open a shared link (added as a second build with Undo; smaller shared build fits so Undo stays open)
                block_storage = false;
                await runWayIn('shared');
                await waitFor(() => expect(activeBuildId()).not.toBe(start_id), SLOW);

                block_storage = still_full;
                const msg_el = document.querySelector<HTMLElement>('[data-message]')!;
                await click(within(msg_el).getByRole('button', { name: 'Undo' }));
                await waitFor(() => expect(activeBuildId()).toBe(start_id), SLOW);
                await act(async () => { await Promise.resolve(); await Promise.resolve(); });

                expect((document.getElementById('target-items-per-second') as HTMLInputElement).value).toBe('20');
                expect(messageText()).not.toContain(CHANGED_ELSEWHERE_MESSAGE);
                expect(messageText()).not.toContain(CHANGED_ELSEWHERE_UNSAVED_MESSAGE);
                if (still_full) {
                    await waitFor(() => expect(messageText()).toContain(STORAGE_FULL_MESSAGE), SLOW);
                    expect(localStorage.getItem(buildKey(start_id))).toBe(v1);
                } else {
                    await waitFor(() => {
                        const saved = JSON.parse(localStorage.getItem(buildKey(start_id))!) as { setpoint: { items_per_second: number } };
                        expect(saved.setpoint.items_per_second).toBe(20);
                    }, SLOW);
                }
            } finally {
                spy.mockRestore();
            }
        },
    );
});

describe('deleted elsewhere does not falsely say the previous build stays in Your builds', () => {
    const BESIDE_WAYS = ['new-build', 'paste-layout', 'file-layout', 'example-layout', 'card-layout', 'shared'] as const;
    const DELETE_CASES = BESIDE_WAYS.flatMap(way => ([true, false] as const).map(told => ({ way, told })));

    it.each(DELETE_CASES)('$way after another tab deleted the open build (told=$told) says nothing false in dialog or banner', async ({ way, told }) => {
        const start_id = 'saved-open';
        const text = otherTabText();
        localStorage.setItem(buildKey(start_id), text);
        localStorage.setItem(LIBRARY_KEY, JSON.stringify({
            version: 1,
            builds: [{ id: start_id, name: 'My build', item: itemRef('steel-plate'), createdAt: 1, openedAt: 1 }],
        }));
        sessionStorage.setItem(TAB_BUILD_KEY, start_id);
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
                if (url.includes('layout')) return { ok: true, status: 200, text: async () => layout_json };
                return { ok: true, status: 200, text: async () => grenadeSample };
            }));
            await click(header().getByLabelText('More options'));
            await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Try an example…'));
            const dialog = await screen.findByRole('dialog', { name: 'Try an example' }, SLOW);
            // Dialog itself must not falsely promise the deleted build is not lost
            expect(dialog.textContent).not.toContain('Your current build is not lost');
            expect(dialog.textContent).toContain('was deleted in another tab');
            await within(dialog).findByRole('button', { name: /Grenade/ }, SLOW);
            await click(within(dialog).getByRole('radio', { name: 'Layout view' }));
            await click(within(dialog).getByRole('button', { name: /Grenade/ }));
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
            await waitFor(() => expect((document.getElementById('target-items-per-second') as HTMLInputElement)?.value).toBe('4'), SLOW);
        } else if (way === 'shared') {
            const parsed = ConfigSchema.parse(JSON.parse(grenadeSample));
            const link = await encodeShareLink({ name: 'Shared Grenade', config: parsed }, '');
            act(() => {
                window.history.replaceState(null, '', link);
                window.dispatchEvent(new HashChangeEvent('hashchange'));
            });
            const dialog = await screen.findByRole('dialog', {}, SLOW);
            // Shared-link dialog must not falsely promise the deleted build stays as it is
            expect(dialog.textContent).not.toContain('stays as it is');
            expect(dialog.textContent).toContain('was deleted in another tab');
            await click(within(dialog).getByRole('button', { name: 'Open build' }));
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
        } else {
            await runWayIn(way);
        }
        await waitFor(() => expect(activeBuildId()).not.toBe(start_id), SLOW);

        expect(localStorage.getItem(buildKey(start_id))).toBeNull();
        const index = JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as { builds: { id: string }[] };
        expect(index.builds.some(b => b.id === start_id)).toBe(false);
        if (way !== 'shared') {
            expect(messageText()).toContain(OPENED_AFTER_DELETE_MESSAGE);
            expect(messageText()).not.toContain('stays in Your builds');
        }
    });

    it.each([true, false] as const)('Try an example updates when another tab restores a deleted build while the dialog is open (told=%s)', async (told) => {
        const start_id = 'saved-open';
        const text = otherTabText();
        const index_with = JSON.stringify({
            version: 1,
            builds: [{ id: start_id, name: 'My build', item: itemRef('steel-plate'), createdAt: 1, openedAt: 1 }],
        });
        localStorage.setItem(buildKey(start_id), text);
        localStorage.setItem(LIBRARY_KEY, index_with);
        sessionStorage.setItem(TAB_BUILD_KEY, start_id);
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
            if (url.includes('layout')) return { ok: true, status: 200, text: async () => layout_json };
            return { ok: true, status: 200, text: async () => grenadeSample };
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

        await click(within(dialog).getByRole('radio', { name: 'Layout view' }));
        await click(within(dialog).getByRole('button', { name: /Grenade/ }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
        await waitFor(() => expect(activeBuildId()).not.toBe(start_id), SLOW);

        expect(localStorage.getItem(buildKey(start_id))).toBe(text);
        expect(messageText()).toContain(OPENED_BESIDE_MESSAGE);
    });

    it.each([true, false] as const)('shared link dialog updates when another tab restores a deleted build while the dialog is open (told=%s)', async (told) => {
        const start_id = 'saved-open';
        const text = otherTabText();
        const index_with = JSON.stringify({
            version: 1,
            builds: [{ id: start_id, name: 'My build', item: itemRef('steel-plate'), createdAt: 1, openedAt: 1 }],
        });
        localStorage.setItem(buildKey(start_id), text);
        localStorage.setItem(LIBRARY_KEY, index_with);
        sessionStorage.setItem(TAB_BUILD_KEY, start_id);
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

        const parsed = ConfigSchema.parse(JSON.parse(grenadeSample));
        const link = await encodeShareLink({ name: 'Shared Grenade', config: parsed }, '');
        act(() => {
            window.history.replaceState(null, '', link);
            window.dispatchEvent(new HashChangeEvent('hashchange'));
        });
        const dialog = await screen.findByRole('dialog', {}, SLOW);
        expect(dialog.textContent).toContain('was deleted in another tab');

        // Another tab clicks Undo while the shared dialog stays open
        localStorage.setItem(buildKey(start_id), text);
        localStorage.setItem(LIBRARY_KEY, index_with);
        act(() => {
            window.dispatchEvent(new StorageEvent('storage', { key: buildKey(start_id), oldValue: null, newValue: text, storageArea: window.localStorage }));
            window.dispatchEvent(new StorageEvent('storage', { key: LIBRARY_KEY, oldValue: JSON.stringify({ version: 1, builds: [] }), newValue: index_with, storageArea: window.localStorage }));
        });

        await waitFor(() => {
            expect(dialog.textContent).not.toContain('was deleted in another tab');
            expect(dialog.textContent).toContain('stays as it is');
        }, SLOW);

        await click(within(dialog).getByRole('button', { name: 'Open build' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
        await waitFor(() => expect(activeBuildId()).not.toBe(start_id), SLOW);
        expect(localStorage.getItem(buildKey(start_id))).toBe(text);
    });

    it('Try an example updates when another tab deletes the open build while the dialog is open', async () => {
        const start_id = 'saved-open';
        const text = otherTabText();
        const index_with = JSON.stringify({
            version: 1,
            builds: [{ id: start_id, name: 'My build', item: itemRef('steel-plate'), createdAt: 1, openedAt: 1 }],
        });
        localStorage.setItem(buildKey(start_id), text);
        localStorage.setItem(LIBRARY_KEY, index_with);
        sessionStorage.setItem(TAB_BUILD_KEY, start_id);
        await mountApp();

        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(MANIFEST) };
            return { ok: true, status: 200, text: async () => grenadeSample };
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

    it.each(['card-layout', 'shared'] as const)('refuses cleanly on full storage when %s opens beside another tab build', async (way) => {
        const start_id = await setupUntouchedBuild('form');
        const tab_a_text = saveFromOtherTab(start_id, false);
        const setItem = localStorage.setItem.bind(localStorage);
        const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((k, v) => {
            if (k === LEGACY_BUILD_KEY || k.startsWith('clock-generator-build:') || k === LIBRARY_KEY) throw new DOMException('quota', 'QuotaExceededError');
            setItem(k, v);
        });
        try {
            await runWayIn(way);
            await act(async () => { await Promise.resolve(); await Promise.resolve(); });

            expect(activeBuildId()).toBe(start_id);
            expect(localStorage.getItem(buildKey(start_id))).toBe(tab_a_text);
            expect(messageText()).toContain(NEW_BUILD_NOT_SAVED_MESSAGE);
        } finally {
            spy.mockRestore();
        }
    });
});
