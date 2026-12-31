import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box, Button, Typography } from '@mui/material';
import ArrowForward from '@mui/icons-material/ArrowForward';
import { LayoutEntityPicture } from '@/components/LayoutEntityPicture';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { countOf } from '@/utils/undoSnapshot';
import type { SceneItem } from '@/utils/layoutRouteScene';
import { entriesOf, useEditor, useEditorParts } from './editorPart';
import { EntityIcon } from './EntityIcon';
import type { EditorEntity } from './model/entities';
import { itemWayOf } from './model/itemWay';
import { useEntityWords } from './useEntityWords';
import type { LayoutEditorState } from './useLayoutEditor';

/** The height of the picture until it is measured */
const FIRST_HEIGHT = 600;

/** The way of the items through the selection. A station selects its entity, which leaves the picture where it is. */
function ItemWay({ subject }: { subject: EditorEntity }) {
    const { entities, select, point } = useEditor();
    const { titleOf } = useEntityWords();
    const way = useRef<HTMLElement>(null);
    // a way that is wider than its place shows the selection first
    useLayoutEffect(() => {
        const at = way.current?.querySelector<HTMLElement>('[aria-current]');
        if (way.current && at) way.current.scrollLeft = at.offsetLeft - (way.current.clientWidth - at.offsetWidth) / 2;
    }, [subject]);
    return <Box ref={way} component="nav" aria-label={`The way of the items through ${titleOf(subject)}`} sx={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 0.75, overflowX: 'auto', minWidth: 0 }}>
        {itemWayOf(entities, subject).map((stop, at) => <Fragment key={stop[0].key}>
            {at > 0 && <ArrowForward aria-hidden sx={{ fontSize: 18, flexShrink: 0 }} />}
            {stop.map(entity => {
                const is_subject = entity.entity_number === subject.entity_number || (entity.id !== null && entity.id === subject.id && entity.kind === subject.kind);
                return <Button key={entity.key} size="small" color="inherit" variant="outlined" startIcon={<EntityIcon entity={entity} size={18} />} aria-current={is_subject || undefined}
                    onClick={() => select([entity.entity_number])} onPointerEnter={() => point([entity.entity_number])} onPointerLeave={() => point([])}
                    sx={{ flexShrink: 0, textTransform: 'none', whiteSpace: 'nowrap', borderColor: 'var(--studio-control)', ...(is_subject && { bgcolor: 'var(--studio-head)', borderColor: 'var(--studio-pulse)', borderWidth: 2 }) }}>
                    {titleOf(entity)}
                </Button>;
            })}
        </Fragment>)}
    </Box>;
}

/** Below the picture: what is in hand, else the way of the items through the selection */
export function PictureFoot() {
    const { tool, takeTool, selected, selection } = useEditor();
    const held = entriesOf(useEditorParts(), part => part.tools).find(({ key }) => key === tool);
    return <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1.5, minHeight: 46, bgcolor: 'var(--studio-bar)', borderTop: '1px solid var(--studio-frame)' }}>
        {held !== undefined ? <>
            {held.icon && <FactorioIcon name={held.icon} size={22} alt="" />}
            <Typography variant="body2" sx={{ fontWeight: 600, flexShrink: 0 }}>{held.label}</Typography>
            <Typography variant="body2" color="textSecondary" sx={{ flex: 1 }}>{held.hint}</Typography>
            <Button size="small" color="inherit" variant="outlined" onClick={() => takeTool(null)}>Cancel</Button>
        </> : selected !== null ? <ItemWay subject={selected} />
            : <Typography variant="body2" color="textSecondary">{selection.size > 0 ? `${countOf(selection.size, 'entity', 'entities')} selected` : ''}</Typography>}
    </Box>;
}

/** The picture of the build with what the parts lay over it. */
export function EditorPicture({ state: { picture_ref, held, selected_keys, selectKeys, setPictureSize, setFitted, removal, clearRemoval } }: { state: LayoutEditorState }) {
    const editor = useEditor();
    const parts = useEditorParts();
    const { layers_on } = editor;
    const layers = useMemo(() => entriesOf(parts, part => part.layers).flatMap(layer => layers_on.has(layer.key) ? layer.layerOf(editor) ?? [] : []), [parts, layers_on, editor]);
    const { nameOf } = useEntityWords();
    const [frame, setFrame] = useState<HTMLDivElement | null>(null);
    useEffect(() => {
        if (frame === null || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => setPictureSize({ width, height }));
        observer.observe(frame);
        return () => observer.disconnect();
    }, [frame, setPictureSize]);
    const { entities, scene, look, camera, setCamera, picture_size, tool, focusSelection } = editor;
    const labelOf = useCallback(({ key }: SceneItem) => {
        const entity = entities.find(it => it.key === key);
        return entity === undefined ? '' : nameOf(entity);
    }, [entities, nameOf]);
    const buttons = entriesOf(parts, part => part.picture_buttons);
    return <>
        {/* the picture goes to the edges of its place, without the frame that it has elsewhere */}
        <Box ref={setFrame} data-layout-picture=""
            onDoubleClick={({ target }) => { if (tool === null && target instanceof Element && target.closest('[data-route-surface]') !== null) focusSelection(); }}
            sx={{ position: 'relative', flex: 1, minHeight: 0, overflow: 'hidden', '& > div:first-of-type': { border: 0, borderRadius: 0 } }}>
            <LayoutEntityPicture ref={picture_ref} scene={scene} selection={selected_keys} onSelectionChange={selectKeys} labelOf={labelOf} tool={held?.tool} layers={layers} look={look}
                height={picture_size.height || FIRST_HEIGHT} view={camera} onViewChange={setCamera} onFitted={setFitted} map removal={removal} onRemovalHandled={clearRemoval} />
            <Box sx={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
                {entriesOf(parts, part => part.overlays).map(overlay => <overlay.content key={overlay.key} />)}
                {buttons.length > 0 && <Box role="group" aria-label="What the picture shows" data-picture-cover="" sx={{ position: 'absolute', left: 56, bottom: 8, display: 'flex', pointerEvents: 'auto', bgcolor: 'background.paper', border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
                    {buttons.map(button => <button.content key={button.key} />)}
                </Box>}
            </Box>
        </Box>
        <PictureFoot />
    </>;
}
