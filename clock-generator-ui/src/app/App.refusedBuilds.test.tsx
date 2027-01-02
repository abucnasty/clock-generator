// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import { itemRef, setEntityAdditions } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import type * as Configuration from '@/features/configuration';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import { useNotify } from '@/hooks/useMessages';
import { cableLayout } from '@/test/layoutBuild';
import { refusedConfigOf } from '@/test/refusedConfig';
import { encodeShareLink } from '@/test/shareLink';
import { startWorker } from '@/test/simulationWorker';
import { page_builds } from './pageBuilds';
import { buildKey, buildTitles, CHANGED_ELSEWHERE_MESSAGE, CHANGED_ELSEWHERE_UNCHECKED_MESSAGE, CHANGED_ELSEWHERE_UNSAVED_MESSAGE, DELETED_ELSEWHERE_MESSAGE, LIBRARY_KEY, LOAD_OTHER_TAB_LABEL, NEWER_SITE_BANNER_MESSAGE, NOT_PUT_BACK_MESSAGE, NOT_REMOVED_MESSAGE, NOTHING_TO_DOWNLOAD_MESSAGE, ONLY_IN_UNDO_MESSAGE, REFUSED_ELSEWHERE_MESSAGE, REMOVED_BUILD_NOT_BACK, REMOVED_BUILD_SENTENCE, TAB_BUILD_KEY, UNSAVED_BUILD_STAYS_MESSAGE, type LibraryIndex } from '@/utils/buildLibrary';
import { createDefaultConfig } from '@/utils/configForm/formData';
import { savedTextProblem } from '@/utils/formatProblem';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

// The page and its real worker with builds that it does not open: each is refused, kept and handed back.
vi.setConfig({ testTimeout: 30_000 });
const SLOW = { timeout: 10_000 };

const DRAFT = 'This build is a draft from a preview of the Layout view, and this version does not open drafts. Paste its blueprint again, or place its entities again.';
const NEWER = 'This build was made by a newer version of the site: it has format 3.10, and this page opens formats up to 3.0.';

const { build: cableBuild, edit_data, factorio_data } = cableLayout(engine);
const { research, setpoint } = cableBuild();
const draft = { format: 3, blueprint: { item: 'blueprint', entities: [{ entity_number: 1, name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 }, recipe: 'copper-cable' }] }, setpoint, research, additions: { entities: { 1: { crafting_speed: 12.5 } } }, numbers: { machines: { 1: 1 } } };
/** Not as the page writes it, so that a text written again would differ */
const draft_text = `${JSON.stringify({ ...draft, name: 'Kabel – über' }, null, 3)}\n`;
const newer_text = JSON.stringify({ format: '3.10', setpoint: { item: itemRef('copper-cable'), items_per_second: 1, copies: 1 }, entities: [] });
const form_text = `${JSON.stringify(JSON.parse(serializeConfig({ ...createDefaultConfig(), setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 } })), null, 3)}\n`;
const unreadable_text = JSON.stringify({ ...cableBuild(), section: { entities: [999] } });
const unreadable = engine.readLayoutBuild(JSON.parse(unreadable_text) as engine.LayoutBuild, factorio_data);
const unreadable_reason = unreadable.kind === 'refused' ? unreadable.reason : '';
const cable_text = JSON.stringify(cableBuild());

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
/** When set, the reader answers once this is done, and says that it cannot when this is rejected. `by_rate` queues separate gates per read of that rate. */
const reads = vi.hoisted(() => ({ after: null as Promise<void> | null, by_rate: new Map<number, Promise<void>[]>() }));
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: (query: EngineQuery) => {
        if (query.kind !== 'layout-read') return ask(query);
        const rate = (query.build as { setpoint?: { items_per_second?: unknown } } | null)?.setpoint?.items_per_second;
        const queued = typeof rate === 'number' ? reads.by_rate.get(rate) : undefined;
        const gate = reads.after ?? (queued && queued.length > 0 ? queued.shift()! : null);
        return gate === null ? ask(query) : gate.then(() => ask(query));
    },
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
/** The clocks kept in this browser, by their key, and the key that this tab showed last, which a reload keeps */
const clocks = vi.hoisted(() => ({ kept: [] as string[], shown: null as string | null, get: vi.fn<(key: string) => Promise<null>>(async () => null), read: vi.fn((): string | null => null) }));
vi.mock('./pageResults', () => ({ page_results: {
    open: async () => ({ entries: () => clocks.kept.map(key => ({ key, shownAt: 1, pick: null })), get: clocks.get, has: (key: string) => clocks.kept.includes(key), touch: async () => {}, put: () => {}, setPick: async () => {} }),
    readShownMarker: clocks.read, writeShownMarker: (key: string | null) => { clocks.shown = key; },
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
    window.history.replaceState(null, '', '/');
    Object.assign(clocks, { kept: [], shown: null });
    clocks.get.mockClear();
    reads.after = null;
    reads.by_rate.clear();
    clocks.read.mockReset().mockImplementation(() => clocks.shown);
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
    saveBuilds(['draft', draft_text], ['cable', cable_text]);
    await openPage();
    expect(screen.getByText(`A new build is open. ${DRAFT.replace('This build', 'Your last build')} It stays in Your builds, where you can download or remove it.`)).toBeTruthy();
    const made = openId();
    expect(made).not.toBe('draft');
    await act(async () => { page.form!.updateSetpoint('item', itemRef('iron-plate')); });
    expect(localStorage.getItem(buildKey(made))).toContain('iron-plate');
    expect(localStorage.getItem(buildKey('draft'))).toBe(draft_text);

    cleanup();
    await openPage();
    expect(openId()).toBe(made);
    await act(async () => { await page.form!.library.openBuild('cable'); });
    await act(async () => { page.form!.updateSetpoint('copies', 2); });
    // asked for by its id, it is not opened, and the open build stays
    await act(async () => { expect(await page.form!.library.openBuild('draft')).toBe(false); });
    expect(openId()).toBe('cable');
    expect(screen.getByText(`${DRAFT} Your builds lets you download or remove it.`)).toBeTruthy();

    const menu = await buildsMenu('Build cable');
    expect(menu.getByText(DRAFT)).toBeTruthy();
    await click(menu.getByLabelText('Download Build draft'));
    expect(new Uint8Array(await blobs[0].arrayBuffer())).toEqual(new TextEncoder().encode(draft_text));
    expect(localStorage.getItem(buildKey('draft'))).toBe(draft_text);

    await click((await buildsMenu('Build cable')).getByLabelText('Remove Build draft'));
    expect(localStorage.getItem(buildKey('draft'))).toBeNull();
});

it('keeps a newer build in the library and names both versions', async () => {
    saveBuilds(['later', newer_text]);
    await openPage();
    expect(screen.getByText(`A new build is open. ${NEWER.replace('This build', 'Your last build')} It stays in Your builds, where you can download or remove it.`)).toBeTruthy();
    await act(async () => { await page.form!.library.openBuild('later'); });
    expect(screen.getByText(`${NEWER} Reload the page to open it, or download it from Your builds.`)).toBeTruthy();
    expect(localStorage.getItem(buildKey('later'))).toBe(newer_text);
});

it('says in the list why a draft and a newer build that were not open last are refused', async () => {
    saveBuilds(['cable', cable_text], ['draft', draft_text], ['later', newer_text]);
    await openPage();
    const menu = await buildsMenu('Build cable');
    expect(menu.getByText(DRAFT)).toBeTruthy();
    expect(menu.getByText(NEWER)).toBeTruthy();
});

it.each([
    ['a draft', draft_text, 'Drafts from a preview of the Layout view are not opened', DRAFT],
    ['a newer build', newer_text, 'This build was made by a newer version of the site', NEWER],
    ['a build of version 2', form_text, 'This build is no longer supported', 'It uses version 2. Copy the build as a blueprint in Factorio and paste it here.'],
])('says the same of %s from a file, and leaves the open build', async (_name, text, title, sentence) => {
    saveBuilds(['cable', cable_text]);
    await openPage();
    await openFile(text);
    const dialog = within(await screen.findByRole('dialog', { name: title }, SLOW));
    expect(dialog.getByText(sentence, { exact: false })).toBeTruthy();
    await click(dialog.getByText('Close', { selector: 'button' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
    expect(openId()).toBe('cable');
    expect(localStorage.getItem(buildKey('cable'))).toBe(cable_text);
});

it.each([
    ['a draft', draft_text, DRAFT], ['a newer build', newer_text, NEWER], ['a build of version 2', form_text, 'version 2 is no longer supported.'],
    ['a damaged build', form_text.slice(0, 80), 'it is damaged.'], ['a build that the reader refuses', unreadable_text, unreadable_reason],
])('does not load %s that another tab saved over the open build, and offers its text', async (_name, text, sentence) => {
    saveBuilds(['cable', cable_text]);
    await openPage();
    const form = page.form!.config, key = buildKey('cable');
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

const UNSUPPORTED_V2 = 'uses version 2, which is no longer supported. Copy the build as a blueprint in Factorio and paste it here.';
const message = () => document.querySelector('[data-message]')?.textContent ?? '';
const inMessage = (name: string) => within(document.querySelector<HTMLElement>('[data-message]')!).getByText(name, { selector: 'button' });
const keysNow = () => Object.fromEntries(Object.keys(localStorage).map(key => [key, localStorage.getItem(key)]));

it.each([
    ['of version 2', form_text, `A new build is open. Your last build ${UNSUPPORTED_V2} The old build stays in Your builds, where you can download or remove it.`, 'Version 2 is no longer supported.', `This build ${UNSUPPORTED_V2} Your builds lets you download or remove it.`],
    ['that is damaged', form_text.slice(0, 80), 'A new build is open. Your last build is damaged, so this site cannot open it. It stays in Your builds, where you can download or remove it.', 'This build is damaged, so this site cannot open it.', 'This build is damaged, so this site cannot open it. Your builds lets you download or remove it.'],
    ['that the reader refuses', unreadable_text, `A new build is open. This site cannot open your last build: ${unreadable_reason} It stays in Your builds, where you can download or remove it.`, `This site cannot open this build: ${unreadable_reason}`, `This site cannot open this build: ${unreadable_reason} Your builds lets you download or remove it.`],
])('says at the start why the last build, %s, did not open, and lists it with the reason', async (_name, text, notice, sentence, open_notice) => {
    saveBuilds(['old', text], ['cable', cable_text]);
    await openPage();
    await waitFor(() => expect(screen.getByText(notice)).toBeTruthy(), SLOW);
    expect(openId()).not.toBe('old');
    expect((await buildsMenu('Untitled build')).getByText(sentence)).toBeTruthy();
    await act(async () => { expect(await page.form!.library.openBuild('old')).toBe(false); });
    await waitFor(() => expect(screen.getByText(open_notice)).toBeTruthy(), SLOW);
    expect(localStorage.getItem(buildKey('old'))).toBe(text);
});

it.each([['of version 2', form_text], ['that the reader refuses', unreadable_text]])(
    'does not show the clocks of the last build, %s, beside the new one, also after reloads', async (_name, text) => {
        saveBuilds(['old', text], ['cable', cable_text]);
        Object.assign(clocks, { kept: ['of-the-last-build'], shown: 'of-the-last-build' });
        for (let visit = 0; visit < 3; visit++) {
            await openPage();
            await waitFor(() => expect(openId()).not.toBe('old'), SLOW);
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
            cleanup();
        }
        expect(clocks.get).not.toHaveBeenCalled();
    });

it('asks for the clocks shown last at a start with a build that opens', async () => {
    saveBuilds(['cable', cable_text]);
    Object.assign(clocks, { kept: ['of-the-last-build'], shown: 'of-the-last-build' });
    await openPage();
    await waitFor(() => expect(clocks.get).toHaveBeenCalledWith('of-the-last-build'), SLOW);
});

it('names an old build after its item when the list of builds was lost', async () => {
    saveBuilds(['cable', cable_text], ['old', form_text]);
    localStorage.removeItem(LIBRARY_KEY);
    await openPage();
    expect((await buildsMenu('Copper cable')).getByText('Iron gear wheel')).toBeTruthy();
});

it('downloads what is saved at the press, and says so when nothing is', async () => {
    saveBuilds(['cable', cable_text], ['old', form_text]);
    await openPage();
    // a page of an earlier version goes on saving it; the browser tells of it or not
    const newest = form_text.replace('"copies": 1', '"copies": 12');
    localStorage.setItem(buildKey('old'), newest);
    await click((await buildsMenu('Build cable')).getByLabelText('Download Build old'));
    expect(await blobs[0].text()).toBe(newest);
    localStorage.removeItem(buildKey('old'));
    await click((await buildsMenu('Build cable')).getByLabelText('Download Build old'));
    expect(blobs).toHaveLength(1);
    expect(message()).toContain(NOTHING_TO_DOWNLOAD_MESSAGE);
});

it('removes an old build with an Undo that brings text, name and row back and leaves the open build', async () => {
    saveBuilds(['cable', cable_text], ['old', form_text]);
    await openPage();
    const before = keysNow();
    await click((await buildsMenu('Build cable')).getByLabelText('Remove Build old'));
    expect(localStorage.getItem(buildKey('old'))).toBeNull();
    expect(message()).toContain('Build removed: Build old.');
    await click(inMessage('Undo'));
    expect(keysNow()).toEqual(before);
    expect(openId()).toBe('cable');
    expect((await buildsMenu('Build cable')).getByText('Build old')).toBeTruthy();
});

it('comes back beside what another tab saved since under its id', async () => {
    saveBuilds(['cable', cable_text], ['older', form_text]);
    await openPage();
    await click((await buildsMenu('Build cable')).getByLabelText('Remove Build older'));
    localStorage.setItem(buildKey('older'), cable_text);
    await click(inMessage('Undo'));
    expect(message()).toContain('Another tab saved a build in its place, so the removed build came back beside it: Build older.');
    expect((await buildsMenu('Build cable')).getByLabelText('Download Build older')).toBeTruthy();
    expect(localStorage.getItem(buildKey('older'))).toBe(cable_text);
    expect(Object.values(keysNow()).filter(text => text === form_text)).toHaveLength(1);
});

it('says that the version of the other tab stays when the open build is deleted, and brings the own one back beside it', async () => {
    saveBuilds(['cable', cable_text], ['wire', JSON.stringify(cableBuild(2))]);
    await openPage();
    await act(async () => {
        localStorage.setItem(buildKey('cable'), form_text);
        window.dispatchEvent(new StorageEvent('storage', { key: buildKey('cable'), newValue: form_text, storageArea: localStorage }));
    });
    await click((await buildsMenu('Build cable')).getByText('Delete build'));
    await waitFor(() => expect(openId()).toBe('wire'), SLOW);
    expect(message()).toContain('Your version of Build cable is deleted. The version from the other tab stays in Your builds.');
    expect(localStorage.getItem(buildKey('cable'))).toBe(form_text);
    await click(inMessage('Undo'));
    await waitFor(() => expect(openId()).not.toBe('wire'), SLOW);
    expect(localStorage.getItem(buildKey('cable'))).toBe(form_text);
});

it('says so when Remove finds another build in its place', async () => {
    saveBuilds(['cable', cable_text], ['old', form_text]);
    await openPage();
    const menu = await buildsMenu('Build cable');
    localStorage.setItem(buildKey('old'), cable_text);
    await click(menu.getByLabelText('Remove Build old'));
    expect(message()).toContain(NOT_REMOVED_MESSAGE);
    expect(localStorage.getItem(buildKey('old'))).toBe(cable_text);
});

it.each(['in the address at the start', 'put in the address later'])('says what to do in place of a share link %s, reads none of it and touches nothing that is saved', async when => {
    saveBuilds(['cable', cable_text]);
    const read = engine.readLayoutBuild(cableBuild(), factorio_data);
    if (read.kind !== 'read' || read.status !== 'ready') throw new Error('no rows');
    const { hash } = new URL(await encodeShareLink({ name: 'Shared', config: read.config }, 'https://example.com/'));
    const inflate = vi.fn();
    vi.stubGlobal('DecompressionStream', inflate);
    if (when === 'in the address at the start') window.history.replaceState(null, '', hash);
    await openPage();
    const before = keysNow();
    if (when !== 'in the address at the start') {
        window.history.replaceState(null, '', hash);
        await act(async () => { window.dispatchEvent(new Event('hashchange')); });
    }
    const dialog = within(await screen.findByRole('dialog', { name: 'This build is no longer supported' }, SLOW));
    expect(dialog.getByText('This link holds a build of an old version. Ask for its blueprint, or copy the build as a blueprint in Factorio, and paste it here.')).toBeTruthy();
    expect(window.location.hash).toBe('');
    await click(dialog.getByText('Close', { selector: 'button' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
    expect(inflate).not.toHaveBeenCalled();
    expect(keysNow()).toEqual(before);
    expect(openId()).toBe('cable');
});

describe('a removed build stays in Your builds with its own way back', () => {
    const other_text = form_text.replace('"copies": 1', '"copies": 12');
    const quota = () => { throw new DOMException('no', 'QuotaExceededError'); };
    const tell = (key: string, value: string | null) => act(async () => {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
        window.dispatchEvent(new StorageEvent('storage', { key, newValue: value, storageArea: localStorage }));
    });
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    /** The menu under whatever name the open build has now */
    const menuNow = async () => {
        await click(header().getByRole('button', { name: /^Build: / }));
        return within(await waitFor(() => document.querySelector<HTMLElement>('[role="menu"]')!, SLOW));
    };
    const press = async (name: string) => {
        await click((await menuNow()).getByLabelText(name));
        await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull(), SLOW);
    };
    /** The row of a removed build says so, and its Download gives exactly these bytes */
    async function expectRow(title: string, text: string, sentence = REMOVED_BUILD_SENTENCE) {
        const menu = await menuNow();
        expect(document.querySelector('[role="menu"]')!.textContent).toContain(`${title}${sentence}`);
        expect(menu.queryByLabelText(`Remove ${title}`)).toBeNull();
        expect(menu.getByLabelText(`Undo ${title}`)).toBeTruthy();
        await click(menu.getByLabelText(`Download ${title}`));
        expect(await blobs.at(-1)!.text()).toBe(text);
        await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull(), SLOW);
    }
    /** And its Undo in the row puts them back */
    async function undoInRow(title: string, id: string, text: string) {
        await expectRow(title, text);
        await press(`Undo ${title}`);
        expect(localStorage.getItem(buildKey(id))).toBe(text);
        expect((await menuNow()).getByLabelText(`Remove ${title}`)).toBeTruthy();
    }
    async function openAndRemove() {
        saveBuilds(['cable', cable_text], ['old', form_text], ['older', other_text]);
        await openPage();
        await press('Remove Build old');
        expect(localStorage.getItem(buildKey('old'))).toBeNull();
    }

    it('and the message after it, which goes with the Undo in the row', async () => {
        await openAndRemove();
        expect(message()).toContain('Build removed: Build old.');
        await undoInRow('Build old', 'old', form_text);
        expect(message()).toBe('');
    });

    it.each([['Build old', 'old', form_text, 'Build older', 'older', other_text], ['Build older', 'older', other_text, 'Build old', 'old', form_text]])(
        'beside another one, with the Undo of %s first', async (first, first_id, first_text, second, second_id, second_text) => {
            await openAndRemove();
            await press('Remove Build older');
            expect(message()).toContain('Build removed: Build older.');
            await expectRow(second, second_text);
            await undoInRow(first, first_id, first_text);
            await click(document.querySelector('.MuiBackdrop-root')!);
            await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull(), SLOW);
            await undoInRow(second, second_id, second_text);
        });

    it('when a second one is removed while the message of a failed Undo shows', async () => {
        await openAndRemove();
        const full = vi.spyOn(localStorage, 'setItem').mockImplementation(quota);
        await click(inMessage('Undo'));
        expect(message()).toContain(NOT_PUT_BACK_MESSAGE);
        full.mockRestore();
        await press('Remove Build older');
        await tell(buildKey('cable'), JSON.stringify(cableBuild(2)));
        await expectRow('Build old', form_text, REMOVED_BUILD_NOT_BACK);
        await undoInRow('Build older', 'older', other_text);
    });

    it('through a failed Undo, whose message says where it is, until there is room', async () => {
        await openAndRemove();
        const full = vi.spyOn(localStorage, 'setItem').mockImplementation(quota);
        await click(inMessage('Undo'));
        expect(message()).toContain(NOT_PUT_BACK_MESSAGE);
        await expectRow('Build old', form_text, REMOVED_BUILD_NOT_BACK);
        await press('Undo Build old');
        expect(message()).toContain(NOT_PUT_BACK_MESSAGE);
        await expectRow('Build old', form_text, REMOVED_BUILD_NOT_BACK);
        full.mockRestore();
        await press('Undo Build old');
        expect(localStorage.getItem(buildKey('old'))).toBe(form_text);
        expect((await menuNow()).getByLabelText('Remove Build old')).toBeTruthy();
    });

    it.each([['saved as a new build', form_text], ['saved again', null]] as const)('when its room is used at once for the open build, %s', async (_how, theirs) => {
        saveBuilds(['cable', cable_text], ['old', form_text]);
        await openPage();
        await tell(buildKey('cable'), theirs);
        // no room for a build until the old one is out
        const setItem = localStorage.setItem.bind(localStorage), removeItem = localStorage.removeItem.bind(localStorage);
        let is_full = true;
        vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => { if (is_full && key !== LIBRARY_KEY) quota(); setItem(key, value); });
        vi.spyOn(localStorage, 'removeItem').mockImplementation(key => { removeItem(key); if (key === buildKey('old')) is_full = false; });
        await act(async () => { page.form!.updateSetpoint('copies', 7); });
        await waitFor(() => expect(message()).toContain("This browser's storage is full"), SLOW);
        await press('Remove Build old');
        await settle();
        expect(JSON.parse(localStorage.getItem(buildKey(openId()))!)).toMatchObject({ setpoint: { copies: 7 } });
        expect(localStorage.getItem(buildKey('cable')) === theirs).toBe(theirs !== null);
        await undoInRow('Build old', 'old', form_text);
    });

    it.each(['before', 'after'])('when another tab saves the open build %s a failed Undo, and its version is loaded', async when => {
        await openAndRemove();
        const setItem = localStorage.setItem.bind(localStorage);
        const otherTabSaves = async () => {
            for (const rate of [2, 3, 5]) {
                setItem(buildKey('cable'), JSON.stringify(cableBuild(rate)));
                await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: buildKey('cable'), newValue: localStorage.getItem(buildKey('cable')), storageArea: localStorage })); });
            }
        };
        if (when === 'before') await otherTabSaves();
        const full = vi.spyOn(localStorage, 'setItem').mockImplementation(quota);
        await press('Undo Build old');
        full.mockRestore();
        if (when === 'after') await otherTabSaves();
        else await tell(buildKey('cable'), JSON.stringify(cableBuild(6)));
        await waitFor(() => expect(message()).toContain(CHANGED_ELSEWHERE_MESSAGE), SLOW);
        await click(inMessage(LOAD_OTHER_TAB_LABEL));
        await waitFor(() => expect(page.form!.library.conflict.status).toBe('none'), SLOW);
        await expectRow('Build old', form_text, REMOVED_BUILD_NOT_BACK);
        await press('Undo Build old');
        expect(localStorage.getItem(buildKey('old'))).toBe(form_text);
    });

    it('when another tab deletes the open build, or changes the list', async () => {
        await openAndRemove();
        await tell(buildKey('cable'), JSON.stringify(cableBuild(2)));
        await tell(buildKey('cable'), null);
        expect(message()).toContain(DELETED_ELSEWHERE_MESSAGE);
        await expectRow('Build old', form_text);
        await tell(LIBRARY_KEY, JSON.stringify({ version: 1, builds: [] }));
        await undoInRow('Build old', 'old', form_text);
    });

    it('when the last edit could not be read', async () => {
        saveBuilds(['cable', cable_text], ['old', form_text]);
        await openPage();
        let fail!: () => void;
        reads.after = new Promise((_resolve, reject) => { fail = () => reject(new Error('The worker stopped.')); });
        await act(async () => { page.form!.layout!.edit(build => setEntityAdditions([1], { crafting_speed: 9 })(build, edit_data)); });
        await press('Remove Build old');
        await act(async () => { fail(); });
        await waitFor(() => expect(message()).toContain('the build could not be read after it'), SLOW);
        await undoInRow('Build old', 'old', form_text);
    });

    it('when another build is opened, and the open one is deleted', async () => {
        saveBuilds(['cable', cable_text], ['wire', JSON.stringify(cableBuild(2))], ['old', form_text]);
        await openPage();
        await press('Remove Build old');
        await click((await menuNow()).getByRole('menuitemradio', { name: /Build wire/ }));
        await waitFor(() => expect(openId()).toBe('wire'), SLOW);
        await expectRow('Build old', form_text);
        await click((await menuNow()).getByText('Delete build'));
        await waitFor(() => expect(openId()).toBe('cable'), SLOW);
        await undoInRow('Build old', 'old', form_text);
    });
});

describe('an edit that is not saved, since another tab saved the build', () => {
    const copiesOf = (id: string) => (JSON.parse(localStorage.getItem(buildKey(id))!) as { setpoint: { copies: number } }).setpoint.copies;
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    const inMenu = async (choose: (menu: ReturnType<typeof within>) => HTMLElement) => {
        await click(header().getByRole('button', { name: /^Build: / }));
        await click(choose(within(await waitFor(() => document.querySelector<HTMLElement>('[role="menu"]')!, SLOW))));
        await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull(), SLOW);
        await settle();
    };
    const LEAVE = {
        'Open': () => inMenu(menu => menu.getByRole('menuitemradio', { name: /Build wire/ })),
        'New build': () => inMenu(menu => menu.getByText('New build')),
    };
    /** Another tab saves the open build, and the reader answers for it with the function that this gives; `true`: it can read it */
    async function otherTabSaves(text: string) {
        let answer!: (reads_it: boolean) => void;
        reads.after = new Promise((resolve, reject) => { answer = reads_it => reads_it ? resolve() : reject(new Error('The worker stopped.')); });
        await act(async () => {
            localStorage.setItem(buildKey('cable'), text);
            window.dispatchEvent(new StorageEvent('storage', { key: buildKey('cable'), newValue: text, storageArea: localStorage }));
        });
        reads.after = null;
        return async (reads_it = true) => { await act(async () => { answer(reads_it); }); await settle(); };
    }
    const edit = async (copies: number) => { await act(async () => { page.form!.updateSetpoint('copies', copies); }); await settle(); };
    const wire_text = JSON.stringify(cableBuild(2)), theirs = JSON.stringify(cableBuild(9)), newest = JSON.stringify(cableBuild(12));
    async function start() {
        saveBuilds(['cable', cable_text], ['wire', wire_text], ['old', form_text]);
        await openPage();
    }
    const removeOld = () => inMenu(menu => menu.getByLabelText('Remove Build old'));
    /** The build stays open with the edit, and the page says why and what to do */
    async function expectHeld(leave: keyof typeof LEAVE, text: string) {
        await LEAVE[leave]();
        expect(openId()).toBe('cable');
        expect(page.form!.config.setpoint.copies).toBe(3);
        expect(localStorage.getItem(buildKey('cable'))).toBe(text);
        expect(message()).toContain(UNSAVED_BUILD_STAYS_MESSAGE);
        expect(inMessage(LOAD_OTHER_TAB_LABEL)).toBeTruthy();
    }
    /** The answer can come after Remove, or there is none to come: the other tab saved once more after the edit */
    async function heldThenRemove(pending: boolean) {
        await start();
        const answer = await otherTabSaves(theirs);
        await edit(3);
        if (pending) { await removeOld(); return answer; }
        await (await otherTabSaves(newest))();
        await answer();
        await removeOld();
        return null;
    }

    describe.each(Object.keys(LEAVE) as (keyof typeof LEAVE)[])('is not lost at %s', leave => {
        it('after Remove of an old build, when the reader answers late', async () => {
            const answer = await heldThenRemove(true);
            await answer!();
            expect(copiesOf('cable')).toBe(3);
            await LEAVE[leave]();
            expect(openId()).not.toBe('cable');
            expect(copiesOf('cable')).toBe(3);
        });
        it('after Remove of an old build, when the reader has answered', async () => {
            await heldThenRemove(false);
            expect(message()).toContain('Build removed');
            await expectHeld(leave, newest);
        });
        it('after Remove of an old build, when the reader has not answered', async () => {
            await heldThenRemove(true);
            await expectHeld(leave, theirs);
        });
        it('after Remove of an old build, when the reader fails before leaving', async () => {
            const answer = await heldThenRemove(true);
            await answer!(false);
            await expectHeld(leave, theirs);
        });
        it('after Remove of an old build, when the text of the other tab does not open', async () => {
            await start();
            const answer = await otherTabSaves(unreadable_text);
            await edit(3);
            await removeOld();
            await answer();
            const made = openId();
            expect(made).not.toBe('cable');
            expect(copiesOf(made)).toBe(3);
            await LEAVE[leave]();
            expect(copiesOf(made)).toBe(3);
            expect(localStorage.getItem(buildKey('cable'))).toBe(unreadable_text);
        });
        it('after the warning is closed', async () => {
            await heldThenRemove(false);
            await expectHeld(leave, newest);
            await click(within(document.querySelector<HTMLElement>('[data-message]')!).getByLabelText('Close'));
            expect(message()).toBe('');
            await expectHeld(leave, newest);
        });
        it('after the version of the other tab could not be loaded', async () => {
            await heldThenRemove(false);
            await expectHeld(leave, newest);
            reads.after = Promise.reject(new Error('The worker stopped.'));
            reads.after.catch(() => {});
            await click(inMessage(LOAD_OTHER_TAB_LABEL));
            await settle();
            reads.after = null;
            await expectHeld(leave, newest);
        });
    });

    /** Queues one deferred read gate for `rate` (so two concurrent reads of the same text answer separately) */
    function queueRead(rate: number) {
        let resolve!: () => void;
        let reject!: (err: Error) => void;
        const gate = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
        gate.catch(() => {});
        const list = reads.by_rate.get(rate) ?? [];
        list.push(gate);
        reads.by_rate.set(rate, list);
        return async (ok: boolean) => {
            await act(async () => { if (ok) resolve(); else reject(new Error('The worker stopped.')); });
            await settle();
        };
    }

    async function reloadBuild() {
        cleanup();
        reads.by_rate.clear();
        reads.after = null;
        await openPage();
        return page.form!.config.setpoint;
    }

    describe('pressing Load while an edit waits for another tab\'s text', () => {
        async function setupPendingLoad() {
            await start();
            const read1 = queueRead(9);
            const read2 = queueRead(9);
            await act(async () => {
                localStorage.setItem(buildKey('cable'), theirs);
                window.dispatchEvent(new StorageEvent('storage', { key: buildKey('cable'), newValue: theirs, storageArea: localStorage }));
            });
            await settle();
            await edit(3);
            await click(inMessage(LOAD_OTHER_TAB_LABEL));
            await settle();
            return { read1, read2 };
        }

        it.each([['first read first', [0, 1]], ['second read first', [1, 0]]] as const)(
            'loads the other tab\'s version and keeps it in storage and on reload (%s)', async (_how, order) => {
                const { read1, read2 } = await setupPendingLoad();
                const both = [read1, read2];
                for (const i of order) await both[i](true);
                expect(localStorage.getItem(buildKey('cable'))).toBe(theirs);
                expect(page.form!.config.setpoint).toMatchObject({ items_per_second: 9, copies: 1 });
                expect(message()).toContain('Loaded the version from the other tab.');
                expect(inMessage('Undo')).toBeTruthy();
                expect(await reloadBuild()).toMatchObject({ items_per_second: 9, copies: 1 });
            });

        it.each([['first read ok, then Load fails', [0, 1]], ['Load fails, then first read ok', [1, 0]]] as const)(
            'keeps the other tab\'s text and holds the edit when Load fails (%s)', async (_how, order) => {
                const { read1, read2 } = await setupPendingLoad();
                const steps: [() => Promise<void>, () => Promise<void>] = [() => read1(true), () => read2(false)];
                for (const i of order) await steps[i]();
                expect(localStorage.getItem(buildKey('cable'))).toBe(theirs);
                expect(page.form!.config.setpoint).toMatchObject({ items_per_second: 4, copies: 3 });
                expect(message()).toContain('The other tab\'s version could not be loaded');
                expect(page.form!.library.isEditHeld()).toBe(true);
                expect(await reloadBuild()).toMatchObject({ items_per_second: 9, copies: 1 });
            });

        it.each([['first read first', [0, 1]], ['second read first', [1, 0]]] as const)(
            'saves an edit made after pressing Load (%s)', async (_how, order) => {
                const { read1, read2 } = await setupPendingLoad();
                await edit(4);
                const both = [read1, read2];
                for (const i of order) await both[i](true);
                expect(copiesOf('cable')).toBe(4);
                expect(page.form!.config.setpoint).toMatchObject({ items_per_second: 4, copies: 4 });
                expect(message()).toBe('');
                expect(await reloadBuild()).toMatchObject({ items_per_second: 4, copies: 4 });
            });
    });

    it('shows the warning again when a repeated edit\'s check fails after the warning was closed, without storming while visible', async () => {
        await start();
        const check1 = queueRead(9);
        await act(async () => {
            localStorage.setItem(buildKey('cable'), theirs);
            window.dispatchEvent(new StorageEvent('storage', { key: buildKey('cable'), newValue: theirs, storageArea: localStorage }));
        });
        await settle();
        await edit(3);
        const visible_warning = document.querySelector('[data-message]');
        expect(visible_warning).not.toBeNull();
        // Check 1 fails while the warning is still on screen: no message storm (same DOM element stays)
        await check1(false);
        expect(document.querySelector('[data-message]')).toBe(visible_warning);
        // Close the warning, then edit again and fail check 2: warning must be shown again
        await click(within(document.querySelector<HTMLElement>('[data-message]')!).getByLabelText('Close'));
        expect(message()).toBe('');
        const check2 = queueRead(9);
        await edit(4);
        await check2(false);
        expect(localStorage.getItem(buildKey('cable'))).toBe(theirs);
        expect(page.form!.config.setpoint.copies).toBe(4);
        const shown_again = document.querySelector('[data-message]');
        expect(shown_again).not.toBeNull();
        expect(message()).toContain(CHANGED_ELSEWHERE_UNCHECKED_MESSAGE);
        expect(inMessage(LOAD_OTHER_TAB_LABEL)).toBeTruthy();
        // A third failed check while the re-shown warning is still visible does not storm
        const check3 = queueRead(9);
        await edit(5);
        await check3(false);
        expect(document.querySelector('[data-message]')).toBe(shown_again);
    });
});

describe('when a newer version of the site writes the build list or a build while this page is open', () => {
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    const wire_text = JSON.stringify(cableBuild(2));
    const upgradedList = () => {
        const current = JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as LibraryIndex;
        return JSON.stringify({ ...current, version: 2, folders: ['main'] });
    };
    const menuNow = async () => {
        await click(header().getByRole('button', { name: /^Build: / }));
        return within(await waitFor(() => document.querySelector<HTMLElement>('[role="menu"]')!, SLOW));
    };
    const expectMenuReadOnly = async () => {
        const menu = await menuNow();
        for (const label of ['Duplicate build', 'Rename build…', 'Delete build']) {
            expect(menu.getByText(label).closest('[role="menuitem"]')!.getAttribute('aria-disabled')).toBe('true');
        }
        const backdrop = document.querySelector('.MuiBackdrop-root');
        if (backdrop) await click(backdrop);
        await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull(), SLOW);
    };

    it('refuses direct storage writes once the stored build list has a newer version', () => {
        saveBuilds(['cable', cable_text]);
        const v2 = upgradedList();
        localStorage.setItem(LIBRARY_KEY, v2);
        expect(page_builds.writeIndex({ version: 1, builds: [] })).toBe(false);
        expect(page_builds.saveBuild('cable', wire_text)).toBe('failed');
        page_builds.removeBuild('cable');
        expect(localStorage.getItem(LIBRARY_KEY)).toBe(v2);
        expect(localStorage.getItem(buildKey('cable'))).toBe(cable_text);
    });

    it('does not delete or switch away when a newer build list arrives while Delete build loads the next build', async () => {
        saveBuilds(['cable', cable_text], ['wire', wire_text]);
        await openPage();
        let release!: () => void;
        reads.after = new Promise<void>(resolve => { release = resolve; });
        const menu = await menuNow();
        await click(menu.getByText('Delete build'));
        reads.after = null;

        const v2 = upgradedList();
        localStorage.setItem(LIBRARY_KEY, v2);
        await act(async () => { release(); });
        await settle();

        expect(openId()).toBe('cable');
        expect(localStorage.getItem(LIBRARY_KEY)).toBe(v2);
        expect(localStorage.getItem(buildKey('cable'))).toBe(cable_text);
        expect(message()).toContain(NEWER_SITE_BANNER_MESSAGE);
        expect(message()).not.toContain('Build deleted:');
        await expectMenuReadOnly();
    });

    it('turns Your builds read-only and says why when switching builds after a newer build list arrived silently', async () => {
        saveBuilds(['cable', cable_text], ['wire', wire_text], ['old', form_text]);
        await openPage();
        const v2 = upgradedList();
        localStorage.setItem(LIBRARY_KEY, v2);

        await click((await menuNow()).getByRole('menuitemradio', { name: /Build wire/ }));
        await waitFor(() => expect(openId()).toBe('wire'), SLOW);
        await settle();

        expect(localStorage.getItem(LIBRARY_KEY)).toBe(v2);
        expect(message()).toContain(NEWER_SITE_BANNER_MESSAGE);
        const menu = await menuNow();
        expect(menu.getByLabelText('Remove Build old').getAttribute('aria-disabled')).toBe('true');
        for (const label of ['Duplicate build', 'Rename build…', 'Delete build']) {
            expect(menu.getByText(label).closest('[role="menuitem"]')!.getAttribute('aria-disabled')).toBe('true');
        }
    });

    it.each(['duplicate', 'rename', 'delete', 'edit'] as const)('never writes the newer build list on %s, disables menu actions, and keeps open work', async (action) => {
        saveBuilds(['cable', cable_text], ['wire', wire_text], ['old', form_text]);
        await openPage();
        const v2 = upgradedList();
        localStorage.setItem(LIBRARY_KEY, v2);

        if (action === 'duplicate') {
            await click((await menuNow()).getByText('Duplicate build'));
        } else if (action === 'rename') {
            await click((await menuNow()).getByText('Rename build…'));
            const dialog = within(await screen.findByRole('dialog', { name: 'Rename build' }, SLOW));
            fireEvent.change(dialog.getByLabelText('Name'), { target: { value: 'New name' } });
            await click(dialog.getByRole('button', { name: 'Save' }));
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
        } else if (action === 'delete') {
            await click((await menuNow()).getByText('Delete build'));
        } else {
            await act(async () => { page.form!.updateSetpoint('copies', 4); });
        }
        await settle();

        expect(openId()).toBe('cable');
        if (action === 'edit') expect(page.form!.config.setpoint.copies).toBe(4);
        expect(localStorage.getItem(LIBRARY_KEY)).toBe(v2);
        expect(localStorage.getItem(buildKey('cable'))).toBe(cable_text);
        expect(message()).toContain(NEWER_SITE_BANNER_MESSAGE);
        await expectMenuReadOnly();
    });

    it('says the newer-site notice and refuses Remove of a refused build after a newer build list arrived silently', async () => {
        saveBuilds(['cable', cable_text], ['old', form_text]);
        await openPage();
        const v2 = upgradedList();
        localStorage.setItem(LIBRARY_KEY, v2);

        await click((await menuNow()).getByLabelText('Remove Build old'));
        await settle();

        expect(localStorage.getItem(LIBRARY_KEY)).toBe(v2);
        expect(localStorage.getItem(buildKey('old'))).toBe(form_text);
        expect(message()).toContain(NEWER_SITE_BANNER_MESSAGE);
        await expectMenuReadOnly();
    });

    it('shows recovery guidance and the newer-site notice when Undo of Remove meets a newer build list', async () => {
        saveBuilds(['cable', cable_text], ['old', form_text]);
        await openPage();
        await click((await menuNow()).getByLabelText('Remove Build old'));
        await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull(), SLOW);
        expect(localStorage.getItem(buildKey('old'))).toBeNull();

        const v2 = upgradedList();
        localStorage.setItem(LIBRARY_KEY, v2);

        await click((await menuNow()).getByLabelText('Undo Build old'));
        await settle();

        expect(localStorage.getItem(LIBRARY_KEY)).toBe(v2);
        expect(localStorage.getItem(buildKey('old'))).toBeNull();
        expect(message()).toContain(NOT_PUT_BACK_MESSAGE);
        expect(message()).toContain(NEWER_SITE_BANNER_MESSAGE);
        const menu = await menuNow();
        expect(menu.getByLabelText('Download Build old')).toBeTruthy();
        for (const label of ['Duplicate build', 'Rename build…', 'Delete build']) {
            expect(menu.getByText(label).closest('[role="menuitem"]')!.getAttribute('aria-disabled')).toBe('true');
        }
    });

    it.each(['edit', 'switch', 'duplicate', 'delete', 'remove'] as const)('protects a newer build list whose builds are keyed by id on %s', async (action) => {
        saveBuilds(['cable', cable_text], ['wire', wire_text], ['old', form_text]);
        await openPage();
        const current = JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as LibraryIndex;
        const v2_by_id = JSON.stringify({
            version: 2,
            builds: Object.fromEntries(current.builds.map(b => [b.id, b])),
            folders: ['main'],
        });
        localStorage.setItem(LIBRARY_KEY, v2_by_id);

        if (action === 'edit') {
            await act(async () => { page.form!.updateSetpoint('copies', 4); });
        } else if (action === 'switch') {
            await click((await menuNow()).getByRole('menuitemradio', { name: /Build wire/ }));
            await waitFor(() => expect(openId()).toBe('wire'), SLOW);
        } else if (action === 'duplicate') {
            await click((await menuNow()).getByText('Duplicate build'));
        } else if (action === 'delete') {
            await click((await menuNow()).getByText('Delete build'));
        } else {
            await click((await menuNow()).getByLabelText('Remove Build old'));
        }
        await settle();

        expect(localStorage.getItem(LIBRARY_KEY)).toBe(v2_by_id);
        expect(localStorage.getItem(buildKey('cable'))).toBe(cable_text);
        expect(localStorage.getItem(buildKey('old'))).toBe(form_text);
        expect(message()).toContain(NEWER_SITE_BANNER_MESSAGE);
        await expectMenuReadOnly();
    });

    it('does not overwrite a newer build list written during startup index rebuild', async () => {
        const v2 = JSON.stringify({
            version: 2,
            builds: [{ id: 'default', name: 'Newer default', item: null, createdAt: 1, openedAt: 1 }],
            folders: ['main'],
        });
        const getItem = localStorage.getItem.bind(localStorage);
        let injected = false;
        const getSpy = vi.spyOn(localStorage, 'getItem').mockImplementation((key) => {
            const value = getItem(key);
            if (!injected && key === buildKey('default') && value === null) {
                injected = true;
                localStorage.setItem(LIBRARY_KEY, v2);
            }
            return value;
        });
        try {
            await openPage();
        } finally {
            getSpy.mockRestore();
        }
        await settle();

        expect(localStorage.getItem(LIBRARY_KEY)).toBe(v2);
        expect(header().getByRole('button', { name: /Build: Newer default/ })).toBeTruthy();
        expect(message()).toContain(NEWER_SITE_BANNER_MESSAGE);
        await expectMenuReadOnly();
    });

    it('does not lock switching after a newer build list arrives while an edit was held by a conflict, and keeps the edit in Undo', async () => {
        saveBuilds(['cable', cable_text], ['wire', wire_text]);
        await openPage();
        const other_text = JSON.stringify(cableBuild(9));
        localStorage.setItem(buildKey('cable'), other_text);
        await act(async () => { page.form!.updateSetpoint('copies', 3); });
        await settle();
        expect(message()).toContain(CHANGED_ELSEWHERE_UNSAVED_MESSAGE);

        const v2 = upgradedList();
        localStorage.setItem(LIBRARY_KEY, v2);

        await click((await menuNow()).getByRole('menuitemradio', { name: /Build wire/ }));
        await waitFor(() => expect(openId()).toBe('wire'), SLOW);
        await settle();

        expect(message()).toContain(ONLY_IN_UNDO_MESSAGE);
        expect(message()).toContain(NEWER_SITE_BANNER_MESSAGE);
        expect(localStorage.getItem(LIBRARY_KEY)).toBe(v2);
        expect(localStorage.getItem(buildKey('cable'))).toBe(other_text);

        await click(inMessage('Undo'));
        await waitFor(() => expect(openId()).toBe('cable'), SLOW);
        expect(page.form!.config.setpoint.copies).toBe(3);
        expect(localStorage.getItem(LIBRARY_KEY)).toBe(v2);
        expect(localStorage.getItem(buildKey('cable'))).toBe(other_text);
    });

    it.each([true, false] as const)('never overwrites a newer-format build saved by another tab in the same place (told=%s)', async (told) => {
        saveBuilds(['cable', cable_text], ['wire', wire_text]);
        await openPage();
        const newer_format_text = JSON.stringify({ ...cableBuild(9), format: '3.1' });
        localStorage.setItem(buildKey('cable'), newer_format_text);
        if (told) {
            await act(async () => {
                window.dispatchEvent(new StorageEvent('storage', { key: buildKey('cable'), newValue: newer_format_text, storageArea: localStorage }));
            });
            await waitFor(() => expect(message()).toContain(REFUSED_ELSEWHERE_MESSAGE), SLOW);
        }

        // First edit saves as a new build, leaving the newer-format build byte-for-byte in Your builds
        await act(async () => { page.form!.updateSetpoint('copies', 5); });
        await settle();
        const moved_id = openId();
        expect(moved_id).not.toBe('cable');
        expect(localStorage.getItem(buildKey('cable'))).toBe(newer_format_text);
        expect(JSON.parse(localStorage.getItem(buildKey(moved_id))!)).toMatchObject({ setpoint: { copies: 5 } });
        expect(message()).toContain('The version from the other tab stays in Your builds.');

        // A further edit still never touches the newer-format build
        await act(async () => { page.form!.updateSetpoint('copies', 6); });
        await settle();
        expect(localStorage.getItem(buildKey('cable'))).toBe(newer_format_text);
    });
});

describe('in any order of page actions, real messages and another tab', () => {
    function numbersOf(seed: number) {
        let state = seed;
        return (below: number) => {
            state = (state + 0x6d2b79f5) | 0;
            let t = Math.imul(state ^ (state >>> 15), 1 | state);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) % below;
        };
    }

    const flush = () => act(async () => { for (let turn = 0; turn < 14; turn++) await Promise.resolve(); });
    const isBuildKey = (key: string) => key.startsWith('clock-generator-build:') || key === buildKey('default');
    const isRefusedText = (text: string) => savedTextProblem(text) !== null || (JSON.parse(text) as engine.LayoutBuild).section !== undefined;
    const listedIds = () => (JSON.parse(localStorage.getItem(LIBRARY_KEY) ?? '{"builds":[]}') as LibraryIndex).builds.map(({ id }) => id);
    const buildKeys = () => Object.keys(localStorage).filter(isBuildKey);
    const msgEl = () => document.querySelector<HTMLElement>('[data-message]');
    const msgButton = (label: string) => {
        const el = msgEl();
        return el ? within(el).queryByText(label, { selector: 'button' }) : null;
    };
    const msgClose = () => {
        const el = msgEl();
        return el ? within(el).queryByLabelText('Close') : null;
    };

    /** Exposes the real `useNotify` inside `MessageProvider` so a step can raise any plain message */
    let sendPlain!: (text: string) => void;
    function PlainBridge() {
        const notify = useNotify();
        sendPlain = (text: string) => { notify({ severity: 'info', text }); };
        return null;
    }

    async function openMenu() {
        await click(header().getByRole('button', { name: /^Build: / }));
        return within(await waitFor(() => document.querySelector<HTMLElement>('[role="menu"]')!, SLOW));
    }
    async function closeMenu() {
        const backdrop = document.querySelector('.MuiBackdrop-root');
        if (backdrop) await click(backdrop);
        await flush();
    }

    const ALL_STEPS = [
        'edit', 'edit', 'edit',
        'otherTabGood', 'otherTabGood', 'otherTabUnreadable', 'otherTabDelete', 'otherTabOverDeleted',
        'answer', 'answer', 'answer', 'failAnswer', 'failAnswer', 'tellLate',
        'remove', 'undoRemove', 'deleteBuild', 'undoDelete',
        'plainMessage', 'closeMessage', 'loadOther', 'loadOther',
        'open', 'open', 'newBuild', 'newBuild',
    ] as const;

    it.each(Array.from({ length: 24 }, (_, seed) => seed))('keeps the last edit and another tab\'s text with real messages (seed %i)', async seed => {
        const pick = numbersOf(seed + 1), one = <T,>(list: readonly T[]) => list[pick(list.length)];
        const is_race = seed % 2 === 1;
        saveBuilds(['cable', cable_text], ['wire', JSON.stringify(cableBuild(2))], ['old', form_text]);
        render(<MessageProvider><PlainBridge /><App /></MessageProvider>);
        await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
        await waitFor(() => expect(page.form!.is_loaded).toBe(true), SLOW);

        let saves = 0, edits = 0;
        type PendingRead = { kind: 'other' | 'load'; rate: number; id: string; text: string; had_edit?: boolean; finish: (ok: boolean) => void };
        const unanswered: PendingRead[] = [];
        let untold: string | null = null;
        let deleted_id: string | null = null;
        const log: string[] = [];

        /** Last edit made by this tab: must stay in storage, on the page, or in an offered Undo */
        let last_edit: { text: string; saved: boolean; in_undo: boolean } | null = null;
        /** Conflict `{ id, text }` whose check currently has an edit waiting on it */
        let waiting_edit: { id: string; text: string } | null = null;
        /** Latest text written or deleted by another tab per build key */
        const theirs = new Map<string, { text: string | null; told: boolean; pressed: boolean }>();
        let delete_pressed: { key: string; text: string | null } | null = null;
        /** Removed refused rows kept in memory until put back */
        const removed = new Map<string, string>();

        const rateOfText = (text: string): number | null => {
            try {
                const rate = (JSON.parse(text) as { setpoint?: { items_per_second?: unknown } } | null)?.setpoint?.items_per_second;
                return typeof rate === 'number' && rate > 4 ? rate : null;
            } catch {
                return null;
            }
        };
        const enqueueGate = (entry: Omit<PendingRead, 'finish'>) => {
            let finish!: (ok: boolean) => void;
            const gate = new Promise<void>((resolve, reject) => {
                finish = ok => ok ? resolve() : reject(new Error('The worker stopped.'));
            });
            gate.catch(() => {});
            const list = reads.by_rate.get(entry.rate) ?? [];
            list.push(gate);
            reads.by_rate.set(entry.rate, list);
            unanswered.push({ ...entry, finish });
        };

        const noteShownWarning = () => {
            const { current_id: id, banner } = page.form!.library;
            const entry = theirs.get(buildKey(id));
            if (entry && entry.text !== null && banner.kind === 'conflict' && banner.stored_text === entry.text && msgButton(LOAD_OTHER_TAB_LABEL) !== null) {
                entry.told = true;
            }
        };
        const recordOtherTab = (id: string, text: string | null) => {
            const key = buildKey(id);
            const prev = localStorage.getItem(key);
            if (text !== prev) {
                theirs.set(key, { text, told: false, pressed: false });
                if (waiting_edit?.id === id) waiting_edit = null;
                if (last_edit?.saved && prev === last_edit.text && !buildKeys().some(k => k !== key && localStorage.getItem(k) === last_edit!.text)) {
                    last_edit = null;
                }
            }
        };
        const writeOtherTab = async (id: string, text: string | null, hold_read: boolean, rate?: number) => {
            const key = buildKey(id);
            recordOtherTab(id, text);
            const is_told = is_race ? true : pick(4) > 0;
            const affects_open = is_told && id === openId();
            if (hold_read && rate !== undefined && text !== null && affects_open) {
                enqueueGate({ kind: 'other', rate, id, text });
            }
            await act(async () => {
                if (text === null) {
                    localStorage.removeItem(key);
                    const list = JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as LibraryIndex;
                    const next = JSON.stringify({ ...list, builds: list.builds.filter(b => b.id !== id) });
                    localStorage.setItem(LIBRARY_KEY, next);
                    if (is_told) {
                        window.dispatchEvent(new StorageEvent('storage', { key, newValue: null, storageArea: localStorage }));
                        window.dispatchEvent(new StorageEvent('storage', { key: LIBRARY_KEY, newValue: next, storageArea: localStorage }));
                    }
                } else {
                    localStorage.setItem(key, text);
                    if (is_told) window.dispatchEvent(new StorageEvent('storage', { key, newValue: text, storageArea: localStorage }));
                }
            });
            if (!is_told) untold = key;
            await flush();
            // A conflict or deletion banner raised on the newly open build replaces the single-slot Undo of a prior Delete build
            if (affects_open && last_edit?.in_undo && msgButton('Undo') === null) last_edit = null;
        };

        const refusedNow = () => new Map(buildKeys().map(k => [k, localStorage.getItem(k)!] as const).filter(([, t]) => isRefusedText(t)));
        /** Picks only applicable actions in race seeds so two-tab conflicts, Load, failed retries and message changes actually collide */
        const pickRaceStep = (): (typeof ALL_STEPS)[number] => {
            const pool: (typeof ALL_STEPS)[number][] = ['edit', 'edit', 'edit', 'plainMessage', 'open', 'newBuild'];
            if (page.form!.library.conflict.status === 'none') pool.push('otherTabGood', 'otherTabGood', 'otherTabGood');
            else pool.push('otherTabGood');
            if (unanswered.length > 0) pool.push('answer', 'answer', 'answer', 'failAnswer', 'failAnswer', 'failAnswer');
            if (msgButton(LOAD_OTHER_TAB_LABEL) !== null) pool.push('loadOther', 'loadOther', 'loadOther');
            if (msgClose() !== null) pool.push('closeMessage', 'closeMessage');
            if ([...page.form!.library.refused.values()].some(info => !info.removed)) pool.push('remove');
            return one(pool);
        };

        for (let step = 0; step < 30; step++) {
            const name = is_race ? pickRaceStep() : one(ALL_STEPS);
            log.push(name);
            const before_refused = refusedNow();
            let put_back: string | null = null;
            let failed_waiting_edit = false;
            let completed_load: { id: string; text: string } | null = null;
            noteShownWarning();

            if (name === 'edit') {
                const cur_id = openId();
                const entry = theirs.get(buildKey(cur_id));
                const { conflict } = page.form!.library;
                const warned_for_conflict = entry !== undefined && (entry.text === null || (entry.told && conflict.status !== 'none' && conflict.text === entry.text) || entry.text === serializeConfig(page.form!.config));
                if (warned_for_conflict) entry.pressed = true;
                const conflict_rate = conflict.status !== 'none' ? rateOfText(conflict.text) : null;
                // Queue a dedicated gate for a retry check so repeated edits can fail or succeed without touching useLayoutReads
                const has_pending_other = conflict_rate !== null && unanswered.some(u => u.kind === 'other' && u.rate === conflict_rate);
                const queued_retry = warned_for_conflict && conflict.status !== 'none' && conflict_rate !== null && !has_pending_other;
                if (queued_retry) enqueueGate({ kind: 'other', rate: conflict_rate, id: cur_id, text: conflict.text });
                await act(async () => { page.form!.updateSetpoint('copies', 10 + ++edits); });
                await flush();
                const edited_text = serializeConfig(page.form!.config);
                last_edit = { text: edited_text, saved: false, in_undo: false };
                const saved_now = buildKeys().some(k => localStorage.getItem(k) === edited_text);
                if (saved_now && queued_retry) {
                    // The text was already known to open, so the retry gate was not consumed; drop it
                    reads.by_rate.get(conflict_rate!)?.pop();
                    unanswered.pop();
                }
                if (!saved_now && warned_for_conflict && page.form!.library.conflict.status !== 'none') {
                    waiting_edit = { id: openId(), text: page.form!.library.conflict.text };
                } else {
                    waiting_edit = null;
                }
            } else if (name === 'otherTabGood') {
                const id = is_race || pick(4) > 0 ? openId() : one([...listedIds(), openId()]);
                if (listedIds().includes(id)) {
                    before_refused.delete(buildKey(id));
                    const rate = 5 + ++saves / 100;
                    await writeOtherTab(id, JSON.stringify(cableBuild(rate)), is_race ? true : pick(3) > 0, rate);
                }
            } else if (name === 'otherTabUnreadable') {
                const id = pick(4) > 0 ? openId() : one([...listedIds(), openId()]);
                if (listedIds().includes(id)) {
                    before_refused.delete(buildKey(id));
                    if (pick(2) === 0) {
                        await writeOtherTab(id, form_text, false);
                    } else {
                        const rate = 5 + ++saves / 100;
                        const text = JSON.stringify({ ...cableBuild(rate), section: { entities: [999] } });
                        await writeOtherTab(id, text, pick(3) > 0, rate);
                    }
                }
            } else if (name === 'otherTabDelete') {
                const id = openId();
                if (listedIds().includes(id)) {
                    before_refused.delete(buildKey(id));
                    await writeOtherTab(id, null, false);
                }
            } else if (name === 'otherTabOverDeleted') {
                if (deleted_id !== null && !listedIds().includes(deleted_id)) {
                    before_refused.delete(buildKey(deleted_id));
                    const rate = 5 + ++saves / 100;
                    await writeOtherTab(deleted_id, JSON.stringify(cableBuild(rate)), false, rate);
                }
            } else if (name === 'answer' || name === 'failAnswer') {
                if (unanswered.length > 0) {
                    const idx = pick(unanswered.length);
                    const pending = unanswered.splice(idx, 1)[0];
                    const ok = name === 'answer';
                    const was_waiting = !ok && pending.kind === 'other' && waiting_edit !== null
                        && waiting_edit.id === openId() && waiting_edit.text === pending.text
                        && page.form!.library.conflict.status !== 'none' && page.form!.library.conflict.text === pending.text
                        && localStorage.getItem(buildKey(pending.id)) === pending.text;
                    await act(async () => { pending.finish(ok); });
                    await flush();
                    if (pending.kind === 'other' && waiting_edit?.id === pending.id && waiting_edit.text === pending.text) {
                        waiting_edit = null;
                        if (was_waiting) failed_waiting_edit = true;
                    }
                    if (pending.kind === 'load' && ok && message().includes('Loaded the version from the other tab.')) {
                        if (pending.had_edit && last_edit) last_edit.in_undo = true;
                        completed_load = { id: pending.id, text: pending.text };
                    }
                }
            } else if (name === 'tellLate') {
                const key = untold;
                untold = null;
                if (key !== null) {
                    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key, newValue: localStorage.getItem(key), storageArea: localStorage })); });
                    await flush();
                    if (key === buildKey(openId()) && last_edit?.in_undo && msgButton('Undo') === null) last_edit = null;
                }
            } else if (name === 'remove') {
                const removable = [...page.form!.library.refused.entries()].filter(([, info]) => !info.removed).map(([id]) => id);
                if (removable.length > 0) {
                    const chosen_id = one(removable);
                    const chosen_key = buildKey(chosen_id);
                    const chosen_bytes = localStorage.getItem(chosen_key);
                    const chosen_title = buildTitles(page.form!.library.builds).get(chosen_id);
                    const menu = await openMenu();
                    const btn = chosen_title ? menu.queryByLabelText(`Remove ${chosen_title}`) : null;
                    if (btn) {
                        const before_rows = new Set(page.form!.library.refused.keys());
                        await click(btn);
                        await flush();
                        const new_row = [...page.form!.library.refused.entries()].find(([rid, info]) => info.removed && !before_rows.has(rid));
                        if (new_row) {
                            expect(page.form!.library.readSaved(new_row[0]), `removed row bytes after ${log.join(', ')}`).toBe(chosen_bytes);
                            removed.set(new_row[0], chosen_bytes!);
                            before_refused.delete(chosen_key);
                        }
                        if (last_edit?.in_undo) last_edit = null;
                    } else {
                        await closeMenu();
                    }
                }
            } else if (name === 'undoRemove') {
                const btn = message().includes('Build removed:') ? msgButton('Undo') : null;
                if (btn && pick(2) === 0) {
                    const before_removed = new Map(removed);
                    await click(btn);
                    await flush();
                    for (const [rid, text] of before_removed) {
                        if (!page.form!.library.refused.has(rid)) { put_back = text; removed.delete(rid); }
                    }
                } else if (removed.size > 0) {
                    const menu = await openMenu();
                    const undo_btns = menu.queryAllByLabelText(/^Undo /);
                    if (undo_btns.length > 0) {
                        const before_removed = new Map(removed);
                        await click(one(undo_btns));
                        await flush();
                        for (const [rid, text] of before_removed) {
                            if (!page.form!.library.refused.has(rid)) { put_back = text; removed.delete(rid); }
                        }
                        if (last_edit?.in_undo && msgButton('Undo') === null) last_edit = null;
                    } else {
                        await closeMenu();
                    }
                }
            } else if (name === 'deleteBuild') {
                const before_id = openId();
                const key = buildKey(before_id);
                delete_pressed = { key, text: localStorage.getItem(key) };
                const had_edit = last_edit !== null && serializeConfig(page.form!.config) === last_edit.text;
                const menu = await openMenu();
                await click(menu.getByText('Delete build'));
                await flush();
                deleted_id = before_id;
                waiting_edit = null;
                if (had_edit && last_edit) last_edit.in_undo = true;
                else if (last_edit?.in_undo) last_edit = null;
            } else if (name === 'undoDelete') {
                const is_load_undo = message().includes('Loaded the version from the other tab.');
                const is_build_undo = is_load_undo || message().includes('Build deleted:') || message().includes('is deleted.');
                const btn = is_build_undo ? msgButton('Undo') : null;
                if (btn) {
                    if (is_load_undo) {
                        const entry = theirs.get(buildKey(openId()));
                        if (entry && entry.text === serializeConfig(page.form!.config)) entry.pressed = true;
                    }
                    await click(btn);
                    await flush();
                    deleted_id = null;
                    waiting_edit = null;
                    if (last_edit?.in_undo) last_edit.in_undo = false;
                }
            } else if (name === 'plainMessage') {
                await act(async () => { sendPlain(`Note ${step}.`); });
                await flush();
                if (last_edit?.in_undo) last_edit = null;
            } else if (name === 'closeMessage') {
                const close = msgClose();
                if (close) {
                    await click(close);
                    await flush();
                    if (last_edit?.in_undo) last_edit = null;
                }
            } else if (name === 'loadOther') {
                const btn = msgButton(LOAD_OTHER_TAB_LABEL);
                const { conflict } = page.form!.library;
                if (btn && conflict.status !== 'none') {
                    const cur_id = openId();
                    const had_edit = last_edit !== null && serializeConfig(page.form!.config) === last_edit.text;
                    // Pressing Load chooses the other tab's version and gives up any prior overwrite wait
                    const entry = theirs.get(buildKey(cur_id));
                    if (entry && entry.text === conflict.text) {
                        entry.pressed = false;
                        if (!page.form!.library.isEditHeld()) entry.told = false;
                    }
                    waiting_edit = null;
                    const load_rate = rateOfText(conflict.text);
                    if (load_rate !== null && (is_race || pick(3) < 2)) {
                        // Give Load its own independently held read
                        enqueueGate({ kind: 'load', rate: load_rate, id: cur_id, text: conflict.text, had_edit });
                        await click(btn);
                        await flush();
                    } else {
                        await click(btn);
                        await flush();
                        if (message().includes('Loaded the version from the other tab.')) {
                            if (had_edit && last_edit) last_edit.in_undo = true;
                            completed_load = { id: cur_id, text: conflict.text };
                        } else if (last_edit?.in_undo && msgButton('Undo') === null) {
                            last_edit = null;
                        }
                    }
                }
            } else if (name === 'open') {
                const was_deleted_banner = page.form!.library.banner.kind === 'deleted';
                const before_id = openId();
                const menu = await openMenu();
                const others = menu.queryAllByRole('menuitemradio').filter(el => el.getAttribute('aria-checked') !== 'true');
                if (others.length > 0) {
                    await click(one(others));
                    await flush();
                    if (openId() !== before_id) {
                        deleted_id = null;
                        waiting_edit = null;
                        if (last_edit?.in_undo) last_edit = null;
                        if (was_deleted_banner && last_edit && !last_edit.saved) last_edit = null;
                    }
                } else {
                    await closeMenu();
                }
            } else if (name === 'newBuild') {
                const was_deleted_banner = page.form!.library.banner.kind === 'deleted';
                const before_id = openId();
                const menu = await openMenu();
                await click(menu.getByText('New build'));
                await flush();
                if (openId() !== before_id) {
                    deleted_id = null;
                    waiting_edit = null;
                    if (last_edit?.in_undo) last_edit = null;
                    if (was_deleted_banner && last_edit && !last_edit.saved) last_edit = null;
                }
            }

            noteShownWarning();

            // Property 1: the last edit of this tab is in storage, on the page in the open build, or in an offered Undo;
            // if neither in storage nor in Undo, a message on the page says so or Open/New build refuses;
            // and right after an edit whose check failed, the message is there.
            if (last_edit !== null) {
                const in_storage = buildKeys().some(k => localStorage.getItem(k) === last_edit!.text);
                if (in_storage) last_edit.saved = true;
                const on_page = serializeConfig(page.form!.config) === last_edit.text;
                const in_undo = last_edit.in_undo && msgButton('Undo') !== null;
                expect(in_storage || on_page || in_undo, `last edit lost after ${log.join(', ')}`).toBe(true);
                if (!in_storage && !in_undo) {
                    const says_so = message().includes('not saved') || message().includes('deleted in another tab');
                    expect(says_so || page.form!.library.isEditHeld(), `unsaved edit neither told nor held after ${log.join(', ')}`).toBe(true);
                }
            }
            if (failed_waiting_edit) {
                expect(message(), `failed edit check not told after ${log.join(', ')}`).toContain('not saved');
                expect(msgButton(LOAD_OTHER_TAB_LABEL), `failed edit check missing Load after ${log.join(', ')}`).not.toBeNull();
            }
            if (completed_load !== null && openId() === completed_load.id && theirs.get(buildKey(completed_load.id))?.text === completed_load.text) {
                expect(localStorage.getItem(buildKey(completed_load.id)), `storage disagrees with loaded build after ${log.join(', ')}`).toBe(completed_load.text);
            }

            // Property 2: another tab's text is replaced only by an edit or press made after the page told of exactly that text
            for (const [key, { text, pressed }] of theirs) {
                const now = localStorage.getItem(key);
                if (now === text) continue;
                const is_allowed = pressed
                    || (now === null && (name === 'remove' || (delete_pressed?.key === key && delete_pressed.text === text)))
                    || (text === null && (name === 'undoRemove' || name === 'undoDelete'))
                    || (text === null && ['open', 'deleteBuild', 'answer'].includes(name) && now !== null && (JSON.parse(now) as engine.LayoutBuild).entities.length === 0);
                expect(is_allowed, `${key} of another tab ${text === null ? 'deleted' : 'saved'} after ${log.join(', ')}`).toBe(true);
                theirs.delete(key);
            }

            // Refused texts stay byte for byte in storage or in a removed row
            for (const [key, text] of before_refused) expect(localStorage.getItem(key), `refused ${key} after ${log.join(', ')}`).toBe(text);
            for (const [rid, text] of removed) {
                expect(page.form!.library.refused.get(rid)?.removed, `removed row after ${log.join(', ')}`).toBe(true);
                expect(page.form!.library.readSaved(rid), `removed text after ${log.join(', ')}`).toBe(text);
            }
            if (put_back !== null) expect([...refusedNow().values()], `put back after ${log.join(', ')}`).toContain(put_back);
        }
    });
});
