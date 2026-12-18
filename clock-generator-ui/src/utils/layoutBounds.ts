import type { Layout } from './layoutOf';
import type { Box } from './layoutMarks';

/** Pixels the Layout view draws one tile in, at zoom 1 */
export const LAYOUT_TILE_PX = 24;

interface LayoutBounds { minX: number; minY: number; maxX: number; maxY: number }

/** The tiles the picture covers, with a margin; null where it draws nothing. One pass, so a paste of any size has bounds. */
export function boundsOf(layout: Layout, margin = 1.5, groundBadges: readonly Box[] = []): LayoutBounds | null {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const take = (left: number, top: number, right: number, bottom: number) => {
        if (left < minX) minX = left;
        if (top < minY) minY = top;
        if (right > maxX) maxX = right;
        if (bottom > maxY) maxY = bottom;
    };
    // an entity with no orientation in the config covers its longer side both ways
    for (const box of layout.boxes) {
        const half = (box.freeFacing ? Math.max(box.width, box.height) : 0) / 2;
        const halfWidth = box.freeFacing ? half : box.width / 2, halfHeight = box.freeFacing ? half : box.height / 2;
        take(box.x - halfWidth, box.y - halfHeight, box.x + halfWidth, box.y + halfHeight);
    }
    for (const it of layout.inserters) take(it.x - 0.5, it.y - 0.5, it.x + 0.5, it.y + 0.5);
    for (const { position: { x, y } } of layout.groundInserters) take(x - 0.5, y - 0.5, x + 0.5, y + 0.5);
    for (const { x, y, width, height } of groundBadges) take(x / LAYOUT_TILE_PX, y / LAYOUT_TILE_PX, (x + width) / LAYOUT_TILE_PX, (y + height) / LAYOUT_TILE_PX);
    for (const tile of layout.beltTiles) take(tile.x - 0.5, tile.y - 0.5, tile.x + 0.5, tile.y + 0.5);
    for (const box of layout.notClocked) take(box.x - box.width / 2, box.y - box.height / 2, box.x + box.width / 2, box.y + box.height / 2);
    if (minX === Infinity) return null;
    return { minX: minX - margin, maxX: maxX + margin, minY: minY - margin, maxY: maxY + margin };
}
