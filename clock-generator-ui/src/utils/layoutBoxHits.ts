import { LAYOUT_TILE_PX } from './layoutBounds';

export interface PixelRect { x0: number; y0: number; x1: number; y1: number }
interface ViewTransform { x: number; y: number; zoom: number }
interface TileRect { min_x: number; min_y: number; max_x: number; max_y: number }

/** A drag shorter than this many pixels is a click */
const MIN_BOX_PX = 4;

export const isBoxDrag = ({ x0, y0, x1, y1 }: PixelRect): boolean => Math.hypot(x1 - x0, y1 - y0) >= MIN_BOX_PX;

/** The pixels of a drag relative to the view's frame (its `getBoundingClientRect()`), the corners sorted */
export const pixelRectIn = (frame: { left: number; top: number }, from: { x: number; y: number }, to: { x: number; y: number }): PixelRect => ({
    x0: Math.min(from.x, to.x) - frame.left, y0: Math.min(from.y, to.y) - frame.top, x1: Math.max(from.x, to.x) - frame.left, y1: Math.max(from.y, to.y) - frame.top,
});

/**
 * The tiles of a box in frame pixels, through the inverse of the group's transform `translate(x y) scale(zoom)` of tiles of
 * `LAYOUT_TILE_PX` pixels: tile = (pixel - offset) / zoom / tile size. The corners come out sorted.
 */
export function tileRectOf({ x0, y0, x1, y1 }: PixelRect, { x, y, zoom }: ViewTransform): TileRect {
    const tileX = (pixel: number) => (pixel - x) / zoom / LAYOUT_TILE_PX, tileY = (pixel: number) => (pixel - y) / zoom / LAYOUT_TILE_PX;
    return { min_x: Math.min(tileX(x0), tileX(x1)), max_x: Math.max(tileX(x0), tileX(x1)), min_y: Math.min(tileY(y0), tileY(y1)), max_y: Math.max(tileY(y0), tileY(y1)) };
}

/** The machines whose centre is inside the box, edges included; a box that holds only a machine's body holds nothing of it */
export const machineIdsInBox = (machines: readonly { id: number; x: number; y: number }[], box: TileRect): number[] =>
    machines.filter(({ x, y }) => x >= box.min_x && x <= box.max_x && y >= box.min_y && y <= box.max_y).map(machine => machine.id);
