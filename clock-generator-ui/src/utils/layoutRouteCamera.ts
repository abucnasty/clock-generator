import { LAYOUT_TILE_PX } from './layoutBounds';
import { footprintOf, stretchOf, type RoutePiece, type RouteScene, type TileRect } from './layoutRouteScene';

/** Where the picture draws an entity: the key of its item in the scene, or a belt's line, with the piece a message names */
export type PicturePlace = { key: string } | { line: number; piece?: number };

const DIRECTIONS = new Set([0, 4, 8, 12]);

/**
 * The reference of a belt's stretch: a straight piece (one an inserter reaches first, then by entity number),
 * else a curve by its outgoing way. A splitter, underground or loader counts as straight. Null where no piece has a direction.
 */
export function stretchReferenceOf(pieces: readonly RoutePiece[]): RoutePiece | null {
    const valid = pieces.filter(piece => DIRECTIONS.has(piece.direction));
    const curved = (piece: RoutePiece) => piece.shape === 'left' || piece.shape === 'right';
    const ranked = [...valid].sort((a, b) => Number(curved(a)) - Number(curved(b)) || Number(b.reached === true) - Number(a.reached === true) || a.entity_number - b.entity_number);
    return ranked[0] ?? null;
}

/** Where the picture stands: a tile at (tx, ty) is drawn at (tx · zoom · LAYOUT_TILE_PX + x, ty · zoom · LAYOUT_TILE_PX + y) */
export interface RouteCamera { x: number; y: number; zoom: number }
export interface ViewSize { width: number; height: number }
/** A box on the view, in its pixels */
export interface ViewBox { left: number; top: number; width: number; height: number }

const ROUTE_MAX_ZOOM = 4;
/** The margin round the build at Fit, in tiles */
const FIT_MARGIN = 1.5;
/** The scale a question's stretch is framed at, in CSS pixels a tile */
const FRAME_MIN_PX = 36, FRAME_MAX_PX = 52;

/** The tiles a camera shows in a view of `size` */
export function visibleTiles({ x, y, zoom }: RouteCamera, { width, height }: ViewSize): TileRect {
    const scale = zoom * LAYOUT_TILE_PX;
    return { min_x: -x / scale, min_y: -y / scale, max_x: (width - x) / scale, max_y: (height - y) / scale };
}

/**
 * The camera that fits the whole build, and the least zoom the view allows: half the fit, and never more than 0.1, so a
 * wide build is never cut off at Fit. Null where nothing is placed.
 */
export function routeFitOf(bounds: TileRect | null, { width, height }: ViewSize): { camera: RouteCamera; min_zoom: number } | null {
    if (bounds === null) return null;
    const tiles_wide = bounds.max_x - bounds.min_x + 2 * FIT_MARGIN, tiles_high = bounds.max_y - bounds.min_y + 2 * FIT_MARGIN;
    const zoom = Math.min(ROUTE_MAX_ZOOM, width / (tiles_wide * LAYOUT_TILE_PX), height / (tiles_high * LAYOUT_TILE_PX));
    const scale = zoom * LAYOUT_TILE_PX;
    const centre = { x: (bounds.min_x + bounds.max_x) / 2, y: (bounds.min_y + bounds.max_y) / 2 };
    return { camera: { zoom, x: width / 2 - centre.x * scale, y: height / 2 - centre.y * scale }, min_zoom: Math.min(0.1, zoom * 0.5) };
}

const clampRouteZoom = (zoom: number, min_zoom: number): number => Math.min(ROUTE_MAX_ZOOM, Math.max(min_zoom, zoom));

/** Zooms by `factor` about the point `at` of the view, which stays where it is */
export function zoomAbout(camera: RouteCamera, factor: number, at: { x: number; y: number }, min_zoom: number): RouteCamera {
    const zoom = clampRouteZoom(camera.zoom * factor, min_zoom);
    const ratio = zoom / camera.zoom;
    return { zoom, x: at.x - (at.x - camera.x) * ratio, y: at.y - (at.y - camera.y) * ratio };
}

/** The camera that frames a stretch, with a tile of margin, at 36 to 52 CSS pixels a tile, centred in the view */
export function frameStretchOf(rect: TileRect, { width, height }: ViewSize): RouteCamera {
    const fits = Math.min(width / (rect.max_x - rect.min_x + 2), height / (rect.max_y - rect.min_y + 2));
    const scale = Math.min(FRAME_MAX_PX, Math.max(FRAME_MIN_PX, fits));
    const centre = { x: (rect.min_x + rect.max_x) / 2, y: (rect.min_y + rect.max_y) / 2 };
    return { zoom: scale / LAYOUT_TILE_PX, x: width / 2 - centre.x * scale, y: height / 2 - centre.y * scale };
}

/** The least pan that brings `rect` into the view, `margin` pixels in from its edges; the same camera where it is in view */
export function panToShow(camera: RouteCamera, rect: TileRect, { width, height }: ViewSize, margin: number): RouteCamera {
    const scale = camera.zoom * LAYOUT_TILE_PX;
    const shift = (low: number, high: number, size: number) => {
        const from = low * scale, to = high * scale;
        if (from < margin) return margin - from;
        if (to > size - margin) return Math.max(margin - from, size - margin - to);
        return 0;
    };
    const dx = shift(rect.min_x + camera.x / scale, rect.max_x + camera.x / scale, width);
    const dy = shift(rect.min_y + camera.y / scale, rect.max_y + camera.y / scale, height);
    return dx === 0 && dy === 0 ? camera : { ...camera, x: camera.x + dx, y: camera.y + dy };
}

/** The room that the ring round an entity needs, in pixels */
const RING_ROOM = 8;

function largestFreeArea({ width, height }: ViewSize, covers: readonly ViewBox[]): ViewBox {
    const clampX = (v: number) => Math.max(0, Math.min(width, v));
    const clampY = (v: number) => Math.max(0, Math.min(height, v));
    const xs = [...new Set([0, width, ...covers.flatMap(b => [clampX(b.left), clampX(b.left + b.width)])])].sort((a, b) => a - b);
    const ys = [...new Set([0, height, ...covers.flatMap(b => [clampY(b.top), clampY(b.top + b.height)])])].sort((a, b) => a - b);
    let best: ViewBox = { left: 0, top: 0, width, height };
    let best_area = -1;
    for (let i = 0; i < xs.length; i++) {
        for (let j = i + 1; j < xs.length; j++) {
            for (let k = 0; k < ys.length; k++) {
                for (let l = k + 1; l < ys.length; l++) {
                    const x0 = xs[i], x1 = xs[j], y0 = ys[k], y1 = ys[l];
                    const area = (x1 - x0) * (y1 - y0);
                    if (area <= best_area) continue;
                    if (covers.some(b => x1 > b.left + 1e-6 && x0 < b.left + b.width - 1e-6 && y1 > b.top + 1e-6 && y0 < b.top + b.height - 1e-6)) continue;
                    best_area = area;
                    best = { left: x0, top: y0, width: x1 - x0, height: y1 - y0 };
                }
            }
        }
    }
    return best;
}

/**
 * The smallest pan (no zoom change) that keeps `rect` inside `size` with `margin` pixels from each edge and clear of
 * every box in `covers` (zoom buttons, locator). Returns `camera` unchanged when `rect` already satisfies both. When
 * `rect` is larger than the free area or no clear placement exists, centres `rect` in the largest cover-free area.
 */
export function panIntoView(
    camera: RouteCamera, rect: TileRect, { width, height }: ViewSize, margin: number, covers: readonly ViewBox[],
): RouteCamera {
    const scale = camera.zoom * LAYOUT_TILE_PX;
    const left = rect.min_x * scale + camera.x, right = rect.max_x * scale + camera.x;
    const top = rect.min_y * scale + camera.y, bottom = rect.max_y * scale + camera.y;
    const eff = Math.max(0, Math.min(margin, Math.floor(Math.min(width, height) / 4)));
    const pad_l = left - RING_ROOM, pad_r = right + RING_ROOM, pad_t = top - RING_ROOM, pad_b = bottom + RING_ROOM;
    const clearOf = (dx: number, dy: number) => covers.every(box =>
        pad_r + dx <= box.left || pad_l + dx >= box.left + box.width
        || pad_b + dy <= box.top || pad_t + dy >= box.top + box.height);
    const inEdges = (dx: number, dy: number, edge: number) =>
        left + dx >= edge && right + dx <= width - edge && top + dy >= edge && bottom + dy <= height - edge;

    if (inEdges(0, 0, eff) && clearOf(0, 0)) return camera;

    const bestPan = (edge: number): { dx: number; dy: number } | undefined => {
        const dx_min = edge - left, dx_max = width - edge - right;
        const dy_min = edge - top, dy_max = height - edge - bottom;
        if (dx_min > dx_max || dy_min > dy_max) return undefined;
        const dx0 = Math.min(dx_max, Math.max(dx_min, 0));
        const dy0 = Math.min(dy_max, Math.max(dy_min, 0));
        const xs = [dx0, ...covers.flatMap(box => [box.left - pad_r, box.left + box.width - pad_l])]
            .filter(dx => dx >= dx_min - 1e-6 && dx <= dx_max + 1e-6);
        const ys = [dy0, ...covers.flatMap(box => [box.top - pad_b, box.top + box.height - pad_t])]
            .filter(dy => dy >= dy_min - 1e-6 && dy <= dy_max + 1e-6);
        let best: { dx: number; dy: number; dist: number } | undefined;
        for (const dx of xs) {
            for (const dy of ys) {
                if (!clearOf(dx, dy)) continue;
                const dist = Math.hypot(dx, dy);
                if (best === undefined || dist < best.dist) best = { dx, dy, dist };
            }
        }
        return best;
    };

    const move = bestPan(eff) ?? (eff > 0 ? bestPan(0) : undefined);
    if (move !== undefined) {
        if (Math.abs(move.dx) < 1e-6 && Math.abs(move.dy) < 1e-6) return camera;
        return { ...camera, x: camera.x + move.dx, y: camera.y + move.dy };
    }

    const area = largestFreeArea({ width, height }, covers);
    const dx = (area.left + area.width / 2) - (left + right) / 2;
    const dy = (area.top + area.height / 2) - (top + bottom) / 2;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return camera;
    return { ...camera, x: camera.x + dx, y: camera.y + dy };
}

/**
 * The camera panned the least so that none of `covers` (the zoom buttons, the locator) lies over `rect`, which stays in the
 * view. The same camera where none does, and where the view has no such place.
 */
export function clearOfCovers(camera: RouteCamera, rect: TileRect, { width, height }: ViewSize, covers: readonly ViewBox[]): RouteCamera {
    const scale = camera.zoom * LAYOUT_TILE_PX;
    const left = rect.min_x * scale + camera.x - RING_ROOM, right = rect.max_x * scale + camera.x + RING_ROOM;
    const top = rect.min_y * scale + camera.y - RING_ROOM, bottom = rect.max_y * scale + camera.y + RING_ROOM;
    const isClear = (dx: number, dy: number) => covers.every(box =>
        right + dx <= box.left || left + dx >= box.left + box.width || bottom + dy <= box.top || top + dy >= box.top + box.height);
    if (isClear(0, 0)) return camera;
    const across = [0, ...covers.flatMap(box => [box.left - right, box.left + box.width - left])];
    const down = [0, ...covers.flatMap(box => [box.top - bottom, box.top + box.height - top])];
    const move = across.flatMap(dx => down.map(dy => ({ dx, dy })))
        .filter(({ dx, dy }) => left + dx >= 0 && right + dx <= width && top + dy >= 0 && bottom + dy <= height && isClear(dx, dy))
        .sort((a, b) => Math.hypot(a.dx, a.dy) - Math.hypot(b.dx, b.dy))[0];
    return move === undefined ? camera : { ...camera, x: camera.x + move.dx, y: camera.y + move.dy };
}

/** The tiles a question about a belt is framed by: two and a half each way round its reference */
const aroundPiece = ({ x, y }: { x: number; y: number }): TileRect => footprintOf({ x, y, width: 5, height: 5 });

/** What a place covers (a belt: each piece of its stretch), what of it must be in view, and what a view that zooms in frames */
interface PlacedTiles { key: string; rects: TileRect[]; near: TileRect; around: TileRect }

/** The tiles of a place; a belt is shown at the piece the place names, else at its stretch's reference. Null where the scene has none */
export function placedIn(scene: RouteScene, place: PicturePlace): PlacedTiles | null {
    if ('key' in place) {
        const rect = scene.by_key.get(place.key)?.rect;
        return rect === undefined ? null : { key: place.key, rects: [rect], near: rect, around: rect };
    }
    const stretch = stretchOf(scene, place.line);
    const piece = scene.by_entity.get(place.piece ?? stretchReferenceOf(stretch)?.entity_number ?? -1);
    return piece === undefined ? null : { key: `belt:${place.line}`, rects: stretch.map(footprintOf), near: footprintOf(piece), around: aroundPiece(piece) };
}

/** The camera that shows a place: a view closer than the whole build keeps its zoom and pans the least, any other zooms in */
export function cameraTo(view: RouteCamera | null, { near, around }: PlacedTiles, bounds: TileRect | null, size: ViewSize, margin: number): RouteCamera {
    const whole = routeFitOf(bounds, size);
    if (view !== null && whole !== null && view.zoom > whole.camera.zoom) return panToShow(view, near, size, margin);
    const framed = frameStretchOf(around, size);
    // a small view cannot hold a large entity at the scale of a question
    return panToShow(framed, near, size, 0) === framed ? framed : routeFitOf(near, size)!.camera;
}

// ---------------------------------------------------------------------------------------------------------------------
// The subjects the keyboard moves between

/** What the arrow keys need of a thing they can stop at */
interface Stop {
    key: string;
    x: number;
    y: number;
    order: number;
}

/** The subject closest to `to`; ties break by `order`, then `key`. Null where there are none. */
export function nearestSubjectOf<S extends Stop>(subjects: readonly S[], to: { x: number; y: number }): S | null {
    let best: { subject: S; distance: number } | null = null;
    for (const subject of subjects) {
        const distance = Math.hypot(subject.x - to.x, subject.y - to.y);
        const better = best === null
            || (Math.abs(distance - best.distance) > 1e-9 ? distance < best.distance
                : subject.order !== best.subject.order ? subject.order < best.subject.order : subject.key < best.subject.key);
        if (better) best = { subject, distance };
    }
    return best?.subject ?? null;
}

/** The first subject to focus where none is: the active one, else the one nearest the top left, in reading order */
export function firstSubjectOf<S extends Stop>(subjects: readonly S[], active: string | null): S | null {
    const chosen = active === null ? undefined : subjects.find(subject => subject.key === active);
    if (chosen !== undefined) return chosen;
    let best: S | null = null;
    for (const subject of subjects) {
        if (best === null || subject.y < best.y || (subject.y === best.y && (subject.x < best.x || (subject.x === best.x && subject.order < best.order)))) best = subject;
    }
    return best;
}

const ARROWS: Record<string, readonly [number, number]> = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };

/**
 * The subject an arrow key moves the focus to: the closest one within 45 degrees of the arrow's way, else the closest in
 * the half plane that way; equal distances go by the whole paste's number. Null where nothing lies that way.
 */
export function nextSubjectOf<S extends Stop>(subjects: readonly S[], from: Pick<Stop, 'key' | 'x' | 'y'>, key: string): S | null {
    const way = ARROWS[key];
    if (way === undefined) return null;
    let best: { subject: S; cone: boolean; distance: number } | null = null;
    for (const subject of subjects) {
        if (subject.key === from.key) continue;
        const dx = subject.x - from.x, dy = subject.y - from.y;
        const along = dx * way[0] + dy * way[1];
        if (along <= 1e-9) continue;
        const cone = Math.abs(dx * way[1] - dy * way[0]) <= along + 1e-9;
        const distance = Math.hypot(dx, dy);
        const better = best === null || (cone !== best.cone ? cone
            : Math.abs(distance - best.distance) > 1e-9 ? distance < best.distance
                : subject.order !== best.subject.order ? subject.order < best.subject.order : subject.key < best.subject.key);
        if (better) best = { subject, cone, distance };
    }
    return best?.subject ?? null;
}
