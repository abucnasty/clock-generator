import type { Layout } from './layoutOf';
import type { Box } from './layoutMarks';

/** Pixels the Layout view draws one tile in, at zoom 1 */
export const LAYOUT_TILE_PX = 24;

interface LayoutBounds { min_x: number; min_y: number; max_x: number; max_y: number }

/** The tiles the picture covers, with a margin; null where it draws nothing. One pass, so a paste of any size has bounds. */
export function boundsOf(layout: Layout, margin = 1.5, ground_badges: readonly Box[] = []): LayoutBounds | null {
    let min_x = Infinity, min_y = Infinity, max_x = -Infinity, max_y = -Infinity;
    const take = (left: number, top: number, right: number, bottom: number) => {
        if (left < min_x) min_x = left;
        if (top < min_y) min_y = top;
        if (right > max_x) max_x = right;
        if (bottom > max_y) max_y = bottom;
    };
    // an entity with no orientation in the config covers its longer side both ways
    for (const box of layout.boxes) {
        const half = (box.free_facing ? Math.max(box.width, box.height) : 0) / 2;
        const half_width = box.free_facing ? half : box.width / 2, half_height = box.free_facing ? half : box.height / 2;
        take(box.x - half_width, box.y - half_height, box.x + half_width, box.y + half_height);
    }
    for (const it of layout.inserters) take(it.x - 0.5, it.y - 0.5, it.x + 0.5, it.y + 0.5);
    for (const { position: { x, y } } of layout.ground_inserters) take(x - 0.5, y - 0.5, x + 0.5, y + 0.5);
    for (const { x, y, width, height } of ground_badges) take(x / LAYOUT_TILE_PX, y / LAYOUT_TILE_PX, (x + width) / LAYOUT_TILE_PX, (y + height) / LAYOUT_TILE_PX);
    for (const tile of layout.belt_tiles) take(tile.x - 0.5, tile.y - 0.5, tile.x + 0.5, tile.y + 0.5);
    for (const box of [...layout.not_clocked, ...layout.left_out_drills]) take(box.x - box.width / 2, box.y - box.height / 2, box.x + box.width / 2, box.y + box.height / 2);
    if (min_x === Infinity) return null;
    return { min_x: min_x - margin, max_x: max_x + margin, min_y: min_y - margin, max_y: max_y + margin };
}
