// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import { itemRef } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import type * as Configuration from '@/features/configuration';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import { cableLayout } from '@/test/layoutBuild';
import { shareLinkData } from '@/test/shareLink';
import { startWorker } from '@/test/simulationWorker';
import { backupKey, buildKey, LIBRARY_KEY, LOAD_OTHER_TAB_LABEL, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import { createDefaultConfig } from '@/utils/configForm/formData';
import { refusedConfigOf, type EngineQuery, type WorkerRequest, type WorkerResponse } from '@/worker/types';

// The page and its real worker with a build that a preview of the Layout view saved: it is refused, kept and handed back.
vi.setConfig({ testTimeout: 30_000 });
const SLOW = { timeout: 10_000 };

const DRAFT = 'This build is a draft from a preview of the Layout view, and this version does not open drafts. Paste its blueprint again, or place its entities again.';
const NEWER = 'This build was made by a newer version of the site: it has format 3.10, and this page opens formats up to 3.0.';

const { research, setpoint } = cableLayout(engine).build();
const draft = { format: 3, blueprint: { item: 'blueprint', entities: [{ entity_number: 1, name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 }, recipe: 'copper-cable' }] }, setpoint, research, additions: { entities: { 1: { crafting_speed: 12.5 } } }, numbers: { machines: { 1: 1 } } };
/** Not as the page writes it, so that a text written again would differ */
const draft_text = `${JSON.stringify({ ...draft, name: 'Kabel – über' }, null, 3)}\n`;
const newer_text = JSON.stringify({ format: '3.10', setpoint: { item: itemRef('copper-cable'), items_per_second: 1, copies: 1 }, entities: [] });
const gears_text = serializeConfig({ ...createDefaultConfig(), setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 } });

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
async function ask(query: EngineQuery): Promise<unknown> {
    const response = await worker({ type: 'query', requestId: 1, query: structuredClone(query) });
    if (response.type !== 'answer') throw new Error((response as { message: string }).message);
    return structuredClone(response.answer);
}
type Form = ReturnType<typeof Configuration.useConfigForm>;
const page = vi.hoisted((): { form: Form | null } => ({ form: null }));
vi.mock('@/features/configuration', async importOriginal => {
    const original = await importOriginal<typeof Configuration>();
    return { ...original, useConfigForm: (...args: Parameters<typeof original.useConfigForm>) => (page.form = original.useConfigForm(...args)) };
});
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: (query: EngineQuery) => ask(query),
    createSimulationWorker: () => {
        const port = {
            onmessage: null as null | ((event: { data: WorkerResponse }) => void), onerror: null, terminate() {},
            postMessage(message: WorkerRequest) {
                if (message.type === 'initialize') queueMicrotask(() => port.onmessage?.({ data: { type: 'initialized' } }));
                else if (message.type === 'validate') void worker(message).then(data => port.onmessage?.({ data }));
            },
        };
        return port;
    },
    loadFactorioData: async () => '{}',
}));
vi.mock('./pageResults', () => ({ page_results: {
    open: async () => ({ entries: () => [], put: () => {}, setPick: async () => {} }), readShownMarker: () => null, writeShownMarker: () => {},
} }));

const blobs: Blob[] = [];
beforeAll(async () => {
    const start = await startWorker([]);
    vi.unstubAllGlobals();
    // one request at a time, so that each is given its own answer
    let last: Promise<unknown> = Promise.resolve();
    worker = request => {
        const answer = last.then(() => start(request));
        last = answer.catch(() => {});
        return answer;
    };
});
beforeEach(() => {
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    localStorage.clear();
    sessionStorage.clear();
    blobs.length = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { blobs.push(blob as Blob); return 'blob:saved'; });
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const header = () => within(document.querySelector('header')!);
const click = (element: Element) => act(async () => { fireEvent.click(element); });
const openId = () => sessionStorage.getItem(TAB_BUILD_KEY)!;
async function openPage() {
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
    await waitFor(() => expect(page.form!.is_loaded).toBe(true), SLOW);
}
async function openFile(text: string) {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => { fireEvent.change(input, { target: { files: [new File([text], 'build.json')] } }); });
}
/** The menu of the builds, opened from the button with the open build's title */
async function buildsMenu(title: string) {
    await click(header().getByText(title));
    return within(await waitFor(() => document.querySelector<HTMLElement>('[role="menu"]')!, SLOW));
}
/** Saves builds in this order of opening, the first one last, and lets the tab have the first one open */
function saveBuilds(...builds: [id: string, text: string][]) {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify({ version: 1, builds: builds.map(([id], n) => ({ id, name: `Build ${id}`, item: null, createdAt: n, openedAt: 100 - n })) }));
    for (const [id, text] of builds) localStorage.setItem(buildKey(id), text);
    sessionStorage.setItem(TAB_BUILD_KEY, builds[0][0]);
}

it('keeps the draft that a tab had open through an edit, a reload and another build, and downloads it as it was saved', async () => {
    saveBuilds(['draft', draft_text], ['gears', gears_text]);
    await openPage();
    expect(screen.getByText(`A new build is open. ${DRAFT.replace('This build', 'Your last build')} It stays in Your configurations, where you can download or remove it.`)).toBeTruthy();
    const made = openId();
    expect(made).not.toBe('draft');
    await act(async () => { page.form!.updateSetpoint('item', itemRef('iron-plate')); });
    expect(localStorage.getItem(buildKey(made))).toContain('iron-plate');
    expect(localStorage.getItem(buildKey('draft'))).toBe(draft_text);

    cleanup();
    await openPage();
    expect(openId()).toBe(made);
    await act(async () => { await page.form!.library.openBuild('gears'); });
    await act(async () => { page.form!.updateSetpoint('copies', 2); });
    // asked for by its id, it is not opened, and the open build stays
    await act(async () => { expect(await page.form!.library.openBuild('draft')).toBe(false); });
    expect(openId()).toBe('gears');
    expect(screen.getByText(`${DRAFT} Your configurations lets you download or remove it.`)).toBeTruthy();

    const menu = await buildsMenu('Build gears');
    expect(menu.getByText(DRAFT)).toBeTruthy();
    await click(menu.getByLabelText('Download Build draft'));
    expect(new Uint8Array(await blobs[0].arrayBuffer())).toEqual(new TextEncoder().encode(draft_text));
    expect(localStorage.getItem(buildKey('draft'))).toBe(draft_text);
    expect(localStorage.getItem(backupKey('draft'))).toBeNull();

    await click((await buildsMenu('Build gears')).getByLabelText('Remove Build draft'));
    expect(localStorage.getItem(buildKey('draft'))).toBeNull();
});

it('keeps a newer build in the library and names both versions', async () => {
    saveBuilds(['later', newer_text]);
    await openPage();
    expect(screen.getByText(`A new build is open. ${NEWER.replace('This build', 'Your last build')} It stays in Your configurations, where you can download or remove it.`)).toBeTruthy();
    await act(async () => { await page.form!.library.openBuild('later'); });
    expect(screen.getByText(`${NEWER} Reload the page to open it, or download it from Your configurations.`)).toBeTruthy();
    expect(localStorage.getItem(buildKey('later'))).toBe(newer_text);
});

it('says in the list why a draft and a newer build that were not open last are refused', async () => {
    saveBuilds(['gears', gears_text], ['draft', draft_text], ['later', newer_text]);
    await openPage();
    const menu = await buildsMenu('Build gears');
    expect(menu.getByText(DRAFT)).toBeTruthy();
    expect(menu.getByText(NEWER)).toBeTruthy();
});

it.each([
    ['a draft', draft_text, 'Drafts from a preview of the Layout view are not opened', DRAFT],
    ['a newer build', newer_text, 'This configuration was made by a newer version of the site', NEWER],
])('says the same of %s from a file and from a share link, and leaves the open build', async (_name, text, title, sentence) => {
    saveBuilds(['gears', gears_text]);
    await openPage();
    const refusal = async () => {
        const dialog = within(await screen.findByRole('dialog', { name: title }, SLOW));
        expect(dialog.getByText(sentence, { exact: false })).toBeTruthy();
        await click(dialog.getByText('Close', { selector: 'button' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
    };
    await openFile(text);
    await refusal();
    window.history.replaceState(null, '', `#build=1.${await shareLinkData(JSON.stringify({ name: null, config: JSON.parse(text) as unknown }))}`);
    await act(async () => { window.dispatchEvent(new Event('hashchange')); });
    await refusal();
    expect(openId()).toBe('gears');
    expect(localStorage.getItem(buildKey('gears'))).toBe(gears_text);

    // a configuration still opens
    await openFile(gears_text.replace('iron-gear-wheel', 'iron-plate'));
    await waitFor(() => expect(page.form!.config.setpoint.item?.name).toBe('iron-plate'), SLOW);
});

it.each([['a draft', draft_text, DRAFT], ['a newer build', newer_text, NEWER]])('does not load %s that another tab saved over the open build, and offers its text', async (_name, text, sentence) => {
    saveBuilds(['gears', gears_text]);
    await openPage();
    const form = page.form!.config, key = buildKey('gears');
    localStorage.setItem(key, text);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key, newValue: text })); });
    await click(screen.getByRole('button', { name: LOAD_OTHER_TAB_LABEL }));
    await waitFor(() => expect(document.querySelector('[data-message]')?.textContent).toContain(`The other tab's version could not be loaded, so nothing changed: ${sentence}`), SLOW);
    expect(page.form!.config).toBe(form);
    expect(localStorage.getItem(key)).toBe(text);
    await click(screen.getByRole('button', { name: 'Download' }));
    expect(new Uint8Array(await blobs[0].arrayBuffer())).toEqual(new TextEncoder().encode(text));
    expect(localStorage.getItem(key)).toBe(text);
});

it('refuses a draft in the worker with the same sentence', async () => {
    expect(await ask({ kind: 'layout-read', build: draft })).toEqual({ kind: 'refused', reason: DRAFT });
    expect(await ask({ kind: 'saved-config', config: draft })).toMatchObject({ problem: DRAFT, refused: 'draft' });
    expect(await ask({ kind: 'saved-config', config: JSON.parse(newer_text) as unknown })).toMatchObject({ problem: NEWER, refused: 'newer' });
    const error = await ask({ kind: 'config-file', config: draft }).catch((reason: unknown) => reason);
    expect(refusedConfigOf(error)).toBe('draft');
});
