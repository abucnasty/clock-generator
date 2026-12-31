import { Button } from '@mui/material';
import { useEditor } from '../editorPart';
import { EntityIcon } from '../EntityIcon';
import { isRow, piecesOf, type EditorEntity, type RowRef } from '../model/entities';
import { useEntityWords } from '../useEntityWords';

/** Clickable link button that selects an entity (all pieces for a belt) and highlights it on hover or focus. */
export function MachineEntityLink({ entity }: { entity: EditorEntity }) {
    const { entities, select, point } = useEditor();
    const { titleOf } = useEntityWords();
    const pieces = piecesOf(entities, entity);
    return <Button size="small" color="inherit" variant="outlined" startIcon={<EntityIcon entity={entity} size={18} />}
        onClick={() => select(pieces)} onPointerEnter={() => point(pieces)} onPointerLeave={() => point([])}
        onFocus={() => point(pieces)} onBlur={() => point([])}
        sx={{ textTransform: 'none', minWidth: 0, minHeight: 28, px: 1, py: 0.25, borderColor: 'var(--studio-control)', whiteSpace: 'nowrap' }}>
        {titleOf(entity)}
    </Button>;
}

/** Resolves a row reference (`{ type, id }`) to a clickable entity link, falling back to plain text if absent. */
export function RowEntityLink({ target, fallback }: { target: RowRef; fallback: string }) {
    const { entities } = useEditor();
    const found = entities.find(entity => isRow(entity, target));
    if (found === undefined) return <>{fallback}</>;
    return <MachineEntityLink entity={found} />;
}
