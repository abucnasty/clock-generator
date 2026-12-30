import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { LAYOUT_TILE_PX } from '@/utils/layoutBounds';
import { contextOf } from '@/utils/layoutCanvas';
import { LAYOUT_MARKS } from '@/utils/layoutColours';
import type { RouteCamera } from '@/utils/layoutRouteCamera';
import type { TileRect } from '@/utils/layoutRouteScene';
import { useEditor } from '../editorPart';
import type { EditorEntity, EntityOf } from '../model/entities';
import { beltKeyOf, beltRouteOf, type BeltRoute } from './beltRoute';

const { light: ROUTE, dark: UNDER } = LAYOUT_MARKS.selection;

function paintRoute(ctx: CanvasRenderingContext2D, { pieces, links, beside }: BeltRoute, camera: RouteCamera) {
    const scale = camera.zoom * LAYOUT_TILE_PX;
    const pathOf = (rects: readonly TileRect[], pad: number) => {
        ctx.beginPath();
        for (const { min_x, min_y, max_x, max_y } of rects) ctx.rect(min_x * scale + camera.x - pad, min_y * scale + camera.y - pad, (max_x - min_x) * scale + 2 * pad, (max_y - min_y) * scale + 2 * pad);
    };
    ctx.fillStyle = ROUTE;
    ctx.globalAlpha = 0.45;
    pathOf(pieces, 0);
    ctx.fill();
    ctx.globalAlpha = 1;
    const stroked = (width: number, colour: string) => { ctx.lineWidth = width; ctx.strokeStyle = colour; ctx.stroke(); };
    ctx.beginPath();
    for (const { from, to } of links) { ctx.moveTo(from.x * scale + camera.x, from.y * scale + camera.y); ctx.lineTo(to.x * scale + camera.x, to.y * scale + camera.y); }
    ctx.setLineDash([8, 6]);
    stroked(5, UNDER);
    stroked(3, ROUTE);
    ctx.setLineDash([]);
    pathOf(beside, 1);
    stroked(4, UNDER);
    stroked(2, ROUTE);
}

/** The belt that the pointer is on in the picture, while no button is down */
function useHoveredBelt(place: RefObject<HTMLElement | null>, on: boolean): EntityOf<'belt'> | null {
    const { picture, entityOf } = useEditor();
    const [hovered, setHovered] = useState<number | null>(null);
    useEffect(() => {
        const element = place.current?.closest<HTMLElement>('[data-layout-picture]');
        if (!on || !element) return;
        const onMove = (event: PointerEvent) => {
            const camera = picture()?.camera();
            const surface = event.target instanceof Element ? event.target.closest('[data-route-surface]') : null;
            // a drag moves the picture, and keeps the route it began with
            if (event.buttons !== 0) return;
            if (camera === undefined || surface === null) { setHovered(null); return; }
            const { left, top } = surface.getBoundingClientRect(), scale = camera.zoom * LAYOUT_TILE_PX;
            const item = picture()?.itemAt({ x: (event.clientX - left - camera.x) / scale, y: (event.clientY - top - camera.y) / scale });
            setHovered(item?.kind === 'piece' ? item.piece.entity_number : null);
        };
        const onLeave = () => setHovered(null);
        element.addEventListener('pointermove', onMove);
        element.addEventListener('pointerleave', onLeave);
        return () => {
            element.removeEventListener('pointermove', onMove);
            element.removeEventListener('pointerleave', onLeave);
            setHovered(null);
        };
    }, [place, on, picture]);
    return beltOf(hovered === null ? null : entityOf(hovered));
}

const beltOf = (entity: EditorEntity | null): EntityOf<'belt'> | null => entity?.kind === 'belt' ? entity : null;

/** The whole way of a belt with what stands at it: of the one that is pointed at, else of the selected one */
export function RouteOverlay() {
    const { scene, entities, entityOf, pointed, selected, tool, picture_size, shown_camera: camera } = useEditor();
    const place = useRef<HTMLSpanElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const hovered = useHoveredBelt(place, tool === null);
    const [first] = pointed;
    // what is in hand is looked at then, also where it is a piece of the belt itself
    const belt = tool !== null ? null : hovered ?? beltOf(first === undefined ? null : entityOf(first)) ?? beltOf(selected);
    const key = belt === null ? null : beltKeyOf(scene, belt);
    // another piece of the same belt has the same route
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const route = useMemo(() => belt === null ? null : beltRouteOf(scene, entities, belt), [scene, entities, key]);
    useLayoutEffect(() => {
        const context = canvas.current === null ? null : contextOf(canvas.current, picture_size);
        if (context === null || route === null || camera === null) return;
        context.clearRect(0, 0, picture_size.width, picture_size.height);
        paintRoute(context, route, camera);
    }, [route, camera, picture_size]);
    return <>
        <span ref={place} hidden />
        {route !== null && <canvas ref={canvas} data-belt-route={key} aria-hidden style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />}
    </>;
}
