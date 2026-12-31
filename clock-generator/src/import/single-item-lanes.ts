/** The belt lanes that carry single items: all that feeds them in the blueprint lays one item at a time */
import type { BeltConfig } from '../config';
import type { ResearchBase } from '../config/research-block';
import { laneStack } from '../config/research-values';
import type { FactorioData } from '../data/factorio-data-types';
import { endTypeOf, type BuildEntity } from './build-entity';
import { CARDINAL, PHYSICAL_LANES, comesFromOutsideOf, compareText, laneKey, loaderDropLanes, loaderEndsOf, mergedOutlet, nearUnknownFeeder, nextLanes, own, resultDropOf, stepFrom, walkBeltLane } from './flows-helpers';
import type { BuildGeometry } from './geometry-paths';
import type { BeltId } from './ids';
import type { ImportInputs, SingleItemLane } from './outcome';
import { tileOf, type BeltPiece, type BuildWorld, type Tile } from './world';

/**
 * The names of the entities that feed a lane of a belt line, by the line's first piece, where each surely lays single
 * items. Null where one can lay stacks, where a feeder may be missing from the blueprint, and where it shows none.
 */
export type SingleItemFeeders = (line: number, lane: 1 | 2) => readonly string[] | null;

interface Feeds { names: Set<string>; uncertain: boolean }

/** Reads the whole blueprint: a section of it no longer shows what the rest puts onto its lanes */
export function singleItemFeedersOf(world: BuildWorld, geometry: BuildGeometry, entities: ReadonlyMap<number, BuildEntity>, data: FactorioData): SingleItemFeeders {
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
        if (!entity.placed || !CARDINAL.includes(direction) || (world.piece(entity.entity_number)?.end ?? endTypeOf(entities.get(entity.entity_number))) !== 'output') continue;
        const ends = loaderEndsOf(world, entity);
        const front = ends && world.piece(world.entityAt(stepFrom(ends.front, direction))?.entity_number ?? 0);
        if (front) feed(front, loaderDropLanes(front, direction), (own(data.loader, name)?.max_belt_stack_size ?? 1) <= 1 ? name : null);
    }

    const comesFromOutside = comesFromOutsideOf(world);
    const before = new Map<string, [BeltPiece, number][]>();
    for (const piece of world.pieces) {
        if (comesFromOutside(piece) || nearUnknownFeeder(world, piece, unknown)) feed(piece, PHYSICAL_LANES, null);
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
export function beltBaseOf(belts: readonly Pick<BeltId, 'id' | 'lines' | 'lane_lines'>[], feeders: SingleItemFeeders): ResearchBase['belts'] {
    return belts.map(({ id, lines, lane_lines }) => {
        const single_item_lanes = (lane_lines ?? []).flatMap((lane, index) => lines.every(line => feeders(line, lane) !== null) ? [index + 1] : []);
        return { id, ...(single_item_lanes.length > 0 && { single_item_lanes }) };
    });
}

/** The stated stack size of a lane, or undefined if none is stated */
export const statedStackAt = (lane_values: ImportInputs['lane_values'], line: number, lane: 1 | 2): number | undefined =>
    lane_values?.[`${line}:${lane}`]?.stack_size;

/** The largest stack that a lane carries, before its belt has a row */
export const laneStackAt = (feeders: SingleItemFeeders, line: number, lane: 1 | 2, bonuses: ImportInputs['research']['bonuses'], lane_values?: ImportInputs['lane_values']): number =>
    statedStackAt(lane_values, line, lane) ?? (feeders(line, lane) === null ? laneStack(bonuses) : 1);

/** Replaces researched lane stack sizes and drill productivities with values stated in the inputs, keeping the research base untouched. */
export function withStatedPhysical<D extends { productivity: number }, T extends { belts: BeltConfig[]; drills?: { configs: D[] } }>(
    build: T, ids: { belts: readonly Pick<BeltId, 'first_line' | 'lane_lines'>[]; drills: readonly { entity_number: number }[] },
    inputs: Pick<ImportInputs, 'lane_values' | 'drill_overrides'>,
): T {
    const belts = inputs.lane_values === undefined ? build.belts : build.belts.map((belt, index) => {
        const { first_line, lane_lines } = ids.belts[index];
        if (lane_lines === null) {
            const one = statedStackAt(inputs.lane_values, first_line, 1);
            const two = statedStackAt(inputs.lane_values, first_line, 2);
            if (one === undefined || one !== two || belt.lanes.every(lane => lane.stack_size === one)) return belt;
            return { ...belt, lanes: belt.lanes.map(lane => ({ ...lane, stack_size: one })) } as BeltConfig;
        }
        let changed = false;
        const lanes = belt.lanes.map((lane, place) => {
            const physical = lane_lines[place];
            const stack_size = physical === undefined ? undefined : statedStackAt(inputs.lane_values, first_line, physical);
            if (stack_size === undefined || lane.stack_size === stack_size) return lane;
            changed = true;
            return { ...lane, stack_size };
        });
        return changed ? { ...belt, lanes } as BeltConfig : belt;
    });
    const drills = build.drills === undefined || inputs.drill_overrides === undefined ? build.drills : {
        ...build.drills,
        configs: build.drills.configs.map((drill, index) => {
            const productivity = inputs.drill_overrides?.[ids.drills[index].entity_number]?.productivity;
            return productivity === undefined || drill.productivity === productivity ? drill : { ...drill, productivity };
        }),
    };
    return { ...build, belts, ...(drills !== undefined && { drills }) };
}

/** The lanes of the imported belts that carry single items, for the page to name with what feeds them */
export function singleItemLanesOf(lines: readonly { first: number; place: number; belt: number | null; lane_lines?: readonly (1 | 2)[] | null }[], belts: readonly BeltConfig[], feeders: SingleItemFeeders): SingleItemLane[] {
    return lines.flatMap(({ first, place, belt, lane_lines }) => (belts.find(row => row.id === belt)?.lanes ?? []).flatMap(({ ingredient }, index): SingleItemLane[] => {
        const lane = lane_lines?.[index];
        const names = lane === undefined || ingredient === null ? null : feeders(first, lane);
        return lane === undefined || names === null ? [] : [{ line: first, place, lane, feeders: [...names] }];
    }));
}
