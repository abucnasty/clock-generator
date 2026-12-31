import { flushSync } from 'react-dom';
import { focusProblemTarget } from '@/utils/firstProblem';
import type { BuildEditor } from '../editorPart';
import { selectAndShowEntities } from '../questions/selectAndShow';

/** Selects these entities, moves the picture camera to show them, and moves focus to `#layout-settings`. */
export function selectShowAndFocusSettings(editor: BuildEditor, entity_numbers: readonly number[]) {
    const present = entity_numbers.filter(number => editor.entityOf(number) !== null);
    if (present.length === 0) return;
    flushSync(() => {
        selectAndShowEntities(editor, present);
    });
    focusProblemTarget({ kind: 'layout-entity', entity_number: present[0] });
}
