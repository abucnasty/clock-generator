import { DRAWING } from '@/theme/layoutColors';
import type { PictureLayer, PictureSurface } from '@/utils/layoutTools';
import type { Editor } from '../editorPart';

const INK = DRAWING.markerInk;
const WARN_AMBER = DRAWING.limit;

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, width, height, radius);
    else ctx.rect(x, y, width, height);
}

/** Draws the amber rounded frame under selection and hover outlines. */
function paintLimitFrame({ ctx, boxOf, scale }: PictureSurface, rect: PictureSurface['scene']['items'][number]['rect']) {
    const { x, y, width, height } = boxOf(rect, 0);
    const radius = Math.max(2, scale * 0.1);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 4.5;
    drawRoundedRect(ctx, x, y, width, height, radius);
    ctx.stroke();
    ctx.strokeStyle = WARN_AMBER;
    ctx.lineWidth = 2.5;
    drawRoundedRect(ctx, x, y, width, height, radius);
    ctx.stroke();
}

/**
 * Draws the warning triangle (`!`) over selection and pointer frames.
 * Stays at least ~14 px tall whenever the machine box is >= 12 px so it reads clearly in the small List picture,
 * and sits perched above the top-left border so it never covers the machine number drawn inside top-left.
 */
function paintLimitSign({ ctx, boxOf }: PictureSurface, rect: PictureSurface['scene']['items'][number]['rect']) {
    const { x, y, width, height } = boxOf(rect, 0);
    const box_min = Math.min(width, height);
    const small_box = box_min < 12;
    const size = small_box
        ? Math.max(8, box_min)
        : Math.max(15, Math.min(26, box_min * 0.36));
    const cx = small_box ? x + width * 0.5 : x + size * 0.1;
    const cy = small_box ? y + height * 0.5 : y - size * 0.32;
    ctx.beginPath();
    ctx.moveTo(cx, cy - size * 0.5);
    ctx.lineTo(cx + size * 0.54, cy + size * 0.45);
    ctx.lineTo(cx - size * 0.54, cy + size * 0.45);
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.fillStyle = WARN_AMBER;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = small_box ? 1.5 : 2;
    ctx.stroke();
    ctx.lineJoin = 'miter';
    if (!small_box || size >= 10) {
        ctx.fillStyle = INK;
        ctx.font = `bold ${Math.round(size * 0.68)}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('!', cx, cy + size * 0.12);
    }
}

/** Always-on picture layer marking machines and drills that limit the setpoint. */
export function setpointLimitsLayerOf(editor: Editor): PictureLayer | null {
    const { setpoint_limits, entityOf, scene } = editor;
    if (setpoint_limits.by_entity.size === 0) return null;
    const keys: string[] = [];
    for (const entity_number of setpoint_limits.by_entity.keys()) {
        const entity = entityOf(entity_number);
        if (entity !== null && scene.by_key.has(entity.key)) keys.push(entity.key);
    }
    if (keys.length === 0) return null;

    return {
        key: 'setpoint-limits',
        paint(surface) {
            for (const key of keys) {
                const item = scene.by_key.get(key);
                if (item !== undefined) paintLimitFrame(surface, item.rect);
            }
        },
        paintOver(surface) {
            for (const key of keys) {
                const item = scene.by_key.get(key);
                if (item !== undefined) paintLimitSign(surface, item.rect);
            }
        },
    };
}
