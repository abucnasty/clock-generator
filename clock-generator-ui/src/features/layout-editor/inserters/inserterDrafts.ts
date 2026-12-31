import { createContext, useCallback, useContext, useState } from 'react';
import type { StatedBelt } from '../model/belts';
import type { EditorEntity } from '../model/entities';

export interface StoredDraft {
    text: string;
    /** Serialized saved value when the draft started. */
    base: string;
    /** Returns false once any referenced entity is removed or its base value changes, so the provider deletes the draft. */
    stillValid: (by_number: ReadonlyMap<number, EditorEntity>, beltOf?: (entity: EditorEntity) => StatedBelt | null) => boolean;
}

export interface FieldDraftsStore {
    get: (key: string) => StoredDraft | undefined;
    set: (key: string, draft: StoredDraft | undefined) => void;
}

export const FieldDraftsContext = createContext<FieldDraftsStore | null>(null);

/** Persistent unfinished text for one field key, pruned by FieldDraftsProvider whenever its entity leaves or its base changes. */
export function useFieldDraft(
    key: string,
    base: string,
    stillValid: (by_number: ReadonlyMap<number, EditorEntity>, beltOf?: (entity: EditorEntity) => StatedBelt | null) => boolean,
): [string | undefined, (text: string | undefined) => void] {
    const store = useContext(FieldDraftsContext);
    const [local, setLocal] = useState<StoredDraft | undefined>(undefined);
    const stored = store ? store.get(key) : local;
    const text = stored !== undefined && stored.base === base ? stored.text : undefined;
    const setText = useCallback((next: string | undefined) => {
        const entry = next === undefined ? undefined : { text: next, base, stillValid };
        if (store) store.set(key, entry);
        else setLocal(entry);
    }, [store, key, base, stillValid]);
    return [text, setText];
}
