import { DRAWING } from '@/theme/layoutColors';
import type { TileRect } from '@/utils/layoutRouteScene';
import type { PictureSurface } from '@/utils/layoutTools';

const REACH_COLOUR = DRAWING.beaconReach;

/** Draws a beacon's supply area rectangle and outlines the entities it reaches. */
export function paintBeaconReach(
    { ctx, boxOf }: PictureSurface,
    area: TileRect | null,
    reached_rects: readonly TileRect[],
    options: { fill_alpha?: number; stroke_alpha?: number } = {},
) {
    const fill_alpha = options.fill_alpha ?? 0.14;
    const stroke_alpha = options.stroke_alpha ?? 0.9;
    if (area !== null) {
        const box = boxOf(area);
        ctx.save();
        ctx.globalAlpha = fill_alpha;
        ctx.fillStyle = REACH_COLOUR;
        ctx.fillRect(box.x, box.y, box.width, box.height);
        ctx.globalAlpha = stroke_alpha;
        ctx.strokeStyle = REACH_COLOUR;
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.strokeRect(box.x + 1, box.y + 1, Math.max(0, box.width - 2), Math.max(0, box.height - 2));
        ctx.restore();
    }
    if (reached_rects.length > 0) {
        ctx.save();
        ctx.globalAlpha = stroke_alpha;
        ctx.strokeStyle = REACH_COLOUR;
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (const rect of reached_rects) {
            const box = boxOf(rect);
            ctx.rect(box.x + 1, box.y + 1, Math.max(0, box.width - 2), Math.max(0, box.height - 2));
        }
        ctx.stroke();
        ctx.restore();
    }
}
