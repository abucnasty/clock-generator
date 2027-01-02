// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { itemRef } from 'clock-generator/light';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useConfigForm } from '@/features/configuration';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import { cableLayout } from '@/test/layoutBuild';
import { buildKey, buildTitles, CHANGED_ELSEWHERE_UNSAVED_MESSAGE, LIBRARY_KEY, refusedOpenNotice, refusedStartNotice, REMOVED_BUILD_NOT_BACK, REMOVED_BUILD_SENTENCE, savedAsNewMessage, TAB_BUILD_KEY, type LibraryIndex } from '@/utils/buildLibrary';
import { createDefaultConfig } from '@/utils/configForm/formData';
import { layoutForm } from '@/utils/configForm/layoutForm';
import { savedTextProblem } from '@/utils/formatProblem';
import type { MessageInput } from '@/utils/messages';
import { page_builds } from './pageBuilds';

// A saved text that the page does not open stays byte for byte under its key until the user removes it, whatever else
// happens to the page, its storage and the other tabs.
const { ask, notify, quiet } = vi.hoisted(() => ({ ask: vi.fn(), notify: vi.fn<(input: MessageInput) => number>(), quiet: vi.fn() }));
vi.mock('@/worker/engineClient', () => ({ askEngine: ask }));
vi.mock('@/hooks/useMessages', () => ({ useNotify: () => notify, useDismissMessage: () => quiet, useAnnounce: () => quiet, useAnnounceMessage: () => quiet }));

const { build: cableBuild, factorio_data } = cableLayout(engine);
const gears = { ...createDefaultConfig(), setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 } };
/** As no page writes it, so that a text written again would differ */
const spaced = (value: object) => `${JSON.stringify(value, null, 3)}\n`;
const form_text = spaced(JSON.parse(serializeConfig(gears)) as object);
const layoutText = (items_per_second = 4) => JSON.stringify(cableBuild(items_per_second));

const KINDS = {
    'made before the Layout view': form_text,
    'made before the Layout view, with a setting of its own time': spaced({ ...JSON.parse(form_text) as object, overrides: { lcm: 3 } }),
    'made before the Layout view, damaged': '{ "format": 2, "setpoint": 7 }',
    'cut off': form_text.slice(0, 90),
    'empty': '',
    'of a Layout build that the reader refuses': spaced({ ...cableBuild(), section: { entities: [999] } }),
    'made before there was a format': spaced(gears),
    'of a newer page': spaced({ ...cableBuild(), format: '3.10' }),
} as const;
type Kind = keyof typeof KINDS;
const KIND_NAMES = Object.keys(KINDS) as Kind[];
const READER_REFUSES: Kind = 'of a Layout build that the reader refuses';

const isRefused = (text: string) => savedTextProblem(text) !== null || (JSON.parse(text) as LayoutBuild).section !== undefined;
const refusalOf = (kind: Kind) => {
    const problem = savedTextProblem(KINDS[kind]);
    if (problem !== null) return { problem };
    const read = engine.readLayoutBuild(JSON.parse(KINDS[kind]) as LayoutBuild, factorio_data);
    return { problem: 'unreadable' as const, reason: read.kind === 'refused' ? read.reason : 'it reads' };
};

const settle = () => act(async () => { for (let turn = 0; turn < 12; turn++) await Promise.resolve(); });
let hold: Promise<void> | null;
/** What the browser does with the storage of the site. `full` takes nothing; a browser at its limit still takes a text that is no longer than the one in its place. */
type StorageState = 'with room' | 'full' | 'full for the list alone' | 'at its limit' | 'blocked';
let storage_state: StorageState;
const isListed = (key: string) => key === LIBRARY_KEY;
const isBuild = (key: string) => key.startsWith('clock-generator-build:') || key === buildKey('default');
/** Past the faults above, as another tab or a test sees it */
const raw = { getItem: localStorage.getItem.bind(localStorage), setItem: localStorage.setItem.bind(localStorage), removeItem: localStorage.removeItem.bind(localStorage) };

beforeEach(() => {
    localStorage.clear(); sessionStorage.clear(); ask.mockReset(); notify.mockReset();
    storage_state = 'with room';
    hold = null;
    const stop = () => { throw new DOMException('no', 'QuotaExceededError'); };
    vi.spyOn(localStorage, 'getItem').mockImplementation(key => storage_state === 'blocked' ? stop() : raw.getItem(key));
    vi.spyOn(localStorage, 'removeItem').mockImplementation(key => storage_state === 'blocked' ? stop() : raw.removeItem(key));
    vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
        if (storage_state === 'blocked' || (storage_state === 'full' && (isListed(key) || isBuild(key))) || (storage_state === 'full for the list alone' && isListed(key))
            || (storage_state === 'at its limit' && value.length > (raw.getItem(key)?.length ?? 0))) stop();
        raw.setItem(key, value);
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    ask.mockImplementation(async (query: { kind: string; build: LayoutBuild }) => {
        if (query.kind !== 'layout-read') throw new Error(`asked for ${query.kind}`);
        const build = structuredClone(query.build);
        if (hold !== null) await hold;
        return structuredClone(engine.readLayoutBuild(build, factorio_data));
    });
});
afterEach(() => { storage_state = 'with room'; cleanup(); });

const indexText = (ids: readonly string[], version = 1) =>
    JSON.stringify({ version, builds: ids.map((id, n) => ({ id, name: `Build ${id}`, item: null, createdAt: n, openedAt: 100 - n })) });
/** Saves builds, the most recently opened one first, which this tab had open */
function save(builds: Record<string, string>, version = 1) {
    raw.setItem(LIBRARY_KEY, indexText(Object.keys(builds), version));
    for (const [id, text] of Object.entries(builds)) raw.setItem(buildKey(id), text);
    sessionStorage.setItem(TAB_BUILD_KEY, Object.keys(builds)[0]);
}
async function open() {
    const page = renderHook(() => useConfigForm(page_builds));
    await settle();
    return page;
}
type Page = Awaited<ReturnType<typeof open>>;
const library = (page: Page) => page.result.current.library;
const edit = async (page: Page, copies: number) => { act(() => page.result.current.updateSetpoint('copies', copies)); await settle(); };
const savedText = (id: string) => raw.getItem(buildKey(id));
/** The list as it is saved; empty when there is none, which the next start finds the builds without */
const listedIds = () => (JSON.parse(raw.getItem(LIBRARY_KEY) ?? '{"builds":[]}') as LibraryIndex).builds.map(({ id }) => id);
/** Another tab writes a build, or deletes it; with `told` the browser tells this page */
async function otherTab(id: string, text: string | null, told = true) {
    if (text === null) raw.removeItem(buildKey(id));
    else raw.setItem(buildKey(id), text);
    if (told) act(() => { window.dispatchEvent(new StorageEvent('storage', { key: buildKey(id), newValue: text, storageArea: localStorage })); });
    await settle();
}

/** Another tab deletes a build: its text, then its row */
async function deletes(id: string, told = true) {
    await otherTab(id, null, told);
    const list = JSON.parse(raw.getItem(LIBRARY_KEY)!) as LibraryIndex;
    raw.setItem(LIBRARY_KEY, JSON.stringify({ ...list, builds: list.builds.filter(build => build.id !== id) }));
    if (told) act(() => { window.dispatchEvent(new StorageEvent('storage', { key: LIBRARY_KEY, newValue: raw.getItem(LIBRARY_KEY), storageArea: localStorage })); });
    await settle();
}

describe.each(KIND_NAMES)('a saved text %s', kind => {
    const text = KINDS[kind];

    it.each([['with room', 1], ['full', 1], ['full for the list alone', 1], ['with room', 2], ['blocked', 1]] as const)(
        'that the page would open first stays, with a storage %s and a list of version %i', async (state, version) => {
            save({ kept: text, other: layoutText() }, version);
            const list = raw.getItem(LIBRARY_KEY);
            storage_state = state;
            const page = await open();
            expect(page.result.current.is_loaded).toBe(true);
            expect(page.result.current.layout?.build.entities).toEqual([]);
            if (state !== 'blocked') {
                expect(library(page).current_id).not.toBe('kept');
                expect(page.result.current.load_notice).toBe(refusedStartNotice(refusalOf(kind), text));
                expect(library(page).refused.get('kept')).toMatchObject({ problem: refusalOf(kind).problem });
                expect(page.result.current.started_in_place).toBe(true);
            }
            expect(savedText('kept')).toBe(text);

            await edit(page, 3);
            act(() => { library(page).renameBuild('Mine'); });
            act(() => page.result.current.resetConfig());
            await edit(page, 5);
            expect(savedText('kept')).toBe(text);
            const made = library(page).current_id;
            if (state === 'with room' && version === 1) {
                expect(JSON.parse(savedText(made)!)).toMatchObject({ format: '3.0', setpoint: { copies: 5 } });
                expect(listedIds()).toEqual(['kept', 'other', made]);
            } else {
                expect(raw.getItem(LIBRARY_KEY)).toBe(list);
                expect(savedText(made)).toBe(state === 'blocked' && made === 'kept' ? text : null);
            }
            page.unmount();

            const again = await open();
            await edit(again, 6);
            expect(savedText('kept')).toBe(text);
        });

    it.each(['with room', 'full'] as const)('that is asked to open from the list stays with its row, and so does the open build (%s)', async state => {
        save({ mine: layoutText(), kept: text });
        storage_state = state;
        const page = await open();
        expect(library(page).current_id).toBe('mine');
        let opened: boolean | undefined;
        await act(async () => { opened = await library(page).openBuild('kept'); });
        expect(opened).toBe(false);
        expect(library(page).current_id).toBe('mine');
        expect(page.result.current.load_notice).toBe(refusedOpenNotice(refusalOf(kind), text));
        expect(library(page).refused.has('kept')).toBe(true);
        await edit(page, 3);
        expect(savedText('kept')).toBe(text);
        expect(listedIds()).toEqual(['mine', 'kept']);
    });

    describe.each([true, false])('that another tab saves over the open build (told: %s)', told => {
        const ACTIONS: Record<string, (page: Page) => Promise<unknown> | void> = {
            'two edits': async page => { await edit(page, 3); await edit(page, 9); },
            'a new name and an edit': async page => { act(() => { library(page).renameBuild('Mine'); }); await settle(); await edit(page, 3); },
            'a reset': async page => { act(() => page.result.current.resetConfig()); await settle(); await edit(page, 9); },
            'a build in its place': async page => {
                let outcome = '';
                act(() => { outcome = library(page).saveInPlace(page.result.current.config); });
                expect(outcome).toBe('newer');
                await edit(page, 3);
                await edit(page, 9);
            },
        };
        it.each(Object.keys(ACTIONS).flatMap(action => (['with room', 'full', 'full for the list alone'] as const).map(state => [action, state] as const)))(
            'stays after %s, %s', async (action, state) => {
                save({ mine: layoutText() });
                const page = await open();
                await edit(page, 2);
                await otherTab('mine', text, told);
                storage_state = state;
                await ACTIONS[action](page);
                expect(savedText('mine')).toBe(text);
                // what is on the page is not lost: under a new id, or still on the page where it says that it is not saved
                if (state === 'with room') {
                    const id = library(page).current_id;
                    expect(id).not.toBe('mine');
                    expect(savedText(id)).toBe(serializeConfig(page.result.current.config));
                    expect(listedIds()).toEqual(['mine', id]);
                    expect(library(page).refused.has('mine')).toBe(true);
                    expect(library(page).banner.kind).toBe('none');
                    expect(notify).toHaveBeenCalledWith({ severity: 'info', text: savedAsNewMessage(buildTitles(library(page).builds).get(id)!) });
                } else {
                    expect(library(page).current_id).toBe('mine');
                    expect(library(page).banner.kind).toBe('storage-full');
                    expect(listedIds()).toEqual(['mine']);
                    // and it is saved once there is room
                    storage_state = 'with room';
                    await edit(page, 8);
                    expect(savedText('mine')).toBe(text);
                    expect(JSON.parse(savedText(library(page).current_id)!)).toMatchObject({ setpoint: { copies: 8 } });
                }
            });

        it.each([true, false])('keeps its name and its row when the open build is renamed (listed: %s)', async listed => {
            save({ mine: layoutText() });
            const page = await open();
            await otherTab('mine', text, told);
            if (!listed) raw.setItem(LIBRARY_KEY, indexText([]));
            act(() => { library(page).renameBuild('Mine'); });
            await edit(page, 3);
            // a text that the reader has not answered for goes on as the open build, with its name, until the next edit
            const is_known = told || !listed || kind !== READER_REFUSES;
            const { builds } = JSON.parse(raw.getItem(LIBRARY_KEY)!) as LibraryIndex;
            expect(builds.map(({ id, name }) => [id, name])).toEqual([['mine', is_known ? 'Build mine' : 'Mine'], [library(page).current_id, 'Mine']]);
            expect(savedText('mine')).toBe(text);
        });

        it('stays with its row after Delete build, and after the Undo of it', async () => {
            save({ mine: layoutText(), other: layoutText(2) });
            const page = await open();
            await otherTab('mine', text, told);
            const { current_meta: meta } = library(page), form = page.result.current.config;
            await act(async () => { await library(page).deleteBuild(); });
            await settle();
            expect(library(page).current_id).toBe('other');
            expect(savedText('mine')).toBe(text);
            expect(listedIds()).toContain('mine');
            act(() => library(page).restore({ meta, form }));
            // at once where the page knows that the text does not open, else from the next edit on
            if (told || kind !== READER_REFUSES) expect(library(page).current_id).not.toBe('mine');
            await edit(page, 7);
            expect(savedText('mine')).toBe(text);
            const id = library(page).current_id;
            expect(['mine', 'other']).not.toContain(id);
            expect(JSON.parse(savedText(id)!)).toMatchObject({ setpoint: { copies: 7, items_per_second: 4 } });
        });
    });

    it('that another tab saves after Delete build stays after the Undo, which has a new id', async () => {
        save({ mine: layoutText() });
        const page = await open();
        const { current_meta: meta } = library(page), form = page.result.current.config;
        let made_id: string | null | undefined;
        await act(async () => { made_id = (await library(page).deleteBuild())?.made_id; });
        expect(savedText('mine')).toBeNull();
        await otherTab('mine', text, false);
        act(() => library(page).restore({ meta, form, remove_id: made_id ?? undefined }));
        await edit(page, 7);
        expect(savedText('mine')).toBe(text);
        expect(library(page).current_id).not.toBe('mine');
    });

    it('is not what opens after Delete build, also when it was open last', async () => {
        save({ mine: layoutText(), kept: text, other: layoutText(2) });
        const page = await open();
        await act(async () => { await library(page).deleteBuild(); });
        expect(library(page).current_id).toBe('other');
        expect(page.result.current.config.setpoint.items_per_second).toBe(2);
        await act(async () => { await library(page).deleteBuild(); });
        // nothing that opens is left: an empty build does
        expect(['kept', 'mine', 'other']).not.toContain(library(page).current_id);
        expect(page.result.current.layout?.build.entities).toEqual([]);
        expect(savedText('kept')).toBe(text);
        expect(listedIds()).toContain('kept');
    });

    it('stays when the list of builds is lost, and is listed again', async () => {
        save({ mine: layoutText(), kept: text });
        raw.removeItem(LIBRARY_KEY);
        const page = await open();
        await edit(page, 3);
        expect(savedText('kept')).toBe(text);
        expect(listedIds()).toContain('kept');
        const item = library(page).builds.find(({ id }) => id === 'kept')!.item;
        const named = ['made before the Layout view', 'made before the Layout view, with a setting of its own time'].includes(kind);
        if (named) expect(item).toEqual(itemRef('iron-gear-wheel'));
        else if (kind !== READER_REFUSES) expect(item).toBeNull();
    });

    it.each([['full', 1], ['with room', 2]] as const)('is not removed by Remove where the page cannot write the list (%s, version %i)', async (state, version) => {
        save({ mine: layoutText(), kept: text }, version);
        const page = await open();
        await act(async () => { await library(page).openBuild('kept'); });
        // a removal makes room, so only the list is out of reach here
        storage_state = state === 'full' ? 'full for the list alone' : state;
        let removed: unknown;
        act(() => { removed = library(page).removeRefused('kept'); });
        expect(removed).toBeNull();
        expect(savedText('kept')).toBe(text);
        expect(listedIds()).toContain('kept');
    });

    it('is removed by Remove alone, and its Undo puts text, name and row back', async () => {
        save({ mine: layoutText(), kept: text });
        const page = await open();
        await act(async () => { await library(page).openBuild('kept'); });
        const row = library(page).builds.find(({ id }) => id === 'kept');
        let removed: ReturnType<ReturnType<typeof library>['removeRefused']> = null;
        act(() => { removed = library(page).removeRefused('kept'); });
        expect(savedText('kept')).toBeNull();
        expect(listedIds()).toEqual(['mine']);
        // in its place in the list, from this page's memory alone
        expect(library(page).builds.map(({ id }) => id)).toEqual(['mine', removed]);
        expect(library(page).refused.get(removed!)).toMatchObject({ problem: refusalOf(kind).problem, removed: true, sentence: REMOVED_BUILD_SENTENCE });
        expect(library(page).readSaved(removed!)).toBe(text);
        act(() => { expect(library(page).putBackRefused(removed!)).toMatchObject({ meta: row, beside: false }); });
        expect(library(page).builds.map(({ id }) => id).sort()).toEqual(['kept', 'mine']);
        act(() => { expect(library(page).putBackRefused(removed!)).toBe('gone'); });
        expect(savedText('kept')).toBe(text);
        expect(library(page).builds.find(({ id }) => id === 'kept')).toEqual(row);
        expect(library(page).refused.has('kept')).toBe(true);
    });

    it.each([['a build that opens', layoutText(7)], ['another one that does not', '{"format":2}']])('comes back beside %s that another tab saved under its id since', async (_what, theirs) => {
        save({ mine: layoutText(), kept: text });
        const page = await open();
        await act(async () => { await library(page).openBuild('kept'); });
        let removed: ReturnType<ReturnType<typeof library>['removeRefused']> = null;
        act(() => { removed = library(page).removeRefused('kept'); });
        await otherTab('kept', theirs);
        let back: ReturnType<ReturnType<typeof library>['putBackRefused']> = 'gone';
        act(() => { back = library(page).putBackRefused(removed!); });
        expect(back).toMatchObject({ beside: true, meta: { name: 'Build kept' } });
        expect(savedText('kept')).toBe(theirs);
        const { id } = (back as unknown as { meta: { id: string } }).meta;
        expect(savedText(id)).toBe(text);
        expect(library(page).refused.has(id)).toBe(true);
    });

    it.each(['full', 'full for the list alone', 'blocked'] as const)('that no longer fits is not put back, and its row stays until it can be (%s)', async state => {
        save({ mine: layoutText(), kept: text });
        const page = await open();
        await act(async () => { await library(page).openBuild('kept'); });
        let removed: ReturnType<ReturnType<typeof library>['removeRefused']> = null;
        act(() => { removed = library(page).removeRefused('kept'); });
        storage_state = state;
        for (let press = 0; press < 2; press++) {
            act(() => { expect(library(page).putBackRefused(removed!)).toBe('failed'); });
            expect(savedText('kept')).toBeNull();
            expect(listedIds()).toEqual(['mine']);
            expect(library(page).refused.get(removed!)).toMatchObject({ removed: true, sentence: REMOVED_BUILD_NOT_BACK });
            expect(library(page).readSaved(removed!)).toBe(text);
        }
        // a page that could not save at all stays so until it is loaded again
        if (state === 'blocked') return;
        storage_state = 'with room';
        // it is no build of this browser: nothing that the page saves has it
        await edit(page, 3);
        expect(listedIds()).toEqual(['mine']);
        act(() => { expect(library(page).putBackRefused(removed!)).toMatchObject({ meta: { id: 'kept', name: 'Build kept' }, beside: false }); });
        expect(savedText('kept')).toBe(text);
        expect(library(page).builds.map(({ id }) => id).sort()).toEqual(['kept', 'mine']);
        expect(library(page).refused.get('kept')?.problem).toBe(refusalOf(kind).problem);
    });
});

it('keeps each removed build in its place', async () => {
    save({ mine: layoutText(), a: form_text, b: form_text, c: form_text });
    const page = await open();
    const places = () => library(page).builds.map(({ name }) => name);
    const before = places();
    for (const id of ['b', 'a', 'c']) act(() => { expect(library(page).removeRefused(id)).not.toBeNull(); });
    expect(places()).toEqual(before);
    expect(listedIds()).toEqual(['mine']);
});

it('asks the worker nothing of a text that its format alone refuses', async () => {
    save({ kept: KINDS['made before the Layout view, damaged'], older: form_text });
    const page = await open();
    await act(async () => { await library(page).openBuild('older'); });
    // only the empty build that is open is read
    expect(ask.mock.calls.map(([query]) => (query as { build: LayoutBuild }).build.format)).not.toContain(2);
    expect(ask.mock.calls.every(([query]) => (query as { build: LayoutBuild }).build.entities.length === 0)).toBe(true);
});

it('keeps an edit made before the reader refused the build, under a new id', async () => {
    const text = KINDS[READER_REFUSES];
    save({ kept: text });
    let answer!: () => void;
    hold = new Promise(resolve => { answer = resolve; });
    const page = await open();
    expect(page.result.current.is_loaded).toBe(false);
    act(() => page.result.current.updateSetpoint('copies', 4));
    answer();
    await settle();
    await edit(page, 5);
    expect(savedText('kept')).toBe(text);
    const id = library(page).current_id;
    expect(id).not.toBe('kept');
    expect(JSON.parse(savedText(id)!)).toMatchObject({ setpoint: { copies: 5 } });
});

describe('a good text that another tab saves over the open build', () => {
    const theirs = layoutText(9);
    const copies = (id: string) => (JSON.parse(savedText(id)!) as LayoutBuild).setpoint.copies;
    /** The other tab saves, and the answer of the reader comes with the call */
    async function savesUnanswered(text: string, told = true) {
        let answer!: () => void;
        hold = new Promise(resolve => { answer = resolve; });
        await otherTab('mine', text, told);
        hold = null;
        return async () => { answer(); await settle(); };
    }
    const stops = () => ask.mockImplementationOnce(async () => { throw new Error('The worker stopped.'); });

    it('is saved over by an edit once the reader answers that it opens, and until then the page says that the edit is not saved', async () => {
        save({ mine: layoutText() });
        const page = await open();
        const answer = await savesUnanswered(theirs);
        await edit(page, 3);
        await edit(page, 4);
        expect(savedText('mine')).toBe(theirs);
        expect(library(page).banner).toMatchObject({ kind: 'conflict', text: CHANGED_ELSEWHERE_UNSAVED_MESSAGE });
        expect(library(page).isEditHeld()).toBe(true);
        await answer();
        expect(copies('mine')).toBe(4);
        expect(listedIds()).toEqual(['mine']);
        expect(library(page).banner.kind).toBe('none');
    });

    it('holds back an edit that came before the page told of it, also after the answer', async () => {
        save({ mine: layoutText() });
        const page = await open();
        const answer = await savesUnanswered(theirs, false);
        hold = new Promise(() => {});
        await edit(page, 3);
        hold = null;
        await answer();
        expect(savedText('mine')).toBe(theirs);
        expect(library(page).isEditHeld()).toBe(true);
    });

    it('is asked for again by the next edit when the check failed', async () => {
        save({ mine: layoutText() });
        const page = await open();
        stops();
        await otherTab('mine', theirs);
        stops();
        await edit(page, 3);
        expect(savedText('mine')).toBe(theirs);
        expect(library(page).isEditHeld()).toBe(true);
        await edit(page, 4);
        expect(copies('mine')).toBe(4);
        expect(listedIds()).toEqual(['mine']);
    });

    it('stays when the edit that waited learns that it does not open', async () => {
        save({ mine: layoutText() });
        const page = await open();
        const answer = await savesUnanswered(KINDS[READER_REFUSES]);
        await edit(page, 3);
        await answer();
        const id = library(page).current_id;
        expect(savedText('mine')).toBe(KINDS[READER_REFUSES]);
        expect(copies(id)).toBe(3);
        expect(listedIds()).toEqual(['mine', id]);
    });

    it('stays with the edit on the page when a newer page has the list by the time of the answer', async () => {
        save({ mine: layoutText() });
        const page = await open();
        const answer = await savesUnanswered(KINDS[READER_REFUSES]);
        await edit(page, 3);
        raw.setItem(LIBRARY_KEY, indexText(['mine'], 2));
        const before = Object.keys(localStorage).sort();
        await answer();
        expect(library(page).current_id).toBe('mine');
        expect(library(page).banner.kind).toBe('not-saving');
        expect(library(page).hasUnsavedBuild()).toBe(true);
        expect(notify).not.toHaveBeenCalled();
        expect(Object.keys(localStorage).sort()).toEqual(before);
    });

    it.each([['in their order', [0, 1]], ['swapped', [1, 0]]] as const)('is not saved over by an edit that waited on the text before it, with the answers %s', async (_how, order) => {
        save({ mine: layoutText() });
        const page = await open();
        const first = await savesUnanswered(theirs);
        await edit(page, 3);
        const answers = [first, await savesUnanswered(layoutText(12))];
        for (const n of order) await answers[n]();
        expect(savedText('mine')).toBe(layoutText(12));
        expect(listedIds()).toEqual(['mine']);
        expect(library(page).banner).toMatchObject({ kind: 'conflict', text: CHANGED_ELSEWHERE_UNSAVED_MESSAGE, stored_text: layoutText(12) });
        expect(library(page).isEditHeld()).toBe(true);
        await edit(page, 5);
        expect(copies('mine')).toBe(5);
    });

    it.each([true, false])('is not taken for the text before it when the reader refuses that one (told: %s)', async told => {
        save({ mine: layoutText() });
        const page = await open();
        const answer = await savesUnanswered(KINDS[READER_REFUSES]);
        await edit(page, 3);
        await otherTab('mine', theirs, told);
        await answer();
        expect(savedText('mine')).toBe(theirs);
        expect(listedIds()).toEqual(['mine']);
        expect(library(page).current_id).toBe('mine');
        expect(library(page).isEditHeld()).toBe(true);
    });

    it('that was deleted before an edit that did not fit is not brought back once there is room, when the page had not told of it', async () => {
        save({ mine: layoutText(), kept: form_text });
        const page = await open();
        storage_state = 'full';
        await deletes('mine', false);
        await edit(page, 3);
        storage_state = 'with room';
        act(() => { expect(library(page).removeRefused('kept')).not.toBeNull(); });
        await settle();
        expect(savedText('mine')).toBeNull();
        expect(library(page).banner.kind).toBe('deleted');
        await edit(page, 5);
        expect(copies('mine')).toBe(5);
    });

    it('is not held against an edit that waited in another build on the same text', async () => {
        save({ mine: layoutText(), other: layoutText(2) });
        const page = await open();
        await savesUnanswered(theirs);
        await edit(page, 3);
        await act(async () => { await library(page).deleteBuild(); });
        expect(library(page).current_id).toBe('other');
        await otherTab('other', theirs);
        expect(library(page).banner).toMatchObject({ kind: 'conflict', stored_text: theirs });
        expect(library(page).isEditHeld()).toBe(false);
        expect(savedText('other')).toBe(theirs);
    });

    it('that was deleted since is not brought back by the answer, and the page says that it is deleted', async () => {
        save({ mine: layoutText() });
        const page = await open();
        const answer = await savesUnanswered(theirs);
        await edit(page, 3);
        await deletes('mine');
        await answer();
        expect(savedText('mine')).toBeNull();
        expect(listedIds()).toEqual([]);
        expect(library(page).banner.kind).toBe('deleted');
        await edit(page, 5);
        expect(copies('mine')).toBe(5);
    });

    it.each([['saves it', theirs, 'conflict'], ['deletes it', null, 'deleted']] as const)('stays as it is when there is room again for an edit from before the other tab %s', async (_what, text, banner) => {
        save({ mine: layoutText(), kept: form_text });
        const page = await open();
        storage_state = 'full';
        await edit(page, 3);
        if (text === null) await deletes('mine');
        else await otherTab('mine', text);
        storage_state = 'with room';
        act(() => { expect(library(page).removeRefused('kept')).not.toBeNull(); });
        await settle();
        expect(savedText('mine')).toBe(text);
        expect(listedIds()).toEqual(text === null ? [] : ['mine']);
        expect(library(page).banner.kind).toBe(banner);
        await edit(page, 5);
        expect(copies('mine')).toBe(5);
    });

    it.each([['saves it', theirs, 'conflict'], ['deletes it', null, 'deleted']] as const)('stays as it is when a conversion that was asked for before ends after the other tab %s', async (_what, text, banner) => {
        save({ mine: layoutText() });
        const page = await open();
        const asked = page.result.current.captureBuildMutation();
        if (text === null) await deletes('mine');
        else await otherTab('mine', text);
        act(() => { page.result.current.commitBuildReplacement(asked, { ...page.result.current.config, _layout: undefined }, () => {}); });
        await settle();
        expect(savedText('mine')).toBe(text);
        expect(library(page).banner.kind).toBe(banner);
    });

    it('stays as it is when the page told of it only after the conversion was asked for', async () => {
        save({ mine: layoutText() });
        const page = await open();
        await otherTab('mine', theirs, false);
        const asked = page.result.current.captureBuildMutation();
        await otherTab('mine', theirs);
        act(() => { page.result.current.commitBuildReplacement(asked, { ...page.result.current.config, _layout: undefined }, () => {}); });
        await settle();
        expect(savedText('mine')).toBe(theirs);
        expect(library(page).banner).toMatchObject({ kind: 'conflict', text: CHANGED_ELSEWHERE_UNSAVED_MESSAGE });
    });

    it('stays when the other tab saves it after the press on Delete build', async () => {
        save({ mine: layoutText(), other: layoutText(2) });
        const page = await open();
        let answer!: () => void;
        hold = new Promise(resolve => { answer = resolve; });
        const told = vi.fn();
        let deleting: Promise<unknown> | undefined;
        act(() => { deleting = library(page).deleteBuild(told); });
        hold = null;
        await otherTab('mine', theirs);
        answer();
        await act(async () => { await deleting; });
        expect(told).toHaveBeenCalledWith(true);
        expect(savedText('mine')).toBe(theirs);
        expect(listedIds()).toEqual(['mine', 'other']);
    });

    it.each([['the only build', {}, 9], ['beside another one', { other: layoutText(2) }, 9], ['with the text of the other one', { other: layoutText(2) }, 2]] as const)(
        'after Delete build stays when that is undone, and the page says that the build is not saved (%s)', async (_what, others, rate) => {
            save({ mine: layoutText(), ...others });
            const page = await open();
            const { current_meta: meta } = library(page), { config: form } = page.result.current;
            let made_id: string | null | undefined;
            await act(async () => { made_id = (await library(page).deleteBuild())?.made_id; });
            await otherTab('mine', layoutText(rate));
            act(() => library(page).restore({ meta, form, remove_id: made_id ?? undefined }));
            await settle();
            expect(savedText('mine')).toBe(layoutText(rate));
            expect(library(page).banner).toMatchObject({ kind: 'conflict', text: CHANGED_ELSEWHERE_UNSAVED_MESSAGE });
            expect(library(page).isEditHeld()).toBe(true);
            await edit(page, 3);
            expect(copies('mine')).toBe(3);
        });

    it.each([['not answered for', true], ['known to open', false]])('is told to Delete build while it is %s: %s', async (_what, stays) => {
        save({ mine: layoutText(), other: layoutText(2) });
        const page = await open();
        const answer = await savesUnanswered(theirs);
        if (!stays) await answer();
        const told = vi.fn();
        await act(async () => { await library(page).deleteBuild(told); });
        expect(told).toHaveBeenCalledWith(stays);
        expect(savedText('mine')).toBe(stays ? theirs : null);
        expect(listedIds()).toEqual(stays ? ['mine', 'other'] : ['other']);
    });
});

it('removes a text that another page changed since the list was shown, and puts back that one', async () => {
    save({ mine: layoutText(), kept: form_text });
    const page = await open();
    const newest = form_text.replace('"copies": 1', '"copies": 8');
    await otherTab('kept', newest, false);
    expect(library(page).readSaved('kept')).toBe(newest);
    let removed: ReturnType<ReturnType<typeof library>['removeRefused']> = null;
    act(() => { removed = library(page).removeRefused('kept'); });
    expect(library(page).readSaved(removed!)).toBe(newest);
    act(() => { library(page).putBackRefused(removed!); });
    expect(savedText('kept')).toBe(newest);
});

it('does not remove a build that opens by now', async () => {
    save({ mine: layoutText(), kept: form_text });
    const page = await open();
    await otherTab('kept', layoutText(9), false);
    act(() => { expect(library(page).removeRefused('kept')).toBeNull(); });
    expect(savedText('kept')).toBe(layoutText(9));
});

it('saves what did not fit once Remove made room', async () => {
    save({ mine: layoutText(), kept: form_text });
    const page = await open();
    storage_state = 'at its limit';
    await edit(page, 600);
    expect(library(page).banner.kind).toBe('storage-full');
    vi.mocked(localStorage.removeItem).mockImplementation(key => { storage_state = 'with room'; raw.removeItem(key); });
    act(() => { expect(library(page).removeRefused('kept')).not.toBeNull(); });
    await settle();
    expect(JSON.parse(savedText('mine')!)).toMatchObject({ setpoint: { copies: 600 } });
    expect(library(page).banner.kind).toBe('none');
});

describe('in any order of what the user, the storage and the other tabs do', () => {
    /** A small generator of numbers from a seed (mulberry32), so that a failure can be run again */
    function numbersOf(seed: number) {
        let state = seed;
        return (below: number) => {
            state = (state + 0x6d2b79f5) | 0;
            let t = Math.imul(state ^ (state >>> 15), 1 | state);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) % below;
        };
    }

    /** The steps of two tabs with one build; what stands twice comes twice as often */
    const RACE_STEPS = ['edit', 'edit', 'edit', 'otherTabUnanswered', 'otherTabUnanswered', 'otherTab', 'otherTab', 'tellLate', 'tellLate', 'theyDelete', 'answer', 'answer', 'answer', 'convert', 'convertEnd', 'convertEnd',
        'delete', 'deleteLate', 'undoDelete', 'otherTabOverDeleted', 'remove', 'undoRemove', 'storage'];

    it.each(Array.from({ length: 300 }, (_, seed) => seed))('a text that does not open is in the storage, or in the row of a removed build (seed %i)', async seed => {
        const pick = numbersOf(seed), one = <T>(of: readonly T[]) => of[pick(of.length)];
        // every second order is about two tabs that save good texts of one build while answers are late
        const is_race = seed % 2 === 1;
        const texts = [...Object.values(KINDS), layoutText(), layoutText(3), layoutText(5)];
        if (is_race) save({ a: layoutText(), b: layoutText(2), c: form_text });
        else save(Object.fromEntries(['default', 'a', 'b', 'c'].map(id => [id, one(texts)])), pick(12) === 0 ? 2 : 1);
        let saves = 0;
        /** The key that another tab wrote to last without a word of the browser */
        let untold: string | null = null;
        /** What another tab saves next: each good text is a new one, so that none of them is known here from before. */
        const theirText = (is_good = is_race ? pick(7) > 0 : pick(3) === 0) => is_good ? layoutText(5 + ++saves / 100) : one(is_race ? [form_text] : Object.values(KINDS));
        let page = await open();
        let deleted: Parameters<ReturnType<typeof library>['restore']>[0] | null = null;
        /** The removed builds by the id of their row, until an Undo saved them or the page is left */
        const removed = new Map<string, string>();
        const keys = () => Object.keys(localStorage).filter(isBuild);
        const refusedNow = () => new Map(keys().map(key => [key, raw.getItem(key)!] as const).filter(([, text]) => isRefused(text)));
        const anyId = () => one([...listedIds(), library(page).current_id]);
        const log: string[] = [];
        /** The checks of the other tabs' texts that the reader has not answered */
        const unanswered: (() => void)[] = [];
        // the open build is in the storage, or this page says that it is not: but for a save that the browser did not tell of, or what a message said
        let told = true;
        const expectSavedOrSaid = () => {
            if (raw.getItem(LIBRARY_KEY) === null || !told) return;
            const { current_id: id, banner, unsaved_reason } = library(page);
            const text = serializeConfig(page.result.current.config);
            const is_empty = page.result.current.layout?.build.entities.length === 0 && savedText(id) === null;
            if (savedText(id) !== text && !is_empty) expect(banner.kind !== 'none' || unsaved_reason !== null, `said after ${log.join(', ')}`).toBe(true);
        };
        /** What only this page has is held as an edit that is not saved, so that no other build opens over it */
        const expectNotLost = () => {
            const { current_id: id, banner, unsaved_reason } = library(page);
            if (savedText(id) !== serializeConfig(page.result.current.config)) {
                expect(library(page).isEditHeld() || banner.kind === 'storage-full' || unsaved_reason !== null, `held after ${log.join(', ')}`).toBe(true);
            }
        };
        /**
         * What another tab did last with a build. `pressed`: the user made an edit here since, when the page showed exactly that
         * text or told of it, so a save may replace it. A build that was deleted comes back by an edit, which the page says.
         */
        const theirs = new Map<string, { text: string | null; pressed: boolean }>();
        /** The text under the key of a build at the press on Delete build, which is what the user deletes */
        let delete_pressed: { key: string; text: string | null } | null = null;
        const knownHere = () => {
            const { current_id: id, banner } = library(page), last = theirs.get(buildKey(id));
            return last && (last.text === null || last.text === serializeConfig(page.result.current.config) || (banner.kind === 'conflict' && banner.stored_text === last.text)) ? last : null;
        };
        const noteEdit = () => { const last = knownHere(); if (last) last.pressed = true; };
        /** A conversion that was asked for, with what the page knew of the other tab then, until it ends */
        let conversion: { asked: ReturnType<Page['result']['current']['captureBuildMutation']>; known: ReturnType<typeof knownHere> } | null = null;
        const noteDelete = () => { const key = buildKey(library(page).current_id); delete_pressed = { key, text: raw.getItem(key) }; };
        /** Nothing here replaces what another tab saved, or brings back what it deleted, but an edit or a press that knew of it */
        const expectTheirs = (name: string) => {
            for (const [key, { text, pressed }] of theirs) {
                const now = raw.getItem(key);
                if (now === text) continue;
                const is_allowed = pressed
                    || (now === null && (name === 'remove' || (delete_pressed?.key === key && delete_pressed.text === text)))
                    || (text === null && (name === 'undoRemove' || name === 'undoDelete'))
                    // a row that is still shown here opens as an empty build
                    || (text === null && ['open', 'delete', 'deleteLate', 'answer'].includes(name) && (JSON.parse(now!) as LayoutBuild).entities.length === 0);
                expect(is_allowed, `${key} of another tab ${text === null ? 'deleted' : 'saved'}, after ${log.join(', ')}`).toBe(true);
                theirs.delete(key);
            }
        };
        const theyDid = (id: string, text: string | null) => {
            // the same text again is no change, and no browser tells of it
            if (text !== savedText(id)) theirs.set(buildKey(id), { text, pressed: false });
        };
        for (let step = 0; step < 30; step++) {
            const before = refusedNow();
            let back: string | null = null;
            const steps: Record<string, () => Promise<unknown> | void> = {
                edit: async () => {
                    const { current_id: id } = library(page), text = savedText(id), is_listed = listedIds().includes(id);
                    await edit(page, 1 + pick(50));
                    expectNotLost();
                    // a good text of another tab makes no second build of it
                    if (is_listed && text !== null && !isRefused(text)) expect(library(page).current_id, `the same build after ${log.join(', ')}`).toBe(id);
                },
                rename: () => act(() => { library(page).renameBuild(pick(2) ? `Name ${pick(9)}` : null); }),
                reset: () => act(() => page.result.current.resetConfig()),
                open: async () => { const id = anyId(); if (id !== library(page).current_id) await act(async () => { await library(page).openBuild(id); }); },
                delete: () => act(async () => {
                    noteDelete();
                    const { current_meta: meta } = library(page), { config: form } = page.result.current;
                    const done = await library(page).deleteBuild();
                    if (done) deleted = { meta, form, remove_id: done.made_id ?? undefined };
                }),
                undoDelete: () => { const back = deleted; deleted = null; if (back) { told = true; act(() => library(page).restore(back)); expectNotLost(); } },
                duplicate: () => act(() => { library(page).duplicateBuild(); }),
                add: () => act(() => { library(page).addSavedBuild(page.result.current.config, null); }),
                inPlace: () => act(() => { library(page).saveInPlace(page.result.current.config); }),
                loadOther: () => act(async () => {
                    // why it cannot be loaded is a message of its own, in place of the warning
                    if (library(page).conflict.status !== 'none' && !await library(page).loadOtherTabVersion(() => {})) told = false;
                }),
                remove: () => {
                    const id = anyId();
                    const text = savedText(id);
                    act(() => { const row = library(page).removeRefused(id); if (row !== null) { removed.set(row, text!); before.delete(buildKey(id)); } });
                },
                undoRemove: () => {
                    if (removed.size === 0) return;
                    const row = one([...removed.keys()]);
                    act(() => { if (library(page).putBackRefused(row) !== 'failed') { back = removed.get(row)!; removed.delete(row); } });
                },
                otherTabUnanswered: async () => {
                    const id = library(page).current_id;
                    if (!listedIds().includes(id)) return;
                    before.delete(buildKey(id));
                    hold = new Promise(resolve => { unanswered.push(resolve); });
                    const text = theirText();
                    told = true;
                    theyDid(id, text);
                    await otherTab(id, text);
                    hold = null;
                },
                otherTabCheckFails: async () => {
                    const id = library(page).current_id;
                    if (!listedIds().includes(id)) return;
                    before.delete(buildKey(id));
                    const answers = ask.getMockImplementation()!;
                    ask.mockImplementation(async () => { throw new Error('The worker stopped.'); });
                    const text = theirText();
                    told = true;
                    theyDid(id, text);
                    await otherTab(id, text);
                    ask.mockImplementation(answers);
                },
                otherTabOverDeleted: () => {
                    if (deleted === null || listedIds().includes(deleted.meta.id)) return;
                    before.delete(buildKey(deleted.meta.id));
                    const text = theirText(true);
                    theyDid(deleted.meta.id, text);
                    return otherTab(deleted.meta.id, text);
                },
                // late, and in any order; one can also never come
                answer: () => { if (unanswered.length > 0) unanswered.splice(pick(unanswered.length), 1)[0](); },
                // the press comes now, and the answer that it waits for comes later
                deleteLate: () => {
                    const { current_meta: meta } = library(page), { config: form } = page.result.current;
                    noteDelete();
                    hold = new Promise(resolve => { unanswered.push(resolve); });
                    act(() => { void library(page).deleteBuild().then(done => { if (done) deleted = { meta, form, remove_id: done.made_id ?? undefined }; }); });
                    hold = null;
                },
                convert: () => { conversion = { asked: page.result.current.captureBuildMutation(), known: knownHere() }; },
                convertEnd: async () => {
                    const ends = conversion;
                    conversion = null;
                    if (ends === null) return;
                    const { config } = page.result.current, build = config._layout?.build;
                    if (build === undefined) return;
                    const next = layoutForm({ ...build, setpoint: { ...build.setpoint, copies: 1 + pick(50) } }, null);
                    act(() => { if (page.result.current.commitBuildReplacement(ends.asked, next, () => {}) && ends.known) ends.known.pressed = true; });
                },
                theyDelete: () => {
                    const { current_id: id } = library(page);
                    if (!listedIds().includes(id)) return;
                    before.delete(buildKey(id));
                    theyDid(id, null);
                    return deletes(id);
                },
                otherTab: () => {
                    if (listedIds().length === 0) return;
                    const id = one(listedIds());
                    const is_told = pick(3) > 0;
                    if (!is_told && id === library(page).current_id) told = false;
                    before.delete(buildKey(id));
                    const text = pick(4) ? theirText() : null;
                    theyDid(id, text);
                    if (!is_told) untold = buildKey(id);
                    return text === null && listedIds().includes(id) ? deletes(id, is_told) : otherTab(id, text, is_told);
                },
                // the browser tells of it only now
                tellLate: () => {
                    const key = untold;
                    untold = null;
                    if (key !== null) act(() => { window.dispatchEvent(new StorageEvent('storage', { key, newValue: raw.getItem(key), storageArea: localStorage })); });
                },
                storage: () => { storage_state = one(['with room', 'with room', 'full', 'full for the list alone', 'at its limit', 'blocked'] as const); },
                reload: async () => { page.unmount(); for (const last of theirs.values()) last.pressed = false; removed.clear(); page = await open(); },
                loseList: async () => { page.unmount(); removed.clear(); raw.removeItem(LIBRARY_KEY); page = await open(); },
            };
            const name = is_race ? one(RACE_STEPS)
                : one(Object.keys(steps).flatMap(key => key === 'edit' ? [key, key, key] : key === 'loseList' ? [] : [key]).concat(pick(8) ? [] : ['loseList']));
            log.push(name);
            if (['edit', 'reload', 'loseList'].includes(name)) told = true;
            // its Undo is no longer offered
            if (['open', 'loadOther', 'reload'].includes(name)) deleted = null;
            if (['edit', 'rename', 'reset', 'inPlace'].includes(name)) noteEdit();
            await steps[name]();
            await settle();
            expectTheirs(name);
            expectSavedOrSaid();
            for (const [key, text] of before) expect(raw.getItem(key), `${key} after ${log.join(', ')}`).toBe(text);
            // one that was removed is in its row with exactly these bytes, or in the storage again
            for (const [row, text] of removed) {
                expect(library(page).refused.get(row)?.removed, `row after ${log.join(', ')}`).toBe(true);
                expect(library(page).readSaved(row), `text of the row after ${log.join(', ')}`).toBe(text);
            }
            if (back !== null) expect([...refusedNow().values()], `put back after ${log.join(', ')}`).toContain(back);
            // and it can be found: in the list as it is saved, or as the page has it where that could not be written
            if (raw.getItem(LIBRARY_KEY) !== null) for (const key of before.keys()) {
                expect(listedIds().map(buildKey), `listed after ${log.join(', ')}`).toContain(key);
            }
        }
        // what the user made last is saved and listed once it can be
        for (const answer of unanswered) answer();
        await settle();
        storage_state = 'with room';
        if (library(page).unsaved_reason === null) {
            await edit(page, 77);
            await edit(page, 78);
            const id = library(page).current_id;
            expect(savedText(id), `saved after ${log.join(', ')}`).toBe(serializeConfig(page.result.current.config));
            // where the list itself was lost, the next start finds the builds by their keys
            if (raw.getItem(LIBRARY_KEY) !== null) expect(listedIds(), `own row after ${log.join(', ')}`).toContain(id);
        }
        page.unmount();
    });
});
