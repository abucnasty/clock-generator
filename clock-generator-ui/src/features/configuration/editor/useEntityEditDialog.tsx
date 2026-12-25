import type { EntitySelection, SelectorEntityType } from '@/utils/entitySelector';
import { useCallback, useState } from 'react';
import { EntityEditDialog } from './EntityEditDialog';

/** What a view says after the selected entity where choosing one opens the dialog */
export const OPEN_TO_EDIT = 'Open it to edit.';
/** What screen readers say after an entity's name where Enter opens the dialog */
export const ENTER_TO_EDIT = 'Press Enter to edit it.';

/**
 * The edit dialog of the Diagram and the Layout view: `open` selects the entity and opens its dialog, and `dialog` is the
 * dialog to draw, which reads the page's build and changes. A delete from it clears the selection first: a delete
 * renumbers the kind, so while the dialog fades out its id would name the next entity
 */
export function useEntityEditDialog(onSelectionChange: (selection: EntitySelection | null) => void) {
    const [dialog_open, setDialogOpen] = useState(false);
    // Not the page's selection, which goes as soon as Save changes the row: the dialog still shows the entity while it fades out
    const [selection, setSelection] = useState<EntitySelection | null>(null);

    // the same function while the selection handler is, so a memoised picture that is given it is not drawn again
    const open = useCallback((type: SelectorEntityType, id: number) => {
        const next = { kind: type, id };
        onSelectionChange(next);
        setSelection(next);
        setDialogOpen(true);
    }, [onSelectionChange]);

    const dialog = (
        <EntityEditDialog
            open={dialog_open}
            onClose={() => setDialogOpen(false)}
            entity_type={selection?.kind ?? null}
            entity_id={selection?.id ?? null}
            onDelete={() => {
                setSelection(null);
                onSelectionChange(null);
            }}
        />
    );

    return { open, dialog };
}
