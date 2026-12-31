import type { EditData } from 'clock-generator/light';
import { queryRouteScene, type RoutePiece, type RouteScene } from '@/utils/layoutRouteScene';
import { entityKindOf } from '@/utils/layoutSizes';
import { stepped, turned, type DragStep, type Tile, type Way } from './dragWay';

/** What a drag places on one tile. `over` has the belts that stand there, which it turns or takes the place of. */
export interface DrawnPiece {
    kind: 'belt' | 'input' | 'output';
    tile: Tile;
    way: Way;
    from: Way | null;
    over: readonly number[];
}

/** Why a drag cannot go on, and the tiles from there to its end. What comes before is drawn all the same. */
export interface Trouble { reason: string; tiles: readonly Tile[] }

export interface BeltPlan { pieces: readonly DrawnPiece[]; trouble: Trouble | null }

/** The underground belt that a belt goes down with: its name, and how far away its other end can be */
export interface Underground { name: string; reach: number }

export const keyOf = ({ x, y }: Tile) => `${x},${y}`;
export const rectOf = ({ x, y }: Tile) => ({ min_x: x, min_y: y, max_x: x + 1, max_y: y + 1 });

/** The items on a tile. Those that only touch its edge are not on it. */
export const itemsOn = (scene: RouteScene, { x, y }: Tile) => queryRouteScene(scene, { min_x: x + 0.01, min_y: y + 0.01, max_x: x + 0.99, max_y: y + 0.99 }).items;

/** The underground belt of the speed of a belt; null where the game data has none */
export function undergroundOf(belt: string, data: EditData): Underground | null {
    const speed = data[belt]?.belt_speed;
    const found = Object.entries(data).find(([name, { type, belt_speed }]) => type === 'underground-belt' && belt_speed === speed && entityKindOf(name) === 'underground');
    return found?.[1].max_distance === undefined ? null : { name: found[0], reach: found[1].max_distance };
}

/** The nearest underground belt of a name on the line from a tile, which is the one that the game joins with an end there; null where none is in reach */
export function nextUnderground(scene: RouteScene, from: Tile, way: Way, { name, reach }: Underground): { piece: RoutePiece; far: number } | null {
    for (let far = 1; far <= reach; far++) {
        for (const item of itemsOn(scene, stepped(from, way, far))) {
            if (item.kind === 'piece' && item.piece.name === name && (item.piece.direction - way) % 8 === 0) return { piece: item.piece, far };
        }
    }
    return null;
}

/** The way of the underground belt that has these tiles, the ends of a new one or a single end, between its own two ends; null where none has */
export function wayAround(scene: RouteScene, from: Tile, to: Tile, way: Way, underground: Underground): Way | null {
    const [before, after] = [nextUnderground(scene, from, turned(way, 2), underground), nextUnderground(scene, to, way, underground)];
    if (before === null || after === null || before.piece.direction !== after.piece.direction) return null;
    const [entrance, exit] = before.piece.direction === way ? [before, after] : [after, before];
    if (entrance.piece.end !== 'input' || exit.piece.end !== 'output') return null;
    const far = before.far + after.far + Math.abs(to.x - from.x) + Math.abs(to.y - from.y);
    return far <= underground.reach ? before.piece.direction as Way : null;
}

const IN_THE_WAY = 'Something stands in the way. Drag on past it, and the belt goes below it.';
const NO_ROOM = 'The belt needs one straight tile before and after what it goes below.';
const OTHER_UNDERGROUND = 'Another underground belt is on this line, and the two would join each other.';

/**
 * What a drag of a belt places. A belt that runs along the drag is joined, and one that it ends on is run into. The drag goes
 * below everything else that is in its way, also a belt across it. `taken` are tiles where nothing can stand.
 */
export function planBelt(steps: readonly DragStep[], scene: RouteScene, underground: Underground | null, taken: ReadonlySet<string> = new Set()): BeltPlan {
    const pieces: DrawnPiece[] = [];
    /** The way of each tile that the drag itself has a belt on, null under an end of an underground belt */
    const own = new Map<string, Way | null>();
    const last = steps.length - 1;

    /** The belts that a piece on this step stands in place of; null where nothing can stand */
    const roomAt = (index: number): number[] | null => {
        const { tile, way, from } = steps[index];
        const on_drag = own.get(keyOf(tile));
        if (on_drag === null || taken.has(keyOf(tile))) return null;
        const isAcross = (other: number) => (other - way) % 8 !== 0;
        // a belt is turned where the drag begins and where it turns
        const turns = from === null || from !== way;
        if (on_drag !== undefined && !turns && isAcross(on_drag)) return null;
        const there = itemsOn(scene, tile);
        if (!there.every(item => item.kind === 'piece' && item.piece.kind === 'belt' && (turns || !isAcross(item.piece.direction)))) return null;
        return there.flatMap(item => item.kind === 'piece' ? [item.piece.entity_number] : []);
    };
    const place = (kind: DrawnPiece['kind'], index: number, over: readonly number[]) => {
        const { tile, way, from } = steps[index];
        pieces.push({ kind, tile, way, from, over });
        own.set(keyOf(tile), kind === 'belt' ? way : null);
    };
    /** Whether the drag runs into what stands at its end, or comes out of what stands at its start */
    const connects = (index: number): boolean => {
        const { tile, way, from } = steps[index];
        if (last === 0 || taken.has(keyOf(tile))) return false;
        const run = from ?? way;
        const own_way = own.get(keyOf(tile));
        if (index === last && own_way !== undefined) return own_way !== null && (own_way - run) % 8 !== 0;
        return itemsOn(scene, tile).some(item => item.kind === 'piece' && (item.piece.kind === 'belt' ? index === last && (item.piece.direction - run) % 8 !== 0
            : item.piece.direction === run && (item.piece.end === undefined || item.piece.end === (index === last ? 'input' : 'output'))));
    };

    let at = 0;
    if (last > 0 && steps[1].from === steps[0].way && connects(0)) at = 1;
    for (; at <= last; at++) {
        if (at === last && at > 0 && steps[at].from === steps[at].way && connects(at)) break;
        const over = roomAt(at);
        if (over !== null) {
            place('belt', at, over);
            continue;
        }
        const stop = (reason: string): BeltPlan => ({ pieces, trouble: { reason, tiles: steps.slice(at).map(({ tile }) => tile) } });
        const { way } = steps[at];
        const isStraight = (index: number) => steps[index].way === way && (steps[index].from ?? way) === way;
        const before = pieces.at(-1);
        if (at === 0) return stop('Something else stands there.');
        if (at === last) return stop(IN_THE_WAY);
        if (underground === null) return stop('Something stands in the way, and this belt has no underground belt.');
        // a belt that turns where it goes down would come in from the side
        const entrance = at - 1;
        if (before?.kind !== 'belt' || !isStraight(entrance) || !isStraight(at) || before.over.some(number => (scene.by_entity.get(number)!.direction - way) % 8 !== 0)) return stop(NO_ROOM);
        let exit: number | null = null;
        let to = at;
        for (; to <= last && isStraight(to) && to - entrance <= underground.reach; to++) {
            if (roomAt(to) === null) continue;
            exit = to;
            // the next thing in the way would need an entrance where this exit is
            if (to === last || roomAt(to + 1) !== null || (to + 1 === last && connects(last))) break;
        }
        if (exit === null) {
            if (to > last) return stop(IN_THE_WAY);
            return stop(isStraight(to) ? `No exit in reach. The other end of this underground belt can be ${underground.reach} tiles away at most.` : NO_ROOM);
        }
        const [from, end] = [steps[entrance].tile, steps[exit].tile];
        const next = nextUnderground(scene, from, way, underground);
        if ((next !== null && next.far < exit - entrance) || wayAround(scene, from, end, way, underground) !== null) return stop(OTHER_UNDERGROUND);
        pieces.pop();
        place('input', entrance, before.over);
        place('output', exit, roomAt(exit)!);
        at = exit;
    }
    return { pieces, trouble: null };
}
