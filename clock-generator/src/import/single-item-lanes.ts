/** The belt lanes that carry single items: all that feeds them in the blueprint lays one item at a time */
import type { BeltConfig } from '../config';
import type { ResearchBase } from '../config/research-block';
import { laneStack } from '../config/research-values';
import type { FactorioData } from '../data/factorio-data-types';
import type { BlueprintEntityRead } from './blueprint-entities';
import { CARDINAL, PHYSICAL_LANES, compareText, laneKey, loaderDropLanes, loaderEndsOf, mergedOutlet, nextLanes, own, resultDropOf, stepFrom, walkBeltLane } from './flows-helpers';
import type { BuildGeometry } from './geometry-paths';
import type { BeltId } from './ids';
import type { ImportInputs, SingleItemLane } from './outcome';
import { tileOf, type BeltPiece, type BuildWorld, type Tile } from './world';

/**
 * The names of the entities that feed a lane of a belt line, by the line's first piece, where each surely lays single
 * items. Null where one can lay stacks, where a feeder may be missing from the blueprint, and where it shows none.
 */
export type SingleItemFeeders = (line: number, lane: 1 | 2) => readonly string[] | null;

/** An entity without game data may put stacks onto a belt this near: from the centre of a five-tile drill to the tile it drops on */
const UNKNOWN_FEEDER_REACH = 3;

interface Feeds { names: Set<string>; uncertain: boolean }

/** Reads the whole blueprint: a section of it no longer shows what the rest puts onto its lanes */
export function singleItemFeedersOf(world: BuildWorld, geometry: BuildGeometry, reads: ReadonlyMap<number, BlueprintEntityRead>, data: FactorioData): SingleItemFeeders {
    const feeds_at = new Map<string, Feeds>();
    const feed = (piece: BeltPiece, lanes: readonly number[], name: string | null) => {
        for (const lane of lanes) {
            const key = laneKey(piece.entity_number, lane);
            const feeds = feeds_at.get(key) ?? { names: new Set(), uncertain: false };
            if (name === null) feeds.uncertain = true;
            else feeds.names.add(name);
            feeds_at.set(key, feeds);
        }
    };

    for (const { inserter, drop, sink_candidates } of geometry.ends) {
        const { name, mirror } = world.entity(inserter)!;
        const single = sink_candidates.length === 1 && (own(data.inserter, name)?.max_belt_stack_size ?? 1) <= 1;
        for (const number of sink_candidates) {
            const piece = world.piece(number);
            if (piece === undefined) continue;
            const lane = world.laneOfDrop(drop, piece, mirror)?.line;
            feed(piece, lane === undefined ? PHYSICAL_LANES : [lane], single && lane !== undefined ? name : null);
        }
    }

    const unknown: Tile[] = [];
    for (const entity of world.entities) {
        const { name, prototype, direction } = entity;
        const drill = prototype === 'mining-drill' ? own(data['mining-drill'], name) : undefined;
        if (prototype === null || (prototype === 'mining-drill' && drill === undefined) || (prototype === 'inserter' && own(data.inserter, name) === undefined)) {
            unknown.push(tileOf(entity.position));
            continue;
        }
        const result = resultDropOf(entity, (drill ?? own(data.crafting_machine, name))?.vector_to_place_result);
        const receiver = result && world.piece(world.entityAt(tileOf(result))?.entity_number ?? 0);
        if (result && receiver) {
            const lane = world.laneOfDrop(result, receiver, false)?.line;
            // what the game does with a drop on the centre line is known for inserters only
            const certain = lane !== undefined && lane === world.laneOfDrop(result, receiver, true)?.line;
            feed(receiver, certain ? [lane] : PHYSICAL_LANES, certain && drill?.drops_full_belt_stacks !== true ? name : null);
        }
        if (!entity.placed || !CARDINAL.includes(direction) || (world.piece(entity.entity_number)?.end ?? reads.get(entity.entity_number)?.type) !== 'output') continue;
        const ends = loaderEndsOf(world, entity);
        const front = ends && world.piece(world.entityAt(stepFrom(ends.front, direction))?.entity_number ?? 0);
        if (front) feed(front, loaderDropLanes(front, direction), (own(data.loader, name)?.max_belt_stack_size ?? 1) <= 1 ? name : null);
    }

    const tiles = world.entities.flatMap(entity => entity.placed ? entity.tiles : [tileOf(entity.position)]);
    const [left, right, top, bottom] = tiles.reduce(([x0, x1, y0, y1], { x, y }) => [Math.min(x0, x), Math.max(x1, x), Math.min(y0, y), Math.max(y1, y)],
        [Infinity, -Infinity, Infinity, -Infinity]);
    /** A belt can go on past the area that the blueprint's entities stand in. Inside it, a belt with nothing behind it starts there. */
    const comesFromOutside = (piece: BeltPiece): boolean => {
        if (piece.kind === 'underground' && piece.end === 'output') return piece.partner === null;
        if (piece.kind === 'loader' || (piece.kind === 'belt' && piece.shape !== 'straight')) return false;
        return world.entity(piece.entity_number)!.tiles.some(tile => {
            const { x, y } = stepFrom(tile, piece.direction, -1);
            return x < left || x > right || y < top || y > bottom;
        });
    };
    const before = new Map<string, [BeltPiece, number][]>();
    for (const piece of world.pieces) {
        const { x, y } = world.entity(piece.entity_number)!.tiles[0];
        if (comesFromOutside(piece) || unknown.some(at => Math.max(Math.abs(at.x - x), Math.abs(at.y - y)) <= UNKNOWN_FEEDER_REACH)) feed(piece, PHYSICAL_LANES, null);
        for (const lane of PHYSICAL_LANES) for (const [next, next_lane] of nextLanes(world, piece, lane)) {
            const key = laneKey(next.entity_number, next_lane);
            before.set(key, [...before.get(key) ?? [], [piece, lane]]);
        }
    }

    const line_of = new Map(geometry.lines.map(line => [line.first, line]));
    return (first, lane) => {
        const line = line_of.get(first);
        if (line === undefined) return null;
        const members = new Set(line.pieces);
        const outlet = mergedOutlet(world, line);
        // a lane is numbered as at the pickups, and what is dropped after the last pickup is on it too
        const starts = line.pickups.length > 0 ? line.pickups.map(pickup => pickup.piece) : outlet === undefined ? line.pieces : [outlet];
        const pending: [BeltPiece, number][] = [];
        const on_lane = new Set<string>();
        for (const start of starts) walkBeltLane(world, world.piece(start)!, lane, on_lane, (_, piece, at) => {
            if (at !== lane || !members.has(piece.entity_number)) return false;
            pending.push([piece, at]);
        });
        const names = new Set<string>();
        const seen = new Set<string>();
        while (pending.length > 0) {
            const [piece, at] = pending.pop()!;
            const key = laneKey(piece.entity_number, at);
            if (seen.has(key)) continue;
            seen.add(key);
            const feeds = feeds_at.get(key);
            if (feeds?.uncertain) return null;
            for (const name of feeds?.names ?? []) names.add(name);
            pending.push(...before.get(key) ?? []);
        }
        return names.size === 0 ? null : [...names].sort(compareText);
    };
}

/** The belts of the research base, with the lanes that no research gives stacks */
export function beltBaseOf(belts: readonly BeltId[], feeders: SingleItemFeeders): ResearchBase['belts'] {
    return belts.map(({ id, lines, lane_lines }) => {
        const single_item_lanes = (lane_lines ?? []).flatMap((lane, index) => lines.every(line => feeders(line, lane) !== null) ? [index + 1] : []);
        return { id, ...(single_item_lanes.length > 0 && { single_item_lanes }) };
    });
}

/** The largest stack that a lane carries, before its belt has a row */
export const laneStackAt = (feeders: SingleItemFeeders, line: number, lane: 1 | 2, bonuses: ImportInputs['research']['bonuses']): number =>
    feeders(line, lane) === null ? laneStack(bonuses) : 1;

/** The lanes of the imported belts that carry single items, for the page to name with what feeds them */
export function singleItemLanesOf(lines: readonly { first: number; place: number; belt: number | null; lane_lines?: readonly (1 | 2)[] | null }[], belts: readonly BeltConfig[], feeders: SingleItemFeeders): SingleItemLane[] {
    return lines.flatMap(({ first, place, belt, lane_lines }) => (belts.find(row => row.id === belt)?.lanes ?? []).flatMap(({ ingredient }, index): SingleItemLane[] => {
        const lane = lane_lines?.[index];
        const names = lane === undefined || ingredient === null ? null : feeders(first, lane);
        return lane === undefined || names === null ? [] : [{ line: first, place, lane, feeders: [...names] }];
    }));
}
