import { itemRef, withConfigFormat } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import { build } from '../test/fixtures';
import { DEFAULT_DISPLAY_PREFERENCES, DISPLAY_PREFERENCES_KEY, readDisplayPreferences, writeDisplayPreferences } from './displayPreferences';
import { INTRO_STORAGE_KEY, readIntroDismissed, writeIntroDismissed } from './introCard';
import {
    byRecency,
    buildFileName,
    buildKey,
    buildSyncBanner,
    buildTitles,
    CHANGED_ELSEWHERE_MESSAGE,
    CHANGED_ELSEWHERE_UNSAVED_MESSAGE,
    classifyStorageEvent,
    cleanName,
    copyName,
    decideBuildSync,
    INITIAL_BUILD_SYNC,
    LEGACY_BUILD_KEY,
    LIBRARY_KEY,
    nextConflict,
    NO_CONFLICT,
    openLibrary,
    readIndex,
    REFUSED_ELSEWHERE_MESSAGE,
    refusedBuildText,
    refusedOpenNotice,
    refusedStartNotice,
    removeBuild,
    renameBuild,
    setBuildItem,
    storedBuildStatus,
    TAB_BUILD_KEY,
    touchBuild,
    UNTITLED_BUILD,
    upsertBuild,
    type BuildMeta,
    type BuildSyncAction,
    type BuildSyncDecision,
    type BuildSyncState,
    type ConflictState,
    type LibraryIndex,
    type StorageLike,
    type StoredBuildStatus,
} from './buildLibrary';

describe('older saved build messages', () => {
    it.each([
        ['listed build label', refusedBuildText({ problem: 'old' }, '{}')],
        ['startup notice', refusedStartNotice({ problem: 'old' })],
        ['open notice', refusedOpenNotice({ problem: 'old' })],
    ])('names the 0.34.0 cutoff in the %s', (_, message) => {
        expect(message).toContain('before 0.34.0');
    });
});

/** A Map-backed storage that records its writes; `setItem` throws when `full` */
function fakeStorage(entries: Record<string, string> = {}, { full = false } = {}) {
    const map = new Map(Object.entries(entries));
    const writes: string[] = [];
    const storage: StorageLike = {
        getItem: (key) => map.get(key) ?? null,
        setItem: (key, value) => {
            if (full) throw new Error('QuotaExceededError');
            writes.push(key);
            map.set(key, value);
        },
        removeItem: (key) => {
            writes.push(key);
            map.delete(key);
        },
        key: (i) => [...map.keys()][i] ?? null,
        get length() {
            return map.size;
        },
    };
    return { storage, map, writes };
}

const savedForm = (name: string) => JSON.stringify(withConfigFormat(build({ setpoint: { item: itemRef(name), items_per_second: 1, copies: 1 } })));

const meta = (id: string, more: Partial<BuildMeta> = {}): BuildMeta => ({ id, name: null, item: null, createdAt: 1, openedAt: 1, ...more });
const indexOf = (...builds: BuildMeta[]): LibraryIndex => ({ version: 1, builds });
const idsOf = (index: LibraryIndex) => index.builds.map((build) => build.id);

it('migrates builds independently of the theme and intro settings saved in the same browser', () => {
    const { storage, map } = fakeStorage({
        [LEGACY_BUILD_KEY]: savedForm('logistic-science-pack'),
        [DISPLAY_PREFERENCES_KEY]: '{"version":1,"density":"compact","scheme":"light"}',
    });
    expect(readDisplayPreferences(null)).toEqual(DEFAULT_DISPLAY_PREFERENCES);
    expect(readIntroDismissed(storage)).toBe(false);
    writeIntroDismissed(storage);
    writeDisplayPreferences(storage, readDisplayPreferences(storage));

    expect(openLibrary(storage, null, 100).active_id).toBe('default');
    expect(readDisplayPreferences(storage)).toEqual({ version: 1, scheme: 'light' });
    expect(map.get(DISPLAY_PREFERENCES_KEY)).toBe('{"version":1,"scheme":"light"}');
    expect(map.get(INTRO_STORAGE_KEY)).toBe('true');
    expect(readIntroDismissed(storage)).toBe(true);
});

describe('openLibrary: migration', () => {
    // the first time, with no index: whatever was saved under the old key is the default build, as it is
    it('chooses a default build and writes only the index', () => {
        const cases: [string, string | undefined, string][] = [
            ['on empty storage', undefined, ''],
            ['from the single saved build, with its recipe', savedForm('logistic-science-pack'), 'logistic-science-pack'],
            ['when the saved text cannot be read, with no recipe', '{broken', ''],
            ['when this version refuses the draft, with nothing read from it', JSON.stringify({ format: 3, blueprint: {}, setpoint: { item: itemRef('copper-cable') } }), ''],
        ];
        for (const [, text, recipe] of cases) {
            const { storage, map, writes } = fakeStorage(text === undefined ? {} : { [LEGACY_BUILD_KEY]: text });
            const library = openLibrary(storage, null, 100);
            expect(library.active_id).toBe('default');
            expect(library.index.builds).toEqual([meta('default', { item: recipe ? itemRef(recipe) : null, createdAt: 100, openedAt: 100 })]);
            expect(writes).toEqual([LIBRARY_KEY]);
            expect(JSON.parse(map.get(LIBRARY_KEY)!)).toEqual(library.index);
            expect(map.get(LEGACY_BUILD_KEY)).toBe(text);
        }
    });

    it('rebuilds an invalid index from the saved builds', () => {
        const cases: [string, Record<string, string>, string[]][] = [
            // with no index, the build under the old key looks like the first time, yet others were made since
            ['a removed index', { [LEGACY_BUILD_KEY]: savedForm('iron-gear-wheel') }, ['default', 'abc']],
            ['an index that is a list', { [LIBRARY_KEY]: '[]' }, ['abc']],
            ['an index with no builds', { [LIBRARY_KEY]: '{"version": 1}' }, ['abc']],
            ['an index whose version is text', { [LIBRARY_KEY]: '{"version": "1", "builds": []}' }, ['abc']],
            ['an index of null', { [LIBRARY_KEY]: 'null' }, ['abc']],
            ['an index of version 0', { [LIBRARY_KEY]: '{"version": 0, "builds": []}' }, ['abc']],
        ];
        for (const [, stored, ids] of cases) {
            const { storage, writes } = fakeStorage({ ...stored, 'clock-generator-build:abc': savedForm('electronic-circuit') });
            expect(idsOf(openLibrary(storage, null, 100).index)).toEqual(ids);
            expect(writes).toEqual([LIBRARY_KEY]);
        }
    });

    it('leaves an index that exists alone', () => {
        const index = indexOf(meta('default', { item: itemRef('iron-gear-wheel') }), meta('abc', { openedAt: 5 }));
        const { storage, writes } = fakeStorage({ [LIBRARY_KEY]: JSON.stringify(index) });
        const library = openLibrary(storage, null, 100);
        expect(library.index).toEqual(index);
        expect(library.writable).toBe(true);
        expect(writes).toEqual([]);
    });

    it('rebuilds a corrupt index from the builds, leaving out backups, and removes nothing', () => {
        const { storage, map, writes } = fakeStorage({
            [LIBRARY_KEY]: '{broken',
            [LEGACY_BUILD_KEY]: savedForm('iron-gear-wheel'),
            'clock-generator-build:abc': savedForm('electronic-circuit'),
            'clock-generator-build:def': savedForm('logistic-science-pack'),
            'clock-generator-build:abc.backup': '{old',
            'clock-generator-config.backup': '{old',
        });
        const library = openLibrary(storage, null, 100);
        expect(library.index.builds.map((build) => [build.id, build.item?.name])).toEqual([
            ['default', 'iron-gear-wheel'],
            ['abc', 'electronic-circuit'],
            ['def', 'logistic-science-pack'],
        ]);
        expect(writes).toEqual([LIBRARY_KEY]);
        expect(map.size).toBe(6);
    });

    it('reads an index of a newer version for what it knows, and never writes it', () => {
        const text = JSON.stringify({ version: 2, builds: [{ ...meta('abc', { item: itemRef('iron-gear-wheel') }), colour: 'red' }], folders: [] });
        const { storage, writes } = fakeStorage({ [LIBRARY_KEY]: text });
        const library = openLibrary(storage, null, 100);
        expect(library.writable).toBe(false);
        expect(library.index.builds).toEqual([meta('abc', { item: itemRef('iron-gear-wheel') })]);
        expect(writes).toEqual([]);
    });

    it('never writes over a newer version whose builds field is not an array', () => {
        const text = JSON.stringify({ version: 2, builds: { abc: meta('abc') }, folders: ['main'] });
        expect(readIndex(text)).toEqual({ kind: 'newer' });
        const { storage, map, writes } = fakeStorage({
            [LIBRARY_KEY]: text,
            'clock-generator-build:abc': savedForm('electronic-circuit'),
        });
        const library = openLibrary(storage, null, 100);
        expect(library.writable).toBe(false);
        expect(idsOf(library.index)).toEqual(['abc']);
        expect(writes).toEqual([]);
        expect(map.get(LIBRARY_KEY)).toBe(text);
    });

    it('keeps the library in memory when the index cannot be written, and loses nothing', () => {
        const text = savedForm('iron-gear-wheel');
        const { storage, map } = fakeStorage({ [LEGACY_BUILD_KEY]: text }, { full: true });
        expect(idsOf(openLibrary(storage, null, 100).index)).toEqual(['default']);
        expect(map.get(LEGACY_BUILD_KEY)).toBe(text);
        expect(map.has(LIBRARY_KEY)).toBe(false);
    });

    it('drops rows of the wrong type and keeps the first of two with one id', () => {
        const read = readIndex(JSON.stringify({ version: 1, builds: [meta('a'), { id: 'b', name: 3 }, meta('a', { name: 'Second' }), meta('c')] }));
        expect(read).toEqual({ kind: 'ok', writable: true, index: indexOf(meta('a'), meta('c')) });
    });
});

describe('openLibrary: which build a tab opens', () => {
    const stored = { [LIBRARY_KEY]: JSON.stringify(indexOf(meta('default', { openedAt: 1 }), meta('abc', { openedAt: 9 }), meta('def', { openedAt: 5 }))) };

    it('recovers builds from supported index states', () => {
        const cases: [string, Record<string, string> | null, string][] = [
            ["the tab's own build while the index still has it", { [TAB_BUILD_KEY]: 'def' }, 'def'],
            ['the most recently opened build in a new tab', {}, 'abc'],
            ['the most recently opened build without session storage', null, 'abc'],
            ['the most recent when the tab build is gone', { [TAB_BUILD_KEY]: 'gone' }, 'abc'],
        ];
        for (const [, session, active_id] of cases) {
            expect(openLibrary(fakeStorage(stored).storage, session && fakeStorage(session).storage, 100).active_id).toBe(active_id);
        }
    });
});

describe('keys', () => {
    it('keeps the default build under the old key, and every other under its own', () => {
        expect(buildKey('default')).toBe('clock-generator-config');
        expect(buildKey('3f2b-11')).toBe('clock-generator-build:3f2b-11');
    });
});

describe('edits of the index', () => {
    const index = indexOf(meta('a', { openedAt: 3 }), meta('b', { name: 'Gears', openedAt: 7 }));

    it('gives a new index for a change', () => {
        expect(idsOf(upsertBuild(index, meta('c')))).toEqual(['a', 'b', 'c']);
        expect(upsertBuild(index, meta('a', { name: 'Renamed', openedAt: 3 })).builds[0].name).toBe('Renamed');
        expect(idsOf(removeBuild(index, 'a'))).toEqual(['b']);
        expect(renameBuild(index, 'b', null).builds[1].name).toBeNull();
        expect(touchBuild(index, 'a', 50).builds[0].openedAt).toBe(50);
        expect(setBuildItem(index, 'a', itemRef('iron-gear-wheel')).builds[0].item).toEqual(itemRef('iron-gear-wheel'));
    });

    it('gives the same object when nothing changes', () => {
        expect(upsertBuild(index, meta('a', { openedAt: 3 }))).toBe(index);
        expect(removeBuild(index, 'zzz')).toBe(index);
        expect(renameBuild(index, 'b', 'Gears')).toBe(index);
        expect(renameBuild(index, 'zzz', 'Gears')).toBe(index);
        expect(touchBuild(index, 'a', 3)).toBe(index);
        expect(setBuildItem(index, 'a', null)).toBe(index);
    });

    it('gives the builds with the most recently opened one first', () => {
        expect(byRecency(index.builds).map(({ id }) => id)).toEqual(['b', 'a']);
        expect(idsOf(index)).toEqual(['a', 'b']);
    });
});

describe('cleanName', () => {
    it('trims, drops control characters and cuts at 60 characters', () => {
        expect(cleanName('  Gear test  ')).toBe('Gear test');
        expect(cleanName('Gear\u0007 test\n')).toBe('Gear test');
        expect(cleanName('x'.repeat(80))).toBe('x'.repeat(60));
        expect(cleanName('⚙'.repeat(70))).toBe('⚙'.repeat(60));
    });

    it('gives null for nothing', () => {
        expect(cleanName('')).toBeNull();
        expect(cleanName('   \t ')).toBeNull();
        expect(cleanName('\u0000')).toBeNull();
    });

    it('names a copy, kept within 60 characters', () => {
        expect(copyName('Gear test')).toBe('Gear test (copy)');
        expect(copyName('y'.repeat(60))).toBe(`${'y'.repeat(53)} (copy)`);
    });
});

describe('buildTitles', () => {
    it('names a build after its recipe in sentence case, or its own name, or Untitled build', () => {
        const titles = buildTitles([meta('a', { item: itemRef('logistic-science-pack') }), meta('b', { name: 'Gear test', item: itemRef('iron-gear-wheel') }), meta('c')]);
        expect([...titles.values()]).toEqual(['Logistic science pack', 'Gear test', UNTITLED_BUILD]);
    });

    it("uses the game's names when given", () => {
        const titles = buildTitles([meta('a', { item: itemRef('logistic-science-pack') })], (item) => (item.name === 'logistic-science-pack' ? 'Logistic Science Pack' : item.name));
        expect(titles.get('a')).toBe('Logistic Science Pack');
    });

    it('tells apart builds with one title, in the order they were made', () => {
        const titles = buildTitles([
            meta('later', { createdAt: 30 }),
            meta('first', { createdAt: 10 }),
            meta('middle', { createdAt: 20 }),
            meta('gear', { item: itemRef('iron-gear-wheel'), createdAt: 5 }),
            meta('named', { name: 'Iron gear wheel', createdAt: 6 }),
        ]);
        expect(titles.get('first')).toBe(UNTITLED_BUILD);
        expect(titles.get('middle')).toBe(`${UNTITLED_BUILD} (2)`);
        expect(titles.get('later')).toBe(`${UNTITLED_BUILD} (3)`);
        expect(titles.get('gear')).toBe('Iron gear wheel');
        expect(titles.get('named')).toBe('Iron gear wheel (2)');
    });
});

describe('buildFileName', () => {
    it('makes a file name of the title', () => {
        expect(buildFileName('Logistic science pack')).toBe('logistic-science-pack.json');
        expect(buildFileName('Gear test (copy) #2!')).toBe('gear-test-copy-2.json');
        expect(buildFileName('Grüne Schaltkreise ⚙')).toBe('grune-schaltkreise.json');
        expect(buildFileName('⚙⚙')).toBe('build.json');
        expect(buildFileName('')).toBe('build.json');
    });

    it('cuts it at 60 characters', () => {
        expect(buildFileName(`${'a'.repeat(59)} b`)).toBe(`${'a'.repeat(59)}.json`);
        expect(buildFileName('c'.repeat(100))).toBe(`${'c'.repeat(60)}.json`);
    });
});

describe('classifyStorageEvent', () => {
    const context = { active_id: 'abc', last_text: 'mine', index: indexOf(meta('abc'), meta('def')) };
    const own_key = 'clock-generator-build:abc';
    const indexText = (...builds: BuildMeta[]) => JSON.stringify(indexOf(...builds));

    it('classifies storage writes for the current build and other tabs', () => {
        const cases: [string, ReturnType<typeof classifyStorageEvent>, string | null, string | null, Partial<Parameters<typeof classifyStorageEvent>[1]>?][] = [
            ["this tab's build saved elsewhere", 'changed-elsewhere', own_key, 'theirs'],
            ["this tab's build saved with the text this tab wrote", 'ignore', own_key, 'mine'],
            ["this tab's build deleted elsewhere", 'deleted-elsewhere', own_key, null],
            ['an index without this build', 'deleted-elsewhere', LIBRARY_KEY, indexText(meta('def'))],
            ['any other index', 'index', LIBRARY_KEY, indexText(meta('abc', { name: 'X' }))],
            ['an index that cannot be read', 'index', LIBRARY_KEY, '{broken'],
            ['another build', 'ignore', 'clock-generator-build:def', 'x'],
            ["this tab's backup", 'ignore', `${own_key}.backup`, 'x'],
            ['the tab key', 'ignore', TAB_BUILD_KEY, 'def'],
            ['a key that is no build', 'ignore', 'clock-generator-intro-dismissed', 'true'],
            // a cleared storage is read from the index as saved now
            ['storage cleared, the index with this build', 'index', null, null],
            ['storage cleared, the index without it', 'deleted-elsewhere', null, null, { index: indexOf() }],
            // the default build is watched under the old key
            ['the old key, for the default build', 'changed-elsewhere', LEGACY_BUILD_KEY, 'theirs', { active_id: 'default' }],
            ["another build's key, for the default build", 'ignore', own_key, 'theirs', { active_id: 'default' }],
            ['first visit before first save: identical form text is ignored', 'ignore', own_key, 'empty', { last_text: null, form_text: 'empty' }],
            ['first visit before first save: different text is changed elsewhere', 'changed-elsewhere', own_key, 'other', { last_text: null, form_text: 'empty' }],
        ];
        for (const [, change, key, new_value, more] of cases) {
            expect(classifyStorageEvent({ key, newValue: new_value }, { ...context, ...more })).toBe(change);
        }
    });
});

describe('nextConflict', () => {
    it('raises the warning once, then keeps the latest text quietly', () => {
        const raised = nextConflict(NO_CONFLICT, { kind: 'event', text: 'one' });
        expect(raised).toEqual({ status: 'raised', text: 'one' });
        const quiet = nextConflict(raised, { kind: 'event', text: 'two' });
        expect(quiet).toEqual({ status: 'quiet', text: 'two' });
        expect(nextConflict(quiet, { kind: 'event', text: 'three' })).toEqual({ status: 'quiet', text: 'three' });
    });

    it('ends the episode when the warning is closed or used, this tab saves, or it opens another build', () => {
        const states: ConflictState[] = [{ status: 'raised', text: 'one' }, { status: 'quiet', text: 'two' }];
        for (const state of states) {
            for (const kind of ['closed', 'loaded', 'saved-here', 'switched'] as const) {
                expect(nextConflict(state, { kind })).toEqual(NO_CONFLICT);
            }
        }
        expect(nextConflict(NO_CONFLICT, { kind: 'saved-here' })).toBe(NO_CONFLICT);
    });
});

describe('storedBuildStatus', () => {
    const listed_index = indexOf(meta('abc'));
    const empty_index = indexOf();

    it.each<[string, Parameters<typeof storedBuildStatus>[0], StoredBuildStatus]>([
        ['same as last read', { stored_text: 'v1', stored_index: listed_index, active_id: 'abc', last_text: 'v1', was_deleted: false }, { kind: 'same' }],
        ['newer in storage', { stored_text: 'v2', stored_index: listed_index, active_id: 'abc', last_text: 'v1', was_deleted: false }, { kind: 'newer', text: 'v2' }],
        ['gone: text missing', { stored_text: null, stored_index: listed_index, active_id: 'abc', last_text: 'v1', was_deleted: false }, { kind: 'gone' }],
        ['gone: unlisted', { stored_text: 'v1', stored_index: empty_index, active_id: 'abc', last_text: 'v1', was_deleted: false }, { kind: 'gone' }],
        ['gone: storage cleared', { stored_text: null, stored_index: null, active_id: 'abc', last_text: 'v1', was_deleted: false }, { kind: 'gone' }],
        ['brought back identical', { stored_text: 'v1', stored_index: listed_index, active_id: 'abc', last_text: 'v1', was_deleted: true }, { kind: 'brought-back', text: 'v1', same: true }],
        ['brought back newer', { stored_text: 'v2', stored_index: listed_index, active_id: 'abc', last_text: 'v1', was_deleted: true }, { kind: 'brought-back', text: 'v2', same: false }],
        ['new build listed before first write', { stored_text: null, stored_index: listed_index, active_id: 'abc', last_text: null, was_deleted: false }, { kind: 'same' }],
        ['new build with identical text saved by another tab', { stored_text: 'empty', stored_index: listed_index, active_id: 'abc', last_text: null, was_deleted: false, form_text: 'empty' }, { kind: 'same' }],
        ['new build with different text saved by another tab', { stored_text: 'other', stored_index: listed_index, active_id: 'abc', last_text: null, was_deleted: false, form_text: 'empty' }, { kind: 'newer', text: 'other' }],
        ['new build unlisted before first write', { stored_text: null, stored_index: empty_index, active_id: 'abc', last_text: null, was_deleted: false }, { kind: 'gone' }],
        ['unreadable index with stored text kept', { stored_text: 'v2', stored_index: null, active_id: 'abc', last_text: 'v1', was_deleted: false }, { kind: 'newer', text: 'v2' }],
    ])('%s', (_label, input, expected) => {
        expect(storedBuildStatus(input)).toEqual(expected);
    });
});

describe('decideBuildSync rule table', () => {
    const base = (over: Partial<BuildSyncState> = {}): BuildSyncState => ({ ...INITIAL_BUILD_SYNC, last_text: 'v1', ...over });
    const goneState = (over: Partial<BuildSyncState> = {}) => base({ deleted_elsewhere: true, ...over });

    type Row = {
        label: string;
        state: BuildSyncState;
        stored: StoredBuildStatus;
        action: BuildSyncAction;
        write: BuildSyncDecision['write'];
        notice: BuildSyncDecision['notice'];
        next: Partial<BuildSyncState>;
        fail: Partial<BuildSyncState>;
    };

    const rows: Row[] = [
        // same
        { label: 'same + edit', state: base(), stored: { kind: 'same' }, action: { kind: 'edit', text: 'e1' }, write: 'text-then-index', notice: 'none', next: { last_text: 'e1', deleted_elsewhere: false, storage_full: false, unsaved_edit: false, conflict: NO_CONFLICT }, fail: { last_text: 'v1', deleted_elsewhere: false, storage_full: true, unsaved_edit: true } },
        { label: 'same + rename', state: base(), stored: { kind: 'same' }, action: { kind: 'rename', form_text: 'v1' }, write: 'index', notice: 'none', next: { last_text: 'v1', deleted_elsewhere: false, storage_full: false, unsaved_edit: false, conflict: NO_CONFLICT }, fail: { last_text: 'v1', storage_full: true, unsaved_edit: false } },
        { label: 'same + rename while an edit is held back saves the edit too', state: base({ unsaved_edit: true, conflict: { status: 'raised', text: 'v1' } }), stored: { kind: 'same' }, action: { kind: 'rename', form_text: 'e1' }, write: 'text-then-index', notice: 'none', next: { last_text: 'e1', storage_full: false, unsaved_edit: false, conflict: NO_CONFLICT }, fail: { last_text: 'v1', storage_full: true, unsaved_edit: true } },
        { label: 'same + nothing clears stale conflict', state: base({ conflict: { status: 'raised', text: 'v2' } }), stored: { kind: 'same' }, action: { kind: 'nothing', form_text: 'v1' }, write: 'none', notice: 'none', next: { deleted_elsewhere: false, conflict: NO_CONFLICT }, fail: { storage_full: true } },
        // newer
        { label: 'newer + edit (unwarned) holds edit and raises conflict', state: base(), stored: { kind: 'newer', text: 'v2' }, action: { kind: 'edit', text: 'e1' }, write: 'none', notice: 'none', next: { last_text: 'v1', deleted_elsewhere: false, storage_full: false, unsaved_edit: true, conflict: { status: 'raised', text: 'v2' } }, fail: { storage_full: true, unsaved_edit: true } },
        { label: 'newer + edit (warned for older v2, v3 stored) holds edit and raises v3', state: base({ conflict: { status: 'raised', text: 'v2' }, unsaved_edit: true }), stored: { kind: 'newer', text: 'v3' }, action: { kind: 'edit', text: 'e1' }, write: 'none', notice: 'none', next: { last_text: 'v1', unsaved_edit: true, conflict: { status: 'raised', text: 'v3' } }, fail: { storage_full: true, unsaved_edit: true } },
        { label: 'newer + edit (warned for exact v2, raised) saves over', state: base({ conflict: { status: 'raised', text: 'v2' }, unsaved_edit: true }), stored: { kind: 'newer', text: 'v2' }, action: { kind: 'edit', text: 'e2' }, write: 'text-then-index', notice: 'none', next: { last_text: 'e2', deleted_elsewhere: false, storage_full: false, unsaved_edit: false, conflict: NO_CONFLICT }, fail: { last_text: 'v1', storage_full: true, unsaved_edit: true, conflict: { status: 'raised', text: 'v2' } } },
        { label: 'newer + edit (warned for exact v2, quiet) saves over', state: base({ conflict: { status: 'quiet', text: 'v2' } }), stored: { kind: 'newer', text: 'v2' }, action: { kind: 'edit', text: 'e2' }, write: 'text-then-index', notice: 'none', next: { last_text: 'e2', storage_full: false, unsaved_edit: false, conflict: NO_CONFLICT }, fail: { last_text: 'v1', storage_full: true, unsaved_edit: true } },
        { label: 'newer + rename keeps newer content and raises conflict', state: base(), stored: { kind: 'newer', text: 'v2' }, action: { kind: 'rename', form_text: 'v1' }, write: 'index', notice: 'none', next: { last_text: 'v1', deleted_elsewhere: false, storage_full: false, unsaved_edit: false, conflict: { status: 'raised', text: 'v2' } }, fail: { last_text: 'v1', storage_full: true, conflict: { status: 'raised', text: 'v2' } } },
        { label: 'newer + rename updates conflict text when v3 replaced v2', state: base({ conflict: { status: 'raised', text: 'v2' } }), stored: { kind: 'newer', text: 'v3' }, action: { kind: 'rename', form_text: 'v1' }, write: 'index', notice: 'none', next: { last_text: 'v1', conflict: { status: 'raised', text: 'v3' } }, fail: { storage_full: true } },
        { label: 'newer + rename keeps an edit held back and the conflict', state: base({ unsaved_edit: true, conflict: { status: 'raised', text: 'v2' } }), stored: { kind: 'newer', text: 'v2' }, action: { kind: 'rename', form_text: 'e1' }, write: 'index', notice: 'none', next: { last_text: 'v1', storage_full: false, unsaved_edit: true, conflict: { status: 'raised', text: 'v2' } }, fail: { storage_full: true, unsaved_edit: true } },
        { label: 'newer + nothing raises conflict once', state: base(), stored: { kind: 'newer', text: 'v2' }, action: { kind: 'nothing', form_text: 'v1' }, write: 'none', notice: 'none', next: { conflict: { status: 'raised', text: 'v2' } }, fail: { storage_full: true } },
        // gone
        { label: 'gone + edit saves again', state: goneState(), stored: { kind: 'gone' }, action: { kind: 'edit', text: 'e1' }, write: 'text-then-index', notice: 'saved-again', next: { last_text: 'e1', deleted_elsewhere: false, storage_full: false, unsaved_edit: false, conflict: NO_CONFLICT }, fail: { last_text: 'v1', deleted_elsewhere: true, storage_full: true, unsaved_edit: true, conflict: NO_CONFLICT } },
        { label: 'gone + rename saves form text again', state: goneState(), stored: { kind: 'gone' }, action: { kind: 'rename', form_text: 'v1' }, write: 'text-then-index', notice: 'saved-again', next: { last_text: 'v1', deleted_elsewhere: false, storage_full: false, unsaved_edit: false, conflict: NO_CONFLICT }, fail: { last_text: 'v1', deleted_elsewhere: true, storage_full: true, unsaved_edit: false, conflict: NO_CONFLICT } },
        { label: 'gone + edit on brand-new build skips saved-again', state: { ...INITIAL_BUILD_SYNC }, stored: { kind: 'gone' }, action: { kind: 'edit', text: 'e1' }, write: 'text-then-index', notice: 'none', next: { last_text: 'e1', deleted_elsewhere: false, unsaved_edit: false }, fail: { last_text: null, deleted_elsewhere: true, storage_full: true, unsaved_edit: true } },
        { label: 'gone + nothing warns once', state: base(), stored: { kind: 'gone' }, action: { kind: 'nothing', form_text: 'v1' }, write: 'none', notice: 'none', next: { deleted_elsewhere: true, conflict: NO_CONFLICT }, fail: { deleted_elsewhere: true, storage_full: true } },
        { label: 'gone + nothing repeats quietly', state: goneState(), stored: { kind: 'gone' }, action: { kind: 'nothing', form_text: 'v1' }, write: 'none', notice: 'none', next: { deleted_elsewhere: true, conflict: NO_CONFLICT }, fail: { deleted_elsewhere: true, storage_full: true } },
        // brought back (same)
        { label: 'brought back same + edit saves and dismisses deleted', state: goneState(), stored: { kind: 'brought-back', text: 'v1', same: true }, action: { kind: 'edit', text: 'e1' }, write: 'text-then-index', notice: 'none', next: { last_text: 'e1', deleted_elsewhere: false, storage_full: false, unsaved_edit: false, conflict: NO_CONFLICT }, fail: { last_text: 'v1', deleted_elsewhere: false, storage_full: true, unsaved_edit: true } },
        { label: 'brought back same + rename after failed rename clears full and unsaved', state: goneState({ storage_full: true, unsaved_edit: false }), stored: { kind: 'brought-back', text: 'v1', same: true }, action: { kind: 'rename', form_text: 'v1' }, write: 'index', notice: 'none', next: { deleted_elsewhere: false, storage_full: false, unsaved_edit: false, conflict: NO_CONFLICT }, fail: { deleted_elsewhere: false, storage_full: true, unsaved_edit: false } },
        { label: 'brought back same + rename after failed edit saves the edit too', state: goneState({ storage_full: true, unsaved_edit: true }), stored: { kind: 'brought-back', text: 'v1', same: true }, action: { kind: 'rename', form_text: 'e1' }, write: 'text-then-index', notice: 'none', next: { last_text: 'e1', deleted_elsewhere: false, storage_full: false, unsaved_edit: false, conflict: NO_CONFLICT }, fail: { last_text: 'v1', deleted_elsewhere: false, storage_full: true, unsaved_edit: true } },
        { label: 'brought back same + nothing clears deleted and failed rename', state: goneState({ storage_full: true, unsaved_edit: false }), stored: { kind: 'brought-back', text: 'v1', same: true }, action: { kind: 'nothing', form_text: 'v1' }, write: 'none', notice: 'none', next: { deleted_elsewhere: false, storage_full: false, unsaved_edit: false, conflict: NO_CONFLICT }, fail: { storage_full: true } },
        { label: 'brought back same + nothing clears unsaved when form matches stored', state: goneState({ last_text: 'e1', storage_full: true, unsaved_edit: true }), stored: { kind: 'brought-back', text: 'e1', same: true }, action: { kind: 'nothing', form_text: 'e1' }, write: 'none', notice: 'none', next: { deleted_elsewhere: false, storage_full: false, unsaved_edit: false, conflict: NO_CONFLICT }, fail: { storage_full: true } },
        { label: 'brought back same + nothing keeps unsaved edit when form differs', state: goneState({ storage_full: true, unsaved_edit: true }), stored: { kind: 'brought-back', text: 'v1', same: true }, action: { kind: 'nothing', form_text: 'e1' }, write: 'none', notice: 'none', next: { deleted_elsewhere: false, storage_full: true, unsaved_edit: true, conflict: NO_CONFLICT }, fail: { storage_full: true, unsaved_edit: true } },
        // brought back (newer)
        { label: 'brought back newer + edit (unwarned) holds edit and raises conflict', state: goneState(), stored: { kind: 'brought-back', text: 'v2', same: false }, action: { kind: 'edit', text: 'e1' }, write: 'none', notice: 'none', next: { last_text: 'v1', deleted_elsewhere: false, storage_full: false, unsaved_edit: true, conflict: { status: 'raised', text: 'v2' } }, fail: { deleted_elsewhere: false, storage_full: true, unsaved_edit: true } },
        { label: 'brought back newer + edit (warned for exact v2) saves over', state: goneState({ conflict: { status: 'raised', text: 'v2' } }), stored: { kind: 'brought-back', text: 'v2', same: false }, action: { kind: 'edit', text: 'e2' }, write: 'text-then-index', notice: 'none', next: { last_text: 'e2', deleted_elsewhere: false, storage_full: false, unsaved_edit: false, conflict: NO_CONFLICT }, fail: { last_text: 'v1', deleted_elsewhere: false, storage_full: true, unsaved_edit: true } },
        { label: 'brought back newer + rename keeps newer content and raises conflict', state: goneState(), stored: { kind: 'brought-back', text: 'v2', same: false }, action: { kind: 'rename', form_text: 'v1' }, write: 'index', notice: 'none', next: { last_text: 'v1', deleted_elsewhere: false, storage_full: false, unsaved_edit: false, conflict: { status: 'raised', text: 'v2' } }, fail: { deleted_elsewhere: false, storage_full: true } },
        { label: 'brought back newer + nothing raises conflict and clears deleted', state: goneState(), stored: { kind: 'brought-back', text: 'v2', same: false }, action: { kind: 'nothing', form_text: 'v1' }, write: 'none', notice: 'none', next: { deleted_elsewhere: false, storage_full: false, unsaved_edit: false, conflict: { status: 'raised', text: 'v2' } }, fail: { deleted_elsewhere: false, storage_full: true } },
    ];

    it.each(rows)('$label', ({ state, stored, action, write, notice, next, fail }) => {
        const decision = decideBuildSync(state, stored, action);
        expect(decision.write).toBe(write);
        expect(decision.notice).toBe(notice);
        expect(decision.next).toMatchObject(next);
        expect(decision.on_failure).toMatchObject(fail);
    });
});

describe('buildSyncBanner', () => {
    // texts of builds that open by their format; any other is never saved over
    const V2 = '{"format":"3.0","v":2}', V3 = '{"format":"3.0","v":3}', BEFORE_LAYOUT = '{"format":2}';
    const base = (over: Partial<BuildSyncState> = {}): BuildSyncState => ({ ...INITIAL_BUILD_SYNC, last_text: 'v1', ...over });

    it.each<[string, BuildSyncState, ReturnType<typeof buildSyncBanner>]>([
        ['clean', base(), { kind: 'none' }],
        ['deleted', base({ deleted_elsewhere: true }), { kind: 'deleted' }],
        ['conflict', base({ conflict: { status: 'raised', text: V2 } }), { kind: 'conflict', text: CHANGED_ELSEWHERE_MESSAGE, stored_text: V2 }],
        ['conflict quiet', base({ conflict: { status: 'quiet', text: V3 } }), { kind: 'conflict', text: CHANGED_ELSEWHERE_MESSAGE, stored_text: V3 }],
        ['conflict with held edit', base({ conflict: { status: 'raised', text: V2 }, unsaved_edit: true }), { kind: 'conflict', text: CHANGED_ELSEWHERE_UNSAVED_MESSAGE, stored_text: V2 }],
        ['conflict with a build that is not opened', base({ conflict: { status: 'raised', text: BEFORE_LAYOUT } }), { kind: 'conflict', text: REFUSED_ELSEWHERE_MESSAGE, stored_text: BEFORE_LAYOUT }],
        ['conflict with a build that the reader refused, and a held edit', base({ conflict: { status: 'raised', text: V2, unreadable: true }, unsaved_edit: true }), { kind: 'conflict', text: REFUSED_ELSEWHERE_MESSAGE, stored_text: V2 }],
        ['storage full beats conflict and deleted', base({ storage_full: true, deleted_elsewhere: true, conflict: { status: 'raised', text: V2 }, unsaved_edit: true }), { kind: 'storage-full' }],
        ['conflict beats deleted', base({ deleted_elsewhere: true, conflict: { status: 'raised', text: V2 } }), { kind: 'conflict', text: CHANGED_ELSEWHERE_MESSAGE, stored_text: V2 }],
    ])('%s', (_label, state, expected) => {
        expect(buildSyncBanner(state)).toEqual(expected);
    });
});

/** The newer stored text that the decision writes over although no banner showed a conflict for it, or else null */
function unwarnedOverwrite(before: BuildSyncState, stored: StoredBuildStatus, decision: BuildSyncDecision): string | null {
    if (decision.write !== 'text-then-index' || !('text' in stored) || ('same' in stored && stored.same)) return null;
    const banner = buildSyncBanner(before);
    return banner.kind === 'conflict' && banner.stored_text === stored.text ? null : stored.text;
}
const isSilentlyUnsaved = (state: BuildSyncState) => state.unsaved_edit && buildSyncBanner(state).kind === 'none';

it('never writes over newer stored text without its warning, and never leaves an edit unsaved without a banner, whatever the state', () => {
    const faults: object[] = [];
    let checked = 0;
    const conflicts: ConflictState[] = [NO_CONFLICT, ...(['v1', 'v2', 'other'].flatMap(text => [{ status: 'raised' as const, text }, { status: 'quiet' as const, text }]))];
    for (const last_text of ['v1', null]) for (const conflict of conflicts) for (const storage_full of [false, true]) for (const unsaved_edit of [false, true]) for (const deleted_elsewhere of [false, true]) {
        const state: BuildSyncState = { last_text, storage_full, conflict, unsaved_edit, deleted_elsewhere };
        // what storage can hold: no text, the text this tab knows, or another one, in the list or not
        for (const stored_text of [null, 'v1', 'v2']) for (const listed of [true, false]) {
            const stored = storedBuildStatus({ stored_text, stored_index: indexOf(...(listed ? [meta('abc')] : [])), active_id: 'abc', last_text, was_deleted: deleted_elsewhere });
            for (const text of ['e1', 'v1', 'v2']) for (const action of [{ kind: 'edit', text }, { kind: 'rename', form_text: text }, { kind: 'nothing', form_text: text }] satisfies BuildSyncAction[]) {
                const decision = decideBuildSync(state, stored, action);
                checked++;
                if (unwarnedOverwrite(state, stored, decision) !== null || isSilentlyUnsaved(decision.next) || isSilentlyUnsaved(decision.on_failure)) faults.push({ state, stored, action });
            }
        }
    }
    expect(faults).toEqual([]);
    expect(checked).toBe(2 * 7 * 8 * 6 * 9);
});

it('keeps both promises over every sequence of up to 4 steps of this tab and another one', () => {
    /** What both tabs share, what this tab has on its page, and the text it last had in storage itself */
    interface World { text: string | null; listed: boolean; state: BuildSyncState; form: string; kept: string }
    const others: Record<string, (world: World, step: number) => Partial<World>> = {
        'rests': () => ({}),
        'saves': (_, step) => ({ text: `other ${step}`, listed: true }),
        'brings the first text back': () => ({ text: 'v1', listed: true }),
        'removes the text': () => ({ text: null }),
        'deletes the build': () => ({ text: null, listed: false }),
    };
    const own = ['edit', 'rename', 'nothing'] as const;
    const faults: string[] = [];
    let walked = 0;
    const walk = (world: World, steps: readonly string[]) => {
        if (steps.length === 4) return;
        for (const [other, change] of Object.entries(others)) for (const kind of own) for (const fails of kind === 'nothing' ? [false] : [false, true]) {
            const now = { ...world, ...change(world, steps.length) };
            const form = kind === 'edit' ? `edit ${steps.length}` : now.form;
            const stored = storedBuildStatus({ stored_text: now.text, stored_index: indexOf(...(now.listed ? [meta('abc')] : [])), active_id: 'abc', last_text: now.state.last_text, was_deleted: now.state.deleted_elsewhere });
            const decision = decideBuildSync(now.state, stored, kind === 'edit' ? { kind, text: form } : { kind, form_text: form });
            const written = !fails && decision.write === 'text-then-index';
            const state = fails && decision.write !== 'none' ? decision.on_failure : decision.next;
            const text = written ? form : now.text;
            const next: World = { text, listed: written || now.listed, state, form, kept: text === form ? form : now.kept };
            const path = [...steps, `other tab ${other}, ${kind}${fails ? ' fails' : ''}`];
            walked++;
            // the edit on the page is compared with storage itself, so a flag that forgets it is a fault too
            const unsaved = form !== next.kept;
            if (unwarnedOverwrite(now.state, stored, decision) !== null || isSilentlyUnsaved(state) || (unsaved && !state.unsaved_edit)) faults.push(path.join('; '));
            else walk(next, path);
        }
    };
    for (const first of ['v1', null]) walk({ text: first, listed: true, state: { ...INITIAL_BUILD_SYNC, last_text: first }, form: 'v1', kept: 'v1' }, []);
    expect(faults.slice(0, 10)).toEqual([]);
    expect(walked).toBe(2 * (25 + 25 ** 2 + 25 ** 3 + 25 ** 4));
});
