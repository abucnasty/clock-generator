import { useCallback, useState, type ReactElement } from 'react';
import { EntityEditDialog, type EntityEditDialogProps } from '../components/EntityEditDialog';
import type { EntityClickType } from '../components/ConfigFlowDiagram';

/** What a view gives the edit dialog: the build and its changes. The view opens and closes it, and says which entity */
export type EntityDialogProps = Omit<EntityEditDialogProps, 'open' | 'onClose' | 'entity_type' | 'entity_id'>;

/** What a view says after the selected entity where choosing one opens the dialog */
export const OPEN_TO_EDIT = 'Open it to edit.';
/** What screen readers say after an entity's name where Enter opens the dialog */
export const ENTER_TO_EDIT = 'Press Enter to edit it.';

type Selection = { kind: EntityClickType; id: number } | null;

/**
 * The edit dialog of the Diagram and the Layout view: `open` selects the entity and opens its dialog, and `dialog` draws it
 * with the page's changes. A delete from it clears the selection first: a delete renumbers the kind, so while the dialog
 * fades out its id would name the next entity
 */
export function useEntityEditDialog(onSelectionChange: (selection: Selection) => void) {
    const [dialog_open, setDialogOpen] = useState(false);
    const [selected_type, setSelectedType] = useState<EntityClickType | null>(null);
    const [selected_id, setSelectedId] = useState<number | null>(null);

    // the same function while the selection handler is, so a memoised picture that is given it is not drawn again
    const open = useCallback((type: EntityClickType, id: number) => {
        onSelectionChange({ kind: type, id });
        setSelectedType(type);
        setSelectedId(id);
        setDialogOpen(true);
    }, [onSelectionChange]);

    const deselectOnDelete = (onDelete?: (index: number) => void) =>
        onDelete && ((index: number) => {
            setSelectedId(null);
            onSelectionChange(null);
            onDelete(index);
        });

    const dialog = (props: EntityDialogProps): ReactElement => (
        <EntityEditDialog
            {...props}
            onDeleteMachine={deselectOnDelete(props.onDeleteMachine)}
            onDeleteInserter={deselectOnDelete(props.onDeleteInserter)}
            onDeleteBelt={deselectOnDelete(props.onDeleteBelt)}
            onDeleteChest={deselectOnDelete(props.onDeleteChest)}
            onDeleteDrill={deselectOnDelete(props.onDeleteDrill)}
            open={dialog_open}
            onClose={() => setDialogOpen(false)}
            entity_type={selected_type}
            entity_id={selected_id}
        />
    );

    return { open, dialog };
}
