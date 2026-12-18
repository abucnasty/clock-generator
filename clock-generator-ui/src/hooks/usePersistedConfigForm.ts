import { isItemRef, sameItem } from 'clock-generator/light';
import { canonicalRate, configFormatProblem, isRatePair, retiredPeriodSettingsOf, withConfigFormat } from 'clock-generator/light';
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { ChestType } from 'clock-generator/light';
import { askEngine } from '../worker/engineClient';
import { hasFormItemRefs, withFormItemQualities } from '../worker/formConfig';
import {
    backupKey,
    buildKey,
    copyName,
    DELETED_ELSEWHERE_MESSAGE,
    LIBRARY_KEY,
    mostRecent,
    nextConflict,
    NO_CONFLICT,
    openLibrary,
    refusedOpenNotice,
    refusedStartNotice,
    type SavedBuildProblem,
    otherTabProblemMessage,
    readIndex,
    removeBuild,
    renameBuild as renameIndexBuild,
    setBuildItem,
    STORAGE_FULL_MESSAGE,
    TAB_BUILD_KEY,
    touchBuild,
    upsertBuild,
    classifyStorageEvent,
    type BuildMeta,
    type ConflictState,
    type LibraryIndex,
    type StorageLike,
} from '../utils/buildLibrary';
import { useNotify } from './useMessages';
import {
    createDefaultConfig,
    sanitizePickupPathPositions,
    type ConfigFormData,
    type GroundInserterNote,
} from '../utils/configForm/formData';

function recordOf(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function withUuid(value: unknown): unknown {
    const row = recordOf(value);
    return row && (typeof row._uuid !== 'string' || row._uuid === '') ? { ...row, _uuid: crypto.randomUUID() } : value;
}

function chestRow(value: unknown): unknown {
    const row = recordOf(withUuid(value));
    if (!row) return value;
    if (row.type === ChestType.INFINITY_CHEST && row.item_filter === undefined) return { ...row, item_filter: [] };
    if (row.type !== ChestType.BUFFER_CHEST) return row;
    const { id, _uuid, prototype, position } = row;
    return {
        type: ChestType.BUFFER_CHEST, id, _uuid,
        storage_size: row.storage_size ?? 1,
        item_filter: row.item_filter ?? null,
        ...(prototype !== undefined && { prototype }),
        ...(position !== undefined && { position }),
    };
}

/** The config in an imported file, not yet checked against the config schema */
export function readConfigFile(content: string): unknown {
    return JSON.parse(content);
}

/**
 * Why a saved build is not read (made before this format, or by a newer version of the site, or stating a setting this
 * version removed), before any other test of it; null when it can be read, or is not a JSON object at all (then it is
 * not a build). A build that is not read stays listed as it is, to download or remove.
 */
export function savedFormatProblem(stored: string): SavedBuildProblem | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(stored);
    } catch {
        return null;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    return configFormatProblem(parsed) ?? (retiredPeriodSettingsOf(parsed).length > 0 ? 'retired' : null);
}

function isSavedGroundInserter(value: unknown): value is GroundInserterNote {
    if (value === null || typeof value !== 'object') return false;
    const { entity_number, name, quality, end, chained, connected } = value as Partial<GroundInserterNote>;
    if (!Number.isInteger(entity_number) || typeof name !== 'string' || name.length === 0
        || (quality !== undefined && typeof quality !== 'string')
        || (end !== 'drop' && end !== 'pickup' && end !== 'both') || typeof chained !== 'boolean') return false;
    return connected === undefined || (connected !== null && typeof connected === 'object'
        && ['machines', 'drills', 'inserters', 'belts', 'chests'].includes(connected.list) && Number.isInteger(connected.id));
}

function isSavedPoint(value: unknown): boolean {
    return value !== null && typeof value === 'object' && 'x' in value && 'y' in value
        && Number.isFinite(value.x) && Number.isFinite(value.y);
}

/** Supplies UI row identities before the worker checks a saved build against the config schema. */
function prepareSavedConfig(stored: string): Record<string, unknown> | null {
    try {
        const parsed = recordOf(JSON.parse(stored));
        const target = recordOf(parsed?.setpoint);
        if (!parsed || !target || !Array.isArray(parsed.machines) || !Array.isArray(parsed.chests)
            || (typeof target.items_per_second !== 'number' && !isRatePair(target.items_per_second))) return null;
        parsed.chests = parsed.chests.map(chestRow);
        parsed.machines = parsed.machines.map(withUuid);
        // `_forced_always` marked an Always rule that the retired "Exclude from LCM" wrote: the rule stays, the mark goes
        if (Array.isArray(parsed.inserters)) parsed.inserters = parsed.inserters.map(row => {
            const inserter = withUuid(row);
            const fields = recordOf(inserter);
            if (fields) delete fields._forced_always;
            return inserter;
        });
        if (Array.isArray(parsed.belts)) parsed.belts = parsed.belts.map(withUuid);
        const drills = recordOf(parsed.drills);
        if (drills && Array.isArray(drills.configs)) drills.configs = drills.configs.map(withUuid);
        const notes = parsed._ground_inserters;
        if (Array.isArray(notes) && notes.every(isSavedGroundInserter)) {
            parsed._ground_inserters = notes.map(({ position, pickup, drop, ...note }) =>
                isSavedPoint(position) && isSavedPoint(pickup) && isSavedPoint(drop) ? { ...note, position, pickup, drop } : note);
        } else {
            delete parsed._ground_inserters;
        }
        delete parsed.next_ids;
        delete parsed.format;
        return recordOf(canonicalRate(withFormItemQualities(parsed)));
    } catch (error) {
        console.warn('Failed to load config from localStorage:', error);
        return null;
    }
}

/** The structure needed to display or download an editable saved form. The worker checks the config itself. */
function isPreparedForm(value: unknown): value is ConfigFormData {
    const form = recordOf(value);
    if (!form) return false;
    const target = recordOf(form.setpoint);
    if (!target || (target.item !== null && !isItemRef(target.item))
        || (typeof target.items_per_second !== 'number' && !isRatePair(target.items_per_second))
        || typeof target.copies !== 'number') return false;
    return Array.isArray(form.machines) && Array.isArray(form.inserters) && Array.isArray(form.belts)
        && Array.isArray(form.chests) && hasFormItemRefs(form);
}

/** A saved form can be exported while the worker validates it. */
export function readSavedConfig(stored: string): ConfigFormData | null {
    const prepared = prepareSavedConfig(stored);
    if (prepared && prepared.belts === undefined) prepared.belts = [];
    if (prepared && prepared.inserters === undefined) prepared.inserters = [];
    return isPreparedForm(prepared) ? prepared : null;
}

interface StoredConfig {
    /** As saved */
    text: string;
    /** Null when it cannot be read as the form state, or is refused */
    config: Record<string, unknown> | null;
    /** Not read for its format: kept as it is, listed, and never loaded or saved over */
    refused: SavedBuildProblem | null;
}

/** `form`, read from the saved `text`, as the worker's 'saved-config' check takes it: with the `format` the text holds */
export function withSavedFormat(text: string, form: object): unknown {
    let format: unknown;
    try {
        format = (JSON.parse(text) as { format?: unknown }).format;
    } catch {
        format = undefined;
    }
    return format === undefined ? form : { format, ...form };
}

/** A saved build that is not read for its format, as Your configurations lists it */
export interface RefusedBuild {
    problem: SavedBuildProblem;
    /** As saved, for Download */
    text: string;
}

/** The page's localStorage, reached only inside the calls: in some browsers merely reading `localStorage` throws */
const page_local: StorageLike = {
    getItem: (key) => window.localStorage.getItem(key),
    setItem: (key, value) => window.localStorage.setItem(key, value),
    removeItem: (key) => window.localStorage.removeItem(key),
    key: (i) => window.localStorage.key(i),
    get length() {
        return window.localStorage.length;
    },
};
const page_session: Pick<Storage, 'getItem' | 'setItem'> = {
    getItem: (key) => window.sessionStorage.getItem(key),
    setItem: (key, value) => window.sessionStorage.setItem(key, value),
};

/** A localStorage read; null when there is nothing, or the storage is blocked */
function readItem(key: string): string | null {
    try {
        return page_local.getItem(key);
    } catch (e) {
        console.warn('Failed to read localStorage:', e);
        return null;
    }
}

/** The build saved under `key`; null if there is none */
function readConfigFromStorage(key: string): StoredConfig | null {
    const text = readItem(key);
    if (!text) return null;
    const refused = savedFormatProblem(text);
    return { text, config: refused === null ? prepareSavedConfig(text) : null, refused };
}

/**
 * Copies a saved build that cannot be loaded to `key` (its backup key), as the defaults are saved over it next; gives
 * the message that tells the user so
 */
export function backUpSavedConfig(storage: Pick<Storage, 'setItem'>, text: string, key: string): string {
    const failed = 'Your saved build could not be loaded.';
    try {
        storage.setItem(key, text);
    } catch (e) {
        // the console is then the only place it is kept
        console.warn('Failed to back up the saved config, which was:', text, e);
        return `${failed} A copy of it could not be kept, so the browser console shows it.`;
    }
    return `${failed} A copy of it is kept in this browser's localStorage under the key "${key}"; `
        + 'the browser console says what is wrong with it.';
}

/** The form state as saved in localStorage, its `format` first */
export function serializeConfig(config: ConfigFormData): string {
    // Strip internal _uuid fields — they are UI-only and shouldn't be in the exported config.
    return JSON.stringify(withConfigFormat(canonicalRate(sanitizePickupPathPositions(config))), (key, value) =>
        key === '_uuid' ? undefined : value
    );
}

/** The index as saved now; null when it cannot be read, so the one in memory stands */
function storedIndex(): LibraryIndex | null {
    let text: string | null;
    try {
        text = page_local.getItem(LIBRARY_KEY);
    } catch {
        return null;
    }
    const read = readIndex(text);
    return read.kind === 'ok' ? read.index : null;
}

/**
 * The index as saved now, for the other tabs' changes; when it is gone or cannot be read (removed by another tab or by
 * hand), the one in memory, less the builds whose keys are gone, so the menu neither empties nor hides a build
 */
function indexNow(memory: LibraryIndex): LibraryIndex {
    return storedIndex() ?? { ...memory, builds: memory.builds.filter((build) => readItem(buildKey(build.id)) !== null) };
}

/** The build open in this tab: its id and its form, which always change together */
interface OpenBuild {
    id: string;
    form: ConfigFormData;
}

export interface BuildMutationSnapshot {
    build_id: string;
    revision: number;
    form: ConfigFormData;
}

const newBuildMeta = (id: string, form: ConfigFormData, name: string | null, now: number): BuildMeta => ({
    id,
    name,
    item: form.setpoint.item,
    createdAt: now,
    openedAt: now,
});

/** Your builds, as the page uses them */
export interface BuildLibrary {
    /** The index's rows, in the order saved */
    builds: BuildMeta[];
    /** False when a newer version of the site wrote the list: it is read, and never written here */
    writable: boolean;
    current_id: string;
    current_meta: BuildMeta;
    /** Checks and opens a saved build; false when invalid or superseded by a newer action */
    openBuild: (id: string) => Promise<boolean>;
    /** Opens a new blank build; gives its row */
    newBuild: () => BuildMeta;
    /** Opens a copy of the open build; gives its row */
    duplicateBuild: () => BuildMeta;
    /** Null names it after its target recipe */
    renameBuild: (name: string | null) => void;
    /**
     * Removes the open build and opens the most recently opened other one, or a new blank one; gives the removed row,
     * and the id of the blank build made in its place (which an Undo removes again). Null when superseded.
     * `beforeApply` runs only once the load is checked and still current, just before the deletion.
     */
    deleteBuild: (beforeApply?: () => void) => Promise<{ deleted: BuildMeta; made_id: string | null } | null>;
    /** Adds a build and opens it, or puts it in the place of `replaceId`; gives its id and the row of the build open before */
    addBuild: (form: ConfigFormData, name: string | null, options?: { replace_id?: string }) => { id: string; previous: BuildMeta };
    /** For an Undo: removes `removeId`, puts `meta` back with `form`, and opens it, with no check (the form was open before) */
    restore: (args: { meta: BuildMeta; form: ConfigFormData; remove_id?: string }) => void;
    /** The listed builds that are not read for their format, by id: never opened, offered for Download and Remove */
    refused: ReadonlyMap<string, RefusedBuild>;
    /** Removes a listed build that is not read; it is not the open one */
    removeRefused: (id: string) => void;
    /** Another tab saving this build */
    conflict: ConflictState;
    /** Loads the other tab's version, calling `beforeApply` just before (for Undo); false when it could not */
    loadOtherTabVersion: (beforeApply: () => void) => Promise<boolean>;
    closeConflict: () => void;
}

/**
 * The form of the build open in this tab, one of Your builds, loaded from localStorage and saved back to its own key on
 * every change (one key per build, so editing one never touches another).
 *
 * The engine's worker checks the saved build against the config schema first, so it is loaded (`isLoaded`) once that
 * worker is up. Until then the state is the default config, nothing is saved, and `unchecked` holds the saved build,
 * which Save build file offers; if the check fails, `loadError` says why. A saved build that cannot be loaded is backed
 * up before the defaults are saved over it, and `loadNotice` tells the user so.
 *
 * A `storage` listener hears the other tabs: another tab saving this build raises `library.conflict` (once per
 * episode), another deleting it warns, and a change to the list of builds shows in the menu without a reload.
 */
export function usePersistedConfigForm() {
    const notify = useNotify();
    const [opened] = useState(() => openLibrary(page_local, page_session, Date.now()));
    const writable = opened.writable;
    const [stored] = useState(() => readConfigFromStorage(buildKey(opened.active_id)));
    const [default_config] = useState(createDefaultConfig);
    // the build the page would open first is not read: a new untitled build opens, and the refused one stays listed
    const [start_meta] = useState(() => (stored?.refused ? newBuildMeta(crypto.randomUUID(), default_config, null, Date.now()) : null));
    const [index, setIndex] = useState(() => (start_meta === null ? opened.index : upsertBuild(opened.index, start_meta)));
    const [current, setCurrent] = useState<OpenBuild>(() => ({ id: start_meta?.id ?? opened.active_id, form: default_config }));
    const [is_loaded, setIsLoaded] = useState(stored?.config == null);
    // why the saved config could not be checked, e.g. the engine's worker did not start
    const [load_error, setLoadError] = useState<string | null>(null);
    // one that cannot be read at all is backed up at once, before the first save (doing it twice does no harm)
    const [load_notice, setLoadNotice] = useState(() => {
        if (stored?.refused) return refusedStartNotice(stored.refused, stored.text);
        if (stored?.config !== null) return null;
        console.warn('Saved config in localStorage is not the form state, using defaults');
        return backUpSavedConfig(page_local, stored.text, backupKey(opened.active_id));
    });
    const [conflict, setConflictState] = useState<ConflictState>(NO_CONFLICT);

    // read by the handlers and the storage listener, which may run after an await; the id is set with the state
    const id_ref = useRef(start_meta?.id ?? opened.active_id);
    const form_ref = useRef(current.form);
    const revision_ref = useRef(0);
    const load_intent_ref = useRef(0);
    const pending_load_ref = useRef<number | null>(null);
    // A checked startup value waits while a newer explicit load owns the decision. If that load fails, it is safe
    // to finish startup on the original owner; until then its placeholder must never be saved over the stored build.
    const initial_completion_ref = useRef<(() => void) | null>(null);
    const index_ref = useRef(index);
    const conflict_ref = useRef(conflict);
    // the text this tab last wrote or loaded for its build, which another tab's save is told from
    const last_text_ref = useRef<string | null>(start_meta ? null : stored?.text ?? null);
    // this tab's build was deleted in another tab: it stays open here, and the next save lists it again
    const deleted_elsewhere_ref = useRef(false);
    // a save failed: the warning shows once, until a save works again
    const storage_full_ref = useRef(false);

    const captureBuildMutation = useCallback((): BuildMutationSnapshot => ({
        build_id: id_ref.current, revision: revision_ref.current, form: form_ref.current,
    }), []);
    const matchesBuildMutation = useCallback((expected: BuildMutationSnapshot): boolean =>
        expected.build_id === id_ref.current && expected.revision === revision_ref.current && expected.form === form_ref.current, []);
    const commitBuildReplacement = useCallback((expected: BuildMutationSnapshot, next: ConfigFormData, beforeCommit: () => void): boolean => {
        if (!matchesBuildMutation(expected)) return false;
        // This callback runs once in the continuation, never in a replayable React updater.
        beforeCommit();
        form_ref.current = next;
        revision_ref.current++;
        setCurrent({ id: expected.build_id, form: next });
        return true;
    }, [matchesBuildMutation]);

    // Two opens can begin on the same form revision. Only the latest intent may publish its answer.
    const beginLoad = useCallback(() => {
        const intent = ++load_intent_ref.current;
        pending_load_ref.current = intent;
        return { intent, owner: captureBuildMutation() };
    }, [captureBuildMutation]);
    const isCurrentLoad = useCallback((load: ReturnType<typeof beginLoad>) =>
        load.intent === load_intent_ref.current && matchesBuildMutation(load.owner), [matchesBuildMutation]);
    const finishLoad = useCallback((load: ReturnType<typeof beginLoad>) => {
        if (load.intent !== load_intent_ref.current) return;
        pending_load_ref.current = null;
        const complete = initial_completion_ref.current;
        initial_completion_ref.current = null;
        complete?.();
    }, []);
    useEffect(() => () => { load_intent_ref.current++; }, []);

    const setConflict = useCallback((next: (state: ConflictState) => ConflictState) => {
        const value = next(conflict_ref.current);
        conflict_ref.current = value;
        setConflictState(value);
    }, []);

    /** The index to show: as given, with this tab's build kept while it is open here after another tab deleted it */
    const showIndex = useCallback((next: LibraryIndex) => {
        const id = id_ref.current;
        const own = index_ref.current.builds.find((build) => build.id === id);
        const shown = deleted_elsewhere_ref.current && own && !next.builds.some((build) => build.id === id) ? upsertBuild(next, own) : next;
        index_ref.current = shown;
        setIndex(shown);
    }, []);

    /**
     * Changes the index as saved now (another tab may have changed it since this one read it) and saves it; one that
     * cannot be saved is kept in memory. `force` saves it even when the change gives the same index.
     */
    const commitIndex = useCallback((update: (index: LibraryIndex) => LibraryIndex, { force = false } = {}) => {
        const base = storedIndex() ?? index_ref.current;
        const next = update(base);
        if ((next !== base || force) && writable) {
            try {
                page_local.setItem(LIBRARY_KEY, JSON.stringify(next));
            } catch (e) {
                console.warn('Failed to save the list of builds:', e);
            }
        }
        showIndex(next);
    }, [writable, showIndex]);

    /** Opens a build in this tab: the form and its id change together, and any warning about the build before goes */
    const show = useCallback((next: OpenBuild, text: string | null) => {
        load_intent_ref.current++;
        pending_load_ref.current = null;
        initial_completion_ref.current = null;
        setIsLoaded(true);
        setLoadError(null);
        if (next.id !== id_ref.current) {
            deleted_elsewhere_ref.current = false;
        }
        id_ref.current = next.id;
        form_ref.current = next.form;
        revision_ref.current++;
        last_text_ref.current = text;
        setCurrent(next);
        setConflict((state) => nextConflict(state, { kind: 'switched' }));
    }, [setConflict]);

    useEffect(() => {
        if (stored === null || stored.config === null) {
            return;
        }
        const saved_config = stored.config;
        const load = beginLoad();
        let alive = true;
        const complete = (apply: () => void) => {
            if (!alive) return;
            if (!matchesBuildMutation(load.owner)) { setIsLoaded(true); return; }
            const finish = () => {
                if (!alive || !matchesBuildMutation(load.owner)) return;
                pending_load_ref.current = null;
                apply();
            };
            if (load.intent !== load_intent_ref.current && pending_load_ref.current !== null) initial_completion_ref.current = finish;
            else finish();
        };
        askEngine({ kind: 'saved-config', config: withSavedFormat(stored.text, saved_config) }).then(
            ({ problem, form }) => complete(() => {
                if (problem === null && isPreparedForm(form)) {
                    // unless the config was replaced (imported or reset) in the meantime
                    if (load.owner.form === default_config) commitBuildReplacement(load.owner, form, () => {});
                } else {
                    console.warn('Saved config in localStorage is invalid, using defaults:', problem);
                    setLoadNotice(backUpSavedConfig(page_local, stored.text, backupKey(opened.active_id)));
                }
                setIsLoaded(true);
            }),
            (e) => complete(() => {
                console.warn('Failed to check the config from localStorage:', e);
                setLoadError(e instanceof Error ? e.message : 'Failed to check the saved configuration');
            }),
        );
        return () => {
            alive = false;
            initial_completion_ref.current = null;
        };
    }, [stored, default_config, opened.active_id, beginLoad, matchesBuildMutation, commitBuildReplacement]);

    // the new build opened in place of a refused one is listed at once, as New build lists one (the list shown has it)
    useEffect(() => {
        if (start_meta === null || !writable) return;
        try {
            page_local.setItem(LIBRARY_KEY, JSON.stringify(upsertBuild(storedIndex() ?? opened.index, start_meta)));
        } catch (e) {
            console.warn('Failed to save the list of builds:', e);
        }
    }, [start_meta, writable, opened.index]);

    // the tab remembers its build, so a reload stays on it
    useEffect(() => {
        try {
            page_session.setItem(TAB_BUILD_KEY, current.id);
        } catch {
            // blocked storage: a reload opens the most recent build
        }
    }, [current.id]);

    // Save the build to its own key whenever it changes, once the saved one is loaded; text equal to what is saved is
    // not written again (one less write, and no storage event in the other tabs)
    useEffect(() => {
        if (!is_loaded) return;
        const key = buildKey(current.id);
        const text = serializeConfig(current.form);
        let wrote = false;
        try {
            if (page_local.getItem(key) !== text) {
                page_local.setItem(key, text);
                wrote = true;
            }
        } catch (e) {
            console.warn('Failed to save config to localStorage:', e);
            if (!storage_full_ref.current) {
                storage_full_ref.current = true;
                notify({ severity: 'warning', text: STORAGE_FULL_MESSAGE });
            }
            return;
        }
        storage_full_ref.current = false;
        last_text_ref.current = text;
        if (!wrote) return;
        setConflict((state) => nextConflict(state, { kind: 'saved-here' }));
        const own = index_ref.current.builds.find((build) => build.id === current.id);
        const item = current.form.setpoint.item;
        if (deleted_elsewhere_ref.current && own) {
            // deleted in another tab: this edit lists it again
            deleted_elsewhere_ref.current = false;
            commitIndex((saved) => upsertBuild(saved, { ...own, item }), { force: true });
        } else if (own && !sameItem(own.item, item)) {
            // the menu names a build after its target recipe without reading it: the index keeps a copy
            commitIndex((saved) => setBuildItem(saved, current.id, item));
        }
    }, [current, is_loaded, notify, setConflict, commitIndex]);

    // the other tabs: the browser tells every tab of this site but the one that wrote
    useEffect(() => {
        const onStorage = (event: StorageEvent) => {
            try {
                if (event.storageArea !== window.localStorage) return;
            } catch {
                return;
            }
            const saved = event.key === null ? indexNow(index_ref.current) : index_ref.current;
            const change = classifyStorageEvent(event, { active_id: id_ref.current, last_text: last_text_ref.current, index: saved });
            if (change === 'ignore') return;
            if (change === 'changed-elsewhere') {
                setConflict((state) => nextConflict(state, { kind: 'event', text: event.newValue ?? '' }));
                return;
            }
            if (change === 'deleted-elsewhere' && !deleted_elsewhere_ref.current) {
                // the build's key and the index both go: one warning
                deleted_elsewhere_ref.current = true;
                last_text_ref.current = null;
                notify({ severity: 'warning', text: DELETED_ELSEWHERE_MESSAGE });
            }
            showIndex(indexNow(index_ref.current));
        };
        window.addEventListener('storage', onStorage);
        return () => window.removeEventListener('storage', onStorage);
    }, [notify, setConflict, showIndex]);

    /** Keeps the id: every edit, Undo and the form's own helpers go through it */
    const setConfig = useCallback<Dispatch<SetStateAction<ConfigFormData>>>((action) => {
        const previous = form_ref.current;
        const form = typeof action === 'function' ? action(previous) : action;
        if (form === previous) return;
        form_ref.current = form;
        revision_ref.current++;
        setCurrent({ id: id_ref.current, form });
    }, []);

    // Reset build keeps the build, now empty, in its place: the save writes the default over it
    const resetConfig = useCallback(() => setConfig(createDefaultConfig()), [setConfig]);

    // the saved config while it waits for the check, unless it was replaced in the meantime
    const unchecked = !is_loaded && current.form === default_config && isPreparedForm(stored?.config) ? stored.config : null;

    const dismissLoadNotice = useCallback(() => setLoadNotice(null), []);

    /** Read and check a saved build; stale requests have no visible or storage side effects. */
    const loadBuild = useCallback(async (id: string, current: () => boolean): Promise<{ form: ConfigFormData; text: string | null } | null> => {
        const text = readItem(buildKey(id));
        if (text === null) {
            // listed but never saved: a new build is saved on its first change
            return { form: createDefaultConfig(), text: null };
        }
        // not read for its format or a removed setting: kept as it is, never backed up or saved over
        const format = savedFormatProblem(text);
        if (format !== null) {
            if (current()) setLoadNotice(refusedOpenNotice(format, text));
            return null;
        }
        const prepared = prepareSavedConfig(text);
        let form: ConfigFormData | null = null;
        let problem: string | null = 'not the form state';
        if (prepared !== null) {
            try {
                const checked = await askEngine({ kind: 'saved-config', config: withSavedFormat(text, prepared) });
                if (checked.refused !== undefined) {
                    if (current()) setLoadNotice(refusedOpenNotice(checked.refused));
                    return null;
                }
                problem = checked.problem;
                form = problem === null && isPreparedForm(checked.form) ? checked.form : null;
            } catch (e) {
                problem = e instanceof Error ? e.message : 'the check failed';
            }
        }
        if (!current()) return null;
        if (problem !== null || form === null) {
            console.warn('A saved build cannot be loaded:', problem);
            setLoadNotice(backUpSavedConfig(page_local, text, backupKey(id)));
            return null;
        }
        return { form, text };
    }, []);

    const ownMeta = useCallback((): BuildMeta => {
        const id = id_ref.current;
        return index_ref.current.builds.find((build) => build.id === id) ?? newBuildMeta(id, form_ref.current, null, 0);
    }, []);

    const openBuild = useCallback(async (id: string) => {
        const load = beginLoad();
        const loaded = await loadBuild(id, () => isCurrentLoad(load));
        if (loaded === null || !isCurrentLoad(load)) { finishLoad(load); return false; }
        show({ id, form: loaded.form }, loaded.text);
        commitIndex((saved) => touchBuild(saved, id, Date.now()));
        return true;
    }, [beginLoad, isCurrentLoad, finishLoad, loadBuild, show, commitIndex]);

    const newBuild = useCallback(() => {
        const form = createDefaultConfig();
        const meta = newBuildMeta(crypto.randomUUID(), form, null, Date.now());
        show({ id: meta.id, form }, null);
        commitIndex((saved) => upsertBuild(saved, meta));
        return meta;
    }, [show, commitIndex]);

    const duplicateBuild = useCallback(() => {
        const source = ownMeta();
        // fresh _uuids, through the saved text
        const form = readSavedConfig(serializeConfig(form_ref.current)) ?? createDefaultConfig();
        const meta = newBuildMeta(crypto.randomUUID(), form, source.name === null ? null : copyName(source.name), Date.now());
        show({ id: meta.id, form }, null);
        commitIndex((saved) => upsertBuild(saved, meta));
        return meta;
    }, [ownMeta, show, commitIndex]);

    const renameBuild = useCallback((name: string | null) => {
        const own = ownMeta();
        if (deleted_elsewhere_ref.current) {
            // deleted in another tab: naming it keeps it, as an edit does
            deleted_elsewhere_ref.current = false;
            try {
                page_local.setItem(buildKey(own.id), serializeConfig(form_ref.current));
            } catch (e) {
                console.warn('Failed to save config to localStorage:', e);
            }
            commitIndex((saved) => upsertBuild(saved, { ...own, name }), { force: true });
            return;
        }
        commitIndex((saved) => renameIndexBuild(saved, own.id, name));
    }, [ownMeta, commitIndex]);

    const deleteBuild = useCallback(async (beforeApply?: () => void) => {
        const load = beginLoad();
        const deleted = ownMeta();
        const next = mostRecent(index_ref.current, deleted.id);
        // the next build is checked before anything goes, so the page never shows a build that is no longer saved
        const loaded = next ? await loadBuild(next.id, () => isCurrentLoad(load)) : null;
        if (!isCurrentLoad(load)) { finishLoad(load); return null; }
        beforeApply?.();
        try {
            page_local.removeItem(buildKey(deleted.id));
        } catch (e) {
            console.warn('Failed to remove a build from localStorage:', e);
        }
        const now = Date.now();
        if (next && loaded) {
            show({ id: next.id, form: loaded.form }, loaded.text);
            commitIndex((saved) => touchBuild(removeBuild(saved, deleted.id), next.id, now));
            return { deleted, made_id: null };
        }
        const form = createDefaultConfig();
        const meta = newBuildMeta(crypto.randomUUID(), form, null, now);
        show({ id: meta.id, form }, null);
        commitIndex((saved) => upsertBuild(removeBuild(saved, deleted.id), meta));
        return { deleted, made_id: meta.id };
    }, [beginLoad, isCurrentLoad, finishLoad, ownMeta, loadBuild, show, commitIndex]);

    const addBuild = useCallback((form: ConfigFormData, name: string | null, options?: { replace_id?: string }) => {
        const previous = ownMeta();
        const now = Date.now();
        const replaced = options?.replace_id ? index_ref.current.builds.find((build) => build.id === options.replace_id) : undefined;
        const meta = { ...newBuildMeta(replaced?.id ?? crypto.randomUUID(), form, name, now), createdAt: replaced?.createdAt ?? now };
        show({ id: meta.id, form }, null);
        commitIndex((saved) => upsertBuild(saved, meta));
        return { id: meta.id, previous };
    }, [ownMeta, show, commitIndex]);

    const restore = useCallback(({ meta, form, remove_id }: { meta: BuildMeta; form: ConfigFormData; remove_id?: string }) => {
        if (remove_id !== undefined) {
            try {
                page_local.removeItem(buildKey(remove_id));
            } catch (e) {
                console.warn('Failed to remove a build from localStorage:', e);
            }
        }
        show({ id: meta.id, form }, null);
        commitIndex((saved) => upsertBuild(remove_id === undefined ? saved : removeBuild(saved, remove_id), { ...meta, openedAt: Date.now() }));
    }, [show, commitIndex]);

    const loadOtherTabVersion = useCallback(async (beforeApply: () => void) => {
        const episode = conflict_ref.current;
        if (episode.status === 'none') return false;
        const load = beginLoad();
        const id = id_ref.current;
        const prepared = prepareSavedConfig(episode.text);
        let form: ConfigFormData | null = null;
        let problem: string | null = 'It is not a build.';
        if (prepared !== null) {
            try {
                const checked = await askEngine({ kind: 'saved-config', config: withSavedFormat(episode.text, prepared) });
                problem = checked.problem;
                form = problem === null && isPreparedForm(checked.form) ? checked.form : null;
            } catch (e) {
                problem = e instanceof Error ? e.message : 'The check failed.';
            }
        }
        if (!isCurrentLoad(load) || conflict_ref.current !== episode) { finishLoad(load); return false; }
        if (problem !== null || form === null) {
            setConflict((state) => nextConflict(state, { kind: 'closed' }));
            notify({ severity: 'error', text: otherTabProblemMessage(problem ?? '') });
            finishLoad(load);
            return false;
        }
        beforeApply();
        show({ id, form }, episode.text);
        setConflict((state) => nextConflict(state, { kind: 'loaded' }));
        return true;
    }, [beginLoad, isCurrentLoad, finishLoad, notify, setConflict, show]);

    const closeConflict = useCallback(() => setConflict((state) => nextConflict(state, { kind: 'closed' })), [setConflict]);

    // the listed builds whose saved text is not read for its format; read again whenever the list changes
    const refused = useMemo(() => {
        const found = new Map<string, RefusedBuild>();
        for (const build of index.builds) {
            if (build.id === current.id) continue;
            const text = readItem(buildKey(build.id));
            const problem = text === null ? null : savedFormatProblem(text);
            if (text !== null && problem !== null) found.set(build.id, { problem, text });
        }
        return found;
    }, [index.builds, current.id]);

    const removeRefused = useCallback((id: string) => {
        if (id === id_ref.current) return;
        try {
            page_local.removeItem(buildKey(id));
        } catch (e) {
            console.warn('Failed to remove a build from localStorage:', e);
        }
        commitIndex((saved) => removeBuild(saved, id));
    }, [commitIndex]);

    const current_meta = useMemo(
        () => index.builds.find((build) => build.id === current.id) ?? newBuildMeta(current.id, current.form, null, 0),
        [index.builds, current.id, current.form],
    );
    const library = useMemo((): BuildLibrary => ({
        builds: index.builds,
        writable,
        current_id: current.id,
        current_meta,
        openBuild,
        newBuild,
        duplicateBuild,
        renameBuild,
        deleteBuild,
        addBuild,
        restore,
        refused,
        removeRefused,
        conflict,
        loadOtherTabVersion,
        closeConflict,
    }), [index.builds, writable, current.id, current_meta, openBuild, newBuild, duplicateBuild, renameBuild, deleteBuild, addBuild, restore, refused, removeRefused, conflict, loadOtherTabVersion, closeConflict]);

    return { config: current.form, setConfig, resetConfig, captureBuildMutation, commitBuildReplacement,
        isLoaded: is_loaded, loadError: load_error, unchecked, loadNotice: load_notice, dismissLoadNotice, library };
}
