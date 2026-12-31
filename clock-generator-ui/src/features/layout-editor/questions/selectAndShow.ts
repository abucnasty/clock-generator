import { flushSync } from 'react-dom';
import { focusProblemTarget } from '@/utils/firstProblem';
import type { BuildEditor } from '../editorPart';
import { focusCameraOf, hullOf } from '../pictureLayers/focusCamera';

/** Moves the picture camera to show these entities without changing the selection (no-op in Diagram) */
export function showEntities(editor: BuildEditor, entity_numbers: readonly number[]) {
    if (editor.view === 'diagram') return;
    const camera = editor.picture()?.camera() ?? null;
    if (camera === null) return;
    const rect = hullOf(entity_numbers.flatMap(number => {
        const entity = editor.entityOf(number);
        return entity === null ? [] : editor.scene.by_key.get(entity.key)?.rect ?? [];
    }));
    if (rect !== null) editor.setCamera(focusCameraOf(rect, camera.zoom, editor.picture_size));
}

/** Selects these entities and moves the picture camera to show them (in Diagram, selects only) */
export function selectAndShowEntities(editor: BuildEditor, entity_numbers: readonly number[]) {
    const present = entity_numbers.filter(number => editor.entityOf(number) !== null);
    if (present.length === 0) return;
    editor.select(present);
    showEntities(editor, present);
}

/** Selects these entities, moves the picture camera to show them, and moves focus to #layout-settings */
export function selectShowAndFocusSettings(editor: BuildEditor, entity_numbers: readonly number[]) {
    const present = entity_numbers.filter(number => editor.entityOf(number) !== null);
    if (present.length === 0) return;
    flushSync(() => {
        selectAndShowEntities(editor, present);
    });
    focusProblemTarget({ kind: 'layout-entity', entity_number: present[0] });
}
