import { describe, expect, it } from 'vitest';
import { boundsOf } from './layoutBounds';
import { layoutOf, type Layout, type LayoutLists } from './layoutOf';

/** A layout of `count` belt tiles in a row, the shape of a pasted build of that many pieces */
function beltTiles(count: number): Layout {
    return {
        boxes: [], inserters: [], leftOut: [], notClocked: [], groundInserters: [], belts: [],
        beltTiles: Array.from({ length: count }, (_, at) => ({ beltId: 1, x: at + 0.5, y: (at % 7) + 0.5, pickup: true, drop: false, direction: null })),
    };
}

describe('the bounds of a large picture', () => {
    it('measures more than 12,000 extents without a call-stack overflow', () => {
        expect(boundsOf(beltTiles(12_999), 0)).toEqual({ minX: 0, minY: 0, maxX: 12_999, maxY: 7 });
    });

    it('measures far more extents than a spread call can take', () => {
        expect(boundsOf(beltTiles(400_000), 1)).toEqual({ minX: -1, minY: -1, maxX: 400_001, maxY: 8 });
    });
});

describe('the tiles of each belt', () => {
    it('counts the tiles of each belt once per tile, for every belt of the lists', () => {
        const lists: LayoutLists = {
            machines: [], drills: [], chests: [],
            belts: [{ id: 1 }, { id: 2 }, { id: 3 }],
            inserters: Array.from({ length: 600 }, (_, at) => ({
                id: at + 1, position: { x: at + 0.5, y: 1.5 }, direction: 0,
                source: { type: 'belt' as const, id: at % 2 === 0 ? 1 : 2 }, sink: { type: 'belt' as const, id: 2 },
            })),
        };
        const layout = layoutOf(lists, () => [1, 1]);
        expect(layout.belts).toEqual([{ id: 1, tiles: 300 }, { id: 2, tiles: 900 }, { id: 3, tiles: 0 }]);
    });
});
