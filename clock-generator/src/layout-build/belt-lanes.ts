/**
 * The items that can be on each lane of each belt piece: from the drop that brings them downstream, or along the whole belt
 * where something outside the build supplies the lane. What a drop brings, the lane it lands on, the way of a lane and what
 * the lanes of a line hold are the import's (import/flows.ts, import/geometry.ts). The rules for the user are in
 * docs/maintainer/entity-records.md.
 */
import { ItemSet, sameItem, type ItemRef } from "../data/item-ref";
import type { AssembledWhole } from "../import/assemble";
import { entitiesByNumber } from "../import/build-entity";
import { knownLaneItem, laneKey, nextLanes, PHYSICAL_LANES, soleOutlet, sortedOf, splitterLetsThrough, walkBeltLane } from "../import/flows-helpers";
import { pickupPathOf, type BeltLine } from "../import/geometry-paths";
import type { BeltPiece } from "../import/world";
import type { BeltAdditionQuestion } from "../resolve/result";
import type { LineAddition } from "./belt-additions";

/** `not_known`: something else, or anything where there is no item, can be on the lane, which the build does not show */
export interface LaneItems { items: ItemRef[]; not_known?: true }

/** Lane 1 and lane 2. A splitter has the two lanes once, for both of its halves. */
export type BeltLanes = [LaneItems, LaneItems];

type Whole = Pick<AssembledWhole, "world" | "geometry" | "flows" | "entities">;

/**
 * What holds for a whole lane of a line, whatever drops onto it. `asked`: a question about it is open, or it depends on one.
 * `stated`: an addition gives the item, null for an empty lane, in place of what the import finds.
 */
type WholeLane = { kind: "asked" } | { kind: "stated"; item: ItemRef | null } | { kind: "supplied"; item: ItemRef };

function wholeLaneOf(flows: Whole["flows"], first: number, lane: 1 | 2, additions: readonly LineAddition[], conflicts: readonly BeltAdditionQuestion[]): WholeLane | undefined {
    if (flows.questions.some(({ key }) => key === `lane-item:${first}:${lane}`)
        || conflicts.some(({ field, subject }) => field === "item" && subject.entity_number === first && subject.lane === lane)) return { kind: "asked" };
    const flow = flows.lanes.find(row => row.line === first && row.lane === lane);
    if (flow !== undefined) {
        if (flow.waiting) return { kind: "asked" };
        if (flow.source === "answered") return { kind: "stated", item: flow.items[0] ?? null };
        if (flow.source !== "takers") return undefined;
        const item = knownLaneItem(flows, first, lane);
        return item === null ? { kind: "asked" } : { kind: "supplied", item };
    }
    // A belt that no inserter touches has no entry in `flows.lanes`, so its stated item still paints the picture.
    for (const addition of additions) if (addition.field === "item" && addition.at === first && addition.lane === lane) return { kind: "stated", item: addition.value };
    return undefined;
}

const itemOf = (whole: WholeLane | undefined): ItemRef | null => whole === undefined || whole.kind === "asked" ? null : whole.item;

/** By lane key, the lanes that run onto it */
function lanesBefore(world: Whole["world"]): Map<string, [BeltPiece, 1 | 2][]> {
    const before = new Map<string, [BeltPiece, 1 | 2][]>();
    for (const piece of world.pieces) for (const lane of PHYSICAL_LANES) for (const [next, next_lane] of nextLanes(world, piece, lane)) {
        const key = laneKey(next.entity_number, next_lane);
        before.set(key, [...before.get(key) ?? [], [piece, lane]]);
    }
    return before;
}

/** The items by belt piece. `additions` are those that the pieces of a line agree on, at its first piece, and `conflicts` the others. */
export function beltLanesOf({ world, geometry, flows, entities }: Whole, additions: readonly LineAddition[], conflicts: readonly BeltAdditionQuestion[]): Map<number, BeltLanes> {
    const before = lanesBefore(world);
    const line_of = new Map(geometry.lines.flatMap(({ first, pieces }) => pieces.map(piece => [piece, first] as const)));
    const read_lines = new Set(flows.lanes.map(({ line }) => line));

    const read_of = entitiesByNumber(entities);
    /** Where an item can go from a piece to the next one. An item that is not known can go everywhere */
    const wayOf = (item: ItemRef | null) => (piece: BeltPiece, next: BeltPiece) =>
        item === null || splitterLetsThrough(piece, read_of.get(piece.entity_number), next, item);

    /** The start lanes and all lanes that run onto them, as far as `follows` allows */
    const upstreamOf = (starts: readonly [BeltPiece, number][], follows: (piece: BeltPiece, lane: 1 | 2, next: BeltPiece) => boolean): Map<string, [BeltPiece, number]> => {
        const found = new Map<string, [BeltPiece, number]>();
        const pending = [...starts];
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            const key = laneKey(next[0].entity_number, next[1]);
            if (found.has(key)) continue;
            found.set(key, next);
            pending.push(...(before.get(key) ?? []).filter(([piece, lane]) => follows(piece, lane, next[0])));
        }
        return found;
    };

    /**
     * The pieces of a line's lane, each with the lane that it is on there. The lane has its number where the line is read: at
     * its pickups or its outlet. A side load before that place changes the number.
     */
    const placesOf = (line: BeltLine, lane: 1 | 2, same_item: boolean): Map<string, [BeltPiece, number]> => {
        const path = pickupPathOf(world, line, { same_item, landings: geometry.landings });
        if (path !== null) return new Map([...path].flatMap(([number, { midpoints, lanes }]) => midpoints[lane - 1] === null ? []
            : [[laneKey(number, lanes[lane - 1]), [world.piece(number)!, lanes[lane - 1]]] as const]));
        const outlet = soleOutlet(world, line);
        const read_at = line.pickups.length > 0 ? line.pickups.map(({ piece }) => piece) : outlet === undefined ? line.pieces : [outlet];
        const members = new Set(line.pieces);
        const places = upstreamOf(read_at.map(piece => [world.piece(piece)!, lane]), ({ entity_number }) => members.has(entity_number));
        const seen = new Set<string>();
        for (const [piece, at] of [...places.values()]) walkBeltLane(world, piece, at, seen, (key, reached, reached_lane) => {
            if (!members.has(reached.entity_number)) return false;
            places.set(key, [reached, reached_lane]);
        });
        return places;
    };

    const wholes: { whole: WholeLane; places: Map<string, [BeltPiece, number]> }[] = [];
    const whole_at = new Map<string, WholeLane>();
    for (const line of geometry.lines) {
        const both = PHYSICAL_LANES.map(lane => wholeLaneOf(flows, line.first, lane, additions, conflicts));
        for (const [index, whole] of both.entries()) {
            if (whole === undefined) continue;
            const places = placesOf(line, PHYSICAL_LANES[index], sameItem(itemOf(both[0]), itemOf(both[1])));
            wholes.push({ whole, places });
            for (const key of places.keys()) if (!whole_at.has(key)) whole_at.set(key, whole);
        }
    }

    const items = new Map<string, ItemSet>();
    const not_known = new Set<string>();
    const put = (key: string, item: ItemRef | null) => {
        if (item === null) not_known.add(key);
        else items.set(key, (items.get(key) ?? new ItemSet()).add(item));
    };

    // what the build itself drops, from the drop on. A lane that the user states has no other item than the stated one
    for (const { piece, lane, item } of flows.lane_feeds) {
        if (item !== null) walkBeltLane(world, world.piece(piece)!, lane, new Set(), key => {
            const whole = whole_at.get(key);
            if (whole?.kind === "stated" && !sameItem(whole.item, item)) return false;
            put(key, item);
        }, wayOf(item));
    }

    // what comes from outside: along the whole lane, on the belts before it that no inserter reaches, and on from all of them.
    // A lane with a state of its own ends the way in both directions
    const supplied = new Set(whole_at.keys());
    for (const { whole, places } of wholes) {
        const item = itemOf(whole);
        if (whole.kind !== "asked" && (item === null || [...places.keys()].some(key => items.get(key)?.has(item)))) continue;
        const follows = wayOf(item);
        const from = upstreamOf([...places.values()], (piece, lane, next) => !read_lines.has(line_of.get(piece.entity_number)!)
            && !whole_at.has(laneKey(piece.entity_number, lane)) && follows(piece, next));
        for (const key of from.keys()) supplied.add(key);
        const seen = new Set<string>();
        for (const [piece, lane] of from.values()) walkBeltLane(world, piece, lane, seen, key => {
            if (whole_at.has(key) && !places.has(key)) return false;
            put(key, item);
        }, follows);
    }

    // a feed whose item is not known says nothing of a lane that is supplied, whose item is known in another way
    const unread = new Set<string>();
    for (const { piece, lane, item } of flows.lane_feeds) {
        if (item === null) walkBeltLane(world, world.piece(piece)!, lane, unread, key => {
            if (supplied.has(key)) return false;
            put(key, null);
        });
    }

    const laneOf = (piece: number, lane: 1 | 2): LaneItems => {
        const key = laneKey(piece, lane);
        if (whole_at.get(key)?.kind === "asked") return { items: [], not_known: true };
        return { items: sortedOf(items.get(key) ?? new ItemSet()), ...(not_known.has(key) && { not_known: true }) };
    };
    return new Map(world.pieces.map(({ entity_number }) => [entity_number, [laneOf(entity_number, 1), laneOf(entity_number, 2)]]));
}
