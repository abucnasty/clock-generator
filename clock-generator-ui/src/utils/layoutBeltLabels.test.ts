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
        // Exact width and placement with stacks on and rates off must match master (0.56 text width factor)
        const [placed] = beltLabelsOf({ scene: same, camera: { x: 81, y: 200, zoom: 10 / LAYOUT_TILE_PX }, size, look, lod: routeLodOf(10) });
        expect({ left: placed.left, top: placed.top, width: placed.width }).toEqual({ left: 3, top: 186, width: 75 });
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

    it('shows per-lane rates, totals, dashes, and per-copy tags when lane rates are on', () => {
        const two_items: BeltLanes = [{ items: [itemRef('advanced-circuit')] }, { items: [itemRef('sulfur')] }];
        const same_item: BeltLanes = [{ items: [itemRef('coal')] }, { items: [itemRef('coal')] }];
        const rated = routeSceneOf({
            pieces: [
                { ...piece(1, 0.5, 0.5, 4, 1), lanes: two_items },
                { ...piece(2, 0.5, 4.5, 4, 2), lanes: same_item },
                { ...piece(3, 0.5, 8.5, 4, 3), lanes: same_item },
                { ...piece(4, 0.5, 12.5, 4, 4), lanes: same_item },
            ],
            lines: [
                { first: 1, place: 1, rates: { lanes: [90, 30], total: null, scope: 'whole', lane_scopes: ['whole', 'whole'] } },
                { first: 2, place: 2, rates: { lanes: [null, null], total: 60, scope: 'whole', lane_scopes: ['whole', 'whole'] } },
                { first: 3, place: 3, rates: null },
                { first: 4, place: 4, rates: { lanes: [10, null], total: null, scope: 'per_copy', lane_scopes: ['per_copy', 'whole'] } },
            ],
        });
        const look = { ...DEFAULT_LOOK, belts: { ...DEFAULT_LOOK.belts, rates: true } };
        expect(labelsOf(rated, 24, { look }).map(wordsOf)).toEqual([
            ['B1', 'L1', 'advanced-circuit', '90/s', 'L2', 'sulfur', '30/s'],
            ['B2', 'total', '60/s'],
            ['B3', '—'],
            ['B4', 'L1', 'coal', '10/s (1 copy)', 'L2', 'coal', '—'],
        ]);
        // Far zoom (overview) and narrow phone mid-zoom omit rate numbers so labels stay readable
        expect(labelsOf(rated, 5, { look }).map(wordsOf)).toEqual([
            ['B1', 'advanced-circuit'],
            ['B2', 'coal'],
            ['B3', 'coal'],
            ['B4', 'coal'],
        ]);
        const phone_mid = beltLabelsOf({ scene: rated, camera: { x: 100, y: 100, zoom: 10 / LAYOUT_TILE_PX }, size: { width: 390, height: 320 }, look, lod: routeLodOf(10) });
        expect(phone_mid.flatMap(wordsOf).some(w => w.includes('/s') || w === '—')).toBe(false);
        const phone_detail = beltLabelsOf({ scene: rated, camera: { x: 100, y: 100, zoom: 24 / LAYOUT_TILE_PX }, size: { width: 390, height: 320 }, look, lod: routeLodOf(24) });
        expect(phone_detail.flatMap(wordsOf)).toContain('90/s');

        // A splitter-only numbered line (no config belt) is omitted normally and at far zoom, but gets a dash with lane rates on
        const with_splitter = routeSceneOf({
            pieces: [
                { ...piece(1, 0.5, 0.5, 4, 1), lanes: two_items },
                piece(30, 6, 0.5, 4, 30, { kind: 'splitter', width: 1, height: 2, shape: undefined }),
            ],
            lines: [
                { first: 1, place: 1, rates: { lanes: [60, 60], total: null, scope: 'whole', lane_scopes: ['whole', 'whole'] } },
                { first: 30, place: 7, rates: null },
            ],
        });
        expect(labelsOf(with_splitter, 24).map(wordsOf)).toEqual([['B1']]);
        expect(labelsOf(with_splitter, 24, { look }).map(wordsOf)).toEqual([
            ['B1', 'L1', 'advanced-circuit', '60/s', 'L2', 'sulfur', '60/s'],
            ['B7', '—'],
        ]);
        expect(labelsOf(with_splitter, 5, { look }).map(wordsOf)).toEqual([['B1', 'advanced-circuit']]);
    });

    it('shows no lane rate numbers on a stretch before a side feed when only upstream stubs are in view', () => {
        // Mirrors B3: piece 40 (east, gear on L2) -> piece 44 (south) side-loads into piece 45 (east, L1=gear, L2=steel).
        const merged = routeSceneOf({
            pieces: [
                { ...piece(40, 0.5, 0.5, 4, 40, { outputs: [44] }), lanes: [{ items: [] }, { items: [itemRef('iron-gear-wheel')] }] },
                { ...piece(44, 1.5, 0.5, 8, 40, { inputs: [40], outputs: [45] }), lanes: [{ items: [] }, { items: [itemRef('iron-gear-wheel')] }] },
                { ...piece(45, 1.5, 1.5, 4, 40, { inputs: [44] }), lanes: [{ items: [itemRef('iron-gear-wheel')] }, { items: [itemRef('steel-plate')] }] },
            ],
            lines: [{ first: 40, place: 3, rates: { lanes: [60, 60], total: null, scope: 'whole', lane_scopes: ['whole', 'whole'] } }],
        });
        const look = { ...DEFAULT_LOOK, belts: { ...DEFAULT_LOOK.belts, rates: true } };
        // Merged downstream piece 45 in view: shows both lane rates with the merged lane items
        expect(labelsOf(merged, 24, { look }).map(wordsOf)).toEqual([
            ['B3', 'L1', 'iron-gear-wheel', '60/s', 'L2', 'steel-plate', '60/s'],
        ]);
        // Pan so only upstream stub piece 40 is in view (piece 45 is off-screen below y=100): omits lane rate numbers
        const stubs_only = beltLabelsOf({
            scene: merged,
            camera: { x: 200, y: 90, zoom: 24 / LAYOUT_TILE_PX },
            size: { width: 400, height: 110 },
            look,
            lod: routeLodOf(24),
        });
        expect(stubs_only.map(wordsOf)).toEqual([['B3']]);
    });
});
