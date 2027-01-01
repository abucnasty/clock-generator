import { useMemo } from 'react';
import { useBuildEditor } from '../editorPart';
import { rowsOf } from '../model/entities';

/** The rows of the open build, for what is worked out from several of them */
export function useReadBuild() {
    const { entities } = useBuildEditor();
    return useMemo(() => rowsOf(entities), [entities]);
}
