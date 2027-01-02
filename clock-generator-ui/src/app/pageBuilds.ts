import { page_local, page_session } from '@/hooks/browserStorage';
import { backupKey, buildKey, LIBRARY_KEY, openLibrary, readIndex, TAB_BUILD_KEY, type LibraryIndex } from '@/utils/buildLibrary';
import type { BuildStorage } from '@/features/configuration/build/savedBuild';

/** A localStorage read; null when there is nothing, or the storage is blocked */
function readItem(key: string): string | null {
    try {
        return page_local.getItem(key);
    } catch (e) {
        console.warn('Failed to read localStorage:', e);
        return null;
    }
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

/** Browser storage adapter for Your builds: localStorage keys, backups, session tab id and cross-tab storage events. */
export const page_builds: BuildStorage = {
    openLibrary: (now) => openLibrary(page_local, page_session, now),
    unsavedReason: () => {
        let text: string | null;
        try {
            text = page_local.getItem(LIBRARY_KEY);
        } catch {
            return 'blocked';
        }
        const read = readIndex(text);
        return read.kind === 'ok' && !read.writable ? 'newer-site' : null;
    },
    readBuild: (id) => readItem(buildKey(id)),
    saveBuild: (id, text) => {
        const key = buildKey(id);
        try {
            if (page_local.getItem(key) === text) return 'unchanged';
            page_local.setItem(key, text);
            return 'written';
        } catch (e) {
            console.warn('Failed to save config to localStorage:', e);
            return 'failed';
        }
    },
    removeBuild: (id) => {
        try {
            page_local.removeItem(buildKey(id));
        } catch (e) {
            console.warn('Failed to remove a build from localStorage:', e);
        }
    },
    backUpBuild: (id, text) => backUpSavedConfig(page_local, text, backupKey(id)),
    readIndex: storedIndex,
    indexNow: (memory) =>
        storedIndex() ?? { ...memory, builds: memory.builds.filter((build) => readItem(buildKey(build.id)) !== null) },
    writeIndex: (index) => {
        try {
            page_local.setItem(LIBRARY_KEY, JSON.stringify(index));
            return true;
        } catch (e) {
            console.warn('Failed to save the list of builds:', e);
            return false;
        }
    },
    rememberTabBuild: (id) => {
        try {
            page_session.setItem(TAB_BUILD_KEY, id);
        } catch {
            // blocked storage: a reload opens the most recent build
        }
    },
    subscribeOtherTabs: (listener) => {
        const onStorage = (event: StorageEvent) => {
            try {
                if (event.storageArea !== window.localStorage) return;
            } catch {
                return;
            }
            listener(event);
        };
        window.addEventListener('storage', onStorage);
        return () => window.removeEventListener('storage', onStorage);
    },
};
