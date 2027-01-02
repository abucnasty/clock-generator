// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import { itemRef, setEntityAdditions } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import type * as Configuration from '@/features/configuration';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import { cableLayout } from '@/test/layoutBuild';
import { refusedConfigOf } from '@/test/refusedConfig';
import { encodeShareLink } from '@/test/shareLink';
import { startWorker } from '@/test/simulationWorker';
import { buildKey, CHANGED_ELSEWHERE_MESSAGE, DELETED_ELSEWHERE_MESSAGE, LIBRARY_KEY, LOAD_OTHER_TAB_LABEL, NOT_PUT_BACK_MESSAGE, NOT_REMOVED_MESSAGE, NOTHING_TO_DOWNLOAD_MESSAGE, REMOVED_BUILD_NOT_BACK, REMOVED_BUILD_SENTENCE, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import { createDefaultConfig } from '@/utils/configForm/formData';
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
/** When set, the reader gives no answer, and says so once this is done */
const read_fails = vi.hoisted(() => ({ after: null as Promise<void> | null }));
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: (query: EngineQuery) => read_fails.after === null || query.kind !== 'layout-read' ? ask(query) : read_fails.after.then(() => { throw new Error('The worker stopped.'); }),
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
    read_fails.after = null;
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
    ['a build made before the Layout view', form_text, 'This build is no longer supported', 'It was made before the Layout view. Copy the build as a blueprint in Factorio and paste it here.'],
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
    ['a draft', draft_text, DRAFT], ['a newer build', newer_text, NEWER], ['a build made before the Layout view', form_text, 'it was made before the Layout view.'],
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

const MADE_BEFORE = 'was made before the Layout view, and this site no longer opens it. Copy the build as a blueprint in Factorio and paste it here.';
const message = () => document.querySelector('[data-message]')?.textContent ?? '';
const inMessage = (name: string) => within(document.querySelector<HTMLElement>('[data-message]')!).getByText(name, { selector: 'button' });
const keysNow = () => Object.fromEntries(Object.keys(localStorage).map(key => [key, localStorage.getItem(key)]));

it.each([
    ['made before the Layout view', form_text, `A new build is open. Your last build ${MADE_BEFORE} The old build stays in Your builds, where you can download or remove it.`, 'Made before the Layout view. This site no longer opens it.'],
    ['that is damaged', form_text.slice(0, 80), 'A new build is open. Your last build is damaged, so this site cannot open it. It stays in Your builds, where you can download or remove it.', 'This build is damaged, so this site cannot open it.'],
    ['that the reader refuses', unreadable_text, `A new build is open. This site cannot open your last build: ${unreadable_reason} It stays in Your builds, where you can download or remove it.`, `This site cannot open this build: ${unreadable_reason}`],
])('says at the start why the last build, %s, did not open, and lists it with the reason', async (_name, text, notice, sentence) => {
    saveBuilds(['old', text], ['cable', cable_text]);
    await openPage();
    await waitFor(() => expect(screen.getByText(notice)).toBeTruthy(), SLOW);
    expect(openId()).not.toBe('old');
    expect((await buildsMenu('Untitled build')).getByText(sentence)).toBeTruthy();
    expect(localStorage.getItem(buildKey('old'))).toBe(text);
});

it.each([['made before the Layout view', form_text], ['that the reader refuses', unreadable_text]])(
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
    expect(dialog.getByText('This link holds a build that was made before the Layout view. Ask for its blueprint, or copy the build as a blueprint in Factorio, and paste it here.')).toBeTruthy();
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
        read_fails.after = new Promise(resolve => { fail = resolve; });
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
