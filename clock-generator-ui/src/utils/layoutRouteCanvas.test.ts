import type { BeltLanes } from 'clock-generator/browser';
import { describe, expect, it } from 'vitest';
import { inserterAt, largeRouteScene, layoutWith, machineBox, piece, recordingContext, strokedSegments } from '../test/routeScenes';
import { LAYOUT_TILE_PX } from './layoutBounds';
import { ROUTE_GRID_TILES, queryRouteScene, routeSceneOf, stretchOf, undergroundLinksOf, unitExtentsOf, type RouteSceneInput } from './layoutRouteScene';
import { laneTracksOf, pieceTrackOf } from './layoutBeltArt';
import { entityKey, entitySceneOf, type EntityDetails } from './layoutEntityScene';
import { DEFAULT_LOOK, type PictureLook } from './layoutLook';
import { rateText } from './layoutPainter';
import { paintRouteScene, paintSelectedBeacons, paintSelectedEnds, routeLocatorOf, routeLodOf, locatorViewportOf, type RoutePaintOptions } from './layoutRouteCanvas';
import { clearOfCovers, frameStretchOf, lanePickable, laneOfPick, nextSubjectOf, panToShow, placeCallouts, routeFitOf, routeSubjectsOf } from './layoutRouteCamera';

const VIEW = { width: 800, height: 600 };
const at = (zoom: number, x = 0, y = 0) => ({ x, y, zoom });

describe('the track of one route piece', () => {
    it('runs from the back edge to the front edge for each of the four directions', () => {
        expect(pieceTrackOf(piece(1, 0.5, 0.5, 4, 1))).toEqual({ from: { x: 0, y: 0.5 }, to: { x: 1, y: 0.5 } });
        expect(pieceTrackOf(piece(1, 0.5, 0.5, 12, 1))).toEqual({ from: { x: 1, y: 0.5 }, to: { x: 0, y: 0.5 } });
        expect(pieceTrackOf(piece(1, 0.5, 0.5, 0, 1))).toEqual({ from: { x: 0.5, y: 1 }, to: { x: 0.5, y: 0 } });
        expect(pieceTrackOf(piece(1, 0.5, 0.5, 8, 1))).toEqual({ from: { x: 0.5, y: 0 }, to: { x: 0.5, y: 1 } });
    });

    it('bends through the centre of a curve from the side its items come in', () => {
        // a left turn to the north came travelling east, so it enters at the west edge; a right turn enters at the east edge
        expect(pieceTrackOf(piece(1, 0.5, 0.5, 0, 1, { shape: 'left' }))).toEqual({ from: { x: 0, y: 0.5 }, via: { x: 0.5, y: 0.5 }, to: { x: 0.5, y: 0 } });
        expect(pieceTrackOf(piece(1, 0.5, 0.5, 0, 1, { shape: 'right' }))).toEqual({ from: { x: 1, y: 0.5 }, via: { x: 0.5, y: 0.5 }, to: { x: 0.5, y: 0 } });
        // a right turn to the east came travelling north: it enters at the south edge
        expect(pieceTrackOf(piece(1, 0.5, 0.5, 4, 1, { shape: 'right' }))).toEqual({ from: { x: 0.5, y: 1 }, via: { x: 0.5, y: 0.5 }, to: { x: 1, y: 0.5 } });
    });

    it('ends an underground entrance and starts its exit at the hood, the middle of the tile', () => {
        expect(pieceTrackOf(piece(1, 0.5, 0.5, 4, 1, { kind: 'underground', end: 'input' }))).toEqual({ from: { x: 0, y: 0.5 }, to: { x: 0.5, y: 0.5 } });
        expect(pieceTrackOf(piece(1, 5.5, 0.5, 4, 1, { kind: 'underground', end: 'output' }))).toEqual({ from: { x: 5.5, y: 0.5 }, to: { x: 6, y: 0.5 } });
    });

    it('gives a splitter two tracks side by side across its own footprint', () => {
        const track = pieceTrackOf(piece(1, 1, 0.5, 0, 1, { kind: 'splitter', name: 'splitter', width: 2, height: 1, shape: undefined }));
        expect(track).toEqual({ from: { x: 1, y: 1 }, to: { x: 1, y: 0 }, beside: [{ from: { x: 0.5, y: 1 }, to: { x: 0.5, y: 0 } }, { from: { x: 1.5, y: 1 }, to: { x: 1.5, y: 0 } }] });
    });
});

describe('the lane tracks of a piece', () => {
    const close = (point: { x: number; y: number }, x: number, y: number) => {
        expect(point.x).toBeCloseTo(x);
        expect(point.y).toBeCloseTo(y);
    };

    it('keeps each lane beside the incoming way at the entry edge and beside the outgoing way at the exit edge of a curve', () => {
        // a left turn to the north: it comes in travelling east at the west edge and leaves north at the north edge
        const [one, two] = laneTracksOf(piece(1, 0.5, 0.5, 0, 1, { shape: 'left' }));
        // lane 1 is on the left: north of the incoming way, west of the outgoing way, on the inside of the turn
        close(one.from, 0, 0.28);
        close(one.to, 0.28, 0);
        close(one.via!, 0.28, 0.28);
        close(two.from, 0, 0.72);
        close(two.to, 0.72, 0);
        close(two.via!, 0.72, 0.72);
        // a right turn to the east came travelling north, in at the south edge
        const [right_one] = laneTracksOf(piece(1, 0.5, 0.5, 4, 1, { shape: 'right' }));
        close(right_one.from, 0.28, 1);
        close(right_one.to, 1, 0.28);
    });

    it('meets the lanes of the straight pieces on either side of a curve', () => {
        const before = laneTracksOf(piece(1, -0.5, 0.5, 4, 1));
        const curve = laneTracksOf(piece(2, 0.5, 0.5, 0, 1, { shape: 'left' }));
        const after = laneTracksOf(piece(3, 0.5, -0.5, 0, 1));
        for (const lane of [0, 1]) {
            close(curve[lane].from, before[lane].to.x, before[lane].to.y);
            close(after[lane].from, curve[lane].to.x, curve[lane].to.y);
        }
    });
});

describe('the scene of a whole paste', () => {
    const pieces = [
        piece(1, 0.5, 0.5, 4, 1), piece(2, 1.5, 0.5, 4, 1, { kind: 'underground', end: 'input', partner: 3 }),
        piece(3, 6.5, 0.5, 4, 1, { kind: 'underground', end: 'output', partner: 2 }), piece(4, 7.5, 0.5, 4, 1),
        // a splitter next to the belt keeps its own line
        piece(5, 9, 0.5, 4, 5, { kind: 'splitter', name: 'splitter', width: 1, height: 2, y: 1, shape: undefined }),
        piece(6, 10.5, 0.5, 4, 6),
        // an unpaired entrance, ending a walked output line
        piece(7, 10.5, 4.5, 8, 7, { kind: 'underground', end: 'input' }),
    ];
    const lines = [{ first: 1, place: 1 }, { first: 5, place: 2 }, { first: 6, place: 3 }, { first: 7, place: 4 }];
    const layout = layoutWith([machineBox(1, 4, 0.5)], [inserterAt(1, 0.5, 1.5)]);
    const scene = routeSceneOf({ pieces, lines, entrances: [7], layout });

    it('keeps each line to its own pieces: the splitter is never a piece of the belt beside it', () => {
        expect(stretchOf(scene, 1).map(it => it.entity_number)).toEqual([1, 2, 3, 4]);
        expect(stretchOf(scene, 6).map(it => it.entity_number)).toEqual([6]);
        expect(stretchOf(scene, 5).map(it => it.entity_number)).toEqual([5]);
    });

    it('joins paired underground mouths only where the partner is known, and never an unpaired entrance', () => {
        expect(undergroundLinksOf(scene, 1)).toEqual([{ from: { x: 1.5, y: 0.5 }, to: { x: 6.5, y: 0.5 } }]);
        expect(undergroundLinksOf(scene, 7)).toEqual([]);
    });

    it('strokes no segment longer than its piece, so nothing but the link is drawn through the machine between two mouths', () => {
        const context = recordingContext();
        const camera = at(1);
        paintRouteScene(context, scene, { camera, ...VIEW }, { look: { ...DEFAULT_LOOK, belts: { ...DEFAULT_LOOK.belts, links: false } } });
        const scale = LAYOUT_TILE_PX;
        const segments = strokedSegments(context.calls);
        expect(segments.length).toBeGreaterThan(0);
        for (const { x0, y0, x1, y1 } of segments) expect(Math.hypot(x1 - x0, y1 - y0)).toBeLessThanOrEqual(2 * scale + 1e-6);
        // the machine stands on tiles 2.5 to 5.5 along the belt's row: no stroke on that row crosses it
        const crossing = segments.filter(({ x0, y0, x1, y1 }) => Math.abs(y0 - 0.5 * scale) < 1 && Math.abs(y1 - 0.5 * scale) < 1 && Math.min(x0, x1) < 5.5 * scale && Math.max(x0, x1) > 2.5 * scale);
        expect(crossing).toEqual([]);
    });

    it('finds a piece that lies across two grid cells from either cell, once', () => {
        const wide = routeSceneOf({ pieces: [piece(1, ROUTE_GRID_TILES, 0.5, 0, 1, { kind: 'splitter', width: 2, height: 1, shape: undefined }), piece(2, -20.5, -30.5, 4, 2)], lines: [{ first: 1, place: 1 }, { first: 2, place: 2 }] });
        expect(queryRouteScene(wide, { min_x: 15.2, min_y: 0, max_x: 15.4, max_y: 1 }).items.map(it => it.key)).toEqual(['piece:1']);
        expect(queryRouteScene(wide, { min_x: 16.6, min_y: 0, max_x: 16.8, max_y: 1 }).items.map(it => it.key)).toEqual(['piece:1']);
        expect(queryRouteScene(wide, { min_x: 0, min_y: 0, max_x: 40, max_y: 2 }).items.map(it => it.key)).toEqual(['piece:1']);
        expect(queryRouteScene(wide, { min_x: -21, min_y: -31, max_x: -20, max_y: -30 }).items.map(it => it.key)).toEqual(['piece:2']);
    });

    it('tags the unpaired entrance in view, and moves a tag that would cover another', () => {
        const tags = placeCallouts([
            { key: 'belt:1', x: 100, y: 100, width: 60, height: 18, priority: 2 },
            { key: 'entrance:7', x: 100, y: 100, width: 60, height: 18, priority: 1 },
        ], VIEW);
        expect(tags.map(tag => tag.key)).toEqual(['belt:1', 'entrance:7']);
        const [a, b] = tags;
        const overlaps = a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
        expect(overlaps).toBe(false);
        expect(routeSubjectsOf(scene, 'questions').filter(subject => subject.kind === 'entrance').map(subject => subject.key)).toEqual(['entrance:7']);
    });
});

it('keeps a tag clear of the locator: it moves to the locator\'s left or above it', () => {
    const locator = { left: 290, top: 236, width: 90, height: 58 };
    const [tag] = placeCallouts([{ key: 'belt:1', x: 330, y: 270, width: 80, height: 18, priority: 3 }], { width: 390, height: 302 }, [locator]);
    const covers = tag.left < locator.left + locator.width && locator.left < tag.left + tag.width && tag.top < locator.top + locator.height && locator.top < tag.top + tag.height;
    expect(covers).toBe(false);
});

describe('the marks of boxes and inserters', () => {
    const picture = { width: 32, height: 32 } as unknown as CanvasImageSource;
    const scene = routeSceneOf({
        lines: [],
        layout: {
            boxes: [machineBox(1, 1.5, 1.5)], inserters: [],
            not_clocked: [{ entity_number: 40, number: 40, name: 'assembling-machine-2', x: 6.5, y: 1.5, width: 3, height: 3, unsized: false, words: 'no recipe' }],
            ground_inserters: [{ entity_number: 41, name: 'inserter', position: { x: 9.5, y: 1.5 }, pickup: { x: 9.5, y: 0.5 }, drop: { x: 9.5, y: 2.5 }, end: 'drop', chained: false }],
        },
        tints: new Map([['machine:1', 2]]),
        pictures: new Map([['machine:1', { icon: 'assembling-machine-2', corner: { name: 'iron-gear-wheel', quality: 'rare', recipe: true } }]]),
    });
    const paint = (zoom: number) => {
        const context = recordingContext();
        paintRouteScene(context, scene, { camera: at(zoom), ...VIEW }, { icon: () => picture });
        return context.calls;
    };

    it('draws what a machine makes in the middle, with the badge of its quality and its number', () => {
        const calls = paint(1);
        const images = calls.filter(([name]) => name === 'drawImage').map(([, args]) => args.slice(1) as number[]);
        expect(images).toHaveLength(1);
        const [[x, y, width, height]] = images;
        expect(x + width / 2).toBeCloseTo(1.5 * LAYOUT_TILE_PX);
        expect(y).toBeGreaterThan(0);
        expect(y + height).toBeLessThan(3 * LAYOUT_TILE_PX);
        expect(calls).toContainEqual(['set:fillStyle', ['#3b8fe8']]);
        expect(calls.some(([name, args]) => name === 'fillText' && args[0] === '1')).toBe(true);
    });

    it('hatches a machine that is not clocked and names it in detail, with no stroke longer than a tile\'s diagonal', () => {
        const calls = paint(1);
        const texts = calls.filter(([name]) => name === 'fillText').map(([, args]) => args[0]);
        expect(texts).toEqual(expect.arrayContaining(['Machine 40', 'not clocked', '41']));
        for (const { x0, y0, x1, y1 } of strokedSegments(calls)) expect(Math.hypot(x1 - x0, y1 - y0)).toBeLessThanOrEqual(Math.SQRT2 * LAYOUT_TILE_PX + 1e-6);
    });

    it('frames a unit round the tiles of its entities', () => {
        expect(unitExtentsOf(scene, key => key === 'machine:1' ? 3 : undefined)).toEqual(new Map([[3, { min_x: 0, min_y: 0, max_x: 3, max_y: 3 }]]));
    });

    it('reads no cell outside the build, however far the view reaches', () => {
        expect(queryRouteScene(scene, { min_x: -5000, min_y: -5000, max_x: 5000, max_y: 5000 }).cells).toBe(1);
        expect(queryRouteScene(scene, { min_x: 100, min_y: 100, max_x: 200, max_y: 200 })).toEqual({ items: [], cells: 0 });
    });
});

describe('the mark of a drill that is left out', () => {
    const left_out_drills = [{ entity_number: 40, number: 40, name: 'electric-mining-drill', x: 6.5, y: 1.5, width: 3, height: 3, unsized: false, words: 'left out: w' }];
    const machine = { ...left_out_drills[0], name: 'assembling-machine-2' };
    const sceneWith = (layout: Partial<NonNullable<RouteSceneInput['layout']>>) =>
        routeSceneOf({ lines: [], layout: { boxes: [], inserters: [], not_clocked: [], ...layout }, tints: new Map([['drill:40', 2]]) });
    const paint = (scene: ReturnType<typeof routeSceneOf>, zoom: number) => {
        const context = recordingContext();
        paintRouteScene(context, scene, { camera: at(zoom), ...VIEW }, {});
        return context.calls;
    };
    const scene = sceneWith({ left_out_drills });

    it('is the hatched box of a machine that is not clocked, with its own words', () => {
        const texts = (calls: ReturnType<typeof paint>) => calls.filter(([name]) => name === 'fillText').map(([, args]) => args[0]);
        const shapes = (calls: ReturnType<typeof paint>) => calls.filter(([name]) => name !== 'fillText');
        expect(texts(paint(scene, 1))).toEqual(['Drill 40', 'left out']);
        const not_clocked = sceneWith({ not_clocked: [machine] });
        for (const zoom of [0.2, 0.5, 1]) expect(shapes(paint(scene, zoom))).toEqual(shapes(paint(not_clocked, zoom)));
    });

    it('is in the bounds of the scene, and is no subject and in no unit', () => {
        expect(scene.bounds).toEqual({ min_x: 5, min_y: 0, max_x: 8, max_y: 3 });
        expect([...routeSubjectsOf(scene, 'questions'), ...routeSubjectsOf(scene, 'scope')]).toEqual([]);
        expect(unitExtentsOf(scene, () => 1).size).toBe(0);
    });

    it('stands beside a machine that is not clocked with a key of its own', () => {
        const keys = sceneWith({ not_clocked: [machine], left_out_drills }).boxes.map(box => box.key);
        expect(new Set(keys).size).toBe(2);
    });
});

describe('a paste with missing positions', () => {
    it('falls back to the reached pieces of each line where the import gives no route', () => {
        const scene = routeSceneOf({ lines: [{ first: 3, place: 1, pieces: [{ entity_number: 3, x: 2.5, y: 0.5, direction: 4, shape: 'straight' }] }] });
        expect(stretchOf(scene, 3).map(it => it.entity_number)).toEqual([3]);
        expect(scene.bounds).not.toBeNull();
    });

    it('leaves out a piece without a position and has no bounds where nothing is placed', () => {
        const scene = routeSceneOf({ pieces: [piece(1, Number.NaN, 0.5, 4, 1)], lines: [{ first: 1, place: 1 }] });
        expect(scene.pieces).toEqual([]);
        expect(scene.bounds).toBeNull();
        expect(routeFitOf(scene.bounds, VIEW)).toBeNull();
    });
});

describe('the camera', () => {
    it('lets a wide build fit whole: the least zoom is half the fit, at most 0.1', () => {
        const fit = routeFitOf({ min_x: 0, min_y: 0, max_x: 2000, max_y: 20 }, VIEW)!;
        expect(fit.camera.zoom).toBeCloseTo(800 / (2000 * LAYOUT_TILE_PX));
        expect(fit.min_zoom).toBeCloseTo(fit.camera.zoom * 0.5);
        const small = routeFitOf({ min_x: 0, min_y: 0, max_x: 10, max_y: 10 }, VIEW)!;
        expect(small.min_zoom).toBe(0.1);
    });

    it('frames a stretch at 36 to 52 pixels a tile, centred', () => {
        const camera = frameStretchOf({ min_x: 0, min_y: 0, max_x: 4, max_y: 1 }, VIEW);
        const scale = camera.zoom * LAYOUT_TILE_PX;
        expect(scale).toBeGreaterThanOrEqual(36);
        expect(scale).toBeLessThanOrEqual(52);
        expect(2 * scale + camera.x).toBeCloseTo(400);
        expect(0.5 * scale + camera.y).toBeCloseTo(300);
    });

    it('pans the least distance to show a target, and not at all when it is in view', () => {
        const camera = at(1);
        expect(panToShow(camera, { min_x: 1, min_y: 1, max_x: 2, max_y: 2 }, VIEW, 16)).toBe(camera);
        const moved = panToShow(camera, { min_x: 40, min_y: 1, max_x: 41, max_y: 2 }, VIEW, 16);
        expect(moved.zoom).toBe(1);
        expect(moved.y).toBe(0);
        expect(41 * LAYOUT_TILE_PX + moved.x).toBeCloseTo(800 - 16);
    });

    describe('a pan that keeps an entity clear of what lies on the view', () => {
        const camera = at(1), px = LAYOUT_TILE_PX;
        const buttons = { left: 8, top: 600 - 8 - 92, width: 32, height: 92 }, map = { left: 800 - 8 - 152, top: 600 - 8 - 102, width: 152, height: 102 };
        /** A one-tile entity with its left upper corner at a pixel of the view */
        const tile = (left: number, top: number) => ({ min_x: left / px, min_y: top / px, max_x: left / px + 1, max_y: top / px + 1 });
        const clears = (moved: typeof camera, rect: ReturnType<typeof tile>, cover: typeof map) => {
            const left = rect.min_x * px + moved.x, right = rect.max_x * px + moved.x, top = rect.min_y * px + moved.y, bottom = rect.max_y * px + moved.y;
            return right <= cover.left || left >= cover.left + cover.width || bottom <= cover.top || top >= cover.top + cover.height;
        };

        it.each([['the zoom buttons', tile(24, 552), buttons], ['the overview map', tile(752, 552), map], ['the edge of the map', tile(620, 552), map]])('moves it the least: %s', (_what, rect, cover) => {
            const moved = clearOfCovers(camera, rect, VIEW, [cover]);
            expect(clears(camera, rect, cover)).toBe(false);
            expect(clears(moved, rect, cover)).toBe(true);
            expect(moved.zoom).toBe(1);
            // one way only
            expect([moved.x, moved.y].filter(shift => shift !== 0)).toHaveLength(1);
        });

        it('leaves the camera where the entity is clear, and where no place in the view is', () => {
            expect(clearOfCovers(camera, tile(300, 300), VIEW, [buttons, map])).toBe(camera);
            expect(clearOfCovers(camera, { min_x: 0, min_y: 0, max_x: 800 / px, max_y: 600 / px }, VIEW, [buttons, map])).toBe(camera);
        });

        it('goes to a place that is clear of both, in a view so narrow that the way beside one is under the other', () => {
            const narrow = { width: 200, height: 600 }, wide = { left: 48, top: 490, width: 144, height: 102 };
            const rect = tile(20, 552), moved = clearOfCovers(camera, rect, narrow, [buttons, wide]);
            expect(clears(moved, rect, buttons) && clears(moved, rect, wide)).toBe(true);
        });
    });

    it('lets a lane be picked only where its half of the belt is at least 24 pixels across', () => {
        expect(lanePickable(2)).toBe(true);
        expect(lanePickable(1.99)).toBe(false);
        // lane 1 is on the left looking the way the belt runs
        expect(laneOfPick(piece(1, 0.5, 0.5, 4, 1), { x: 0.5, y: 0.3 })).toBe(1);
        expect(laneOfPick(piece(1, 0.5, 0.5, 4, 1), { x: 0.5, y: 0.7 })).toBe(2);
        expect(laneOfPick(piece(1, 0.5, 0.5, 8, 1), { x: 0.3, y: 0.5 })).toBe(2);
        // a curve does not say which side a small click meant: the whole belt is the target
        expect(laneOfPick(piece(1, 0.5, 0.5, 0, 1, { shape: 'left' }), { x: 0.3, y: 0.5 })).toBeNull();
    });

    it('moves the focus to the closest subject within 45 degrees, then the half plane, then by number', () => {
        const subjects = [
            { key: 'a', kind: 'belt' as const, x: 0, y: 0, order: 1, label: 'Belt 1' },
            { key: 'b', kind: 'belt' as const, x: 3, y: 2.5, order: 2, label: 'Belt 2' },
            { key: 'c', kind: 'belt' as const, x: 2, y: 4, order: 3, label: 'Belt 3' },
            { key: 'd', kind: 'belt' as const, x: 5, y: 0, order: 4, label: 'Belt 4' },
            { key: 'e', kind: 'belt' as const, x: 5, y: 0, order: 5, label: 'Belt 5' },
        ];
        // c is closer but 63 degrees off; b is in the cone
        expect(nextSubjectOf(subjects, subjects[0], 'ArrowRight')?.key).toBe('b');
        expect(nextSubjectOf(subjects.slice(0, 1).concat(subjects[2]), subjects[0], 'ArrowRight')?.key).toBe('c');
        expect(nextSubjectOf([subjects[0], subjects[4], subjects[3]], subjects[0], 'ArrowRight')?.key).toBe('d');
        expect(nextSubjectOf(subjects, subjects[0], 'ArrowLeft')).toBeNull();
    });
});

describe('levels of detail', () => {
    it('draws an overview below 6 pixels a tile, detail above 18.5', () => {
        expect(routeLodOf(5.99)).toBe('overview');
        expect(routeLodOf(6)).toBe('mid');
        expect(routeLodOf(18.5)).toBe('mid');
        expect(routeLodOf(18.51)).toBe('detail');
    });

    const scene = routeSceneOf({
        pieces: [piece(1, 0.5, 0.5, 4, 1), piece(2, 1.5, 0.5, 4, 1)], lines: [{ first: 1, place: 1 }],
        layout: layoutWith([machineBox(1, 1.5, 3)], [inserterAt(7, 0.5, 1.5)]),
    });
    const texts = (zoom: number) => {
        const context = recordingContext();
        paintRouteScene(context, scene, { camera: at(zoom), ...VIEW }, { look: { ...DEFAULT_LOOK, inserters: { ...DEFAULT_LOOK.inserters, label: 'numbers' } } });
        return context.calls.filter(([name]) => name === 'fillText').map(([, args]) => String(args[0]));
    };

    it('writes no arm number or chevron in the overview, and the arm numbers in detail', () => {
        expect(texts(5 / LAYOUT_TILE_PX)).toEqual([]);
        expect(texts(1)).toContain('7');
    });
});

describe('what the look asks for', () => {
    const icons = (name: string) => ({ name }) as unknown as CanvasImageSource;
    const arms = {} as CanvasImageSource;
    const entities = [
        { entity_number: 1, name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 } },
        { entity_number: 2, name: 'long-handed-inserter', position: { x: 3.5, y: 1.5 }, direction: 12 as const },
        { entity_number: 3, name: 'beacon', position: { x: 1.5, y: 6.5 } },
        ...[0, 1, 2, 3].map(index => ({ entity_number: 10 + index, name: 'transport-belt', position: { x: 5.5, y: index + 0.5 }, direction: 8 })),
    ];
    const scene = entitySceneOf({
        entities,
        details: new Map<number, EntityDetails>([
            [1, { corner: { name: 'copper-cable', recipe: true }, modules: [{ name: 'speed-module', quality: 'normal' }, null], speed: 2.5, productivity: 40, rate: { value: 10.914, most: true }, overridden: ['speed'] }],
            [2, { filters: { items: [{ name: 'coal', quality: 'normal' }, { name: 'stone', quality: 'normal' }] }, hand: 3 }],
            [3, { modules: [{ name: 'efficiency-module', quality: 'normal' }, null], reaches: [1, 2] }],
            ...[0, 1, 2, 3].map(index => [10 + index, { lanes: [{ items: [{ name: 'iron-ore', quality: 'normal' as const }] }, { items: [] }] }] as [number, EntityDetails]),
        ]),
        pieces: new Map([0, 1, 2, 3].map(index => [10 + index, { line: 10 }])),
        lines: [{ first: 10, place: 1 }],
    });
    const paint = (look: PictureLook, draw?: (context: CanvasRenderingContext2D, options: RoutePaintOptions) => void) => {
        const context = recordingContext();
        const options = { look, icon: icons, arms: () => arms };
        if (draw === undefined) paintRouteScene(context, scene, { camera: at(1), ...VIEW }, options);
        else draw(context, options);
        const of = (name: string) => context.calls.filter(call => call[0] === name).map(([, args]) => args);
        return { calls: context.calls, texts: of('fillText').map(([text]) => text), pictures: of('drawImage').map(([image]) => (image as { name?: string }).name ?? 'arm'), images: of('drawImage') };
    };

    it('shows by itself the product with its rate, the arm of the inserter, dim beacon icons, and the items on their lane', () => {
        const { texts, pictures, images } = paint(DEFAULT_LOOK);
        expect(texts).toEqual(['≤10.91/s', '1']);
        expect(new Set(pictures)).toEqual(new Set(['copper-cable', 'arm', 'beacon', 'iron-ore']));
        expect(pictures).not.toContain('efficiency-module');
        // upper limits round down (0.15625 -> ≤0.15/s), matching setpoint warnings
        expect(rateText({ value: 0.15625, most: true })).toBe('≤0.15/s');
        expect(rateText({ value: 0.15625, most: false })).toBe('0.16/s');
        // the row of the long-handed inserter and the column of one that picks up in the west
        expect(images.find(([image]) => image === arms)?.slice(1, 5)).toEqual([3 * 132, 2 * 132, 132, 132]);
        // lane 1 is on the left looking the way the belt runs: east of the middle of a belt that runs south
        for (const [, x, , width] of images.filter(([image]) => (image as { name?: string }).name === 'iron-ore') as [unknown, number, number, number][]) expect(x + width / 2).toBeGreaterThan(5.5 * LAYOUT_TILE_PX + 1);
    });

    it('adds the modules, the speed, the productivity, the filters and the beacons when they are asked for', () => {
        const { texts, pictures, calls } = paint({ ...DEFAULT_LOOK, machines: { rate: true, modules: true, speed: true, productivity: true }, inserters: { ...DEFAULT_LOOK.inserters, label: 'filters' }, beacons: 'all' });
        expect(texts).toEqual(expect.arrayContaining(['2.5×', '40%', '≤10.91/s', '+1']));
        expect(pictures).toEqual(expect.arrayContaining(['speed-module', 'coal', 'beacon', 'efficiency-module']));
        // the value that the user set is blue, the one beside it is not
        const colourOf = (text: string) => calls.slice(0, calls.findIndex(([name, args]) => name === 'fillText' && args[0] === text)).filter(([name]) => name === 'set:fillStyle').at(-1)?.[1][0];
        expect(colourOf('2.5×')).toBe('#73bdff');
        expect(colourOf('40%')).not.toBe('#73bdff');
        expect(paint({ ...DEFAULT_LOOK, inserters: { ...DEFAULT_LOOK.inserters, label: 'hand' } }).texts).toContain('×3');
    });

    it('draws the beacons that reach a selected machine, and none when they are off', () => {
        const select = (look: PictureLook, key: string) => paint(look, (context, options) => paintSelectedBeacons(context, scene, new Set([key]), at(1), options)).pictures;
        expect(select(DEFAULT_LOOK, entityKey(1))).toEqual(['beacon', 'efficiency-module']);
        expect(select(DEFAULT_LOOK, entityKey(2))).toEqual([]);
        expect(select({ ...DEFAULT_LOOK, beacons: 'off' }, entityKey(1))).toEqual([]);
    });

    it('draws the ring where a selected inserter picks up, and the arrow where one that serves a selected machine drops', () => {
        const ends = (key: string) => paint(DEFAULT_LOOK, (context, options) => paintSelectedEnds(context, scene, new Set([key]), at(1), options)).calls;
        const ringOf = (calls: ReturnType<typeof ends>) => calls.find(([name]) => name === 'arc')?.[1].slice(0, 2) as number[] | undefined;
        // a direction of 12 picks up in the west and drops in the east, two tiles away for a long-handed inserter
        const [x, y] = ringOf(ends(entityKey(2)))!;
        expect(Math.floor(x / LAYOUT_TILE_PX)).toBe(1);
        expect(y).toBeCloseTo(1.5 * LAYOUT_TILE_PX);
        // the machine it takes from raises the arrow alone
        const machine = ends(entityKey(1));
        expect(ringOf(machine)).toBeUndefined();
        const tip = Math.max(...machine.filter(([name]) => name === 'lineTo').map(([, args]) => args[0] as number));
        expect(Math.floor(tip / LAYOUT_TILE_PX)).toBe(5);
    });

    it('draws no arrow on a selected inserter where the arrows are off, and still its ring', () => {
        const off = { ...DEFAULT_LOOK, inserters: { ...DEFAULT_LOOK.inserters, drops: false } };
        for (const keys of [[entityKey(2)], [entityKey(1), entityKey(2)]]) {
            const { calls } = paint(off, (context, options) => paintSelectedEnds(context, scene, new Set(keys), at(1), options));
            expect(calls.filter(([name]) => name === 'arc')).not.toEqual([]);
            expect(calls.filter(([name]) => name === 'closePath')).toEqual([]);
        }
    });

    it('shows an item on each stretch of a lane that holds one, however short, and on none that holds nothing', () => {
        const ore: BeltLanes = [{ items: [{ name: 'iron-ore', quality: 'normal' }] }, { items: [] }];
        // an underground end by itself, one curve by itself, one straight tile with an arrow by itself, and a longer belt
        const pieces = [
            { ...piece(1, 0.5, 0.5, 4, 1, { kind: 'underground', end: 'input' }), lanes: ore },
            { ...piece(2, 0.5, 3.5, 4, 2, { shape: 'left' }), lanes: ore },
            { ...piece(3, 1.5, 7.5, 4, 3), lanes: ore },
            ...Array.from({ length: 12 }, (_, index) => ({ ...piece(10 + index, index + 0.5, 11.5, 4, 10), lanes: ore })),
        ];
        const drawn = (row: number, answers?: RoutePaintOptions['answers']) => {
            const context = recordingContext();
            paintRouteScene(context, routeSceneOf({ pieces: pieces.map(it => answers === undefined ? it : { ...it, lanes: undefined }), lines: [] }), { camera: at(1), ...VIEW }, { icon: icons, answers });
            return context.calls.filter(([name, args]) => name === 'drawImage' && Math.floor(((args[2] as number) + (args[4] as number) / 2) / LAYOUT_TILE_PX) === row).length;
        };
        expect([0, 3, 7].map(row => drawn(row))).toEqual([1, 1, 1]);
        expect(drawn(11)).toBeGreaterThan(3);
        // what an answer says of the whole belt stands on the same tiles
        const answers = new Map([1, 2, 3].map(line => [line, { lanes: [{ name: 'iron-ore' }, null] as const }]));
        expect([0, 3, 7, 11].map(row => drawn(row, answers))).toEqual([1, 1, 1, 0]);
    });

    it('marks the side of a splitter that goes first', () => {
        const triangles = (more: object) => {
            const context = recordingContext();
            paintRouteScene(context, entitySceneOf({ entities: [{ entity_number: 1, name: 'splitter', position: { x: 1.5, y: 2 }, direction: 4, ...more }] }), { camera: at(1), ...VIEW });
            return context.calls.filter(([name, args]) => name === 'set:fillStyle' && args[0] === '#cad3da').length > 0 ? context.calls.filter(([name]) => name === 'closePath').length : 0;
        };
        const plain = triangles({});
        expect(triangles({ output_priority: 'left' }) - plain).toBe(1);
        expect(triangles({ input_priority: 'right', output_priority: 'left' }) - plain).toBe(2);
    });
});

describe('the locator', () => {
    const scene = routeSceneOf({ pieces: [piece(1, 0.5, 0.5, 4, 1), piece(2, 99.5, 49.5, 4, 2)], lines: [{ first: 1, place: 1 }, { first: 2, place: 2 }] });
    const make = (width: number, height: number) => ({ canvas: { width, height } as HTMLCanvasElement, context: recordingContext() });

    it('is drawn compact, at most 88 by 56 pixels, for a phone, and kept apart from the full one', () => {
        const compact = routeLocatorOf(scene, make, true)!;
        expect(routeLocatorOf(scene, make, true)).toBe(compact);
        expect(compact.width).toBeLessThanOrEqual(88);
        expect(compact.height).toBeLessThanOrEqual(56);
        expect(routeLocatorOf(scene, make)!.width).toBeGreaterThan(88);
    });

    it('is drawn once per scene, about 150 by 100 pixels', () => {
        const locator = routeLocatorOf(scene, make)!;
        expect(routeLocatorOf(scene, make)).toBe(locator);
        expect(locator.width).toBeLessThanOrEqual(150);
        expect(locator.height).toBeLessThanOrEqual(100);
    });

    it('shows the viewport rectangle only while the view is cropped', () => {
        const locator = routeLocatorOf(scene, make)!;
        const fit = routeFitOf(scene.bounds, VIEW)!;
        expect(locatorViewportOf(scene, locator, fit.camera, VIEW)).toBeNull();
        const rect = locatorViewportOf(scene, locator, at(2), VIEW)!;
        expect(rect.width).toBeLessThan(locator.width);
    });
});

describe('a 12,000-entity paste of 640 belts', () => {
    const big = largeRouteScene();

    it('indexes it and paints the fit without a stack overflow or a pass over every pair', () => {
        expect(big.entities).toBeGreaterThanOrEqual(12_000);
        expect(big.lines).toHaveLength(640);
        const start = performance.now();
        const scene = routeSceneOf({ pieces: big.pieces, lines: big.lines, layout: big.layout });
        const fit = routeFitOf(scene.bounds, { width: 1320, height: 500 })!;
        const context = recordingContext();
        const stats = paintRouteScene(context, scene, { camera: fit.camera, width: 1320, height: 500 }, {});
        const elapsed = performance.now() - start;
        // a generous ceiling: the budget is 150 ms on a desktop, and a shared test host is slower
        expect(elapsed).toBeLessThan(3000);
        expect(fit.min_zoom).toBeLessThanOrEqual(fit.camera.zoom * 0.5);
        expect(routeLodOf(fit.camera.zoom * LAYOUT_TILE_PX)).toBe('overview');
        // the overview writes no text and draws each item at most once
        expect(context.calls.filter(([name]) => name === 'fillText')).toEqual([]);
        expect(stats.visited).toBeLessThanOrEqual(scene.items.length);
        // zoomed in, only the cells in view are read
        const near = paintRouteScene(recordingContext(), scene, { camera: at(1), width: 1320, height: 500 }, {});
        expect(near.cells).toBeLessThan(40);
        expect(near.visited).toBeLessThan(scene.items.length / 10);
        const subjects = routeSubjectsOf(scene, 'questions');
        expect(subjects.filter(subject => subject.kind === 'belt')).toHaveLength(640);
    });
});
