import { useCallback, useMemo, useRef, useState } from 'react';
import { REMOVED_BUILD_NOT_BACK, REMOVED_BUILD_SENTENCE, refusedBuildText, removeBuild, upsertBuild, type BuildMeta, type LibraryIndex, type RefusedText } from '@/utils/buildLibrary';
import type { BuildLibrary, RefusedBuild } from '../library/libraryTypes';
import type { BuildStorage } from './savedBuild';
import type { SavedTexts } from './savedTexts';

interface RefusedBuildsOptions {
    storage: Pick<BuildStorage, 'readBuild' | 'readIndex'>;
    texts: SavedTexts;
    builds: readonly BuildMeta[];
    current_id: string;
    /** Goes up when a build turned out to be refused only as it was read */
    found_count: number;
    canSave: () => boolean;
    commitIndex: (update: (index: LibraryIndex) => LibraryIndex) => boolean;
    /** After a removal made room */
    onRoom: () => void;
}

/** A removed build: this page alone has its text, so its row has an id of its own, which no other tab can save under */
interface RemovedBuild {
    row_id: string;
    /** Its place in the list at the press */
    place: number;
    meta: BuildMeta;
    text: string;
    refusal: RefusedText;
    /** Its last Undo found no room, or a page that cannot save */
    undo_failed: boolean;
}

/** The list with the removed builds in their places */
function withRemoved(builds: readonly BuildMeta[], removed: readonly RemovedBuild[]): BuildMeta[] {
    const rows = [...builds];
    for (const { place, meta, row_id } of [...removed].sort((a, b) => a.place - b.place)) rows.splice(place, 0, { ...meta, id: row_id });
    return rows;
}

/**
 * The listed builds that are not opened: which they are, their text for a download, and Remove with its way back. A removed
 * build stays in the list, from the memory of this page, until its Undo saved it again or the page is left. Nothing else
 * ends its row, so no text is lost by what the page, another tab or a full storage does meanwhile.
 */
export function useRefusedBuilds({ storage, texts, builds, current_id, found_count, canSave, commitIndex, onRoom }: RefusedBuildsOptions):
    Pick<BuildLibrary, 'builds' | 'refused' | 'readSaved' | 'removeRefused' | 'putBackRefused'> {
    const [removed, setRemoved] = useState<readonly RemovedBuild[]>([]);
    // read by the Undo of a message, which can be older than the last change
    const removed_ref = useRef(removed);
    const changeRemoved = useCallback((change: (rows: readonly RemovedBuild[]) => readonly RemovedBuild[]) => {
        removed_ref.current = change(removed_ref.current);
        setRemoved(removed_ref.current);
    }, []);
    const listed = useMemo(() => withRemoved(builds, removed), [builds, removed]);
    const refused = useMemo(() => {
        void found_count;
        const found = new Map<string, RefusedBuild>();
        for (const { id } of builds) {
            const text = id === current_id ? null : storage.readBuild(id);
            const refusal = text === null ? null : texts.refusalOf(id, text);
            if (text !== null && refusal) found.set(id, { ...refusal, sentence: refusedBuildText(refusal, text) });
        }
        for (const { row_id, refusal, undo_failed } of removed) {
            found.set(row_id, { ...refusal, removed: true, sentence: undo_failed ? REMOVED_BUILD_NOT_BACK : REMOVED_BUILD_SENTENCE });
        }
        return found;
    }, [builds, removed, current_id, found_count, storage, texts]);

    const readSaved = useCallback((id: string) => removed_ref.current.find(build => build.row_id === id)?.text ?? storage.readBuild(id), [storage]);

    const removeRefused = useCallback<BuildLibrary['removeRefused']>((id) => {
        if (id === current_id || !canSave()) return null;
        const meta = (storage.readIndex()?.builds ?? builds).find(build => build.id === id);
        const saved_text = storage.readBuild(id);
        const refusal = saved_text === null ? null : texts.refusalOf(id, saved_text);
        if (meta === undefined || !refusal) return null;
        // the list first: a text that was taken out might not fit back in, and a shorter list always fits
        if (!commitIndex(saved => removeBuild(saved, id))) return null;
        const text = texts.removeRefused(id);
        if (text === null) {
            commitIndex(saved => upsertBuild(saved, meta));
            return null;
        }
        const row_id = crypto.randomUUID();
        const place = listed.findIndex(build => build.id === id);
        changeRemoved(rows => [...rows, { row_id, place: place < 0 ? listed.length : place, meta, text, refusal, undo_failed: false }]);
        onRoom();
        return row_id;
    }, [current_id, canSave, storage, builds, listed, texts, commitIndex, changeRemoved, onRoom]);

    const putBack = useCallback(({ meta, text }: RemovedBuild) => {
        if (!canSave()) return 'failed';
        // another tab can have saved under its id since: that text stays, and this one comes back beside it
        const there = storage.readBuild(meta.id);
        const row = there === null || there === text ? meta : { ...meta, id: crypto.randomUUID(), createdAt: Date.now() };
        const outcome = there === text ? 'unchanged' : texts.putBack(meta.id, row.id, text);
        if (outcome === 'failed' || outcome === 'taken') return 'failed';
        if (!commitIndex(saved => saved.builds.some(build => build.id === row.id) ? saved : upsertBuild(saved, row))) {
            if (outcome === 'written') texts.removeRefused(row.id);
            return 'failed';
        }
        return { meta: row, beside: row !== meta };
    }, [canSave, storage, texts, commitIndex]);

    const putBackRefused = useCallback<BuildLibrary['putBackRefused']>((row_id) => {
        const build = removed_ref.current.find(row => row.row_id === row_id);
        if (build === undefined) return 'gone';
        const back = putBack(build);
        changeRemoved(rows => back === 'failed'
            ? rows.map(row => row === build ? { ...row, undo_failed: true } : row)
            : rows.filter(row => row !== build));
        return back === 'failed' ? back : { ...back, builds: withRemoved(storage.readIndex()?.builds ?? [], removed_ref.current) };
    }, [putBack, changeRemoved, storage]);

    return { builds: listed, refused, readSaved, removeRefused, putBackRefused };
}
