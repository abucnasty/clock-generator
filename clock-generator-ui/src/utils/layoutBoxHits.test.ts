import { describe, expect, it } from 'vitest';
import { LAYOUT_TILE_PX } from './layoutBounds';
import { isBoxDrag, machineIdsInBox, pixelRectIn, tileRectOf } from './layoutBoxHits';

describe('a box drawn on the layout', () => {
    it('takes its pixels relative to the frame, whichever corner the drag starts from', () => {
        expect(pixelRectIn({ left: 100, top: 40 }, { x: 160, y: 140 }, { x: 130, y: 90 })).toEqual({ x0: 30, y0: 50, x1: 60, y1: 100 });
        expect(pixelRectIn({ left: 0, top: 0 }, { x: 5, y: 6 }, { x: 25, y: 36 })).toEqual({ x0: 5, y0: 6, x1: 25, y1: 36 });
    });

    it('reaches tile coordinates through the inverse of the group transform: (px - x) / zoom / tile size', () => {
        const rect = { x0: 30, y0: 50, x1: 60, y1: 100 };
        expect(tileRectOf(rect, { x: 0, y: 0, zoom: 1 })).toEqual({ minX: 30 / LAYOUT_TILE_PX, maxX: 60 / LAYOUT_TILE_PX, minY: 50 / LAYOUT_TILE_PX, maxY: 100 / LAYOUT_TILE_PX });
        // panned by (10, -20) and zoomed 2: the frame offset is already out of the pixels, and the pan and zoom come out here
        expect(tileRectOf(rect, { x: 10, y: -20, zoom: 2 })).toEqual({ minX: 20 / 2 / LAYOUT_TILE_PX, maxX: 50 / 2 / LAYOUT_TILE_PX, minY: 70 / 2 / LAYOUT_TILE_PX, maxY: 120 / 2 / LAYOUT_TILE_PX });
    });

    it('is a box only from 4 pixels of drag; less is a click', () => {
        expect(isBoxDrag({ x0: 10, y0: 10, x1: 12, y1: 12 })).toBe(false);
        expect(isBoxDrag({ x0: 10, y0: 10, x1: 10, y1: 13.9 })).toBe(false);
        expect(isBoxDrag({ x0: 10, y0: 10, x1: 14, y1: 10 })).toBe(true);
        expect(isBoxDrag({ x0: 10, y0: 10, x1: 20, y1: 22 })).toBe(true);
    });

    it('holds a machine when its centre is inside the box, edges included, and no other', () => {
        const machines = [{ id: 1, x: 2, y: 2 }, { id: 2, x: 5, y: 2 }, { id: 3, x: 8, y: 8 }, { id: 4, x: 3.5, y: 3 }];
        const box = { minX: 1, minY: 1, maxX: 5, maxY: 3 };
        expect(machineIdsInBox(machines, box)).toEqual([1, 2, 4]);
        // a box that touches the machine's body but not its centre holds nothing
        expect(machineIdsInBox([{ id: 9, x: 6, y: 2 }], box)).toEqual([]);
    });
});
