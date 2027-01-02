import { CONFIG_FORMAT, isItemRef, itemLabel as labelItem, sameItem, type ItemRef } from 'clock-generator/light';
import { sentenceStart } from './entityLabel';
import { formatProblemOf, formatSentenceOfText, savedTextProblem, type SavedTextProblem } from './formatProblem';

/**
 * Your builds: every build kept in this browser, each saved under its own localStorage key, and an index of them.
 *
 * The first build keeps the key the page always saved to (`clock-generator-config`), so a save made before builds
 * could be named is the first build as it is: opening the library writes only the index, and never copies, rewrites or
 * removes a build. Every other build is saved under `clock-generator-build:<id>`. A tab remembers its build in
 * sessionStorage, so a reload stays on it.
 */

/** The index of the builds: `{ version, builds }` */
export const LIBRARY_KEY = 'clock-generator-builds';
/** The id of the first build, saved where the page saved its one build before */
const LEGACY_BUILD_ID = 'default';
/** Where the build with the id `default` is saved */
export const LEGACY_BUILD_KEY = 'clock-generator-config';
/** This tab's build id, in sessionStorage */
export const TAB_BUILD_KEY = 'clock-generator-tab-build';
const BUILD_KEY_PREFIX = 'clock-generator-build:';
/** Ends the key of a copy that earlier versions kept of a build they could not load: no build of its own, and left alone */
const BACKUP_SUFFIX = '.backup';
const LIBRARY_VERSION = 1;
const NAME_MAX_LENGTH = 60;
const FILE_NAME_MAX_LENGTH = 60;
/** The name of a build with neither a name of its own nor a setpoint item */
export const UNTITLED_BUILD = 'Untitled build';

export interface BuildMeta {
    id: string;
    /** The player's name for it; null when it is named after its setpoint item */
    name: string | null;
    /** A copy of its setpoint item, so the menu can name it without reading the build */
    item: ItemRef | null;
    /** Epoch ms */
    createdAt: number;
    /** Epoch ms; the most recently opened build comes first, and is the one a new tab opens */
    openedAt: number;
}

export interface LibraryIndex {
    version: number;
    builds: BuildMeta[];
}

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

/** Where a build is saved */
export function buildKey(id: string): string {
    return id === LEGACY_BUILD_ID ? LEGACY_BUILD_KEY : `${BUILD_KEY_PREFIX}${id}`;
}

/** A storage read that gives null when the storage throws (blocked in some browsers) */
function readItem(storage: Pick<Storage, 'getItem'> | null, key: string): string | null {
    try {
        return storage?.getItem(key) ?? null;
    } catch {
        return null;
    }
}

function isBuildMeta(row: unknown): row is BuildMeta {
    if (typeof row !== 'object' || row === null) return false;
    const r = row as Record<string, unknown>;
    return typeof r.id === 'string' && r.id !== ''
        && (r.name === null || typeof r.name === 'string')
        && (r.item == null || isItemRef(r.item))
        && typeof r.createdAt === 'number' && Number.isFinite(r.createdAt)
        && typeof r.openedAt === 'number' && Number.isFinite(r.openedAt);
}

type IndexRead =
    | { kind: 'ok'; index: LibraryIndex; writable: boolean }
    | { kind: 'newer' }
    | { kind: 'missing' }
    | { kind: 'unreadable' };

/** Whether the stored build list was written by a newer version of the site and must not be written over. */
export function isNewerIndex(read: IndexRead): boolean {
    return read.kind === 'newer' || (read.kind === 'ok' && !read.writable);
}

/**
 * The index as saved. Rows with a field of the wrong type are dropped, and of two rows with one id the first is kept.
 * An index of a newer version is read for the fields this version knows, and is not `writable`: a newer page wrote it.
 * A newer version whose `builds` has another shape gives `{ kind: 'newer' }` so it is still never written over.
 */
export function readIndex(text: string | null): IndexRead {
    if (text === null) return { kind: 'missing' };
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return { kind: 'unreadable' };
    }
    if (typeof parsed !== 'object' || parsed === null) return { kind: 'unreadable' };
    const { version, builds } = parsed as Record<string, unknown>;
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
        return { kind: 'unreadable' };
    }
    const writable = version <= LIBRARY_VERSION;
    if (!Array.isArray(builds)) {
        return writable ? { kind: 'unreadable' } : { kind: 'newer' };
    }
    const seen = new Set<string>();
    const rows: BuildMeta[] = [];
    for (const row of builds) {
        if (!isBuildMeta(row) || seen.has(row.id)) continue;
        seen.add(row.id);
        const { id, name, item, createdAt, openedAt } = row;
        rows.push({ id, name, item: item ?? null, createdAt, openedAt });
    }
    return { kind: 'ok', index: { version: LIBRARY_VERSION, builds: rows }, writable };
}

/** The target of a saved build, as it names it; '' when the text cannot be read */
function itemOfSavedText(text: string | null): ItemRef | null {
    if (text === null) return null;
    try {
        const parsed: unknown = JSON.parse(text);
        // a build saved as its rows is not opened, but keeps its title; nothing is read from any other that is refused
        if (formatProblemOf(parsed) !== null || !parsed || typeof parsed !== 'object' || !('setpoint' in parsed)) return null;
        const setpoint = parsed.setpoint;
        return setpoint && typeof setpoint === 'object' && 'item' in setpoint && isItemRef(setpoint.item) ? setpoint.item : null;
    } catch {
        return null;
    }
}

const newMeta = (id: string, item: ItemRef | null, now: number): BuildMeta => ({ id, name: null, item, createdAt: now, openedAt: now });

/**
 * An index made from the builds' keys, for an index that cannot be read: the first build, and every
 * `clock-generator-build:<id>` that is not a backup, named after their recipes. Nothing is dropped.
 */
function rebuildIndex(storage: StorageLike, now: number): LibraryIndex {
    const builds: BuildMeta[] = [];
    let keys: string[] = [];
    try {
        keys = Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter((key): key is string => key !== null);
    } catch {
        // blocked storage: only the first build
    }
    const legacy = readItem(storage, LEGACY_BUILD_KEY);
    if (legacy !== null) {
        builds.push(newMeta(LEGACY_BUILD_ID, itemOfSavedText(legacy), now));
    }
    for (const key of [...keys].sort()) {
        if (!key.startsWith(BUILD_KEY_PREFIX) || key.endsWith(BACKUP_SUFFIX)) continue;
        const id = key.slice(BUILD_KEY_PREFIX.length);
        if (id === '' || id === LEGACY_BUILD_ID) continue;
        builds.push(newMeta(id, itemOfSavedText(readItem(storage, key)), now));
    }
    if (builds.length === 0) {
        builds.push(newMeta(LEGACY_BUILD_ID, null, now));
    }
    return { version: LIBRARY_VERSION, builds };
}

/** The builds, the most recently opened one first */
export const byRecency = (builds: readonly BuildMeta[]): BuildMeta[] => [...builds].sort((a, b) => b.openedAt - a.openedAt);

/**
 * Opens the library: the index as saved, or made from the builds' keys when there is none or it cannot be read (the
 * first time, a save from before builds is the first build, `default`, as it is; an index removed since, by another tab
 * or by hand, leaves no build out). The index is written when it was made
 * or rebuilt, unless a newer page wrote it; a write that throws (storage full or blocked) leaves it in memory, and the
 * next load tries again. A build's own key is never touched. The tab opens the build it had, or else the most recently
 * opened one.
 */
export function openLibrary(local: StorageLike, session: Pick<Storage, 'getItem'> | null, now: number): {
    index: LibraryIndex;
    active_id: string;
    writable: boolean;
} {
    const read = readIndex(readItem(local, LIBRARY_KEY));
    let index: LibraryIndex;
    let writable: boolean;
    let changed = false;
    if (read.kind === 'ok') {
        index = read.index;
        writable = read.writable;
    } else {
        index = rebuildIndex(local, now);
        writable = read.kind !== 'newer';
        changed = true;
    }
    if (index.builds.length === 0) {
        index = { ...index, builds: [newMeta(LEGACY_BUILD_ID, itemOfSavedText(readItem(local, LEGACY_BUILD_KEY)), now)] };
        changed = true;
    }
    if (changed && writable) {
        const latest = readIndex(readItem(local, LIBRARY_KEY));
        if (isNewerIndex(latest)) {
            writable = false;
            if (latest.kind === 'ok' && latest.index.builds.length > 0) index = latest.index;
        } else {
            try {
                local.setItem(LIBRARY_KEY, JSON.stringify(index));
            } catch {
                // kept in memory: the next load writes it
            }
        }
    }
    const tab_id = readItem(session, TAB_BUILD_KEY);
    const active_id = index.builds.some((build) => build.id === tab_id) ? tab_id! : byRecency(index.builds)[0].id;
    return { index, active_id, writable };
}

// ---- edits of the index: each gives a new index, or the same one when nothing changes

const sameMeta = (a: BuildMeta, b: BuildMeta) =>
    a.id === b.id && a.name === b.name && sameItem(a.item, b.item) && a.createdAt === b.createdAt && a.openedAt === b.openedAt;

/** Adds the build, or replaces the row with its id */
export function upsertBuild(index: LibraryIndex, meta: BuildMeta): LibraryIndex {
    const at = index.builds.findIndex((build) => build.id === meta.id);
    if (at === -1) return { ...index, builds: [...index.builds, meta] };
    if (sameMeta(index.builds[at], meta)) return index;
    return { ...index, builds: index.builds.map((build, i) => (i === at ? meta : build)) };
}

export function removeBuild(index: LibraryIndex, id: string): LibraryIndex {
    return index.builds.some((build) => build.id === id) ? { ...index, builds: index.builds.filter((build) => build.id !== id) } : index;
}

function updateBuild(index: LibraryIndex, id: string, change: Partial<Omit<BuildMeta, 'id'>>): LibraryIndex {
    const build = index.builds.find((row) => row.id === id);
    return build ? upsertBuild(index, { ...build, ...change }) : index;
}

/** Null names it after its target recipe */
export function renameBuild(index: LibraryIndex, id: string, name: string | null): LibraryIndex {
    return updateBuild(index, id, { name });
}

/** Marks it as opened now */
export function touchBuild(index: LibraryIndex, id: string, now: number): LibraryIndex {
    return updateBuild(index, id, { openedAt: now });
}

export function setBuildItem(index: LibraryIndex, id: string, item: ItemRef | null): LibraryIndex {
    return updateBuild(index, id, { item });
}

// ---- names

/**
 * A name the player typed, as kept: trimmed, without control characters, and at most 60 characters; null (named after
 * its target recipe) when nothing is left
 */
export function cleanName(input: string): string | null {
    // eslint-disable-next-line no-control-regex
    const plain = input.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
    const cut = Array.from(plain).slice(0, NAME_MAX_LENGTH).join('').trim();
    return cut === '' ? null : cut;
}

/** "Uncommon advanced circuit": the game's name of the setpoint item, given by `itemLabel`, or the id in sentence case */
export function itemTitle(item: ItemRef, itemLabel: (item: ItemRef) => string): string {
    const name = itemLabel(item);
    return name === item.name ? sentenceStart(item.name.replaceAll('-', ' ')) : name;
}

/** What a build is called before two of them are told apart: its name, its setpoint item's name, or "Untitled build" */
function baseTitle(build: BuildMeta, itemLabel: (item: ItemRef) => string): string {
    if (build.name !== null) return build.name;
    return build.item === null ? UNTITLED_BUILD : itemTitle(build.item, itemLabel);
}

/**
 * Each build's title, by id. Of builds that would show the same title, the later-made one gets " (2)", then " (3)",
 * so every title in the menu is different.
 */
export function buildTitles(builds: readonly BuildMeta[], itemLabel: (item: ItemRef) => string = labelItem): Map<string, string> {
    const titles = new Map<string, string>();
    const used = new Set<string>();
    const by_age = [...builds].sort((a, b) => a.createdAt - b.createdAt);
    for (const build of by_age) {
        const base = baseTitle(build, itemLabel);
        let title = base;
        for (let n = 2; used.has(title); n++) {
            title = `${base} (${n})`;
        }
        used.add(title);
        titles.set(build.id, title);
    }
    return titles;
}

/** "logistic-science-pack.json": the title in lower case, with every run of other characters as one "-" */
export function buildFileName(title: string): string {
    const slug = title
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, FILE_NAME_MAX_LENGTH)
        .replace(/-+$/, '');
    return `${slug === '' ? 'build' : slug}.json`;
}

// ---- other tabs

type StorageChange = 'ignore' | 'index' | 'changed-elsewhere' | 'deleted-elsewhere';

/**
 * What a `storage` event (another tab of this site wrote) means for this tab, open on `activeId`:
 *  - its build saved with other text than this tab last wrote or loaded: changed elsewhere;
 *  - its build removed, or an index without it: deleted elsewhere;
 *  - another index: the list of builds changed;
 *  - storage cleared (`key` null): `index` is the index as now saved, which tells which of the two;
 *  - anything else, such as another build or a backup: nothing for this tab.
 */
export function classifyStorageEvent(
    event: { key: string | null; newValue: string | null },
    context: { active_id: string; last_text: string | null; index: LibraryIndex; form_text?: string },
): StorageChange {
    const listed = (index: LibraryIndex) => index.builds.some((build) => build.id === context.active_id);
    if (event.key === null) {
        return listed(context.index) ? 'index' : 'deleted-elsewhere';
    }
    if (event.key === buildKey(context.active_id)) {
        if (event.newValue === null) return 'deleted-elsewhere';
        const known = context.last_text ?? context.form_text;
        return event.newValue === known ? 'ignore' : 'changed-elsewhere';
    }
    if (event.key === LIBRARY_KEY) {
        const read = readIndex(event.newValue);
        return read.kind === 'ok' && !listed(read.index) ? 'deleted-elsewhere' : 'index';
    }
    return 'ignore';
}

/**
 * Another tab saving this tab's build: `raised` when the warning shows, then `quiet` while the other tab goes on.
 * `unreadable` once the reader refused the text, which its format alone does not tell.
 */
export type ConflictState =
    | { status: 'none' }
    | { status: 'raised' | 'quiet'; text: string; unreadable?: true };

export const NO_CONFLICT: ConflictState = { status: 'none' };

/**
 * One warning per episode: the first save of the other tab raises it, and later ones only keep its text, which Load
 * the other tab's version loads. The episode ends when its action loads the other version, this tab saves an edit,
 * this tab opens another build, or the warning closes without an unsaved edit. A message that goes away never changes
 * what the page knows, so closing or replacing the warning while an edit is not saved keeps the conflict.
 */
export function nextConflict(
    state: ConflictState,
    input: { kind: 'event'; text: string } | { kind: 'closed' | 'loaded' | 'saved-here' | 'switched' },
): ConflictState {
    if (input.kind === 'event') {
        return { status: state.status === 'none' ? 'raised' : 'quiet', text: input.text };
    }
    return state.status === 'none' ? state : NO_CONFLICT;
}

/** What storage holds right now for the open build, compared with what this tab last read. */
export type StoredBuildStatus =
    | { kind: 'same' }
    | { kind: 'newer'; text: string }
    | { kind: 'gone' }
    | { kind: 'brought-back'; text: string; same: boolean };

export interface BuildSyncState {
    /** The text this tab last read or wrote for this build; null before its first save. */
    last_text: string | null;
    deleted_elsewhere: boolean;
    storage_full: boolean;
    /** An edit made here is not yet durably saved (write failed or held back by a newer stored text). */
    unsaved_edit: boolean;
    conflict: ConflictState;
}

export const INITIAL_BUILD_SYNC: BuildSyncState = { last_text: null, deleted_elsewhere: false, storage_full: false, unsaved_edit: false, conflict: NO_CONFLICT };

export type BuildSyncAction = { kind: 'edit'; text: string } | { kind: 'rename'; form_text: string } | { kind: 'nothing'; form_text: string };

export interface BuildSyncDecision {
    write: 'none' | 'index' | 'text-then-index';
    next: BuildSyncState;
    notice: 'none' | 'saved-again';
    /** The state after a write that failed: storage is as before the try */
    on_failure: BuildSyncState;
}

/** Classifies what is stored NOW against what this tab last read and whether it had already seen a deletion. */
export function storedBuildStatus(input: {
    stored_text: string | null;
    stored_index: LibraryIndex | null;
    active_id: string;
    last_text: string | null;
    was_deleted: boolean;
    /** This tab's current serialized form; before its first save (`last_text` null), identical stored text is no change. */
    form_text?: string;
}): StoredBuildStatus {
    const listed = input.stored_index === null ? input.stored_text !== null : input.stored_index.builds.some((build) => build.id === input.active_id);
    if (input.stored_text === null) return input.last_text === null && listed ? { kind: 'same' } : { kind: 'gone' };
    if (!listed) return { kind: 'gone' };
    const same = input.stored_text === input.last_text || (input.last_text === null && input.stored_text === input.form_text);
    return input.was_deleted ? { kind: 'brought-back', text: input.stored_text, same } : same ? { kind: 'same' } : { kind: 'newer', text: input.stored_text };
}

/** The text that another tab saved over this tab's, or null */
export const newerTextOf = (stored: StoredBuildStatus): string | null =>
    stored.kind === 'newer' || (stored.kind === 'brought-back' && !stored.same) ? stored.text : null;

/** Whether the page has told of what another tab did to the build: `shown_text` is the newer text that the warning on the page is about */
export const isToldOnPage = (stored: StoredBuildStatus, { last_text, deleted_elsewhere }: BuildSyncState, shown_text: string | null): boolean =>
    stored.kind === 'gone' ? deleted_elsewhere || last_text === null : newerTextOf(stored) === null || newerTextOf(stored) === shown_text;

/**
 * Decides what to write, the next sync flags, and which message stands from what is stored NOW
 * and what this tab is doing (edit, new name, or nothing such as an event from another tab).
 * A new name saves an edit that is not saved yet too, unless another tab stored something newer.
 */
export function decideBuildSync(state: BuildSyncState, stored: StoredBuildStatus, action: BuildSyncAction): BuildSyncDecision {
    const make = (write: BuildSyncDecision['write'], next: BuildSyncState, on_fail = next, notice: BuildSyncDecision['notice'] = 'none'): BuildSyncDecision =>
        ({ write, next, notice, on_failure: { ...on_fail, storage_full: true } });
    const text = action.kind === 'edit' ? action.text : action.form_text;
    const saved: BuildSyncState = { ...INITIAL_BUILD_SYNC, last_text: text };

    if (stored.kind === 'gone') {
        const deleted: BuildSyncState = { ...state, deleted_elsewhere: true, conflict: NO_CONFLICT };
        if (action.kind === 'nothing') return make('none', deleted);
        return make('text-then-index', saved, { ...deleted, unsaved_edit: action.kind === 'edit' || state.unsaved_edit }, state.last_text !== null ? 'saved-again' : 'none');
    }

    const newer_text = newerTextOf(stored);
    const stored_text = newer_text ?? state.last_text;
    const unsaved_edit = action.kind === 'edit' || (state.unsaved_edit && stored_text !== text);
    const banner = buildSyncBanner(state);
    // only the warning on screen for this exact stored text allows an edit to save over it
    const warned = newer_text !== null && banner.kind === 'conflict' && banner.stored_text === newer_text;

    if (action.kind !== 'nothing' && unsaved_edit && (newer_text === null || (action.kind === 'edit' && warned))) {
        return make('text-then-index', saved, { ...state, deleted_elsewhere: false, unsaved_edit: true });
    }

    const storage_full = action.kind === 'nothing' && unsaved_edit && state.storage_full;
    // an edit that was held back stays announced after the newer text went: with the text stored now, or as deleted
    const held = newer_text === null && unsaved_edit && !storage_full;
    const conflict: ConflictState = newer_text !== null
        ? warned ? state.conflict : action.kind === 'nothing' ? nextConflict(state.conflict, { kind: 'event', text: newer_text }) : { status: 'raised', text: newer_text }
        : held && stored_text !== null ? { status: 'raised', text: stored_text } : NO_CONFLICT;
    return make(action.kind === 'rename' ? 'index' : 'none', { last_text: state.last_text, deleted_elsewhere: held && stored_text === null, storage_full, unsaved_edit, conflict });
}

/** Why this page cannot save builds at all: the browser blocks storage, or a newer version of the site wrote the list. */
export type UnsavedReason = 'blocked' | 'newer-site';

/**
 * The one status banner that stands for the open build, derived from the whole sync state.
 * Priority: storage full (nothing else helps until there is room), then conflict (with Load), then deleted.
 */
export type BuildSyncBanner =
    | { kind: 'none' }
    | { kind: 'not-saving'; reason: UnsavedReason }
    | { kind: 'storage-full' }
    | { kind: 'conflict'; text: string; stored_text: string }
    | { kind: 'deleted' };

export function buildSyncBanner(state: BuildSyncState): BuildSyncBanner {
    if (state.storage_full) return { kind: 'storage-full' };
    if (state.conflict.status !== 'none') {
        return {
            kind: 'conflict',
            text: state.conflict.unreadable || savedTextProblem(state.conflict.text) !== null ? REFUSED_ELSEWHERE_MESSAGE
                : state.unsaved_edit ? CHANGED_ELSEWHERE_UNSAVED_MESSAGE : CHANGED_ELSEWHERE_MESSAGE,
            stored_text: state.conflict.text,
        };
    }
    if (state.deleted_elsewhere) return { kind: 'deleted' };
    return { kind: 'none' };
}

/**
 * An edit is held back while its conflict stands: the open build stays until the user edits again, loads the other
 * tab's version, or a late answer saves it. A message that goes away never changes what the page knows, so closing or
 * replacing the warning does not clear the conflict while an edit is not saved. Full storage keeps no build open,
 * since deleting another one means opening it first.
 */
export function isEditHeldByConflict(state: BuildSyncState): boolean {
    return state.unsaved_edit && buildSyncBanner(state).kind === 'conflict';
}

// ---- the words, in one place

export const BUILDS_HEADING = 'Your builds';
export const CHANGED_ELSEWHERE_MESSAGE = 'This build was changed in another tab. Your next edit here will save over that change.';
export const CHANGED_ELSEWHERE_UNSAVED_MESSAGE = 'This build was changed in another tab, so your latest edit here is not saved. Your next edit here will save over that change.';
export const CHANGED_ELSEWHERE_UNCHECKED_MESSAGE = "This build was changed in another tab and could not be checked, so your latest edit here is not saved. Try another edit, or load the other tab's version.";
/** The other tab's text is never written over when this page cannot open it */
export const REFUSED_ELSEWHERE_MESSAGE = 'Another tab saved a version of this build that this page cannot open. Your next edit here is saved as a new build, and the other version stays in Your builds.';
export function savedAsNewMessage(name: string): string {
    return `This build is now saved as a new one: ${name}. The version from the other tab stays in ${BUILDS_HEADING}.`;
}
export const UNSAVED_BUILD_STAYS_MESSAGE = 'Your latest edit is not saved yet, so this build stays open. Save it again or load the other tab\'s version first.';
export const LOAD_OTHER_TAB_LABEL = "Load the other tab's version";
export const LOADED_OTHER_TAB_MESSAGE = 'Loaded the version from the other tab.';
export const DELETED_ELSEWHERE_MESSAGE = 'This build was deleted in another tab. It is still open here, and your next edit saves it again.';
export const SAVED_AGAIN_MESSAGE = 'This build is saved in this browser again.';
export const STORAGE_FULL_MESSAGE = "This browser's storage is full, so your latest changes are not saved. Delete builds you no longer need, or save this one to a file.";
export const NEW_BUILD_ANNOUNCEMENT = 'New build made.';
export const NEW_BUILD_NOT_SAVED_MESSAGE = 'This browser could not save a new build, so the open one stays. Delete builds you no longer need, or save this one to a file.';
/** Said once on load when the browser blocks saving builds */
export const BLOCKED_BANNER_MESSAGE = 'This browser does not let the site save builds, so your work is lost when you close the page. Save your build to a file to keep it.';
/** Said once on load when a newer version of the site wrote the list of builds */
export const NEWER_SITE_BANNER_MESSAGE = 'A newer version of the site wrote your saved builds, so this page does not save changes. Reload the page, or save your build to a file to keep it.';
/** Said of a build that opened where the browser blocks the storage of the site */
export const NOT_KEPT_MESSAGE = 'This browser does not let the site save, so the build is lost when you close the page, unless you save it to a file.';
/** Said of a build that opened where a newer version of the site wrote the list of builds */
export const NEWER_SITE_NOT_KEPT_MESSAGE = 'This page does not save builds because a newer version of the site wrote your saved builds. Save this build to a file to keep it.';
/** Said when a build takes the place of a touched build because this page cannot save beside it */
export const ONLY_IN_UNDO_MESSAGE = 'The build before is only in Undo.';
/** Said when switching to a saved build whose stored text cannot be read because the browser blocks storage */
export const CANNOT_READ_BUILD_MESSAGE = 'This browser does not let the site read saved builds, so the open build stays.';

export function notSavingBannerMessage(reason: UnsavedReason): string {
    return reason === 'blocked' ? BLOCKED_BANNER_MESSAGE : NEWER_SITE_BANNER_MESSAGE;
}

export function notKeptMessage(reason: UnsavedReason, replaced_touched: boolean): string {
    const why = reason === 'blocked' ? NOT_KEPT_MESSAGE : NEWER_SITE_NOT_KEPT_MESSAGE;
    return replaced_touched ? `${ONLY_IN_UNDO_MESSAGE} ${why}` : why;
}
const OPENED_MESSAGE = 'Opened as a new build.';
export const PREVIOUS_STAYS_MESSAGE = `The one before it stays in ${BUILDS_HEADING}.`;
export const PREVIOUS_DELETED_MESSAGE = 'The one before it was deleted in another tab.';

/**
 * Message shown after opening a build beside the open one; never claims a deleted build still stays in Your builds.
 * `details` are of the new build, so they come before what is said of the one before it.
 */
export function openedBesideMessage(previous_stays: boolean, details?: string): string {
    return [OPENED_MESSAGE, details, previous_stays ? PREVIOUS_STAYS_MESSAGE : PREVIOUS_DELETED_MESSAGE].filter(Boolean).join(' ');
}
const OLD_BUILD_CUTOFF = 'before 0.34.0';

/** A saved build that is not opened, and in the reader's words why, when it was the reader that refused it */
export interface RefusedText {
    problem: SavedTextProblem;
    reason?: string;
}

/** What is said of a build of the retired configuration format, and what the user can do */
const UNSUPPORTED_CONFIG_VERSION = `uses version ${CONFIG_FORMAT}, which is no longer supported. Copy the build as a blueprint in Factorio and paste it here.`;

/** The general words for a saved build the site does not open */
const REFUSED_BUILD_LABELS: Readonly<Record<SavedTextProblem, string>> = {
    form: `Version ${CONFIG_FORMAT} is no longer supported.`,
    old: `no longer supported (made ${OLD_BUILD_CUTOFF})`,
    newer: 'made by a newer version of the site',
    draft: 'This site cannot open this build.',
    wrong: 'This site cannot open this build.',
    damaged: 'This build is damaged, so this site cannot open it.',
    unreadable: 'This site cannot open this build.',
};

const unreadableSentence = (reason: string | undefined) => `This site cannot open this build${reason === undefined ? '.' : `: ${reason}`}`;

/** What Your builds says below such a build: the sentence of this build, or else the general words */
export function refusedBuildText({ problem, reason }: RefusedText, text: string): string {
    return problem === 'unreadable' ? unreadableSentence(reason) : formatSentenceOfText(text) ?? REFUSED_BUILD_LABELS[problem];
}

/** What the user can do with a saved build that is not opened */
const KEPT_BUILD_ACTIONS = `It stays in ${BUILDS_HEADING}, where you can download or remove it.`;
const LISTED_BUILD_ACTIONS = `${BUILDS_HEADING} lets you download or remove it.`;
export const REFUSED_BUILD_DOWNLOAD = 'Download';
export const REFUSED_BUILD_REMOVE = 'Remove';
// the row of a removed build, whose text only this page has
export const REMOVED_BUILD_UNDO = 'Undo';
export const REMOVED_BUILD_SENTENCE = 'Removed. You can undo this until you leave the page.';
export const REMOVED_BUILD_NOT_BACK = 'Removed. Undo could not put it back, because this browser has no room for it or this page cannot save. You can try again or download it until you leave the page.';

/** The one notice when the build the page would open first is not opened: a new build is open in its place */
export function refusedStartNotice({ problem, reason }: RefusedText, text = ''): string {
    if (problem === 'form') return `A new build is open. Your last build ${UNSUPPORTED_CONFIG_VERSION} The old build stays in ${BUILDS_HEADING}, where you can download or remove it.`;
    if (problem === 'damaged') return `A new build is open. Your last build is damaged, so this site cannot open it. ${KEPT_BUILD_ACTIONS}`;
    if (problem === 'unreadable') return `A new build is open. ${unreadableSentence(reason).replace('this build', 'your last build')} ${KEPT_BUILD_ACTIONS}`;
    const sentence = formatSentenceOfText(text);
    if (sentence !== null) {
        const of_last = sentence.replace(/^This build/, 'Your last build').replace('this build', 'your last build');
        return `A new build is open. ${of_last} ${KEPT_BUILD_ACTIONS}`;
    }
    const why = problem === 'old'
        ? `was made by a version of the clock generator ${OLD_BUILD_CUTOFF} and is no longer supported, so a new build is open`
        : 'was made by a newer version of the site, so this page cannot open it. A new build is open';
    return `Your last build ${why}. ${KEPT_BUILD_ACTIONS}`;
}

/** The notice when a listed build that is not opened is asked to open */
export function refusedOpenNotice({ problem, reason }: RefusedText, text = ''): string {
    if (problem === 'form') return `This build ${UNSUPPORTED_CONFIG_VERSION} ${LISTED_BUILD_ACTIONS}`;
    if (problem === 'damaged') return `${REFUSED_BUILD_LABELS.damaged} ${LISTED_BUILD_ACTIONS}`;
    if (problem === 'unreadable') return `${unreadableSentence(reason)} ${LISTED_BUILD_ACTIONS}`;
    const sentence = formatSentenceOfText(text);
    if (sentence !== null) {
        return `${sentence} ${problem === 'newer' ? `Reload the page to open it, or download it from ${BUILDS_HEADING}.` : LISTED_BUILD_ACTIONS}`;
    }
    return problem === 'old'
        ? `That build was made ${OLD_BUILD_CUTOFF} and is no longer supported. ${LISTED_BUILD_ACTIONS}`
        : `That build was made by a newer version of the site. Reload the page to open it, or download it from ${BUILDS_HEADING}.`;
}

/** Why the other tab's version is not loaded, to follow `otherTabProblemMessage`'s colon */
export function otherTabRefusal({ problem, reason }: RefusedText, text: string): string {
    if (problem === 'form') return `version ${CONFIG_FORMAT} is no longer supported.`;
    if (problem === 'damaged') return 'it is damaged.';
    return reason ?? formatSentenceOfText(text) ?? 'this site cannot open it.';
}

/** Said when a saved build could not be checked, which says nothing of the build itself */
export function uncheckedBuildNotice(problem: string): string {
    return `The saved build could not be opened now: ${problem} It is unchanged in ${BUILDS_HEADING}.`;
}

// Remove of a build that is not opened, and its Undo
export function removedBuildMessage(name: string): string {
    return `Build removed: ${name}.`;
}
export function putBackAnnouncement(name: string): string {
    return `Build put back: ${name}.`;
}
export function putBackBesideMessage(name: string): string {
    return `Another tab saved a build in its place, so the removed build came back beside it: ${name}.`;
}
export const NOT_PUT_BACK_MESSAGE = `The removed build could not be put back, because this browser has no room for it or this page cannot save. ${BUILDS_HEADING} has Undo and Download for it.`;
export const NOTHING_TO_DOWNLOAD_MESSAGE = 'This build could not be read from this browser, so nothing was downloaded. Another tab may have removed it.';
export const NOT_REMOVED_MESSAGE = 'This build was not removed, because another tab changed it or this page cannot save.';

export function otherTabProblemMessage(problem: string): string {
    return `The other tab's version could not be loaded, so nothing changed: ${problem}`;
}

export function deletedBuildMessage(name: string): string {
    return `Build deleted: ${name}.`;
}
/** The text that another tab saved for the build is not this page's to delete */
export function deletedHereMessage(name: string): string {
    return `Your version of ${name} is deleted. The version from the other tab stays in ${BUILDS_HEADING}.`;
}

export function openedBuildAnnouncement(name: string): string {
    return `Opened build: ${name}.`;
}

export function duplicatedAnnouncement(name: string): string {
    return `Build copied. Opened ${name}.`;
}

export function renamedAnnouncement(name: string): string {
    return `Build renamed: ${name}.`;
}

/** "Gear test (copy)", cut to the longest name kept */
export function copyName(name: string): string {
    return cleanName(`${Array.from(name).slice(0, NAME_MAX_LENGTH - ' (copy)'.length).join('')} (copy)`) ?? name;
}
