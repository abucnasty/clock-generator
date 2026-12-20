import { page_local } from './browserStorage';
import { buildKey, LIBRARY_KEY, type SavedBuildProblem, readIndex, type BuildMeta, type ConflictState, type LibraryIndex } from '@/utils/buildLibrary';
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


/** A saved build that is not read for its format, as Your configurations lists it */
export interface RefusedBuild {
    problem: SavedBuildProblem;
    /** As saved, for Download */
    text: string;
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


/** The build open in this tab: its id and its form, which always change together */
export interface OpenBuild {
    id: string;
    form: ConfigFormData;
}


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
