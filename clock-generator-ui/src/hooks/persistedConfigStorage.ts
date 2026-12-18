import { isItemRef } from 'clock-generator/light';
import { canonicalRate, configFormatProblem, isRatePair, retiredPeriodSettingsOf, withConfigFormat } from 'clock-generator/light';
import { ChestType } from 'clock-generator/light';
import { hasFormItemRefs, withFormItemQualities } from '../worker/formConfig';
import { buildKey, LIBRARY_KEY, type SavedBuildProblem, readIndex, type BuildMeta, type ConflictState, type LibraryIndex, type StorageLike } from '../utils/buildLibrary';
import { sanitizePickupPathPositions, type ConfigFormData, type GroundInserterNote } from '../utils/configForm/formData';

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
export function prepareSavedConfig(stored: string): Record<string, unknown> | null {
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
export function isPreparedForm(value: unknown): value is ConfigFormData {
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
export const page_local: StorageLike = {
    getItem: (key) => window.localStorage.getItem(key),
    setItem: (key, value) => window.localStorage.setItem(key, value),
    removeItem: (key) => window.localStorage.removeItem(key),
    key: (i) => window.localStorage.key(i),
    get length() {
        return window.localStorage.length;
    },
};

export const page_session: Pick<Storage, 'getItem' | 'setItem'> = {
    getItem: (key) => window.sessionStorage.getItem(key),
    setItem: (key, value) => window.sessionStorage.setItem(key, value),
};


/** A localStorage read; null when there is nothing, or the storage is blocked */
export function readItem(key: string): string | null {
    try {
        return page_local.getItem(key);
    } catch (e) {
        console.warn('Failed to read localStorage:', e);
        return null;
    }
}


/** The build saved under `key`; null if there is none */
export function readConfigFromStorage(key: string): StoredConfig | null {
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
export function storedIndex(): LibraryIndex | null {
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
export function indexNow(memory: LibraryIndex): LibraryIndex {
    return storedIndex() ?? { ...memory, builds: memory.builds.filter((build) => readItem(buildKey(build.id)) !== null) };
}


/** The build open in this tab: its id and its form, which always change together */
export interface OpenBuild {
    id: string;
    form: ConfigFormData;
}


export interface BuildMutationSnapshot {
    build_id: string;
    revision: number;
    form: ConfigFormData;
}


export const newBuildMeta = (id: string, form: ConfigFormData, name: string | null, now: number): BuildMeta => ({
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
