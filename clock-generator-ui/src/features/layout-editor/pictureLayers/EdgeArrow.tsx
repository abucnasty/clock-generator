import { useLayoutEffect, useRef } from 'react';
import { Button } from '@mui/material';
import ArrowForward from '@mui/icons-material/ArrowForward';
import { LAYOUT_TILE_PX } from '@/utils/layoutBounds';
import { countOf } from '@/utils/undoSnapshot';
import { useEditor } from '../editorPart';
import { touchHeight } from '../narrow';
import { useEntityWords } from '../useEntityWords';
import { hullOf } from './focusCamera';

const EDGE_PX = 8, GAP_PX = 6;

/** While nothing of the selection is in view: its name at the edge of the picture that it lies behind, which leads there */
export function EdgeArrow() {
    const { entities, scene, selection, selected, picture_size: { width, height }, shown_camera: camera, focusSelection, narrow } = useEditor();
    const { titleOf } = useEntityWords();
    const button = useRef<HTMLButtonElement>(null);
    const scale = (camera?.zoom ?? 0) * LAYOUT_TILE_PX;
    const rectsOf = (wanted: (entity: typeof entities[number]) => boolean) => entities.flatMap(entity => wanted(entity) ? scene.by_key.get(entity.key)?.rect ?? [] : []);
    // one piece of a belt stands for all of it
    const inView = () => rectsOf(({ entity_number, kind, id }) => selection.has(entity_number) || (selected?.kind === 'belt' && kind === 'belt' && id !== null && id === selected.id)).some(rect => {
        const x = (rect.min_x + rect.max_x) / 2 * scale + camera!.x, y = (rect.min_y + rect.max_y) / 2 * scale + camera!.y;
        return x >= 0 && x <= width && y >= 0 && y <= height;
    });
    const hull = camera === null || selection.size === 0 || inView() ? null : hullOf(rectsOf(({ entity_number }) => selection.has(entity_number)));
    const dx = hull === null ? 0 : (hull.min_x + hull.max_x) / 2 * scale + camera!.x - width / 2;
    const dy = hull === null ? 0 : (hull.min_y + hull.max_y) / 2 * scale + camera!.y - height / 2;

    // where the line from the middle to the selection leaves the picture, clear of what lies over its corners
    useLayoutEffect(() => {
        const element = button.current;
        const picture = element?.closest('[data-layout-picture]');
        if (!element || !picture) return;
        const { offsetWidth: wide, offsetHeight: high } = element;
        const ratio = Math.min((width - wide - 2 * EDGE_PX) / 2 / Math.max(Math.abs(dx), 1e-3), (height - high - 2 * EDGE_PX) / 2 / Math.max(Math.abs(dy), 1e-3));
        const left = (width - wide) / 2 + dx * ratio;
        let top = (height - high) / 2 + dy * ratio;
        const from = picture.getBoundingClientRect();
        const covers = [...picture.querySelectorAll('[data-route-locator], [data-picture-cover]')].map(cover => cover.getBoundingClientRect())
            .map(cover => ({ left: cover.left - from.left - GAP_PX, right: cover.right - from.left + GAP_PX, top: cover.top - from.top - GAP_PX, bottom: cover.bottom - from.top + GAP_PX }))
            // from the edge inwards, as one can lie above another
            .sort((a, b) => top < height / 2 ? a.top - b.top : b.bottom - a.bottom);
        const upper = top < height / 2;
        for (const cover of covers) {
            if (left < cover.right && left + wide > cover.left && top < cover.bottom && top + high > cover.top) top = upper ? cover.bottom : cover.top - high;
        }
        element.style.left = `${Math.round(left)}px`;
        element.style.top = `${Math.round(top)}px`;
    });

    if (narrow || hull === null) return null;
    const name = selected !== null ? titleOf(selected) : countOf(selection.size, 'entity', 'entities');
    return <Button ref={button} size="small" color="inherit" variant="outlined" aria-label={`Focus ${name}`} title={`Focus ${name}`} data-edge-arrow=""
        onClick={() => {
            // the button goes away with the move, and the keyboard goes on in the picture
            button.current?.closest('[data-layout-picture]')?.querySelector<HTMLElement>('[data-route-diagram]')?.focus();
            focusSelection();
        }}
        sx={{ position: 'absolute', pointerEvents: 'auto', '&, &:hover': { bgcolor: 'var(--studio-head)', border: '2px solid var(--studio-pulse)' }, fontWeight: 600, gap: 0.75, minWidth: 0, minHeight: touchHeight(), px: 1.25, textTransform: 'none', whiteSpace: 'nowrap', flexDirection: dx > 0 ? 'row-reverse' : 'row' }}>
        <ArrowForward aria-hidden sx={{ fontSize: 18, transform: `rotate(${Math.atan2(dy, dx)}rad)` }} />{name}
    </Button>;
}
