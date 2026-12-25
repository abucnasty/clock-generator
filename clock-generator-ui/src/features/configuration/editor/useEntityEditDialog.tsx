import type { EntitySelection, SelectorEntityType } from '@/utils/entitySelector';
import { useCallback, useState } from 'react';
import { useConfigurationState } from '../useConfiguration';
import { EntityEditDialog } from './EntityEditDialog';

/** What a view says after the selected entity where choosing one opens the dialog */
export const OPEN_TO_EDIT = 'Open it to edit.';
/** What screen readers say after an entity's name where Enter opens the dialog */
export const ENTER_TO_EDIT = 'Press Enter to edit it.';

/**
 * The edit dialog of the Diagram and the Layout view: `open` selects the entity and opens its dialog, and `dialog` is the
 * dialog to draw, which reads the page's build and changes. A delete from it clears the page's selection first: a delete
 * renumbers the kind, so its id would name the next entity. When another build opens, the dialog goes at once with its draft
 */
export function useEntityEditDialog(onSelectionChange: (selection: EntitySelection | null) => void) {
    const [dialog_open, setDialogOpen] = useState(false);
    // Not the page's selection, which goes as soon as Save changes the row: the dialog still shows the entity while it fades out
    const [selection, setSelection] = useState<EntitySelection | null>(null);

    const { library, replaced_count } = useConfigurationState();
    const build_key = `${library.current_id}:${replaced_count}`;
    const [shown_build, setShownBuild] = useState(build_key);
    if (shown_build !== build_key) {
        setShownBuild(build_key);
        setDialogOpen(false);
        setSelection(null);
    }

    // the same function while the selection handler is, so a memoised picture that is given it is not drawn again
    const open = useCallback((type: SelectorEntityType, id: number) => {
        const next = { kind: type, id };
        onSelectionChange(next);
        setSelection(next);
        setDialogOpen(true);
    }, [onSelectionChange]);

    const dialog = (
        <EntityEditDialog
            key={build_key}
            open={dialog_open}
            onClose={() => setDialogOpen(false)}
            entity_type={selection?.kind ?? null}
            entity_id={selection?.id ?? null}
            onDelete={() => onSelectionChange(null)}
        />
    );

    return { open, dialog };
}
