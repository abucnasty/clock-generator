import { DRAWING } from '@/theme/layoutColors';
import { isBoxDrag, type PixelRect } from './layoutBoxHits';
import type { SceneItem } from './layoutRouteScene';
import type { PictureTool } from './layoutTools';

const OUTLINE = DRAWING.focus, HOVER = DRAWING.text;

/**
 * Selecting, the tool that is in use where the owner gives no other. A click takes one entity, with Shift or Ctrl it adds or
 * removes one, and on the ground it takes none. Shift and a drag, or any drag with `boxing`, draws a box and takes the
 * entities whose centre is in it. Any other drag is left to the picture, which moves.
 */
export function selectTool({ boxing = false, onBoxDone }: { boxing?: boolean; onBoxDone?(): void } = {}): PictureTool {
    return {
        key: 'select', walks: true, ...(boxing ? { cursor: 'crosshair' } : {}),
        start(picture) {
            let hover: string | null = null;
            let from: { x: number; y: number; px: { x: number; y: number }; adds: boolean } | null = null;
            let box: PixelRect | null = null;
            const setHover = (item: SceneItem | null) => {
                const key = item?.key ?? null;
                if (key === hover) return;
                hover = key;
                picture.redraw();
            };
            return {
                pointer({ phase, x, y, px, shift, ctrl }) {
                    if (phase === 'hover' || phase === 'leave') { setHover(phase === 'leave' ? null : picture.itemAt({ x, y })); return; }
                    if (phase === 'down') {
                        if (!shift && !boxing) return;
                        from = { x, y, px, adds: shift || ctrl };
                        return true;
                    }
                    if (phase === 'move') {
                        if (from === null) return;
                        const drawn = { x0: Math.min(from.px.x, px.x), y0: Math.min(from.px.y, px.y), x1: Math.max(from.px.x, px.x), y1: Math.max(from.px.y, px.y) };
                        box = isBoxDrag(drawn) ? drawn : null;
                        picture.redraw();
                        return;
                    }
                    const start = from;
                    const boxed = box !== null;
                    from = null;
                    box = null;
                    if (boxed) picture.redraw();
                    if (start !== null && boxed) {
                        const found = picture.itemsIn({ min_x: Math.min(start.x, x), min_y: Math.min(start.y, y), max_x: Math.max(start.x, x), max_y: Math.max(start.y, y) }).map(item => item.key);
                        picture.select(start.adds ? [...picture.selection(), ...found] : found);
                        onBoxDone?.();
                        return;
                    }
                    const item = picture.itemAt({ x, y });
                    if (!shift && !ctrl) { picture.select(item === null ? [] : [item.key], { x, y }); return; }
                    if (item === null) return;
                    const kept = new Set(picture.selection());
                    if (!kept.delete(item.key)) kept.add(item.key);
                    picture.select(kept);
                },
                cancel() {
                    if (from === null) return false;
                    from = null;
                    box = null;
                    picture.redraw();
                    return true;
                },
                paint({ ctx, scene, boxOf }) {
                    const under = hover === null ? undefined : scene.by_key.get(hover);
                    if (under !== undefined) {
                        const at = boxOf(under.rect, 1);
                        ctx.setLineDash([3, 2]);
                        ctx.strokeStyle = HOVER;
                        ctx.lineWidth = 1.5;
                        ctx.strokeRect(at.x, at.y, at.width, at.height);
                        ctx.setLineDash([]);
                    }
                    if (box === null) return;
                    ctx.globalAlpha = 0.15;
                    ctx.fillStyle = OUTLINE;
                    ctx.fillRect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0);
                    ctx.globalAlpha = 1;
                    ctx.setLineDash([6, 4]);
                    ctx.strokeStyle = OUTLINE;
                    ctx.lineWidth = 2;
                    ctx.strokeRect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0);
                    ctx.setLineDash([]);
                },
            };
        },
    };
}
