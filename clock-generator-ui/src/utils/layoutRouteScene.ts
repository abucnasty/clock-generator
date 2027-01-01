import type { BeltLanes, GroundInserter, LayoutRoutePiece } from 'clock-generator/browser';
import type { ItemRef } from 'clock-generator/light';
import type { Layout, LayoutBox, LayoutInserter, LayoutNotClocked, NO_ROW_STATUS } from './layoutOf';

/** The side of one cell of the spatial index, in tiles */
export const ROUTE_GRID_TILES = 16;

/** A rectangle of the game, in tiles; x grows to the east and y to the south */
export interface TileRect { min_x: number; min_y: number; max_x: number; max_y: number }

/** A piece of the belt network as the scene draws it: the import's route piece, or a reached piece where there is no route */
export type RoutePiece = Pick<LayoutRoutePiece, 'entity_number' | 'line' | 'kind' | 'x' | 'y' | 'width' | 'height' | 'direction'>
    & Partial<Pick<LayoutRoutePiece, 'name' | 'shape' | 'end' | 'partner' | 'inputs' | 'outputs' | 'reached'>>
    /** What can be on its two lanes; absent where nothing is known of the single tile */
    & { lanes?: BeltLanes; /** A splitter: the side that goes first, looking the way it runs */ priority?: { input?: 'left' | 'right'; output?: 'left' | 'right' } };

/** What the picture says of an entity whatever its kind */
export interface SceneMarks {
    /** Its values that the user set over the calculated ones: it gets the mark of an override, and those that are shown their colour */
    overridden?: readonly ('speed' | 'productivity' | 'other')[];
    /** A warning or a note about it stands beside the picture */
    sign?: 'warning' | 'note';
}

/** An inserter, with what is known of it beyond its place */
export type SceneInserter = LayoutInserter & {
    /** Its prototype, whose arm is drawn */
    name?: string;
    /** The items its filters name; `excludes`: it takes all others. `not_known`: a circuit sets them, or a row is none that the import reads, so it can take more, or less; `items` can be empty then */
    filters?: { items: readonly ItemRef[]; excludes?: boolean; not_known?: true };
    /** How many items its hand takes */
    hand?: number;
};

/**
 * A box of the scene: a machine, drill or chest of the lists, or a machine that is not clocked or a drill that is left out.
 * A picture of a blueprint's own entities also has beacons, and boxes for what the import does not read (`other`)
 */
export interface SceneBox {
    /** The picture key: "machine:3", "drill:1", "chest:2", "not-clocked:<entity number>", "left-out-drill:<entity number>" */
    key: string;
    /** A drill that is left out is of the kind of a machine that is not clocked: `no_row` tells them apart */
    kind: LayoutBox['kind'] | 'not-clocked' | 'beacon' | 'other';
    no_row?: keyof typeof NO_ROW_STATUS;
    id: number;
    name: string;
    x: number;
    y: number;
    width: number;
    height: number;
    /** The number of its section or region, where the picture tints it */
    tint?: number;
    /** The picture in its footprint: a machine's or drill's prototype, a chest's type */
    icon?: string;
    /** The small picture at its lower right: a machine's recipe or a drill's ore, with its quality */
    corner?: { name: string; quality?: string; recipe: boolean };
    /** Why a machine that is not clocked or a drill that is left out has no row */
    words?: string;
    quality?: string;
    /** Its module slots in their order, null where one is empty */
    modules?: readonly (ItemRef | null)[];
    /** Items per second of its product; `most`: what it can make at most */
    rate?: { value: number; most?: boolean };
    speed?: number;
    /** In percent */
    productivity?: number;
    /** A beacon: the picture keys of all entities in its supply area, also those that take nothing from it */
    reaches?: readonly string[];
}

/** The pictures of a box of the lists, by its picture key, as the owner names them; of an inserter its prototype, as `icon` */
export type ScenePictures = ReadonlyMap<string, Pick<SceneBox, 'icon' | 'corner'>>;

/** One thing the index holds, with the tiles it covers */
export type SceneItem = SceneMarks & (
    | { kind: 'piece'; key: string; rect: TileRect; piece: RoutePiece }
    | { kind: 'box'; key: string; rect: TileRect; box: SceneBox }
    | { kind: 'inserter'; key: string; rect: TileRect; inserter: SceneInserter; tint?: number }
    | { kind: 'ground'; key: string; rect: TileRect; ground: GroundInserter });

/** A uniform grid of cells `ROUTE_GRID_TILES` tiles on a side, each listing the items (by index) that reach into it */
interface RouteGrid {
    cells: Map<number, number[]>;
    /** The query that last saw each item, so an item across several cells is returned once */
    seen: Uint32Array;
    query: number;
}

/** At-target rate of a belt line in physical lane order (`[lane 1, lane 2]`), or a combined belt total when the split is undecided. */
export interface BeltSceneRate {
    readonly lanes: readonly [number | null, number | null];
    readonly total: number | null;
    readonly scope: 'whole' | 'per_copy';
    readonly lane_scopes: readonly ['whole' | 'per_copy', 'whole' | 'per_copy'];
}

/** A line of the paste by the number the picture prints for it */
export interface SceneLine {
    first: number;
    place: number;
    /** How many items a stack on lane 1 and on lane 2 has, null where it is not known */
    stacks?: readonly [number | null, number | null];
    /** At-target rates of this belt line: `null` when rates are active and unknown (dash), `undefined` when off or not settled */
    rates?: BeltSceneRate | null;
}

/** An underground entrance and its exit, some tiles apart */
export interface UndergroundLink { from: RoutePiece; to: RoutePiece; rect: TileRect }

/** The whole paste, ready to draw: built once per paste, read by every paint and query */
export interface RouteScene {
    pieces: RoutePiece[];
    boxes: SceneBox[];
    inserters: SceneInserter[];
    /** Inserters that pick up from or drop on the ground */
    ground_inserters: GroundInserter[];
    /** Everything above, in the order a paint draws it: boxes, then pieces, then inserters and ground inserters */
    items: SceneItem[];
    by_key: ReadonlyMap<string, SceneItem>;
    by_entity: ReadonlyMap<number, RoutePiece>;
    /** The pieces of each line by its first piece, by entity number */
    by_line: ReadonlyMap<number, RoutePiece[]>;
    lines: ReadonlyMap<number, SceneLine>;
    /** The underground belts with tiles between their ends */
    links: readonly UndergroundLink[];
    /** The unpaired output entrances that are placed */
    entrances: readonly RoutePiece[];
    /** The place of each drill, by its id in the lists */
    drill_places: ReadonlyMap<number, number>;
    bounds: TileRect | null;
    index: RouteGrid;
}

/** A reached piece as the layout lines give it, where the import gives no route */
interface LinePiece { entity_number: number; x: number; y: number; direction: number; shape: 'straight' | 'left' | 'right' | null }

export interface RouteSceneInput {
    /** The whole paste's route pieces; where the import gives none, each line's reached pieces are drawn */
    pieces?: readonly RoutePiece[];
    lines: readonly (SceneLine & { pieces?: readonly LinePiece[] })[];
    entrances?: readonly number[];
    layout?: Pick<Layout, 'boxes' | 'inserters' | 'not_clocked'> & Partial<Pick<Layout, 'ground_inserters' | 'left_out_drills'>>;
    pictures?: ScenePictures;
    /** The section or region of each entity by its picture key */
    tints?: ReadonlyMap<string, number> | null;
    drills?: readonly { place: number; drill: number | null }[];
}

const placed = (thing: { x: number; y: number }) => Number.isFinite(thing.x) && Number.isFinite(thing.y);
export const footprintOf = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }): TileRect =>
    ({ min_x: x - width / 2, min_y: y - height / 2, max_x: x + width / 2, max_y: y + height / 2 });

/** The key of a cell; a cell index stays well inside 2^20 either way for any paste the game can hold */
const cellKey = (cx: number, cy: number) => (cx + 0x80000) * 0x100000 + (cy + 0x80000);
const cellOf = (tile: number) => Math.floor(tile / ROUTE_GRID_TILES);

function gridOf(items: readonly SceneItem[]): RouteGrid {
    const cells = new Map<number, number[]>();
    items.forEach((item, index) => {
        // an edge that lies exactly on a cell's border belongs to the cell before it
        const x0 = cellOf(item.rect.min_x), x1 = cellOf(item.rect.max_x - 1e-9), y0 = cellOf(item.rect.min_y), y1 = cellOf(item.rect.max_y - 1e-9);
        for (let cx = x0; cx <= Math.max(x0, x1); cx++) {
            for (let cy = y0; cy <= Math.max(y0, y1); cy++) {
                const key = cellKey(cx, cy);
                const cell = cells.get(key);
                if (cell === undefined) cells.set(key, [index]);
                else cell.push(index);
            }
        }
    });
    return { cells, seen: new Uint32Array(items.length), query: 0 };
}

const boxOf = (box: LayoutBox, tints: ReadonlyMap<string, number> | null | undefined, pictures: ScenePictures | undefined): SceneBox => {
    const key = `${box.kind}:${box.id}`;
    const tint = tints?.get(key);
    const picture = pictures?.get(key);
    return { key, kind: box.kind, id: box.id, name: box.name, x: box.x, y: box.y, width: box.width, height: box.height, ...(tint === undefined ? {} : { tint }),
        icon: picture?.icon ?? box.name, ...(picture?.corner === undefined ? {} : { corner: picture.corner }) };
};

const noRowBoxOf = (no_row: keyof typeof NO_ROW_STATUS) => (box: LayoutNotClocked): SceneBox => ({
    key: `${no_row === 'drill' ? 'left-out-drill' : 'not-clocked'}:${box.entity_number}`, kind: 'not-clocked', no_row, id: box.number,
    name: box.name, x: box.x, y: box.y, width: box.width, height: box.height, icon: box.name, words: box.words,
});

/**
 * The scene of a whole paste: its route pieces (or, without them, the reached pieces of its lines), its boxes and inserters,
 * each line's pieces and the spatial index over all of them. One pass over each list; nothing compares every pair.
 */
export function routeSceneOf({ pieces, lines, entrances = [], layout, tints, drills = [], pictures }: RouteSceneInput): RouteScene {
    const routed: RoutePiece[] = pieces !== undefined
        ? pieces.filter(placed)
        : lines.flatMap(line => (line.pieces ?? []).filter(placed).map((it): RoutePiece => ({
            entity_number: it.entity_number, line: line.first, kind: 'belt', x: it.x, y: it.y, width: 1, height: 1, direction: it.direction,
            ...(it.shape === null ? {} : { shape: it.shape }), reached: true,
        })));
    const boxes = [
        ...(layout?.boxes ?? []).filter(placed).map(box => boxOf(box, tints, pictures)),
        ...(layout?.not_clocked ?? []).filter(placed).map(noRowBoxOf('machine')),
        ...(layout?.left_out_drills ?? []).filter(placed).map(noRowBoxOf('drill')),
    ];
    const inserters = (layout?.inserters ?? []).filter(placed).map((it): SceneInserter => {
        const name = pictures?.get(`inserter:${it.id}`)?.icon;
        return name === undefined ? it : { ...it, name };
    });
    const ground_inserters = (layout?.ground_inserters ?? []).filter(it => placed(it.position));
    const items: SceneItem[] = [
        ...boxes.map((box): SceneItem => ({ kind: 'box', key: box.key, rect: footprintOf(box), box })),
        ...routed.map((it): SceneItem => ({ kind: 'piece', key: `piece:${it.entity_number}`, rect: footprintOf(it), piece: it })),
        ...inserters.map((it): SceneItem => {
            const tint = tints?.get(`inserter:${it.id}`);
            return { kind: 'inserter', key: `inserter:${it.id}`, rect: footprintOf({ x: it.x, y: it.y, width: 1, height: 1 }), inserter: it, ...(tint === undefined ? {} : { tint }) };
        }),
        ...ground_inserters.map((it): SceneItem => ({ kind: 'ground', key: `ground:${it.entity_number}`, rect: footprintOf({ ...it.position, width: 1, height: 1 }), ground: it })),
    ];
    const drill_places = new Map<number, number>();
    for (const drill of drills) if (drill.drill !== null) drill_places.set(drill.drill, drill.place);
    return sceneOfItems(items, { lines, entrances, drill_places });
}

/** The scene of these items, in the order they are drawn: each line's pieces, the bounds and the spatial index over all of them */
export function sceneOfItems(items: SceneItem[], { lines, entrances = [], drill_places = new Map() }: { lines: readonly SceneLine[]; entrances?: readonly number[]; drill_places?: ReadonlyMap<number, number> }): RouteScene {
    const pieces = items.flatMap(item => item.kind === 'piece' ? [item.piece] : []);
    const by_entity = new Map<number, RoutePiece>();
    const by_line = new Map<number, RoutePiece[]>();
    for (const it of pieces) {
        by_entity.set(it.entity_number, it);
        const list = by_line.get(it.line);
        if (list === undefined) by_line.set(it.line, [it]);
        else list.push(it);
    }
    for (const list of by_line.values()) list.sort((a, b) => a.entity_number - b.entity_number);
    let bounds: TileRect | null = null;
    for (const { rect } of items) {
        if (bounds === null) bounds = { ...rect };
        else {
            if (rect.min_x < bounds.min_x) bounds.min_x = rect.min_x;
            if (rect.min_y < bounds.min_y) bounds.min_y = rect.min_y;
            if (rect.max_x > bounds.max_x) bounds.max_x = rect.max_x;
            if (rect.max_y > bounds.max_y) bounds.max_y = rect.max_y;
        }
    }
    return {
        pieces, boxes: items.flatMap(item => item.kind === 'box' ? [item.box] : []), inserters: items.flatMap(item => item.kind === 'inserter' ? [item.inserter] : []),
        ground_inserters: items.flatMap(item => item.kind === 'ground' ? [item.ground] : []), items, by_key: new Map(items.map(item => [item.key, item])), by_entity, by_line,
        lines: new Map(lines.map(({ first, place, stacks, rates }) => [
            first,
            { first, place, ...(stacks === undefined ? {} : { stacks }), ...(rates === undefined ? {} : { rates }) },
        ])),
        links: pieces.flatMap(from => {
            const to = from.kind === 'underground' && from.end === 'input' && from.partner !== undefined ? by_entity.get(from.partner) : undefined;
            if (to === undefined || Math.hypot(to.x - from.x, to.y - from.y) < 1.5) return [];
            return [{ from, to, rect: { min_x: Math.min(from.x, to.x) - 0.5, min_y: Math.min(from.y, to.y) - 0.5, max_x: Math.max(from.x, to.x) + 0.5, max_y: Math.max(from.y, to.y) + 0.5 } }];
        }),
        entrances: entrances.flatMap(number => by_entity.get(number) ?? []),
        drill_places, bounds, index: gridOf(items),
    };
}

/** The items that reach into `rect`, each once, in the scene's drawing order, and how many cells were read */
export function queryRouteScene(scene: RouteScene, wanted: TileRect): { items: SceneItem[]; cells: number } {
    const { index, bounds } = scene;
    // only the cells of the build are read, however far the view reaches past it
    if (bounds === null || wanted.max_x < bounds.min_x || wanted.min_x > bounds.max_x || wanted.max_y < bounds.min_y || wanted.min_y > bounds.max_y) return { items: [], cells: 0 };
    const rect = { min_x: Math.max(wanted.min_x, bounds.min_x), min_y: Math.max(wanted.min_y, bounds.min_y), max_x: Math.min(wanted.max_x, bounds.max_x), max_y: Math.min(wanted.max_y, bounds.max_y) };
    index.query = index.query === 0xffffffff ? 1 : index.query + 1;
    if (index.query === 1) index.seen.fill(0);
    const found: number[] = [];
    let cells = 0;
    for (let cx = cellOf(rect.min_x); cx <= cellOf(rect.max_x); cx++) {
        for (let cy = cellOf(rect.min_y); cy <= cellOf(rect.max_y); cy++) {
            const cell = index.cells.get(cellKey(cx, cy));
            if (cell === undefined) continue;
            cells++;
            for (const at of cell) {
                if (index.seen[at] === index.query) continue;
                index.seen[at] = index.query;
                const { rect: item } = scene.items[at];
                if (item.max_x < rect.min_x || item.min_x > rect.max_x || item.max_y < rect.min_y || item.min_y > rect.max_y) continue;
                found.push(at);
            }
        }
    }
    found.sort((a, b) => a - b);
    return { items: found.map(at => scene.items[at]), cells };
}

/** The pieces of the line whose first piece is `first`, by entity number: a splitter beside it is a line of its own */
export const stretchOf = (scene: RouteScene, first: number): readonly RoutePiece[] => scene.by_line.get(first) ?? [];

/**
 * The dotted links of a line's underground pairs: from each entrance to its partner, only where the partner is known and
 * placed. An unpaired entrance has none.
 */
export function undergroundLinksOf(scene: RouteScene, first: number): { from: { x: number; y: number }; to: { x: number; y: number } }[] {
    return stretchOf(scene, first).flatMap(it => {
        if (it.kind !== 'underground' || it.end !== 'input' || it.partner === undefined) return [];
        const partner = scene.by_entity.get(it.partner);
        return partner === undefined ? [] : [{ from: { x: it.x, y: it.y }, to: { x: partner.x, y: partner.y } }];
    });
}


/**
 * The tiles of each unit, by the number `unitOf` gives an entity's picture key: the extent of its boxes (each its longer side
 * both ways) and inserters. One pass over the scene; an entity of no unit is left out.
 */
export function unitExtentsOf(scene: RouteScene, unitOf: (key: string) => number | undefined): Map<number, TileRect> {
    const extents = new Map<number, TileRect>();
    const grow = (unit: number | undefined, rect: TileRect) => {
        if (unit === undefined) return;
        const extent = extents.get(unit);
        if (extent === undefined) { extents.set(unit, { ...rect }); return; }
        extent.min_x = Math.min(extent.min_x, rect.min_x);
        extent.min_y = Math.min(extent.min_y, rect.min_y);
        extent.max_x = Math.max(extent.max_x, rect.max_x);
        extent.max_y = Math.max(extent.max_y, rect.max_y);
    };
    for (const box of scene.boxes) {
        if (box.kind === 'not-clocked') continue;
        const side = Math.max(box.width, box.height);
        grow(unitOf(box.key), footprintOf({ x: box.x, y: box.y, width: side, height: side }));
    }
    for (const it of scene.inserters) grow(unitOf(`inserter:${it.id}`), footprintOf({ x: it.x, y: it.y, width: 1, height: 1 }));
    return extents;
}
