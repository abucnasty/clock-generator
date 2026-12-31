import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Box, Button, Typography } from '@mui/material';
import ArrowForward from '@mui/icons-material/ArrowForward';
import { LayoutEntityPicture } from '@/components/LayoutEntityPicture';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { ELEMENT_IDS } from '@/utils/firstProblem';
import { countOf } from '@/utils/undoSnapshot';
import type { SceneItem } from '@/utils/layoutRouteScene';
import { entriesOf, useBuildEditor, useEditor, useEditorParts } from './editorPart';
import { EntityIcon } from './EntityIcon';
import { selectionInserterSummary } from './inserters/inserterState';
import type { EditorEntity } from './model/entities';
import { itemWayOf } from './model/itemWay';
import { touchHeight } from './narrow';
import { LayersMenu } from './pictureLayers/LayersMenu';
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
                    sx={{ flexShrink: 0, textTransform: 'none', whiteSpace: 'nowrap', minHeight: touchHeight(), borderColor: 'var(--studio-control)', ...(is_subject && { bgcolor: 'var(--studio-head)', borderColor: 'var(--studio-pulse)', borderWidth: 2 }) }}>
                    {titleOf(entity)}
                </Button>;
            })}
        </Fragment>)}
    </Box>;
}

/** Below the picture: what is in hand, else the way of the items through the selection */
export function PictureFoot() {
    const { tool, takeTool, selected, selection, entities, select } = useEditor();
    const held = entriesOf(useEditorParts(), part => part.tools).find(({ key }) => key === tool);
    const summary = useMemo(() => selectionInserterSummary(entities, selection), [entities, selection]);
    const keepOnlyInserters = () => {
        flushSync(() => {
            select(summary.inserters.map(({ entity_number }) => entity_number));
        });
        document.getElementById(ELEMENT_IDS.layoutSettings)?.focus();
    };
    const count_text = summary.inserters.length === summary.total_selected && summary.inserters.length > 1
        ? `${countOf(summary.inserters.length, 'inserter', 'inserters')} selected`
        : summary.total_selected > 0 ? `${countOf(summary.total_selected, 'entity', 'entities')} selected` : '';
    return <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, px: 1.5, minHeight: 46, bgcolor: 'var(--studio-bar)', borderTop: '1px solid var(--studio-frame)' }}>
        {held !== undefined ? <>
            {held.icon && <FactorioIcon name={held.icon} size={22} alt="" />}
            <Typography variant="body2" sx={{ fontWeight: 600, flexShrink: 0 }}>{held.label}</Typography>
            <Typography variant="body2" color="textSecondary" sx={{ flex: 1 }}>{held.hint}</Typography>
            <Button size="small" color="inherit" variant="outlined" sx={{ minHeight: touchHeight() }} onClick={() => takeTool(null)}>Cancel</Button>
        </> : selected !== null ? <ItemWay subject={selected} />
            : <>
                <Typography variant="body2" color="textSecondary">{count_text}</Typography>
                {summary.is_mixed && <Button size="small" color="inherit" variant="outlined" data-keep-only-inserters="" onClick={keepOnlyInserters} sx={{ textTransform: 'none', flexShrink: 0, minHeight: touchHeight() }}>
                    Keep only {summary.inserters.length === 1 ? 'the 1 inserter' : `the ${summary.inserters.length} inserters`}
                </Button>}
            </>}
    </Box>;
}

/** Status line shown in List and picture while a read is behind or after a failed read. */
export function ReadStatusNotice({ sx }: { sx?: object }) {
    const { facts } = useBuildEditor();
    if (facts.read_state === 'reading') {
        return <Typography role="status" data-read-status="reading" variant="caption" sx={{ display: 'block', px: 1.25, py: 0.5, bgcolor: 'var(--studio-bar)', color: 'text.secondary', borderBottom: '1px solid var(--studio-frame)', ...sx }}>Updating…</Typography>;
    }
    if ((facts.read_state === 'failed' || facts.read_state === 'refused' || facts.read_state === 'problem') && facts.read_error !== null) {
        return <Typography role="alert" data-read-status={facts.read_state} variant="caption" sx={{ display: 'block', px: 1.25, py: 0.5, bgcolor: 'error.dark', color: 'error.contrastText', borderBottom: '1px solid var(--studio-frame)', ...sx }}>{facts.read_error}</Typography>;
    }
    return null;
}

/** The picture of the build with what the parts lay over it. */
export function EditorPicture({ state: { picture_ref, held, selected_keys, selectKeys, reopenSettings, setPictureSize, setFitted, removal, clearRemoval } }: { state: LayoutEditorState }) {
    const editor = useEditor();
    const parts = useEditorParts();
    const { layers_on } = editor;
    const layers = useMemo(() => entriesOf(parts, part => part.layers).flatMap(layer => layers_on.has(layer.key) ? layer.layerOf(editor) ?? [] : []), [parts, layers_on, editor]);
    const { nameOf } = useEntityWords();
    const [frame, setFrame] = useState<HTMLDivElement | null>(null);
    const [zoom_slot, setZoomSlot] = useState<HTMLDivElement | null>(null);
    useEffect(() => {
        if (frame === null || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => setPictureSize({ width, height }));
        observer.observe(frame);
        return () => observer.disconnect();
    }, [frame, setPictureSize]);
    const { entities, scene, look, camera, setCamera, picture_size, tool, focusSelection, narrow, view } = editor;
    const labelOf = useCallback(({ key }: SceneItem) => {
        const entity = entities.find(it => it.key === key);
        return entity === undefined ? '' : nameOf(entity);
    }, [entities, nameOf]);
    const buttons = entriesOf(parts, part => part.picture_buttons);
    return <>
        <ReadStatusNotice />
        {narrow && (
            <Box role="group" aria-label="Picture controls" data-picture-strip=""
                sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5, px: 1, py: 0.5, bgcolor: 'var(--studio-bar)', borderBottom: '1px solid var(--studio-frame)' }}>
                <Box ref={setZoomSlot} sx={{ display: 'inline-flex', alignItems: 'center', '& button': { minWidth: 40, minHeight: 40, p: 0.5 }, '& svg': { fontSize: 20 } }} />
                {buttons.length > 0 && (
                    <Box role="group" aria-label="What the picture shows" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', bgcolor: 'background.paper', border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
                        {buttons.map(button => <button.content key={button.key} />)}
                    </Box>
                )}
                {view === 'list' && <LayersMenu with_rates />}
            </Box>
        )}
        {/* the picture goes to the edges of its place, without the frame that it has elsewhere */}
        <Box ref={setFrame} data-layout-picture=""
            onDoubleClick={({ target }) => { if (tool === null && target instanceof Element && target.closest('[data-route-surface]') !== null) focusSelection(); }}
            sx={{ position: 'relative', flex: { xs: '0 0 auto', md: 1 }, height: { xs: '40dvh', md: 'auto' }, minHeight: { xs: 240, md: 0 }, overflow: 'hidden', '& > div:first-of-type': { border: 0, borderRadius: 0 } }}>
            <LayoutEntityPicture ref={picture_ref} scene={scene} selection={selected_keys} onSelectionChange={selectKeys} onSelectSame={reopenSettings} labelOf={labelOf} tool={held?.tool} layers={layers} look={look}
                height={picture_size.height || FIRST_HEIGHT} view={camera} onViewChange={setCamera} onFitted={setFitted} map={!narrow} show_locator={!narrow}
                zoom_slot={narrow ? zoom_slot : undefined} hide_fit={narrow} slot_only={narrow} keep_center_on_resize={narrow} removal={removal} onRemovalHandled={clearRemoval} />
            <Box sx={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
                {entriesOf(parts, part => part.overlays).map(overlay => <overlay.content key={overlay.key} />)}
                {!narrow && buttons.length > 0 && <Box role="group" aria-label="What the picture shows" data-picture-cover="" sx={{ position: 'absolute', left: 56, bottom: 8, display: 'flex', pointerEvents: 'auto', bgcolor: 'background.paper', border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
                    {buttons.map(button => <button.content key={button.key} />)}
                </Box>}
            </Box>
        </Box>
        <PictureFoot />
    </>;
}
