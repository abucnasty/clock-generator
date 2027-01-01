import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { laneTracksOf, pieceTrackOf, type PieceTrack } from '@/utils/layoutBeltArt';
import { LAYOUT_TILE_PX } from '@/utils/layoutBounds';
import { contextOf } from '@/utils/layoutCanvas';
import { LAYOUT_GROUND, LAYOUT_MARKS } from '@/utils/layoutColours';
import { RUN } from '@/utils/layoutPainter';
import type { RouteCamera, ViewSize } from '@/utils/layoutRouteCamera';
import type { RoutePiece, TileRect } from '@/utils/layoutRouteScene';
import { useEditor } from '../editorPart';
import type { EditorEntity, EntityOf } from '../model/entities';
import { beltKeyOf, beltLaneAt, beltTraceRouteOf, type BeltTraceRoute } from './beltRoute';
import { setTracedLane, useLaneTraceState } from './laneTrace';

const { light: ROUTE, dark: UNDER } = LAYOUT_MARKS.selection;
const CLICK_MOVE_PX = 4;
const MOTION_PERIOD_MS = 1250;

function traceTrack(ctx: CanvasRenderingContext2D, { from, to, via }: PieceTrack, camera: RouteCamera, scale: number) {
    ctx.moveTo(from.x * scale + camera.x, from.y * scale + camera.y);
    if (via === undefined) ctx.lineTo(to.x * scale + camera.x, to.y * scale + camera.y);
    else ctx.quadraticCurveTo(via.x * scale + camera.x, via.y * scale + camera.y, to.x * scale + camera.x, to.y * scale + camera.y);
}

function tracksForLane(pieces: readonly RoutePiece[], lane: 1 | 2): PieceTrack[] {
    return pieces.flatMap(piece => laneTracksOf(piece).filter((_, index) => index % 2 === lane - 1));
}

function activeTracksOf(route: BeltTraceRoute): PieceTrack[] {
    if (route.lane !== null) return tracksForLane(route.pieces, route.lane);
    return route.pieces.flatMap(piece => {
        const track = pieceTrackOf(piece);
        return track.beside ?? [track];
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

function sampleTrack({ from, to, via }: PieceTrack, t: number) {
    if (via === undefined) {
        return {
            x: from.x + (to.x - from.x) * t,
            y: from.y + (to.y - from.y) * t,
            dx: to.x - from.x,
            dy: to.y - from.y,
        };
    }
    const u = 1 - t;
    return {
        x: u * u * from.x + 2 * u * t * via.x + t * t * to.x,
        y: u * u * from.y + 2 * u * t * via.y + t * t * to.y,
        dx: 2 * u * (via.x - from.x) + 2 * t * (to.x - via.x),
        dy: 2 * u * (via.y - from.y) + 2 * t * (to.y - via.y),
    };
}

interface DirtyRect { x: number; y: number; w: number; h: number }

function paintRouteArrows(ctx: CanvasRenderingContext2D, route: BeltTraceRoute, tracks: readonly PieceTrack[], camera: RouteCamera, size: ViewSize, phase: number, include_links = true): DirtyRect | null {
    const scale = camera.zoom * LAYOUT_TILE_PX;
    if (scale < 6) return null;
    const unit = scale / 32;
    const pad = scale;
    let min_x = Infinity;
    let min_y = Infinity;
    let max_x = -Infinity;
    let max_y = -Infinity;
    let drew = false;
    ctx.beginPath();
    for (const track of tracks) {
        const sample = sampleTrack(track, phase);
        const px = sample.x * scale + camera.x;
        const py = sample.y * scale + camera.y;
        if (px < -pad || py < -pad || px > size.width + pad || py > size.height + pad) continue;
        const len = Math.hypot(sample.dx, sample.dy);
        if (len < 1e-6) continue;
        const ux = sample.dx / len;
        const uy = sample.dy / len;
        const nx = -uy;
        const ny = ux;
        const back = 4 * unit;
        const ahead = 3 * unit;
        const wing = 5 * unit;
        ctx.moveTo(px - ux * back - nx * wing, py - uy * back - ny * wing);
        ctx.lineTo(px + ux * ahead, py + uy * ahead);
        ctx.lineTo(px - ux * back + nx * wing, py - uy * back + ny * wing);
        const r = Math.max(back, ahead, wing) + 4 * unit;
        if (px - r < min_x) min_x = px - r;
        if (py - r < min_y) min_y = py - r;
        if (px + r > max_x) max_x = px + r;
        if (py + r > max_y) max_y = py + r;
        drew = true;
    }
    if (drew) {
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = Math.max(1.5, 4.5 * unit);
        ctx.strokeStyle = UNDER;
        ctx.stroke();
        ctx.lineWidth = Math.max(1, 2.5 * unit);
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
    }

    if (include_links && route.links.length > 0) {
        ctx.beginPath();
        for (const { from, to } of route.links) {
            const { x1, y1, x2, y2 } = linkEndpoints(from, to, route.lane, camera, scale);
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            min_x = Math.min(min_x, x1 - 4, x2 - 4);
            min_y = Math.min(min_y, y1 - 4, y2 - 4);
            max_x = Math.max(max_x, x1 + 4, x2 + 4);
            max_y = Math.max(max_y, y1 + 4, y2 + 4);
            drew = true;
        }
        ctx.setLineDash([8, 6]);
        ctx.lineDashOffset = -phase * 28;
        ctx.lineWidth = 3;
        ctx.strokeStyle = ROUTE;
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.lineDashOffset = 0;
    }

    if (!drew) return null;
    const x = Math.max(0, Math.floor(min_x));
    const y = Math.max(0, Math.floor(min_y));
    const right = Math.min(size.width, Math.ceil(max_x));
    const bottom = Math.min(size.height, Math.ceil(max_y));
    return right > x && bottom > y ? { x, y, w: right - x, h: bottom - y } : null;
}

function trackInView({ from, to, via }: PieceTrack, camera: RouteCamera, scale: number, size: ViewSize, pad: number): boolean {
    const min_x = Math.min(from.x, to.x, via?.x ?? from.x) * scale + camera.x;
    const max_x = Math.max(from.x, to.x, via?.x ?? from.x) * scale + camera.x;
    const min_y = Math.min(from.y, to.y, via?.y ?? from.y) * scale + camera.y;
    const max_y = Math.max(from.y, to.y, via?.y ?? from.y) * scale + camera.y;
    return max_x >= -pad && min_x <= size.width + pad && max_y >= -pad && min_y <= size.height + pad;
}

function rectInView({ min_x, min_y, max_x, max_y }: TileRect, camera: RouteCamera, scale: number, size: ViewSize, pad: number): boolean {
    return max_x * scale + camera.x >= -pad && min_x * scale + camera.x <= size.width + pad
        && max_y * scale + camera.y >= -pad && min_y * scale + camera.y <= size.height + pad;
}

function paintRoute(ctx: CanvasRenderingContext2D, route: BeltTraceRoute, active_tracks: readonly PieceTrack[], other_tracks: readonly PieceTrack[], camera: RouteCamera, size: ViewSize, static_arrows: boolean) {
    const { rects, links, gates, beside_certain, beside_uncertain, stops, lane } = route;
    const scale = camera.zoom * LAYOUT_TILE_PX;
    const unit = scale / 32;
    const pad_view = scale;
    const pathOf = (list: readonly TileRect[], pad: number) => {
        ctx.beginPath();
        let drew = false;
        for (const rect of list) {
            if (!rectInView(rect, camera, scale, size, pad_view + pad)) continue;
            ctx.rect(rect.min_x * scale + camera.x - pad, rect.min_y * scale + camera.y - pad, (rect.max_x - rect.min_x) * scale + 2 * pad, (rect.max_y - rect.min_y) * scale + 2 * pad);
            drew = true;
        }
        return drew;
    };
    const stroked = (width: number, colour: string) => {
        ctx.lineWidth = width;
        ctx.strokeStyle = colour;
        ctx.stroke();
    };

    if (lane === null) {
        if (pathOf(rects, 0)) {
            ctx.fillStyle = ROUTE;
            ctx.globalAlpha = 0.45;
            ctx.fill();
            ctx.globalAlpha = 1;
        }
    } else {
        // Dim the other lane so the followed lane stands out
        ctx.beginPath();
        let drew_other = false;
        for (const track of other_tracks) {
            if (!trackInView(track, camera, scale, size, pad_view)) continue;
            traceTrack(ctx, track, camera, scale);
            drew_other = true;
        }
        if (drew_other) {
            ctx.globalAlpha = 0.62;
            stroked(Math.max(2, 13 * unit), LAYOUT_GROUND);
        }

        // Highlight the followed lane along straight belts, bends, undergrounds, and splitters
        ctx.beginPath();
        let drew_active = false;
        for (const track of active_tracks) {
            if (!trackInView(track, camera, scale, size, pad_view)) continue;
            traceTrack(ctx, track, camera, scale);
            drew_active = true;
        }
        if (drew_active) {
            ctx.globalAlpha = 0.5;
            stroked(Math.max(3, 13 * unit), ROUTE);
            ctx.globalAlpha = 1;
            stroked(Math.max(1.5, 3 * unit), ROUTE);
        }
        ctx.globalAlpha = 1;
    }

    if (links.length > 0) {
        ctx.beginPath();
        let drew_links = false;
        for (const { from, to } of links) {
            const { x1, y1, x2, y2 } = linkEndpoints(from, to, lane, camera, scale);
            if (Math.max(x1, x2) < -pad_view || Math.min(x1, x2) > size.width + pad_view || Math.max(y1, y2) < -pad_view || Math.min(y1, y2) > size.height + pad_view) continue;
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            drew_links = true;
        }
        if (drew_links) {
            ctx.setLineDash([8, 6]);
            stroked(5, UNDER);
            stroked(3, ROUTE);
            ctx.setLineDash([]);
        }
    }

    const solid = [...gates, ...beside_certain];
    if (solid.length > 0 && pathOf(solid, 1)) {
        stroked(4, UNDER);
        stroked(2, ROUTE);
    }
    if (beside_uncertain.length > 0 && pathOf(beside_uncertain, 1)) {
        ctx.setLineDash([6, 4]);
        stroked(4, UNDER);
        stroked(2, ROUTE);
        ctx.setLineDash([]);
    }

    if (stops.length > 0) {
        const half = Math.max(5, 11 * unit);
        ctx.beginPath();
        let drew_stops = false;
        for (const stop of stops) {
            const sx = stop.x * scale + camera.x;
            const sy = stop.y * scale + camera.y;
            if (sx < -pad_view || sy < -pad_view || sx > size.width + pad_view || sy > size.height + pad_view) continue;
            ctx.moveTo(sx - half, sy - half);
            ctx.lineTo(sx + half, sy + half);
            ctx.moveTo(sx + half, sy - half);
            ctx.lineTo(sx - half, sy + half);
            drew_stops = true;
        }
        if (drew_stops) {
            ctx.lineCap = 'round';
            stroked(5, UNDER);
            stroked(2.5, '#f59e0b');
        }
    }

    if (static_arrows) {
        paintRouteArrows(ctx, route, active_tracks, camera, size, 0.5, false);
    }
}

function useReducedMotion(): boolean {
    const [reduced, setReduced] = useState(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    });
    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
        const query = window.matchMedia('(prefers-reduced-motion: reduce)');
        const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
        query.addEventListener('change', onChange);
        return () => query.removeEventListener('change', onChange);
    }, []);
    return reduced;
}

function usePageHidden(): boolean {
    const [hidden, setHidden] = useState(() => typeof document !== 'undefined' && document.hidden);
    useEffect(() => {
        if (typeof document === 'undefined') return;
        const onVisibility = () => setHidden(document.hidden);
        document.addEventListener('visibilitychange', onVisibility);
        return () => document.removeEventListener('visibilitychange', onVisibility);
    }, []);
    return hidden;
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
    const { picture, entityOf } = useEditor();
    useEffect(() => {
        const element = place.current?.closest<HTMLElement>('[data-layout-picture]');
        if (!on || !element) return;
        let down: { x: number; y: number; entity_number: number | null; lane: 1 | 2 | null } | null = null;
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
                down = { x: event.clientX, y: event.clientY, entity_number: null, lane: null };
                return;
            }
            const belt = beltOf(entityOf(item.piece.entity_number));
            if (belt === null) {
                down = { x: event.clientX, y: event.clientY, entity_number: null, lane: null };
                return;
            }
            down = { x: event.clientX, y: event.clientY, entity_number: item.piece.entity_number, lane: beltLaneAt(item.piece, point) };
        };
        const onUp = (event: PointerEvent) => {
            if (down === null) return;
            const started = down;
            down = null;
            if (Math.hypot(event.clientX - started.x, event.clientY - started.y) >= CLICK_MOVE_PX) return;
            setTracedLane(started.entity_number, started.lane);
        };
        element.addEventListener('pointerdown', onDown, true);
        element.addEventListener('pointerup', onUp, true);
        return () => {
            element.removeEventListener('pointerdown', onDown, true);
            element.removeEventListener('pointerup', onUp, true);
        };
    }, [place, on, picture, entityOf]);
}

function useIsDragging(place: RefObject<HTMLElement | null>): boolean {
    const [dragging, setDragging] = useState(false);
    useEffect(() => {
        const element = place.current?.closest<HTMLElement>('[data-layout-picture]');
        if (!element) return;
        const onDown = () => setDragging(true);
        const onUp = () => setDragging(false);
        element.addEventListener('pointerdown', onDown, true);
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onUp, true);
        return () => {
            element.removeEventListener('pointerdown', onDown, true);
            window.removeEventListener('pointerup', onUp, true);
            window.removeEventListener('pointercancel', onUp, true);
        };
    }, [place]);
    return dragging;
}

const beltOf = (entity: EditorEntity | null): EntityOf<'belt'> | null => entity?.kind === 'belt' ? entity : null;

/** The whole way of a belt (or one followed lane) with what stands at it: of the one pointed at, else the selected one */
export function RouteOverlay() {
    const { scene, entities, entityOf, facts, layers_on, pointed, selected, tool, picture_size, shown_camera: camera } = useEditor();
    const place = useRef<HTMLSpanElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const arrows_canvas = useRef<HTMLCanvasElement>(null);
    const hovered = useHoveredBelt(place, tool === null);
    useLaneClick(place, tool === null);
    const reduced_motion = useReducedMotion();
    const page_hidden = usePageHidden();
    const dragging = useIsDragging(place);
    const [first] = pointed;
    const traced = useLaneTraceState();
    const anchor_belt = traced === null ? null : beltOf(entityOf(traced.entity_number));
    const anchor_key = anchor_belt === null ? null : beltKeyOf(scene, anchor_belt);
    const hovered_key = hovered === null ? null : beltKeyOf(scene, hovered);
    const anchor_matches_selection = selected === null || (selected.kind === 'belt' && selected.entity_number === traced?.entity_number);
    // Keep the followed stretch anchored when hovering over another stretch of the same belt;
    // hovering a different belt shows the whole-belt preview and returns to the followed lane afterwards.
    const keep_followed = tool === null && anchor_belt !== null && traced !== null && anchor_matches_selection && (hovered === null || hovered_key === anchor_key) && first === undefined;
    const belt = tool !== null ? null : keep_followed ? anchor_belt : hovered ?? beltOf(first === undefined ? null : entityOf(first)) ?? beltOf(selected);
    const key = belt === null ? null : beltKeyOf(scene, belt);
    const lane = keep_followed && traced !== null ? traced.lane : null;
    // another piece of the same belt has the same whole-belt route; a followed lane depends on its chosen stretch
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const route = useMemo(() => belt === null ? null : beltTraceRouteOf(scene, entities, belt, lane, facts), [scene, entities, key, lane, lane === null ? null : belt?.entity_number, facts]);
    const active_tracks = useMemo(() => route === null ? [] : activeTracksOf(route), [route]);
    const other_tracks = useMemo(() => route === null || route.lane === null ? [] : tracksForLane(route.pieces, route.lane === 1 ? 2 : 1), [route]);
    const show_arrows = route !== null && (layers_on?.has('moving-arrows') ?? true);
    const zoom_shows_arrows = camera !== null && camera.zoom * LAYOUT_TILE_PX >= 6;
    const animate_arrows = show_arrows && zoom_shows_arrows && !reduced_motion && !page_hidden && !dragging;

    useLayoutEffect(() => {
        const context = canvas.current === null ? null : contextOf(canvas.current, picture_size);
        if (context === null || route === null || camera === null) return;
        context.clearRect(0, 0, picture_size.width, picture_size.height);
        paintRoute(context, route, active_tracks, other_tracks, camera, picture_size, show_arrows && !animate_arrows && !dragging);
    }, [route, active_tracks, other_tracks, camera, picture_size, show_arrows, animate_arrows, dragging]);

    const latest = useRef({ route, active_tracks, camera, picture_size });
    useLayoutEffect(() => {
        latest.current = { route, active_tracks, camera, picture_size };
    });

    useEffect(() => {
        if (!animate_arrows) return;
        let frame = 0;
        let dirty: DirtyRect | null = null;
        let last_width = 0;
        let last_height = 0;
        let context: CanvasRenderingContext2D | null = null;
        const paint = (now: number) => {
            frame = requestAnimationFrame(paint);
            const { route: cur_route, active_tracks: cur_tracks, camera: cur_camera, picture_size: cur_size } = latest.current;
            if (arrows_canvas.current === null || cur_route === null || cur_camera === null) return;
            if (context === null || last_width !== cur_size.width || last_height !== cur_size.height) {
                context = contextOf(arrows_canvas.current, cur_size);
                last_width = cur_size.width;
                last_height = cur_size.height;
                dirty = null;
            }
            if (context === null) return;
            if (dirty !== null) context.clearRect(dirty.x, dirty.y, dirty.w, dirty.h);
            const phase = (now % MOTION_PERIOD_MS) / MOTION_PERIOD_MS;
            dirty = paintRouteArrows(context, cur_route, cur_tracks, cur_camera, cur_size, phase);
        };
        frame = requestAnimationFrame(paint);
        return () => cancelAnimationFrame(frame);
    }, [animate_arrows]);

    return <>
        <span ref={place} hidden />
        {route !== null && (
            <canvas
                ref={canvas}
                data-belt-route={key}
                data-belt-lane-trace={route.lane ?? undefined}
                data-belt-side-feed-stop={route.stopped_at_side_feed ? '' : undefined}
                aria-hidden
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
            />
        )}
        {animate_arrows && (
            <canvas
                ref={arrows_canvas}
                data-route-arrows=""
                aria-hidden
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
            />
        )}
    </>;
}
