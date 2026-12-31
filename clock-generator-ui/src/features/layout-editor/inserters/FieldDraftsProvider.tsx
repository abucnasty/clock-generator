import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { FieldDraftsContext, type StoredDraft } from './inserterDrafts';

/** Holds unfinished text for the open build so it survives worker reads, view switches, and selecting another entity. */
export function FieldDraftsProvider({ children }: { children: ReactNode }) {
    const [drafts, setDrafts] = useState<ReadonlyMap<string, StoredDraft>>(() => new Map());
    const get = useCallback((key: string) => drafts.get(key), [drafts]);
    const set = useCallback((key: string, draft: StoredDraft | undefined) => {
        setDrafts(current => {
            const existing = current.get(key);
            if (draft === undefined) {
                if (existing === undefined) return current;
                const next = new Map(current);
                next.delete(key);
                return next;
            }
            if (existing?.text === draft.text && existing.base === draft.base) return current;
            const next = new Map(current);
            next.set(key, draft);
            return next;
        });
    }, []);
    const store = useMemo(() => ({ get, set }), [get, set]);
    return <FieldDraftsContext value={store}>{children}</FieldDraftsContext>;
}
