import { page_local } from './browserStorage';
import { backupKey, buildKey, LIBRARY_KEY, type SavedBuildProblem, readIndex, type LibraryIndex } from '@/utils/buildLibrary';
import { prepareSavedConfig, savedFormatProblem } from '@/features/configuration/build/savedBuild';
import type { ConfigFormData } from '@/utils/configForm/formData';


interface StoredConfig {
    /** As saved */
    text: string;
    /** Null when it cannot be read as the form state, or is refused */
    config: Record<string, unknown> | null;
    /** Not read for its format: kept as it is, listed, and never loaded or saved over */
    refused: SavedBuildProblem | null;
}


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


/** Backs up the saved text of build `id` in this page's localStorage; gives the message that tells the user so */
export function backUpBuild(id: string, text: string): string {
    return backUpSavedConfig(page_local, text, backupKey(id));
}


/** Saves the list of builds; one that cannot be saved is only logged, and stays in memory */
export function writeIndex(index: LibraryIndex): void {
    try {
        page_local.setItem(LIBRARY_KEY, JSON.stringify(index));
    } catch (e) {
        console.warn('Failed to save the list of builds:', e);
    }
}


/** Saves `text` as build `id`; a failure is only logged */
export function writeBuildText(id: string, text: string): void {
    try {
        page_local.setItem(buildKey(id), text);
    } catch (e) {
        console.warn('Failed to save config to localStorage:', e);
    }
}


/**
 * Saves `text` as build `id` unless that is what is saved: 'unchanged' writes nothing (so no storage event in the other
 * tabs); 'failed' is logged, and the caller warns the user
 */
export function saveBuildText(id: string, text: string): 'written' | 'unchanged' | 'failed' {
    const key = buildKey(id);
    try {
        if (page_local.getItem(key) === text) return 'unchanged';
        page_local.setItem(key, text);
        return 'written';
    } catch (e) {
        console.warn('Failed to save config to localStorage:', e);
        return 'failed';
    }
}


/** Removes build `id`'s saved text; a failure is only logged */
export function removeBuildText(id: string): void {
    try {
        page_local.removeItem(buildKey(id));
    } catch (e) {
        console.warn('Failed to remove a build from localStorage:', e);
    }
}


/** The build open in this tab: its id and its form, which always change together */
export interface OpenBuild {
    id: string;
    form: ConfigFormData;
}
