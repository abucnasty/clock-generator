import type { LaneItems } from 'clock-generator/browser';
import { itemRef, type ItemRef } from 'clock-generator/light';
import type { PictureLook } from './layoutLook';
import type { RoutePiece, RouteScene } from './layoutRouteScene';
import { formatNumberText } from './numberText';
import { maxRateText } from './targetRateLimit';

/** How much the canvas draws: outlines of the pattern, the shapes with their numbers, or every rib, item and slot */
export type RouteLod = 'overview' | 'mid' | 'detail';

/** An item of a lane as an answer gives it */
interface RouteLaneItem { name: string; quality?: string }
/** What the answers say of a belt, keyed by its line's first piece (or an entrance by its entity number) */
export interface RouteAnswer {
    /** The item of lane 1 and of lane 2; `open` where its question has no answer yet, null where nothing is on it */
    lanes?: readonly [RouteLaneItem | 'open' | null, RouteLaneItem | 'open' | null];
    /** An output entrance's answer or default in words ("Drains", "Stops here"), shown on its tag */
    end?: string;
}

/** The loaded pictures; each gives null where one is not loaded (yet) */
export interface PicturePictures {
    /** An icon by its prototype name */
    icon?(name: string, recipe: boolean): CanvasImageSource | null;
    /** The badge of a quality */
    quality?(quality: string): CanvasImageSource | null;
    /** The sheet of the inserters' arms: a row for each type and a column for each direction (`ARM_CELL_PX`) */
    arms?(): CanvasImageSource | null;
}

export interface Point { x: number; y: number }

/** What one paint draws with: the way from tiles to pixels, and what is shown */
export interface Painter {
    ctx: CanvasRenderingContext2D;
    /** CSS pixels a tile */
    scale: number;
    /** CSS pixels for one of the 32 parts of a tile that the shapes are given in */
    unit: number;
    lod: RouteLod;
    sx(tile: number): number;
    sy(tile: number): number;
    scene: RouteScene;
    look: PictureLook;
    pictures: PicturePictures;
    /** What the answers say of the lanes of a belt, by its line, where nothing is known of its single tiles */
    answers?: ReadonlyMap<number, RouteAnswer>;
}

/** What can be on the two lanes of a piece: what is known of the tile itself, else what the answers say of its whole belt */
export function lanesOf(piece: RoutePiece, answers: ReadonlyMap<number, RouteAnswer> | undefined): readonly LaneItems[] | undefined {
    return piece.lanes ?? answers?.get(piece.line)?.lanes?.map((lane): LaneItems =>
        lane === 'open' ? { items: [], not_known: true } : { items: lane === null ? [] : [itemRef(lane.name, lane.quality as ItemRef['quality'])] });
}

/** The way of travel of each direction, on a picture with north up */
export const RUN: Readonly<Record<number, readonly [number, number]>> = { 0: [0, -1], 4: [1, 0], 8: [0, 1], 12: [-1, 0] };

/** A value that the user set over the calculated one */
export const OVERRIDE = '#73bdff';
export const INK = '#111820';
const BADGE_COLOURS: Record<string, string> = { uncommon: '#4ec95a', rare: '#3b8fe8', epic: '#b04de0', legendary: '#e8a33b' };
/** Text smaller than this cannot be read, and is left out */
export const MIN_TEXT_PX = 7;

export function paintText({ ctx }: Pick<Painter, 'ctx'>, text: string, x: number, y: number, size: number, colour: string, { align = 'center', weight = 700 }: { align?: CanvasTextAlign; weight?: number } = {}) {
    ctx.font = `${weight} ${size}px "Titillium Web", sans-serif`;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = colour;
    ctx.fillText(text, x, y);
}

/** A box with round corners, filled and edged */
export function paintPlate({ ctx }: Pick<Painter, 'ctx'>, x: number, y: number, width: number, height: number, radius: number, fill: string, edge: string, line: number) {
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, radius);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = line;
    ctx.stroke();
}

/** The picture of a thing about its centre, with the badge of its quality at the lower left; a dot until it is loaded */
export function paintThing({ ctx, pictures }: Pick<Painter, 'ctx' | 'pictures'>, thing: { name: string; quality?: string }, x: number, y: number, size: number, recipe = false) {
    const image = pictures.icon?.(thing.name, recipe) ?? null;
    if (image !== null) ctx.drawImage(image, x - size / 2, y - size / 2, size, size);
    else dot(ctx, x, y, size / 4, '#bfc9d6');
    paintBadge({ ctx, pictures }, thing.quality, x - size / 2, y + size / 2, size * 0.42);
}

/** The badge of a quality at the lower left corner of what has it; the normal quality has none */
function paintBadge({ ctx, pictures }: Pick<Painter, 'ctx' | 'pictures'>, quality: string | undefined, left: number, bottom: number, size: number) {
    const colour = quality === undefined ? undefined : BADGE_COLOURS[quality];
    if (quality === undefined || colour === undefined || size < 3) return;
    const image = pictures.quality?.(quality) ?? null;
    if (image !== null) ctx.drawImage(image, left - size * 0.12, bottom - size * 0.95, size, size);
    else dot(ctx, left + size * 0.4, bottom - size * 0.4, size * 0.4, colour);
}

export function dot(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, colour: string) {
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, 2 * Math.PI);
    ctx.fill();
}

/** A number with at most this many decimals, without zeros at its end */
export const shortNumber = (value: number, decimals: number): string => String(Number(value.toFixed(decimals)));
/** Items per second as the picture, the register and the tables print them; `most` rounds down through `maxRateText` so upper limits never round above capacity */
export const rateText = ({ value, most = false }: { value: number; most?: boolean }): string =>
    most ? `≤${maxRateText(value)}` : `${formatNumberText(value)}/s`;
