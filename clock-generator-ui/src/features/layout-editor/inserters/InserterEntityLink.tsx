import { Button } from '@mui/material';
import { useBuildEditor } from '../editorPart';
import { EntityIcon } from '../EntityIcon';
import { isRow, piecesOf, type EditorEntity, type RowRef } from '../model/entities';
import { useEntityWords } from '../useEntityWords';
import { selectShowAndFocusSettings } from '../questions/selectAndShow';

/** Clickable link button that selects an entity (all pieces for a belt), highlights it, and focuses `#layout-settings`. */
function InserterEntityLink({ entity }: { entity: EditorEntity }) {
    const editor = useBuildEditor();
    const { titleOf } = useEntityWords();
    const pieces = piecesOf(editor.entities, entity);
    return <Button size="small" color="inherit" variant="outlined" startIcon={<EntityIcon entity={entity} size={18} />}
        onClick={() => selectShowAndFocusSettings(editor, pieces)}
        onPointerEnter={() => editor.point(pieces)} onPointerLeave={() => editor.point([])}
        onFocus={() => editor.point(pieces)} onBlur={() => editor.point([])}
        sx={{ textTransform: 'none', minWidth: 0, minHeight: 28, px: 1, py: 0.25, borderColor: 'var(--studio-control)', whiteSpace: 'nowrap' }}>
        {titleOf(entity)}
    </Button>;
}

/** Resolves a row reference (`{ type, id }`) to a clickable entity link, falling back to plain text if absent. */
export function RowEntityLink({ target, fallback }: { target: RowRef; fallback: string }) {
    const { entities } = useBuildEditor();
    const found = entities.find(entity => isRow(entity, target));
    if (found === undefined) return <>{fallback}</>;
    return <InserterEntityLink entity={found} />;
}
