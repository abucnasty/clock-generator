import { entityLabel } from 'clock-generator/light';
import { TILE_GRID_SHADE } from '../theme/tileGrid';
import { LAYOUT_TILE_PX } from './layoutBounds';
import { beltColour, LAYOUT_GROUND, regionColour } from './layoutColours';
import { NO_ROW_STATUS } from './layoutOf';
import { visibleTiles, type RouteCamera, type ViewSize } from './layoutRouteCamera';
import type { GroundInserter } from 'clock-generator/browser';
import { queryRouteScene, type RoutePiece, type RouteScene, type SceneBox, type SceneItem, type TileRect } from './layoutRouteScene';

/** How much the canvas draws: outlines of the pattern, the footprints and directions, or every track, item and arm */
type RouteLod = 'overview' | 'mid' | 'detail';

/** Below 6 CSS pixels a tile the overview, above 17 the detail, the mid level between */
export const routeLodOf = (px_per_tile: number): RouteLod => px_per_tile < 6 ? 'overview' : px_per_tile <= 17 ? 'mid' : 'detail';

interface Point { x: number; y: number }
/** The centre line of a piece in tiles: from where its items come in to where they leave, through `via` on a curve */
interface PieceTrack { from: Point; to: Point; via?: Point; beside?: readonly { from: Point; to: Point }[] }

const RUN: Record<number, readonly [number, number]> = { 0: [0, -1], 4: [1, 0], 8: [0, 1], 12: [-1, 0] };
// adding zero turns a negative zero into zero, so equal points compare equal
const point = (x: number, y: number): Point => ({ x: x + 0, y: y + 0 });

/**
 * The track of one piece, inside its own footprint only: a belt from its back edge to its front edge (a curve from the side
 * its items come in, through its centre), an underground entrance to its hood and an exit from it, a splitter with a track
 * for each of its halves. Pieces that touch meet at their shared edge; nothing joins two pieces across a gap.
 */
export function pieceTrackOf(piece: RoutePiece): PieceTrack {
    const run = RUN[piece.direction] ?? RUN[0];
    const half_along = (run[0] !== 0 ? piece.width : piece.height) / 2;
    const back = point(piece.x - run[0] * half_along, piece.y - run[1] * half_along);
    const front = point(piece.x + run[0] * half_along, piece.y + run[1] * half_along);
    const centre = point(piece.x, piece.y);
    if (piece.kind === 'underground') return piece.end === 'output' ? { from: centre, to: front } : { from: back, to: centre };
    if (piece.kind === 'splitter') {
        const across = (run[0] !== 0 ? piece.height : piece.width) / 4;
        const side = [run[1] * across, -run[0] * across];
        return {
            from: back, to: front,
            beside: [-1, 1].map(sign => ({ from: point(back.x + sign * side[0], back.y + sign * side[1]), to: point(front.x + sign * side[0], front.y + sign * side[1]) }))
                .sort((a, b) => a.from.x - b.from.x || a.from.y - b.from.y),
        };
    }
    if (curved(piece)) {
        const incoming = RUN[incomingOf(piece)] ?? run;
        return { from: point(piece.x - incoming[0] * 0.5, piece.y - incoming[1] * 0.5), via: centre, to: front };
    }
    return { from: back, to: front };
}

const curved = (piece: RoutePiece) => piece.kind === 'belt' && (piece.shape === 'left' || piece.shape === 'right');
/** The way the items of a piece travel as they come in: a left turn came travelling the way to the right of where it goes */
const incomingOf = (piece: RoutePiece) => curved(piece) ? (piece.direction + (piece.shape === 'left' ? 4 : 12)) % 16 : piece.direction;
/** The unit vector to the left of a way of travel, on a picture with north up */
const leftOf = (direction: number): Point => {
    const run = RUN[direction] ?? RUN[0];
    return point(run[1], -run[0]);
};
/** How far each lane's track runs from the centre line, in tiles */
const LANE_OFFSET = 0.22;

/**
 * The track of each lane of a piece: lane 1 on the left looking the way the items travel, then lane 2, for each track of
 * the piece. Through a curve each lane enters beside the incoming way and leaves beside the outgoing way, so both stay
 * joined to the straight pieces on either side.
 */
export function laneTracksOf(piece: RoutePiece): PieceTrack[] {
    const track = pieceTrackOf(piece);
    const out = leftOf(piece.direction), into = leftOf(incomingOf(piece));
    const shift = (at: Point, normal: Point, side: number) => point(at.x + normal.x * LANE_OFFSET * side, at.y + normal.y * LANE_OFFSET * side);
    const parts: readonly Pick<PieceTrack, 'from' | 'to' | 'via'>[] = track.beside ?? [track];
    return parts.flatMap(part => [1, -1].map((side): PieceTrack => ({
        from: shift(part.from, into, side),
        ...(part.via === undefined ? {} : { via: shift(part.via, point(into.x + out.x, into.y + out.y), side) }),
        to: shift(part.to, out, side),
    })));
}

/** An item of a lane as an answer gives it */
interface RouteLaneItem { name: string; quality?: string }
/** What the answers say of a belt, keyed by its line's first piece (or an entrance by its entity number) */
export interface RouteAnswer {
    /** The item of lane 1 and of lane 2; null where the lane is still open */
    lanes?: readonly [RouteLaneItem | null, RouteLaneItem | null];
    /** An output entrance's answer or default in words ("Drains", "Stops here"), shown on its tag */
    end?: string;
}

export interface RoutePaintOptions {
    answers?: ReadonlyMap<number, RouteAnswer>;
    /** A loaded picture of an icon by its prototype name, or null where it is not loaded (yet) */
    icon?: (name: string, recipe: boolean) => CanvasImageSource | null;
    /** The level of detail to draw at, in place of the one the zoom gives */
    lod?: RouteLod;
    /** Leave out the checker ground (the locator) */
    plain?: boolean;
}

/** What one paint read and drew, for its tests and budgets */
interface PaintStats { cells: number; visited: number; drawn: number; lod: RouteLod }

const INK = '#1a1a1a';
const BELT_BODY = '#3a3a3a';
const BOX_FILL: Record<SceneBox['kind'], string> = { machine: '#6f7b8a', drill: '#8a7a5a', chest: '#8a6f4f', 'not-clocked': '#5a5a5a', beacon: '#5a5a5a', other: '#5a5a5a' };
const ARM = '#e0c060';
const HAND = '#dedede';
const RIM = '#e4e4e4';
const NOT_CLOCKED = '#8a8a8a';
const NOT_CLOCKED_HATCH = '#5c5c5c';
const QUALITY_PIPS: Record<string, string> = { uncommon: '#4ec95a', rare: '#3b8fe8', epic: '#b04de0', legendary: '#e8a33b' };
/** The checker is drawn only where the view holds fewer tiles than this */
const MAX_CHECKER_TILES = 12_000;

/** Paints the scene into `ctx` (in CSS pixels) for the camera: only the items of the grid cells in view are read */
export function paintRouteScene(ctx: CanvasRenderingContext2D, scene: RouteScene, { camera, width, height }: { camera: RouteCamera } & ViewSize, options: RoutePaintOptions = {}): PaintStats {
    const scale = camera.zoom * LAYOUT_TILE_PX;
    const lod = options.lod ?? routeLodOf(scale);
    const sx = (tile: number) => tile * scale + camera.x, sy = (tile: number) => tile * scale + camera.y;
    ctx.fillStyle = LAYOUT_GROUND;
    ctx.fillRect(0, 0, width, height);
    const view = visibleTiles(camera, { width, height });
    if (lod !== 'overview' && !options.plain) paintChecker(ctx, view, scale, camera);
    const { items, cells } = queryRouteScene(scene, view);
    let drawn = 0;
    const painter = { ctx, scale, lod, sx, sy, options, scene };
    for (const item of items) {
        if (paintItem(painter, item)) drawn++;
    }
    return { cells, visited: items.length, drawn, lod };
}

/** Draws one item; false for an inserter in the overview, which draws none */
function paintItem(painter: Painter, item: SceneItem): boolean {
    if (item.kind === 'box') paintBox(painter, item.box);
    else if (item.kind === 'piece') paintPiece(painter, item.piece);
    else if (painter.lod === 'overview') return false;
    else if (item.kind === 'inserter') paintInserter(painter, item);
    else paintGround(painter, item.ground);
    return true;
}

/** Draws these items alone over what is there, as the picture draws them, moved by whole tiles */
export function paintSceneItems(ctx: CanvasRenderingContext2D, scene: RouteScene, items: Iterable<SceneItem>, camera: RouteCamera, options: RoutePaintOptions = {}, by: Point = { x: 0, y: 0 }) {
    const scale = camera.zoom * LAYOUT_TILE_PX;
    const painter = { ctx, scale, lod: options.lod ?? routeLodOf(scale), sx: (tile: number) => (tile + by.x) * scale + camera.x, sy: (tile: number) => (tile + by.y) * scale + camera.y, options, scene };
    for (const item of items) paintItem(painter, item);
}

interface Painter {
    ctx: CanvasRenderingContext2D;
    scale: number;
    lod: RouteLod;
    sx(tile: number): number;
    sy(tile: number): number;
    options: RoutePaintOptions;
    scene: RouteScene;
}

function paintChecker(ctx: CanvasRenderingContext2D, view: TileRect, scale: number, camera: RouteCamera) {
    const x0 = Math.floor(view.min_x), x1 = Math.ceil(view.max_x), y0 = Math.floor(view.min_y), y1 = Math.ceil(view.max_y);
    if ((x1 - x0) * (y1 - y0) > MAX_CHECKER_TILES) return;
    ctx.fillStyle = TILE_GRID_SHADE;
    for (let ty = y0; ty < y1; ty++) {
        // the lighter square is where the tile's two numbers add to an odd one
        for (let tx = (((x0 + ty) % 2) + 2) % 2 === 1 ? x0 : x0 + 1; tx < x1; tx += 2) {
            ctx.fillRect(tx * scale + camera.x, ty * scale + camera.y, scale, scale);
        }
    }
}

function paintBox(painter: Painter, box: SceneBox) {
    const { ctx, scale, lod, sx, sy, options } = painter;
    const left = sx(box.x - box.width / 2), top = sy(box.y - box.height / 2), w = box.width * scale, h = box.height * scale;
    ctx.fillStyle = box.kind === 'not-clocked' ? NOT_CLOCKED
        : box.tint !== undefined && (lod === 'overview' || box.tint !== 0) ? regionColour(box.tint) : BOX_FILL[box.kind];
    ctx.fillRect(left, top, w, h);
    if (lod === 'overview') return;
    if (box.kind === 'not-clocked') {
        paintNotClocked(painter, box, { left, top, w, h });
        return;
    }
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1;
    ctx.strokeRect(left, top, w, h);
    const side = Math.min(w, h);
    const image = box.icon === undefined ? null : options.icon?.(box.icon, false) ?? null;
    const size = side * 0.5;
    if (image !== null && size >= 8) ctx.drawImage(image, left + (w - size) / 2, top + (h - size) / 2, size, size);
    // the recipe (or ore) at the lower right, with its quality pip
    const corner = Math.min(24, side * 0.32);
    if (box.corner !== undefined && corner >= 8) {
        const picture = options.icon?.(box.corner.name, box.corner.recipe) ?? null;
        const x = left + w - corner - 2, y = top + h - corner - 2;
        if (picture !== null) ctx.drawImage(picture, x, y, corner, corner);
        paintPip(ctx, box.corner.quality, x, y + corner, corner);
    }
    if (lod === 'detail' && box.kind !== 'other') paintNumberBadge(ctx, String(box.id), left + 2, top + 2);
}

/** A number on a dark badge, so it reads on any section's tint */
function paintNumberBadge(ctx: CanvasRenderingContext2D, text: string, left: number, top: number) {
    const width = Math.max(14, text.length * 7 + 6), height = 15;
    ctx.fillStyle = INK;
    ctx.fillRect(left, top, width, height);
    ctx.strokeStyle = RIM;
    ctx.lineWidth = 1;
    ctx.strokeRect(left, top, width, height);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 10px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, left + width / 2, top + height / 2 + 0.5);
}

function paintPip(ctx: CanvasRenderingContext2D, quality: string | undefined, x: number, y: number, size: number) {
    const pip = quality === undefined ? undefined : QUALITY_PIPS[quality];
    if (pip === undefined) return;
    ctx.fillStyle = pip;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(2, size / 6), 0, 2 * Math.PI);
    ctx.fill();
}

/** A machine that is not clocked or a drill that is left out: a hatched grey box with a dashed rim, and in detail its number and status */
function paintNotClocked({ ctx, scale, lod, sx, sy }: Painter, box: SceneBox, { left, top, w, h }: { left: number; top: number; w: number; h: number }) {
    ctx.strokeStyle = NOT_CLOCKED_HATCH;
    ctx.lineWidth = Math.max(1, scale * 0.12);
    ctx.beginPath();
    // one stroke across each tile, so no line is longer than a tile's diagonal
    for (let tx = Math.ceil(box.x - box.width / 2); tx < box.x + box.width / 2; tx++) {
        for (let ty = Math.ceil(box.y - box.height / 2); ty < box.y + box.height / 2; ty++) {
            ctx.moveTo(sx(tx), sy(ty + 1));
            ctx.lineTo(sx(tx + 1), sy(ty));
        }
    }
    ctx.stroke();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = RIM;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(left, top, w, h);
    ctx.setLineDash([]);
    if (lod !== 'detail') return;
    const size = Math.min(box.width, box.height) >= 3 ? 10 : 7;
    ctx.font = `bold ${size}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    const entity = box.no_row ?? 'machine';
    ctx.fillText(entityLabel(entity, box.id), left + w / 2, top + h / 2 - size / 2);
    ctx.fillText(NO_ROW_STATUS[entity], left + w / 2, top + h / 2 + size / 2 + 2);
}

/** An inserter that uses the ground: a dashed grey square with its hand from pickup to drop, and in detail its number */
function paintGround({ ctx, scale, lod, sx, sy }: Painter, ground: GroundInserter) {
    const { position, pickup, drop } = ground;
    const towards = (at: { x: number; y: number }) => {
        const x = at.x - position.x, y = at.y - position.y, length = Math.hypot(x, y) || 1;
        return { x: x / length, y: y / length };
    };
    const from = towards(pickup), to = towards(drop);
    const half = scale * 0.25;
    ctx.fillStyle = NOT_CLOCKED_HATCH;
    ctx.fillRect(sx(position.x) - half, sy(position.y) - half, 2 * half, 2 * half);
    ctx.setLineDash([3, 2]);
    ctx.strokeStyle = NOT_CLOCKED;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(sx(position.x) - half, sy(position.y) - half, 2 * half, 2 * half);
    ctx.setLineDash([]);
    ctx.strokeStyle = HAND;
    ctx.lineWidth = Math.max(1, scale * 0.08);
    ctx.beginPath();
    ctx.moveTo(sx(position.x + from.x * 0.4), sy(position.y + from.y * 0.4));
    ctx.lineTo(sx(position.x + to.x * 0.4), sy(position.y + to.y * 0.4));
    ctx.stroke();
    if (lod === 'detail') paintNumberBadge(ctx, String(ground.entity_number), sx(position.x) + half, sy(position.y) - half - 15);
}

function strokeTrack(ctx: CanvasRenderingContext2D, { from, to, via }: PieceTrack, sx: (tile: number) => number, sy: (tile: number) => number) {
    ctx.beginPath();
    ctx.moveTo(sx(from.x), sy(from.y));
    if (via === undefined) ctx.lineTo(sx(to.x), sy(to.y));
    else ctx.quadraticCurveTo(sx(via.x), sy(via.y), sx(to.x), sy(to.y));
    ctx.stroke();
}

function paintPiece(painter: Painter, piece: RoutePiece) {
    const { ctx, scale, lod, sx, sy, scene } = painter;
    const track = pieceTrackOf(piece);
    const place = scene.lines.get(piece.line)?.place ?? piece.line;
    if (lod === 'overview') {
        ctx.strokeStyle = beltColour(place);
        ctx.lineWidth = Math.max(1, scale * 0.6);
        strokeTrack(ctx, track, sx, sy);
        return;
    }
    if (piece.kind === 'splitter' || piece.kind === 'loader') {
        ctx.fillStyle = BELT_BODY;
        ctx.fillRect(sx(piece.x - piece.width / 2), sy(piece.y - piece.height / 2), piece.width * scale, piece.height * scale);
    }
    ctx.strokeStyle = BELT_BODY;
    ctx.lineWidth = scale * 0.8;
    for (const part of track.beside ?? [track]) strokeTrack(ctx, part, sx, sy);
    if (piece.kind === 'underground') paintHood(painter, piece);
    if (lod === 'mid') {
        paintChevron(painter, piece, beltColour(place));
        return;
    }
    // detail: the two tracks, each in the belt's colour, and the lane items of an answer
    ctx.strokeStyle = beltColour(place);
    ctx.lineWidth = Math.max(1, scale * 0.12);
    for (const lane of laneTracksOf(piece)) strokeTrack(ctx, lane, sx, sy);
    paintChevron(painter, piece, '#ffffff');
    paintLaneItems(painter, piece);
}

function paintHood({ ctx, scale, sx, sy }: Painter, piece: RoutePiece) {
    const run = RUN[piece.direction] ?? RUN[0];
    // the hood covers the half of the tile the belt goes under from
    const towards = piece.end === 'output' ? -1 : 1;
    const cx = piece.x + run[0] * 0.25 * towards, cy = piece.y + run[1] * 0.25 * towards;
    const w = run[0] !== 0 ? 0.5 : 0.9, h = run[0] !== 0 ? 0.9 : 0.5;
    ctx.fillStyle = INK;
    ctx.fillRect(sx(cx - w / 2), sy(cy - h / 2), w * scale, h * scale);
}

/** A chevron at the centre of the piece, pointing the way it runs */
function paintChevron({ ctx, scale, sx, sy }: Painter, piece: RoutePiece, colour: string) {
    const run = RUN[piece.direction];
    if (run === undefined || scale < 6) return;
    const size = 0.18;
    const tip = { x: piece.x + run[0] * size, y: piece.y + run[1] * size };
    const back = { x: piece.x - run[0] * size, y: piece.y - run[1] * size };
    ctx.strokeStyle = colour;
    ctx.lineWidth = Math.max(1, scale * 0.06);
    ctx.beginPath();
    ctx.moveTo(sx(back.x + run[1] * size), sy(back.y - run[0] * size));
    ctx.lineTo(sx(tip.x), sy(tip.y));
    ctx.lineTo(sx(back.x - run[1] * size), sy(back.y + run[0] * size));
    ctx.stroke();
}

/** The item (or a question mark) and quality pip of each lane, on each straight piece of a belt the answers name */
function paintLaneItems({ ctx, scale, sx, sy, options }: Painter, piece: RoutePiece) {
    const lanes = options.answers?.get(piece.line)?.lanes;
    const run = RUN[piece.direction];
    if (lanes === undefined || run === undefined || piece.kind === 'splitter' || piece.shape === 'left' || piece.shape === 'right') return;
    const size = Math.min(scale * 0.3, 20);
    lanes.forEach((item, index) => {
        // lane 1 is on the left looking the way the belt runs
        const side = index === 0 ? 1 : -1;
        const at = { x: sx(piece.x + run[1] * 0.25 * side), y: sy(piece.y - run[0] * 0.25 * side) };
        if (item === null) {
            ctx.fillStyle = '#ffd54f';
            ctx.font = `bold ${Math.max(9, size)}px sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('?', at.x, at.y);
            return;
        }
        const image = options.icon?.(item.name, false) ?? null;
        if (image !== null) ctx.drawImage(image, at.x - size / 2, at.y - size / 2, size, size);
        else {
            ctx.fillStyle = '#d0d0d0';
            ctx.beginPath();
            ctx.arc(at.x, at.y, size / 3, 0, 2 * Math.PI);
            ctx.fill();
        }
        paintPip(ctx, item.quality, at.x - size / 2, at.y + size / 2, size);
    });
}

function paintInserter({ ctx, scale, lod, sx, sy }: Painter, item: Extract<SceneItem, { kind: 'inserter' }>) {
    const { inserter } = item;
    const size = scale * 0.6;
    ctx.globalAlpha = lod === 'mid' ? 0.5 : 1;
    ctx.fillStyle = '#4a4a4a';
    ctx.fillRect(sx(inserter.x) - size / 2, sy(inserter.y) - size / 2, size, size);
    ctx.globalAlpha = 1;
    if (lod !== 'detail') return;
    const run = inserter.direction === null ? undefined : RUN[inserter.direction];
    if (run !== undefined) {
        // the arm from the side it picks from to the side it drops on, with its head at the drop
        const pickup = { x: inserter.x + run[0] * 0.4, y: inserter.y + run[1] * 0.4 }, drop = { x: inserter.x - run[0] * 0.4, y: inserter.y - run[1] * 0.4 };
        ctx.strokeStyle = ARM;
        ctx.lineWidth = Math.max(1, scale * 0.08);
        ctx.beginPath();
        ctx.moveTo(sx(pickup.x), sy(pickup.y));
        ctx.lineTo(sx(drop.x), sy(drop.y));
        ctx.moveTo(sx(drop.x + run[0] * 0.15 + run[1] * 0.12), sy(drop.y + run[1] * 0.15 - run[0] * 0.12));
        ctx.lineTo(sx(drop.x), sy(drop.y));
        ctx.lineTo(sx(drop.x + run[0] * 0.15 - run[1] * 0.12), sy(drop.y + run[1] * 0.15 + run[0] * 0.12));
        ctx.stroke();
    }
    ctx.fillStyle = '#ffffff';
    ctx.font = `${Math.max(9, Math.min(13, scale * 0.3))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(inserter.number), sx(inserter.x), sy(inserter.y));
}

// ---------------------------------------------------------------------------------------------------------------------
// The locator

/** The whole paste drawn small, once: the camera maps its tiles to the locator's CSS pixels */
interface RouteLocator { canvas: HTMLCanvasElement; width: number; height: number; camera: RouteCamera }
type MakeCanvas = (width: number, height: number) => { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D | null } | null;

/** The locator's box: about 150 × 100 CSS pixels, and 88 × 56 on a view as narrow as a phone */
const LOCATOR_BOX = { full: { width: 150, height: 100 }, compact: { width: 88, height: 56 } } as const;
const locators = { full: new WeakMap<RouteScene, RouteLocator | null>(), compact: new WeakMap<RouteScene, RouteLocator | null>() };

/**
 * The locator of a scene, about 150 × 100 CSS pixels (`compact`: 88 × 56), drawn once into an offscreen canvas and kept
 * while the scene is: a new paste is a new scene. Null where nothing is placed or no canvas can be made.
 */
export function routeLocatorOf(scene: RouteScene, make: MakeCanvas, compact = false): RouteLocator | null {
    const size = compact ? 'compact' : 'full';
    const kept = locators[size].get(scene);
    if (kept !== undefined) return kept;
    let locator: RouteLocator | null = null;
    const { bounds } = scene;
    if (bounds !== null) {
        const tiles_wide = Math.max(1, bounds.max_x - bounds.min_x), tiles_high = Math.max(1, bounds.max_y - bounds.min_y);
        const scale = Math.min(LOCATOR_BOX[size].width / tiles_wide, LOCATOR_BOX[size].height / tiles_high);
        const width = Math.max(1, Math.floor(tiles_wide * scale)), height = Math.max(1, Math.floor(tiles_high * scale));
        const made = make(width, height);
        if (made !== null) {
            const camera = { zoom: scale / LAYOUT_TILE_PX, x: -bounds.min_x * scale, y: -bounds.min_y * scale };
            if (made.context !== null) paintRouteScene(made.context, scene, { camera, width, height }, { lod: 'overview', plain: true });
            locator = { canvas: made.canvas, width, height, camera };
        }
    }
    locators[size].set(scene, locator);
    return locator;
}

/** The view's rectangle on the locator, in its CSS pixels; null while the whole build is in view */
export function locatorViewportOf(scene: RouteScene, locator: RouteLocator, camera: RouteCamera, size: ViewSize): { x: number; y: number; width: number; height: number } | null {
    const { bounds } = scene;
    if (bounds === null) return null;
    const view = visibleTiles(camera, size);
    if (view.min_x <= bounds.min_x && view.min_y <= bounds.min_y && view.max_x >= bounds.max_x && view.max_y >= bounds.max_y) return null;
    const scale = locator.camera.zoom * LAYOUT_TILE_PX;
    const clip = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
    const x0 = clip(view.min_x, bounds.min_x, bounds.max_x), x1 = clip(view.max_x, bounds.min_x, bounds.max_x);
    const y0 = clip(view.min_y, bounds.min_y, bounds.max_y), y1 = clip(view.max_y, bounds.min_y, bounds.max_y);
    return { x: x0 * scale + locator.camera.x, y: y0 * scale + locator.camera.y, width: (x1 - x0) * scale, height: (y1 - y0) * scale };
}
