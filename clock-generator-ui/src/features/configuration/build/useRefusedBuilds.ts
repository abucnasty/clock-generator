import { useCallback, useMemo, useState } from 'react';
import { refusedBuildText, removeBuild, upsertBuild, type BuildMeta, type LibraryIndex } from '@/utils/buildLibrary';
import type { BuildLibrary, RefusedBuild, RemovedBuild } from '../library/libraryTypes';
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

/** A removed build that could not be put back. Its text is in this page alone, so it has an id of its own in the list. */
interface HeldBuild { id: string; refusal: RefusedBuild; removed: RemovedBuild }

/**
 * The listed builds that are not opened: which they are, their text for a download, and Remove with its way back. One that
 * its Undo could not save again is listed here until it is removed or the page is left, whatever becomes of the message.
 */
export function useRefusedBuilds({ storage, texts, builds, current_id, found_count, canSave, commitIndex, onRoom }: RefusedBuildsOptions):
    Pick<BuildLibrary, 'builds' | 'refused' | 'readSaved' | 'removeRefused' | 'putBackRefused'> {
    const [held, setHeld] = useState<readonly HeldBuild[]>([]);
    const listed = useMemo(() => [...builds, ...held.map(({ id, removed }) => ({ ...removed.meta, id }))], [builds, held]);
    const refusedBuild = useCallback((id: string, text: string): RefusedBuild | null => {
        const refusal = texts.refusalOf(id, text);
        return refusal ? { ...refusal, sentence: refusedBuildText(refusal, text) } : null;
    }, [texts]);
    const refused = useMemo(() => {
        void found_count;
        const found = new Map<string, RefusedBuild>();
        for (const { id } of builds) {
            const text = id === current_id ? null : storage.readBuild(id);
            const refusal = text === null ? null : refusedBuild(id, text);
            if (refusal !== null) found.set(id, refusal);
        }
        for (const { id, refusal } of held) found.set(id, refusal);
        return found;
    }, [builds, held, current_id, found_count, storage, refusedBuild]);

    const readSaved = useCallback((id: string) => held.find(build => build.id === id)?.removed.text ?? storage.readBuild(id), [held, storage]);

    const removeRefused = useCallback<BuildLibrary['removeRefused']>((id) => {
        const kept = held.find(build => build.id === id);
        if (kept !== undefined) {
            setHeld(now => now.filter(build => build !== kept));
            return kept.removed;
        }
        if (id === current_id || !canSave()) return null;
        const meta = (storage.readIndex()?.builds ?? builds).find(build => build.id === id);
        if (meta === undefined || !texts.isRefused(id)) return null;
        // the list first: a text that was taken out might not fit back in, and a shorter list always fits
        if (!commitIndex(saved => removeBuild(saved, id))) return null;
        const text = texts.removeRefused(id);
        if (text === null) {
            commitIndex(saved => upsertBuild(saved, meta));
            return null;
        }
        onRoom();
        return { meta, text };
    }, [held, current_id, canSave, storage, builds, texts, commitIndex, onRoom]);

    const putBack = useCallback<BuildLibrary['putBackRefused']>(({ meta, text }) => {
        if (!canSave()) return null;
        // another tab can have saved under its id since: that text stays, and this one comes back beside it
        const there = storage.readBuild(meta.id);
        const row = there === null || there === text ? meta : { ...meta, id: crypto.randomUUID(), createdAt: Date.now() };
        const outcome = there === text ? 'unchanged' : texts.putBack(meta.id, row.id, text);
        if (outcome === 'failed' || outcome === 'taken') return null;
        if (!commitIndex(saved => saved.builds.some(build => build.id === row.id) ? saved : upsertBuild(saved, row))) {
            if (outcome === 'written') texts.removeRefused(row.id);
            return null;
        }
        return { meta: row, beside: row !== meta };
    }, [canSave, storage, texts, commitIndex]);

    const putBackRefused = useCallback<BuildLibrary['putBackRefused']>((removed) => {
        const back = putBack(removed);
        if (back === null) {
            const refusal = refusedBuild(removed.meta.id, removed.text) ?? { problem: 'damaged', sentence: refusedBuildText({ problem: 'damaged' }, removed.text) };
            setHeld(now => [...now, { id: crypto.randomUUID(), refusal, removed }]);
        }
        return back;
    }, [putBack, refusedBuild]);

    return { builds: listed, refused, readSaved, removeRefused, putBackRefused };
}
