import { useCallback, useEffect, useState, type RefObject } from 'react';
import { routeFitOf, type RouteCamera } from '@/utils/layoutRouteCamera';
import type { Editor } from '../editorPart';
import { focusCameraOf, hullOf } from './focusCamera';
import { useRowDoubleClick } from './useRowDoubleClick';

/** How the picture moves to what the user looks for. Selecting alone leaves it where it is, unless it follows the selection. */
export function usePictureCamera(ref: RefObject<Editor>, selection: ReadonlySet<number>, setCamera: (camera: RouteCamera | null) => void) {
    const focusSelection = useCallback(() => {
        const { scene, entities, selection, picture_size, shown_camera } = ref.current;
        const rect = hullOf(entities.flatMap(({ entity_number, key }) => selection.has(entity_number) ? scene.by_key.get(key)?.rect ?? [] : []));
        if (rect !== null && shown_camera !== null) setCamera(focusCameraOf(rect, shown_camera.zoom, picture_size));
    }, [ref, setCamera]);
    const [following, setFollowing] = useState(false);
    // an edit gives the same selection as another set, which must not move the picture
    const selected = [...selection].join();
    useEffect(() => { if (following && selected !== '') focusSelection(); }, [following, selected, focusSelection]);
    /** Shows the whole build as it is now. Below `md` it returns to automatic fit so rotating keeps the whole build in view. */
    const showWhole = useCallback(() => {
        setFollowing(false);
        const { scene, picture_size, narrow, picture } = ref.current;
        if (narrow) {
            const handle = picture();
            if (handle?.fit) handle.fit();
            else setCamera(null);
        } else {
            setCamera(routeFitOf(scene.bounds, picture_size)?.camera ?? null);
        }
    }, [ref, setCamera]);
    useRowDoubleClick(focusSelection);
    return { focusSelection, following, setFollowing, showWhole };
}
