import { useCallback, useMemo, useState, type ReactNode } from 'react';
import type { StatedBelt } from '../model/belts';
import type { EditorEntity } from '../model/entities';
import { FieldDraftsContext, type StoredDraft } from './inserterDrafts';

function pruneDrafts(
    drafts: ReadonlyMap<string, StoredDraft>,
    entities: readonly EditorEntity[],
    beltOf?: (entity: EditorEntity) => StatedBelt | null,
): ReadonlyMap<string, StoredDraft> {
    if (drafts.size === 0) return drafts;
    const by_number = new Map(entities.map(entity => [entity.entity_number, entity]));
    let next: Map<string, StoredDraft> | null = null;
    for (const [key, draft] of drafts) {
        if (!draft.stillValid(by_number, beltOf)) {
            next ??= new Map(drafts);
            next.delete(key);
        }
    }
    return next ?? drafts;
}

/** Holds unfinished text for the open build, deleting any draft whose entity is removed or whose base value changes. */
export function FieldDraftsProvider({ entities, beltOf, children }: { entities: readonly EditorEntity[]; beltOf?: (entity: EditorEntity) => StatedBelt | null; children: ReactNode }) {
    const [drafts, setDrafts] = useState<ReadonlyMap<string, StoredDraft>>(() => new Map());
    const [prev_entities, setPrevEntities] = useState(entities);
    const [prevBeltOf, setPrevBeltOf] = useState(() => beltOf);
    if (prev_entities !== entities || prevBeltOf !== beltOf) {
        setPrevEntities(entities);
        setPrevBeltOf(() => beltOf);
        const pruned = pruneDrafts(drafts, entities, beltOf);
        if (pruned !== drafts) setDrafts(pruned);
    }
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
            if (existing?.text === draft.text && (existing.error ?? null) === (draft.error ?? null) && existing.base === draft.base) return current;
            const next = new Map(current);
            next.set(key, draft);
            return next;
        });
    }, []);
    const store = useMemo(() => ({ get, set }), [get, set]);
    return <FieldDraftsContext value={store}>{children}</FieldDraftsContext>;
}
