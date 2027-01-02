import { LAYOUT_GROUND } from '@/theme/layoutColors';
import { mod } from 'clock-generator/light';
import { TILE_GRID_SHADE } from '../theme/tileGrid';
import { LAYOUT_TILE_PX } from './layoutBounds';
import { paintLinks, paintPieces } from './layoutBeltArt';
import { paintBeltLabels, type BeltLabel } from './layoutBeltLabels';
import { inserterEndsOf, paintBeacon, paintBox, paintGround, paintInserter, paintInserterEnds, paintSign } from './layoutEntityArt';
import { DEFAULT_LOOK, type PictureLook } from './layoutLook';
import type { Painter, PicturePictures, Point, RouteAnswer, RouteLod } from './layoutPainter';
import { visibleTiles, type RouteCamera, type ViewSize } from './layoutRouteCamera';
import { queryRouteScene, type RouteScene, type SceneBox, type SceneInserter, type SceneItem, type TileRect, type UndergroundLink } from './layoutRouteScene';

/** Below 6 CSS pixels a tile the overview, above 18.5 the detail, the mid level between */
export const routeLodOf = (px_per_tile: number): RouteLod => px_per_tile < 6 ? 'overview' : px_per_tile <= 18.5 ? 'mid' : 'detail';

export interface RoutePaintOptions extends PicturePictures {
    /** What is shown; the defaults where it is left out */
    look?: PictureLook;
    /** What the answers say of the belts, by their line, drawn where nothing is known of a single tile */
    answers?: ReadonlyMap<number, RouteAnswer>;
    /** The labels of the belts (`beltLabelsOf`), drawn over everything */
    labels?: readonly BeltLabel[];
    /** The level of detail to draw at, in place of the one the zoom gives */
    lod?: RouteLod;
    /** Leave out the checker ground (the locator) */
    plain?: boolean;
}

/** What one paint read and drew, for its tests and budgets */
interface PaintStats { cells: number; visited: number; drawn: number; lod: RouteLod }

/** The checker is drawn only where the view holds fewer tiles than this */
const MAX_CHECKER_TILES = 12_000;
/** How far an arrow, a sign or an arm reaches out of its own tiles */
const OVERHANG = 1.5;

function painterOf(ctx: CanvasRenderingContext2D, scene: RouteScene, camera: RouteCamera, { lod, look = DEFAULT_LOOK, answers, icon, quality, arms }: RoutePaintOptions, by: Point = { x: 0, y: 0 }): Painter {
    const scale = camera.zoom * LAYOUT_TILE_PX;
    ctx.imageSmoothingQuality = 'high';
    return { ctx, scale, unit: scale / 32, lod: lod ?? routeLodOf(scale), sx: tile => (tile + by.x) * scale + camera.x, sy: tile => (tile + by.y) * scale + camera.y, scene, look, answers, pictures: { icon, quality, arms } };
}

const grownBy = ({ min_x, min_y, max_x, max_y }: TileRect, by: number): TileRect => ({ min_x: min_x - by, min_y: min_y - by, max_x: max_x + by, max_y: max_y + by });
const meets = (a: TileRect, b: TileRect) => a.min_x < b.max_x && b.min_x < a.max_x && a.min_y < b.max_y && b.min_y < a.max_y;

/** Paints the scene into `ctx` (in CSS pixels) for the camera: only the items of the grid cells in view are read */
export function paintRouteScene(ctx: CanvasRenderingContext2D, scene: RouteScene, { camera, width, height }: { camera: RouteCamera } & ViewSize, options: RoutePaintOptions = {}): PaintStats {
    const painter = painterOf(ctx, scene, camera, options);
    ctx.fillStyle = LAYOUT_GROUND;
    ctx.fillRect(0, 0, width, height);
    const view = visibleTiles(camera, { width, height });
    if (painter.lod !== 'overview' && !options.plain) paintChecker(ctx, view, painter.scale, camera);
    const near = grownBy(view, OVERHANG);
    const { items, cells } = queryRouteScene(scene, near);
    const drawn = paintItems(painter, items, scene.links.filter(link => meets(link.rect, near)));
    if (options.labels !== undefined && options.labels.length > 0) paintBeltLabels(ctx, options.labels, options);
    return { cells, visited: items.length, drawn, lod: painter.lod };
}

/**
 * Draws items from the ground up: beacons, the links of the underground belts, everything else that stands, the arrows of
 * the inserters over what they point at, and the signs. Returns how many it drew: the overview has no inserters
 */
function paintItems(painter: Painter, items: readonly SceneItem[], links: readonly UndergroundLink[]): number {
    const { look, lod } = painter;
    const far = lod === 'overview';
    for (const item of items) if (item.kind === 'box' && item.box.kind === 'beacon') paintBeacon(painter, item.box, look.beacons === 'all' ? 'shown' : 'outline');
    paintLinks(painter, links);
    for (const item of items) if (item.kind === 'box' && item.box.kind !== 'beacon') paintBox(painter, item.box, item);
    paintPieces(painter, items.flatMap(item => item.kind === 'piece' ? [item.piece] : []));
    let drawn = items.length;
    for (const item of items) {
        if (item.kind !== 'inserter' && item.kind !== 'ground') continue;
        if (far) drawn--;
        else if (item.kind === 'inserter') paintInserter(painter, item.inserter, item, look.inserters.hidden_arms?.has(item.key));
        else paintGround(painter, item.ground);
    }
    if (far) return drawn;
    const signed = items.filter(item => item.sign !== undefined);
    for (const item of signed) paintSign(painter, item, 'frame');
    const { drops, pickups } = look.inserters;
    if (drops || pickups) for (const item of items) if (item.kind === 'inserter') paintInserterEnds(painter, item.inserter, { drop: drops, pickup: pickups });
    for (const item of signed) paintSign(painter, item, 'sign');
    return drawn;
}

/** Draws these items alone over what is there, as the picture draws them, moved by whole tiles */
export function paintSceneItems(ctx: CanvasRenderingContext2D, scene: RouteScene, items: Iterable<SceneItem>, camera: RouteCamera, options: RoutePaintOptions = {}, by?: Point) {
    paintItems(painterOf(ctx, scene, camera, options, by), [...items], []);
}

// ---------------------------------------------------------------------------------------------------------------------
// What belongs to a selection

const NO_INSERTERS: readonly SceneInserter[] = [];
const reaching = new WeakMap<RouteScene, ReadonlyMap<string, readonly SceneInserter[]>>();
/** The inserters that pick up from or drop on each entity, by its key: looked up once per scene */
function insertersAt(scene: RouteScene): ReadonlyMap<string, readonly SceneInserter[]> {
    const kept = reaching.get(scene);
    if (kept !== undefined) return kept;
    const at = new Map<string, SceneInserter[]>();
    for (const inserter of scene.inserters) {
        const ends = inserterEndsOf(inserter);
        if (ends === null) continue;
        for (const { x, y } of [ends.pickup, ends.drop]) for (const { key, kind } of queryRouteScene(scene, { min_x: x - 0.1, min_y: y - 0.1, max_x: x + 0.1, max_y: y + 0.1 }).items) {
            if (kind === 'inserter' || kind === 'ground') continue;
            const list = at.get(key);
            if (list === undefined) at.set(key, [inserter]);
            else if (!list.includes(inserter)) list.push(inserter);
        }
    }
    reaching.set(scene, at);
    return at;
}

/** The beacons that a selection has drawn with their modules: those that reach a selected machine or drill, and a selected beacon itself */
function beaconsOf(scene: RouteScene, selection: ReadonlySet<string>): { box: SceneBox; rect: TileRect; linked: boolean }[] {
    // a supply area also covers belts and inserters, which take nothing from a beacon
    const taking = new Set([...selection].filter(key => {
        const item = scene.by_key.get(key);
        return item?.kind === 'box' && (item.box.kind === 'machine' || item.box.kind === 'drill');
    }));
    return scene.items.flatMap(item => {
        if (item.kind !== 'box' || item.box.kind !== 'beacon') return [];
        const linked = item.box.reaches?.some(key => taking.has(key)) === true;
        return linked || selection.has(item.key) ? [{ box: item.box, rect: item.rect, linked }] : [];
    });
}

/** Draws the beacons of a selection over the picture, with the underground links and the labels that they would cover */
export function paintSelectedBeacons(ctx: CanvasRenderingContext2D, scene: RouteScene, selection: ReadonlySet<string>, camera: RouteCamera, options: RoutePaintOptions) {
    const painter = painterOf(ctx, scene, camera, options);
    if (selection.size === 0 || painter.look.beacons === 'off') return;
    const beacons = beaconsOf(scene, selection);
    if (beacons.length === 0) return;
    for (const { box, linked } of beacons) paintBeacon(painter, box, linked ? 'linked' : 'shown');
    const { sx, sy, scale } = painter;
    ctx.save();
    ctx.beginPath();
    for (const { rect } of beacons) ctx.rect(sx(rect.min_x), sy(rect.min_y), (rect.max_x - rect.min_x) * scale, (rect.max_y - rect.min_y) * scale);
    ctx.clip();
    paintLinks(painter, scene.links.filter(link => beacons.some(({ rect }) => meets(rect, link.rect))));
    ctx.restore();
    const covered = (options.labels ?? []).filter(({ left, top, width, height }) => beacons.some(({ rect }) =>
        left < sx(rect.max_x) && sx(rect.min_x) < left + width && top < sy(rect.max_y) && sy(rect.min_y) < top + height));
    paintBeltLabels(ctx, covered, options);
}

/** Draws again, over the outlines of a selection, the ring of each selected inserter and its arrow, and the arrows of those that serve a selected entity */
export function paintSelectedEnds(ctx: CanvasRenderingContext2D, scene: RouteScene, selection: ReadonlySet<string>, camera: RouteCamera, options: RoutePaintOptions) {
    const painter = painterOf(ctx, scene, camera, options);
    if (selection.size === 0 || painter.lod === 'overview') return;
    const { drops, pickups } = painter.look.inserters;
    const at = insertersAt(scene);
    const served = new Set<SceneInserter>(), chosen = new Set<SceneInserter>();
    for (const key of selection) {
        const item = scene.by_key.get(key);
        if (item?.kind === 'inserter') chosen.add(item.inserter);
        for (const inserter of at.get(key) ?? NO_INSERTERS) served.add(inserter);
    }
    for (const inserter of served) if (!chosen.has(inserter)) paintInserterEnds(painter, inserter, { drop: drops, pickup: pickups });
    for (const inserter of chosen) paintInserterEnds(painter, inserter, { drop: drops, pickup: true });
}

function paintChecker(ctx: CanvasRenderingContext2D, view: TileRect, scale: number, camera: RouteCamera) {
    const x0 = Math.floor(view.min_x), x1 = Math.ceil(view.max_x), y0 = Math.floor(view.min_y), y1 = Math.ceil(view.max_y);
    if ((x1 - x0) * (y1 - y0) > MAX_CHECKER_TILES) return;
    ctx.fillStyle = TILE_GRID_SHADE;
    for (let ty = y0; ty < y1; ty++) {
        // the lighter square is where the tile's two numbers add to an odd one
        for (let tx = mod(x0 + ty, 2) === 1 ? x0 : x0 + 1; tx < x1; tx += 2) {
            ctx.fillRect(tx * scale + camera.x, ty * scale + camera.y, scale, scale);
        }
    }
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
