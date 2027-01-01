import { LAYOUT_TILE_PX } from '@/utils/layoutBounds';
import type { RouteCamera, ViewSize } from '@/utils/layoutRouteCamera';
import type { TileRect } from '@/utils/layoutRouteScene';

/** A view narrower than this, as on a phone, shows fewer tiles about what it is on */
const NARROW_PX = 560;
/** The most pixels a tile that a focus zooms in to, and the tiles that stay in view */
const NEAR_PX = 50, TILES = { width: 18, height: 12 }, NARROW_TILES = { width: 10, height: 7 };

/** The camera with `rect` in its middle: close enough to read it, never further away than now unless it would not fit */
export function focusCameraOf(rect: TileRect, zoom: number, { width, height }: ViewSize): RouteCamera {
    const tiles = width < NARROW_PX ? NARROW_TILES : TILES;
    const near = Math.min(NEAR_PX, width / tiles.width, height / tiles.height);
    const fits = Math.min(width / (rect.max_x - rect.min_x + 2), height / (rect.max_y - rect.min_y + 2));
    const scale = Math.min(Math.max(zoom * LAYOUT_TILE_PX, near), fits);
    return { zoom: scale / LAYOUT_TILE_PX, x: width / 2 - (rect.min_x + rect.max_x) / 2 * scale, y: height / 2 - (rect.min_y + rect.max_y) / 2 * scale };
}

/** What several rectangles cover together; null for none */
export function hullOf(rects: readonly TileRect[]): TileRect | null {
    return rects.length === 0 ? null : {
        min_x: Math.min(...rects.map(rect => rect.min_x)), min_y: Math.min(...rects.map(rect => rect.min_y)),
        max_x: Math.max(...rects.map(rect => rect.max_x)), max_y: Math.max(...rects.map(rect => rect.max_y)),
    };
}
