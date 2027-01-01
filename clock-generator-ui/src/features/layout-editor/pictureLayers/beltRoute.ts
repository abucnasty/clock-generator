import { sameItem } from 'clock-generator/light';
import { laneTracksOf, type PieceTrack } from '@/utils/layoutBeltArt';
import { inserterEndsOf } from '@/utils/layoutEntityArt';
import type { Point } from '@/utils/layoutPainter';
import { footprintOf, queryRouteScene, type RoutePiece, type RouteScene, type SceneInserter, type SceneItem, type TileRect, type UndergroundLink } from '@/utils/layoutRouteScene';
import type { EditorEntity, EntityOf } from '../model/entities';
import type { BuildFacts } from '../model/facts';
import { itemWayOf } from '../model/itemWay';

export type Lane = 1 | 2;

/** A belt or one of its lanes, and what stands at it */
export interface BeltTraceRoute {
    pieces: readonly RoutePiece[];
    links: readonly UndergroundLink[];
    /** The splitters and loaders that it runs into or comes from */
    gates: readonly TileRect[];
    /** The inserters that use it, and the machines and chests at their other ends */
    beside_certain: readonly TileRect[];
    /** Those of them that may use the other lane instead, or nothing of this belt */
    beside_uncertain: readonly TileRect[];
    /** Where one lane ends because it runs into a belt from the side */
    stops: readonly Point[];
    /** Null for the whole belt */
    lane: Lane | null;
    /** In words, for one lane */
    summary: string;
}

/** Tells one belt from another: its number, or its stretch where it has none */
export function beltKeyOf(scene: RouteScene, { id, entity_number }: EntityOf<'belt'>): string {
    return id !== null ? `belt:${id}` : `line:${scene.by_entity.get(entity_number)?.line ?? entity_number}`;
}

/** A place on a track, `t` from 0 to 1, and the way that the items travel there */
export function trackPointAt({ from, to, via = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 } }: PieceTrack, t: number): Point & { dx: number; dy: number } {
    const u = 1 - t;
    return {
        x: u * u * from.x + 2 * u * t * via.x + t * t * to.x,
        y: u * u * from.y + 2 * u * t * via.y + t * t * to.y,
        dx: 2 * u * (via.x - from.x) + 2 * t * (to.x - via.x),
        dy: 2 * u * (via.y - from.y) + 2 * t * (to.y - via.y),
    };
}

/** At fewer pixels for each tile a click does not say which lane it means: half a belt is then less than 6 pixels wide */
export const LANE_CLICK_TILE_PX = 12;

/** The lane of a belt or an underground end that is nearest to a point; null on its centre line, and for a splitter or a loader */
export function beltLaneAt(piece: RoutePiece, point: Point): Lane | null {
    if (piece.kind !== 'belt' && piece.kind !== 'underground') return null;
    const [first, second] = laneTracksOf(piece).map(track => Math.min(...Array.from({ length: 9 }, (_, step) => {
        const { x, y } = trackPointAt(track, step / 8);
        return Math.hypot(x - point.x, y - point.y);
    })));
    return Math.abs(first - second) < 0.04 ? null : first < second ? 1 : 2;
}

/** Whether a piece runs from the side into a straight belt or an underground end, where its items change lanes. Mirrors the edges of the import's `world.ts`. */
function isSideFeedEdge(from: RoutePiece, to: RoutePiece): boolean {
    if (from.kind === 'splitter' || to.kind === 'splitter' || to.kind === 'loader') return false;
    if (from.kind === 'underground' && from.end === 'input') return false;
    if (to.kind === 'belt' && (to.shape === 'left' || to.shape === 'right')) return false;
    return (from.direction - to.direction) % 8 !== 0;
}

/** The pieces that a lane keeps its number on, from one piece in both directions, and the side feed where it ends. A belt that joins from the side ends nothing here */
function stretchWithoutSideFeeds(pieces: readonly RoutePiece[], start: number): Pick<BeltTraceRoute, 'pieces' | 'stops'> {
    const by_number = new Map(pieces.map(piece => [piece.entity_number, piece]));
    const reached = new Set<number>();
    const stops = new Map<string, Point>();
    const pending = [start];
    for (let number = pending.pop(); number !== undefined; number = pending.pop()) {
        const piece = by_number.get(number);
        if (piece === undefined || reached.has(number)) continue;
        reached.add(number);
        if (piece.partner !== undefined) pending.push(piece.partner);
        const edges = [...(piece.outputs ?? []).map(next => [piece, by_number.get(next)]), ...(piece.inputs ?? []).map(before => [by_number.get(before), piece])];
        for (const [from, to] of edges) {
            if (from === undefined || to === undefined) continue;
            if (isSideFeedEdge(from, to)) {
                if (from === piece) stops.set(`${from.entity_number}:${to.entity_number}`, { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
            } else pending.push(from.entity_number, to.entity_number);
        }
    }
    return { pieces: pieces.filter(piece => reached.has(piece.entity_number)), stops: [...stops.values()] };
}

/** How an arm uses a lane: for certain, or perhaps the other lane or nothing instead. Null where it does not use it */
type LaneUse = 'certain' | 'uncertain' | null;

/** The belt piece, machine or chest at an arm's end: what holds the point, else what reaches into its tile, as a narrow vehicle does */
function standsAt(scene: RouteScene, { x, y }: Point): SceneItem | undefined {
    const within = (reach: number) => queryRouteScene(scene, { min_x: x - reach, min_y: y - reach, max_x: x + reach, max_y: y + reach }).items
        .filter(item => item.kind === 'piece' || (item.kind === 'box' && (item.box.kind === 'machine' || item.box.kind === 'chest'))).at(-1);
    return within(0) ?? within(0.49);
}

/** By what the piece under the pickup can have on its two lanes, and what the filters let through: filters that are not known make nothing certain */
function pickupUseOf({ lanes }: RoutePiece, lane: Lane, filters: SceneInserter['filters']): LaneUse {
    if (lanes === undefined) return 'uncertain';
    const [own, other] = [lanes[lane - 1], lanes[2 - lane]].map(({ items, not_known }) => {
        const takes = items.some(item => filters === undefined || filters.not_known === true || filters.items.some(named => sameItem(named, item)) !== (filters.excludes === true));
        return { takes, nothing: !takes && not_known !== true };
    });
    if (own.nothing) return null;
    return own.takes && other.nothing && filters?.not_known !== true ? 'certain' : 'uncertain';
}

/** The inserters that use a lane of these pieces, and the machines and chests at their other ends, each with whether that is certain */
function laneUsersOf(scene: RouteScene, pieces: readonly RoutePiece[], lane: Lane, drop_lanes: BuildFacts['drop_lanes']): Map<SceneItem, boolean> {
    const own = new Set(pieces.map(piece => piece.entity_number));
    const drop_of = new Map(drop_lanes.map(drop => [drop.inserter, drop]));
    const dropUseOf = (inserter: number, piece: number): LaneUse => {
        const drop = drop_of.get(inserter);
        if (drop === undefined || drop.piece !== piece || drop.line === null) return 'uncertain';
        // a splitter has the lines 3 and 4 on its right half
        return (drop.line - lane) % 2 === 0 ? 'certain' : null;
    };
    const users = new Map<SceneItem, boolean>();
    for (const item of scene.items) {
        const ends = item.kind === 'inserter' ? inserterEndsOf(item.inserter) : null;
        if (item.kind !== 'inserter' || ends === null) continue;
        const pickup = standsAt(scene, ends.pickup), drop = standsAt(scene, ends.drop);
        const add = (use: LaneUse, other_end: SceneItem | undefined) => {
            if (use === null) return;
            for (const user of other_end?.kind === 'box' ? [item, other_end] : [item]) users.set(user, users.get(user) === true || use === 'certain');
        };
        if (drop?.kind === 'piece' && own.has(drop.piece.entity_number)) add(dropUseOf(item.inserter.id, drop.piece.entity_number), pickup);
        if (pickup?.kind === 'piece' && own.has(pickup.piece.entity_number)) add(pickupUseOf(pickup.piece, lane, item.inserter.filters), drop);
    }
    return users;
}

function summaryOf(lane: Lane, users: ReadonlyMap<SceneItem, boolean>, stops: boolean): string {
    const countOf = (is: (item: SceneItem) => boolean, word: string) => {
        const count = [...users.keys()].filter(is).length;
        return `${count} ${word}${count === 1 ? '' : 's'}`;
    };
    return [
        `Lane ${lane}: ${countOf(item => item.kind === 'inserter', 'inserter')}`,
        countOf(item => item.kind === 'box' && item.box.kind === 'machine', 'machine'),
        ...([...users.values()].includes(false) ? ['Dashed outlines may not use this lane.'] : []),
        ...(stops ? ['Stopped at side feed.'] : []),
    ].join(' · ');
}

/**
 * The way of a whole belt, or of one lane of it from the piece that was chosen: the one source of the picture and the
 * settings. Who uses a lane comes from the picture and the last read alone, so an open question hides nothing. A lane ends
 * where its belt runs into another from the side. Drills are not in it, since the read does not say on which piece one drops.
 */
export function beltTraceRouteOf(scene: RouteScene, entities: readonly EditorEntity[], belt: EntityOf<'belt'>, lane: Lane | null, { drop_lanes }: Pick<BuildFacts, 'drop_lanes'>): BeltTraceRoute {
    const key = beltKeyOf(scene, belt);
    const whole = entities.flatMap(entity => entity.kind === 'belt' && beltKeyOf(scene, entity) === key ? scene.by_entity.get(entity.entity_number) ?? [] : []);
    const { pieces, stops } = lane === null ? { pieces: whole, stops: [] } : stretchWithoutSideFeeds(whole, belt.entity_number);
    const own = new Set(pieces.map(piece => piece.entity_number));
    const gates = new Set(pieces.flatMap(({ inputs = [], outputs = [] }) => [...inputs, ...outputs]).filter(entity_number => !own.has(entity_number)));
    const users = lane === null
        ? new Map(itemWayOf(entities, belt).flat().flatMap(({ kind, key: beside }) => kind === 'belt' ? [] : [[scene.by_key.get(beside)!, true] as const]).filter(([item]) => item !== undefined))
        : laneUsersOf(scene, pieces, lane, drop_lanes);
    const rectsOf = (certain: boolean) => [...users].flatMap(([{ rect }, is_certain]) => is_certain === certain ? [rect] : []);
    return {
        pieces, stops, lane,
        links: scene.links.filter(({ from }) => own.has(from.entity_number)),
        gates: [...gates].flatMap(entity_number => scene.by_entity.get(entity_number) ?? []).filter(({ kind }) => kind === 'splitter' || kind === 'loader').map(footprintOf),
        beside_certain: rectsOf(true), beside_uncertain: rectsOf(false),
        summary: lane === null ? '' : summaryOf(lane, users, stops.length > 0),
    };
}
