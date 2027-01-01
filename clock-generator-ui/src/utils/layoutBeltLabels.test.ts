import { describe, expect, it } from 'vitest';
import type { BeltLanes } from 'clock-generator/browser';
import { itemRef } from 'clock-generator/light';
import { largeRouteScene, layoutWith, machineBox, piece } from '../test/routeScenes';
import { LAYOUT_TILE_PX } from './layoutBounds';
import { beltLabelsOf } from './layoutBeltLabels';
import { DEFAULT_LOOK } from './layoutLook';
import { routeLodOf } from './layoutRouteCanvas';
import { routeFitOf } from './layoutRouteCamera';
import { routeSceneOf, type RouteScene } from './layoutRouteScene';

const size = { width: 800, height: 600 };
const labelsOf = (scene: RouteScene, scale: number, more: Partial<Parameters<typeof beltLabelsOf>[0]> = {}) =>
    beltLabelsOf({ scene, camera: { x: 200, y: 200, zoom: scale / LAYOUT_TILE_PX }, size, look: DEFAULT_LOOK, lod: routeLodOf(scale), ...more });
const wordsOf = (label: ReturnType<typeof labelsOf>[number]) => label.parts.map(part => 'text' in part ? part.text : part.thing.name);

const coal: BeltLanes = [{ items: [itemRef('coal')] }, { items: [], not_known: true }];
/** Belt 1 runs east over ten tiles with a machine at its start; belt 2 is two underground ends, which show their items too */
const scene = routeSceneOf({
    pieces: [
        ...Array.from({ length: 10 }, (_, index) => ({ ...piece(index + 1, index + 0.5, 0.5, 4, 1), lanes: coal })),
        { ...piece(20, 0.5, 6.5, 4, 20, { kind: 'underground', end: 'input', partner: 21 }), lanes: coal },
        { ...piece(21, 4.5, 6.5, 4, 20, { kind: 'underground', end: 'output', partner: 20 }), lanes: coal },
        piece(30, 12, 0.5, 4, 30, { kind: 'splitter', width: 1, height: 2, shape: undefined }),
    ],
    lines: [{ first: 1, place: 5, stacks: [4, 1] }, { first: 20, place: 6 }, { first: 30, place: 7 }],
    layout: layoutWith([machineBox(1, -1.5, 0.5)]),
});

describe('the labels of the belts', () => {
    it('numbers each belt, no splitter, with its items only where the belt does not show them itself', () => {
        expect(labelsOf(scene, 24).map(wordsOf)).toEqual([['B5'], ['B6']]);
        expect(labelsOf(scene, 10).map(wordsOf)).toEqual([['B5', 'coal', '?'], ['B6', 'coal', '?']]);
        expect(labelsOf(scene, 5).map(wordsOf)).toEqual([['B5', 'coal'], ['B6', 'coal']]);
    });

    it('says what is on both lanes once', () => {
        const both = [{ items: [itemRef('coal')] }, { items: [itemRef('coal')] }] as const satisfies BeltLanes;
        const same = routeSceneOf({ pieces: [{ ...piece(1, 0.5, 0.5, 4, 1), lanes: both }], lines: [{ first: 1, place: 1, stacks: [4, 4] }] });
        expect(labelsOf(same, 10).map(wordsOf)).toEqual([['B1', 'coal']]);
        const look = { ...DEFAULT_LOOK, belts: { ...DEFAULT_LOOK.belts, stacks: true } };
        expect(labelsOf(same, 10, { look }).map(wordsOf)).toEqual([['B1', 'L1', 'coal', '×4', 'L2', 'coal', '×4']]);
    });

    it('gives the stack size of each lane when it is asked for', () => {
        const look = { ...DEFAULT_LOOK, belts: { ...DEFAULT_LOOK.belts, stacks: true } };
        expect(wordsOf(labelsOf(scene, 24, { look })[0])).toEqual(['B5', 'L1', 'coal', '×4', 'L2', '×1']);
        // far away stays compact with number and one item only
        expect(labelsOf(scene, 5, { look }).map(wordsOf)).toEqual([['B5', 'coal'], ['B6', 'coal']]);
    });

    it('places non-overlapping labels for adjacent parallel single-tile belts at far zoom', () => {
        const pair = routeSceneOf({
            pieces: [
                { ...piece(1, 0.5, 0.5, 4, 1), lanes: coal },
                { ...piece(2, 0.5, 1.5, 4, 2), lanes: coal },
            ],
            lines: [{ first: 1, place: 1 }, { first: 2, place: 2 }],
        });
        const placed = labelsOf(pair, 5);
        expect(placed.map(wordsOf)).toEqual([['B1', 'coal'], ['B2', 'coal']]);
        const [a, b] = placed;
        const overlaps = a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
        expect(overlaps).toBe(false);
    });

    it('says what the answers give where nothing is known of the single tile', () => {
        const pasted = routeSceneOf({ pieces: [piece(1, 0.5, 0.5, 4, 1)], lines: [{ first: 1, place: 1 }] });
        const answers = new Map([[1, { lanes: [{ name: 'stone', quality: 'normal' }, 'open'] as const }]]);
        expect(labelsOf(pasted, 10, { answers }).map(wordsOf)).toEqual([['B1', 'stone', '?']]);
        // from near the belt shows them itself
        expect(labelsOf(pasted, 24, { answers }).map(wordsOf)).toEqual([['B1']]);
        // a lane that holds nothing is no question
        const nothing = new Map([[1, { lanes: [{ name: 'stone', quality: 'normal' }, null] as const }]]);
        expect(labelsOf(pasted, 10, { answers: nothing }).map(wordsOf)).toEqual([['B1', 'stone']]);
    });

    it('covers no machine, belt, other label or obstacle', () => {
        const big = largeRouteScene(12, 240);
        const many = routeSceneOf({ pieces: big.pieces, lines: big.lines, layout: big.layout });
        const view = { width: 900, height: 700 };
        const { camera } = routeFitOf(many.bounds, view)!;
        const scale = camera.zoom * LAYOUT_TILE_PX;
        const locator = { left: 740, top: 590, width: 150, height: 100 };
        const labels = beltLabelsOf({ scene: many, camera, size: view, look: DEFAULT_LOOK, lod: routeLodOf(scale), obstacles: [locator] });
        expect(labels).toHaveLength(12);
        const boxes = [locator, ...labels, ...many.items.map(({ rect }) => ({
            left: rect.min_x * scale + camera.x, top: rect.min_y * scale + camera.y, width: (rect.max_x - rect.min_x) * scale, height: (rect.max_y - rect.min_y) * scale }))];
        for (const label of labels) {
            const covered = boxes.filter(box => box !== label && label.left < box.left + box.width && box.left < label.left + label.width && label.top < box.top + box.height && box.top < label.top + label.height);
            expect(covered, wordsOf(label)[0]).toEqual([]);
        }
    });
});
