import { createContext, useCallback, useContext, useState } from 'react';

export interface StoredDraft {
    text: string;
    /** Serialized saved value when the draft started; a different saved value (such as Undo) clears the stale draft. */
    base: string;
}

export interface FieldDraftsStore {
    get: (key: string) => StoredDraft | undefined;
    set: (key: string, draft: StoredDraft | undefined) => void;
}

export const FieldDraftsContext = createContext<FieldDraftsStore | null>(null);

/** Persistent unfinished text for one field key, automatically ignored if the saved value changed externally (such as Undo). */
export function useFieldDraft(key: string, base: string): [string | undefined, (text: string | undefined) => void] {
    const store = useContext(FieldDraftsContext);
    const [local, setLocal] = useState<StoredDraft | undefined>(undefined);
    const stored = store ? store.get(key) : local;
    const text = stored !== undefined && stored.base === base ? stored.text : undefined;
    const setText = useCallback((next: string | undefined) => {
        const entry = next === undefined ? undefined : { text: next, base };
        if (store) store.set(key, entry);
        else setLocal(entry);
    }, [store, key, base]);
    return [text, setText];
}
