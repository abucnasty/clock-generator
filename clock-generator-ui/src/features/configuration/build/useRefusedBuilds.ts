import { useCallback, useMemo } from 'react';
import { refusedBuildText, removeBuild, upsertBuild, type BuildMeta, type LibraryIndex } from '@/utils/buildLibrary';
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

/** The listed builds that are not opened: which they are, their text for a download, and Remove with its way back */
export function useRefusedBuilds({ storage, texts, builds, current_id, found_count, canSave, commitIndex, onRoom }: RefusedBuildsOptions):
    Pick<BuildLibrary, 'refused' | 'readSaved' | 'removeRefused' | 'putBackRefused'> {
    const refused = useMemo(() => {
        void found_count;
        const found = new Map<string, RefusedBuild>();
        for (const { id } of builds) {
            const text = id === current_id ? null : storage.readBuild(id);
            const refusal = text === null ? null : texts.refusalOf(id, text);
            if (text !== null && refusal) found.set(id, { ...refusal, sentence: refusedBuildText(refusal, text) });
        }
        return found;
    }, [builds, current_id, found_count, storage, texts]);

    const readSaved = useCallback((id: string) => storage.readBuild(id), [storage]);

    const removeRefused = useCallback<BuildLibrary['removeRefused']>((id) => {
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
    }, [current_id, canSave, storage, builds, texts, commitIndex, onRoom]);

    const putBackRefused = useCallback<BuildLibrary['putBackRefused']>(({ meta, text }) => {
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

    return { refused, readSaved, removeRefused, putBackRefused };
}
