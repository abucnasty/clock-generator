import { createContext, useCallback, useContext, useState } from 'react';
import type { StatedBelt } from '../model/belts';
import type { EditorEntity } from '../model/entities';

export interface StoredDraft {
    text: string;
    /** Validation error kept with the unsaved text across tab switches. */
    error?: string | null;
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

export interface DraftValue {
    text: string;
    error: string | null;
}

/** Persistent unfinished text and validation error for one field key, pruned whenever its entity leaves or its base changes. */
export function useFieldDraftState(
    key: string,
    base: string,
    stillValid: (by_number: ReadonlyMap<number, EditorEntity>, beltOf?: (entity: EditorEntity) => StatedBelt | null) => boolean,
): [DraftValue | null, (next: DraftValue | null) => void] {
    const store = useContext(FieldDraftsContext);
    const [local, setLocal] = useState<StoredDraft | undefined>(undefined);
    const stored = store ? store.get(key) : local;
    const draft = stored !== undefined && stored.base === base ? { text: stored.text, error: stored.error ?? null } : null;
    const setDraft = useCallback((next: DraftValue | null) => {
        const entry = next === null ? undefined : { text: next.text, error: next.error, base, stillValid };
        if (store) store.set(key, entry);
        else setLocal(entry);
    }, [store, key, base, stillValid]);
    return [draft, setDraft];
}

/** Persistent unfinished text for one field key, pruned by FieldDraftsProvider whenever its entity leaves or its base changes. */
export function useFieldDraft(
    key: string,
    base: string,
    stillValid: (by_number: ReadonlyMap<number, EditorEntity>, beltOf?: (entity: EditorEntity) => StatedBelt | null) => boolean,
): [string | undefined, (text: string | undefined) => void] {
    const [draft, setDraft] = useFieldDraftState(key, base, stillValid);
    const setText = useCallback((next: string | undefined) => {
        setDraft(next === undefined ? null : { text: next, error: null });
    }, [setDraft]);
    return [draft?.text, setText];
}
