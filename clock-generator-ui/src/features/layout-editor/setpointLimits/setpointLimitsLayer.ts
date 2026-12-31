import type { PictureLayer, PictureSurface } from '@/utils/layoutTools';
import type { Editor } from '../editorPart';

const INK = '#090d14';
const WARN_AMBER = '#f5a623';

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, width, height, radius);
    else ctx.rect(x, y, width, height);
}

/** Draws an amber rounded frame and top-left warning triangle (`!`), readable across zoom levels like other marks. */
function paintLimitMark({ ctx, boxOf, scale }: PictureSurface, rect: PictureSurface['scene']['items'][number]['rect']) {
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

    // Top-left triangle avoids both the lower-left quality badge and the top-right question badge
    const size = Math.max(14, Math.min(24, scale * 0.65));
    const cx = x + size * 0.05;
    const cy = y + size * 0.05;
    ctx.beginPath();
    ctx.moveTo(cx, cy - size * 0.5);
    ctx.lineTo(cx + size * 0.54, cy + size * 0.45);
    ctx.lineTo(cx - size * 0.54, cy + size * 0.45);
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.fillStyle = WARN_AMBER;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.lineJoin = 'miter';
    ctx.fillStyle = INK;
    ctx.font = `bold ${Math.round(size * 0.68)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('!', cx, cy + size * 0.12);
}

/** Always-on picture layer marking machines and drills that limit the setpoint. */
export function setpointLimitsLayerOf(editor: Editor): PictureLayer | null {
    const { setpoint_limits, entityOf, scene } = editor;
    if (setpoint_limits.size === 0) return null;
    const keys: string[] = [];
    for (const entity_number of setpoint_limits.keys()) {
        const entity = entityOf(entity_number);
        if (entity !== null && scene.by_key.has(entity.key)) keys.push(entity.key);
    }
    if (keys.length === 0) return null;

    return {
        key: 'setpoint-limits',
        paint(surface) {
            for (const key of keys) {
                const item = scene.by_key.get(key);
                if (item !== undefined) paintLimitMark(surface, item.rect);
            }
        },
    };
}
