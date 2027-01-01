import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { laneTracksOf, type PieceTrack } from '@/utils/layoutBeltArt';
import { LAYOUT_TILE_PX } from '@/utils/layoutBounds';
import { contextOf } from '@/utils/layoutCanvas';
import { LAYOUT_GROUND, LAYOUT_MARKS } from '@/utils/layoutColours';
import { RUN } from '@/utils/layoutPainter';
import type { RouteCamera } from '@/utils/layoutRouteCamera';
import type { RoutePiece, TileRect } from '@/utils/layoutRouteScene';
import { useEditor } from '../editorPart';
import type { EditorEntity, EntityOf } from '../model/entities';
import { beltKeyOf, beltLaneAt, beltTraceRouteOf, type BeltTraceRoute } from './beltRoute';
import { setTracedLane, useTracedLane } from './laneTrace';

const { light: ROUTE, dark: UNDER } = LAYOUT_MARKS.selection;
const CLICK_MOVE_PX = 4;

function traceTrack(ctx: CanvasRenderingContext2D, { from, to, via }: PieceTrack, camera: RouteCamera, scale: number) {
    ctx.moveTo(from.x * scale + camera.x, from.y * scale + camera.y);
    if (via === undefined) ctx.lineTo(to.x * scale + camera.x, to.y * scale + camera.y);
    else ctx.quadraticCurveTo(via.x * scale + camera.x, via.y * scale + camera.y, to.x * scale + camera.x, to.y * scale + camera.y);
}

function tracksForLane(pieces: readonly RoutePiece[], lane: 1 | 2): PieceTrack[] {
    return pieces.flatMap(piece => {
        const tracks = laneTracksOf(piece);
        return tracks.filter((_, index) => index % 2 === lane - 1);
    });
}

function linkEndpoints(from: RoutePiece, to: RoutePiece, lane: 1 | 2 | null, camera: RouteCamera, scale: number) {
    if (lane === null) {
        return {
            x1: from.x * scale + camera.x, y1: from.y * scale + camera.y,
            x2: to.x * scale + camera.x, y2: to.y * scale + camera.y,
        };
    }
    const unit = scale / 32;
    const run = RUN[from.direction] ?? RUN[0];
    const right = lane === 1 ? -6 : 6;
    const at = (piece: RoutePiece, along: number) => ({
        x: piece.x * scale + camera.x + (along * run[0] - right * run[1]) * unit,
        y: piece.y * scale + camera.y + (along * run[1] + right * run[0]) * unit,
    });
    const start = at(from, 16);
    const end = at(to, -16);
    return { x1: start.x, y1: start.y, x2: end.x, y2: end.y };
}

function paintRoute(ctx: CanvasRenderingContext2D, route: BeltTraceRoute, camera: RouteCamera) {
    const { pieces, rects, links, gates, beside_certain, beside_uncertain, lane } = route;
    const scale = camera.zoom * LAYOUT_TILE_PX;
    const unit = scale / 32;
    const pathOf = (list: readonly TileRect[], pad: number) => {
        ctx.beginPath();
        for (const { min_x, min_y, max_x, max_y } of list) {
            ctx.rect(min_x * scale + camera.x - pad, min_y * scale + camera.y - pad, (max_x - min_x) * scale + 2 * pad, (max_y - min_y) * scale + 2 * pad);
        }
    };
    const stroked = (width: number, colour: string) => {
        ctx.lineWidth = width;
        ctx.strokeStyle = colour;
        ctx.stroke();
    };

    if (lane === null) {
        ctx.fillStyle = ROUTE;
        ctx.globalAlpha = 0.45;
        pathOf(rects, 0);
        ctx.fill();
        ctx.globalAlpha = 1;
    } else {
        // Dim the other lane so the followed lane stands out
        const other_tracks = tracksForLane(pieces, lane === 1 ? 2 : 1);
        ctx.beginPath();
        for (const track of other_tracks) traceTrack(ctx, track, camera, scale);
        ctx.globalAlpha = 0.62;
        stroked(Math.max(2, 13 * unit), LAYOUT_GROUND);

        // Highlight the followed lane along straight belts, bends, undergrounds, and splitters
        const active_tracks = tracksForLane(pieces, lane);
        ctx.beginPath();
        for (const track of active_tracks) traceTrack(ctx, track, camera, scale);
        ctx.globalAlpha = 0.5;
        stroked(Math.max(3, 13 * unit), ROUTE);
        ctx.globalAlpha = 1;
        stroked(Math.max(1.5, 3 * unit), ROUTE);
    }

    if (links.length > 0) {
        ctx.beginPath();
        for (const { from, to } of links) {
            const { x1, y1, x2, y2 } = linkEndpoints(from, to, lane, camera, scale);
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
        }
        ctx.setLineDash([8, 6]);
        stroked(5, UNDER);
        stroked(3, ROUTE);
        ctx.setLineDash([]);
    }

    const solid = [...gates, ...beside_certain];
    if (solid.length > 0) {
        pathOf(solid, 1);
        stroked(4, UNDER);
        stroked(2, ROUTE);
    }
    if (beside_uncertain.length > 0) {
        pathOf(beside_uncertain, 1);
        ctx.setLineDash([6, 4]);
        stroked(4, UNDER);
        stroked(2, ROUTE);
        ctx.setLineDash([]);
    }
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

/** Tracks direct clicks on a physical lane of a belt piece in the picture. */
function useLaneClick(place: RefObject<HTMLElement | null>, on: boolean) {
    const { picture, entityOf, scene } = useEditor();
    useEffect(() => {
        const element = place.current?.closest<HTMLElement>('[data-layout-picture]');
        if (!on || !element) return;
        let down: { x: number; y: number; belt_key: string | null; lane: 1 | 2 | null } | null = null;
        const onDown = (event: PointerEvent) => {
            down = null;
            if (event.button !== 0) return;
            const camera = picture()?.camera();
            const surface = event.target instanceof Element ? event.target.closest('[data-route-surface]') : null;
            if (camera === undefined || surface === null) return;
            const { left, top } = surface.getBoundingClientRect();
            const scale = camera.zoom * LAYOUT_TILE_PX;
            const point = { x: (event.clientX - left - camera.x) / scale, y: (event.clientY - top - camera.y) / scale };
            const item = picture()?.itemAt(point);
            if (item?.kind !== 'piece') {
                down = { x: event.clientX, y: event.clientY, belt_key: null, lane: null };
                return;
            }
            const belt = beltOf(entityOf(item.piece.entity_number));
            if (belt === null) {
                down = { x: event.clientX, y: event.clientY, belt_key: null, lane: null };
                return;
            }
            down = { x: event.clientX, y: event.clientY, belt_key: beltKeyOf(scene, belt), lane: beltLaneAt(item.piece, point) };
        };
        const onUp = (event: PointerEvent) => {
            if (down === null) return;
            const started = down;
            down = null;
            if (Math.hypot(event.clientX - started.x, event.clientY - started.y) >= CLICK_MOVE_PX) return;
            setTracedLane(started.belt_key, started.lane);
        };
        element.addEventListener('pointerdown', onDown, true);
        element.addEventListener('pointerup', onUp, true);
        return () => {
            element.removeEventListener('pointerdown', onDown, true);
            element.removeEventListener('pointerup', onUp, true);
        };
    }, [place, on, picture, entityOf, scene]);
}

const beltOf = (entity: EditorEntity | null): EntityOf<'belt'> | null => entity?.kind === 'belt' ? entity : null;

/** The whole way of a belt (or one followed lane) with what stands at it: of the one pointed at, else the selected one */
export function RouteOverlay() {
    const { scene, entities, entityOf, facts, pointed, selected, tool, picture_size, shown_camera: camera } = useEditor();
    const place = useRef<HTMLSpanElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const hovered = useHoveredBelt(place, tool === null);
    useLaneClick(place, tool === null);
    const [first] = pointed;
    // what is in hand is looked at then, also where it is a piece of the belt itself
    const belt = tool !== null ? null : hovered ?? beltOf(first === undefined ? null : entityOf(first)) ?? beltOf(selected);
    const key = belt === null ? null : beltKeyOf(scene, belt);
    const traced_lane = useTracedLane(key);
    const lane = belt !== null && hovered === null && first === undefined ? traced_lane : null;
    // another piece of the same belt has the same route
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const route = useMemo(() => belt === null ? null : beltTraceRouteOf(scene, entities, belt, lane, facts), [scene, entities, key, lane, facts]);
    useLayoutEffect(() => {
        const context = canvas.current === null ? null : contextOf(canvas.current, picture_size);
        if (context === null || route === null || camera === null) return;
        context.clearRect(0, 0, picture_size.width, picture_size.height);
        paintRoute(context, route, camera);
    }, [route, camera, picture_size]);
    return <>
        <span ref={place} hidden />
        {route !== null && (
            <canvas
                ref={canvas}
                data-belt-route={key}
                data-belt-lane-trace={route.lane ?? undefined}
                aria-hidden
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
            />
        )}
    </>;
}
