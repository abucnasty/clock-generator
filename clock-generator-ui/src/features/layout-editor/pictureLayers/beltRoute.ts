import { isItemRef, sameItem, type ItemRef } from 'clock-generator/light';
import { laneTracksOf, type PieceTrack } from '@/utils/layoutBeltArt';
import { inserterEndsOf } from '@/utils/layoutEntityArt';
import type { Point } from '@/utils/layoutPainter';
import type { RoutePiece, RouteScene, TileRect, UndergroundLink } from '@/utils/layoutRouteScene';
import { beltConnectionsOf } from '../belts/beltState';
import { rowsOf, type EditorEntity, type EntityOf, type RowRef } from '../model/entities';
import type { BuildFacts } from '../model/facts';
import { itemWayOf } from '../model/itemWay';

/** A belt or single physical lane trace, distinguishing certain and uncertain (dashed) connections. */
export interface BeltTraceRoute {
    pieces: readonly RoutePiece[];
    rects: readonly TileRect[];
    links: readonly UndergroundLink[];
    gates: readonly TileRect[];
    beside_certain: readonly TileRect[];
    beside_uncertain: readonly TileRect[];
    stops: readonly Point[];
    lane: 1 | 2 | null;
    inserter_count: number;
    machine_count: number;
    uncertain_count: number;
    stopped_at_side_feed: boolean;
    summary: string;
}

/** Tells one belt from another: its number, or its stretch where it has none */
export function beltKeyOf(scene: RouteScene, { id, entity_number }: EntityOf<'belt'>): string {
    return id !== null ? `belt:${id}` : `line:${scene.by_entity.get(entity_number)?.line ?? entity_number}`;
}

function segmentDistSq(px: number, py: number, a: Point, b: Point): number {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len_sq = dx * dx + dy * dy;
    const t = len_sq === 0 ? 0 : Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / len_sq));
    const ex = a.x + t * dx - px;
    const ey = a.y + t * dy - py;
    return ex * ex + ey * ey;
}

function trackDistSq(point: Point, { from, to, via }: PieceTrack): number {
    if (via === undefined) return segmentDistSq(point.x, point.y, from, to);
    let best = Infinity;
    let prev = from;
    for (let step = 1; step <= 4; step++) {
        const t = step / 4;
        const u = 1 - t;
        const next = {
            x: u * u * from.x + 2 * u * t * via.x + t * t * to.x,
            y: u * u * from.y + 2 * u * t * via.y + t * t * to.y,
        };
        best = Math.min(best, segmentDistSq(point.x, point.y, prev, next));
        prev = next;
    }
    return best;
}

/**
 * Returns the physical lane (`1` or `2`) nearest to `point` on a belt or underground piece, using `laneTracksOf`.
 * Returns `null` for splitters/loaders or when the click sits squarely on the centre line.
 */
export function beltLaneAt(piece: RoutePiece, point: Point): 1 | 2 | null {
    if (piece.kind !== 'belt' && piece.kind !== 'underground') return null;
    const tracks = laneTracksOf(piece);
    if (tracks.length !== 2) return null;
    const d1 = Math.sqrt(trackDistSq(point, tracks[0]));
    const d2 = Math.sqrt(trackDistSq(point, tracks[1]));
    if (Math.min(d1, d2) > 0.55 || Math.abs(d1 - d2) < 0.04) return null;
    return d1 < d2 ? 1 : 2;
}

function refKey({ type, id }: RowRef): string {
    return `${type}:${id}`;
}

function matchesAny(items: readonly ItemRef[], targets: readonly ItemRef[]): boolean {
    return items.some(item => targets.some(target => sameItem(item, target)));
}

function collectLaneItems(pieces: readonly RoutePiece[], lane: 1 | 2): { items: ItemRef[]; not_known: boolean } {
    const items: ItemRef[] = [];
    let not_known = false;
    for (const piece of pieces) {
        const info = piece.lanes?.[lane - 1];
        if (info === undefined) continue;
        if (info.not_known === true) not_known = true;
        for (const item of info.items) {
            if (!items.some(existing => sameItem(existing, item))) items.push(item);
        }
    }
    return { items, not_known };
}

/**
 * Matches `world.ts`'s edge classification for a side feed: perpendicular entry into a straight belt
 * or underground end (never a curve, splitter, loader, or underground tunnel).
 */
function isSideFeedEdge(from: RoutePiece, to: RoutePiece): boolean {
    if (from.kind === 'splitter' || to.kind === 'splitter' || to.kind === 'loader') return false;
    if (from.kind === 'underground' && from.end === 'input') return false;
    if (from.direction === to.direction || (from.direction + 8) % 16 === to.direction) return false;
    if (to.kind === 'belt' && (to.shape === 'left' || to.shape === 'right')) return false;
    return true;
}

/**
 * Walks pieces of one belt from `start_entity_number` along non-side-feed edges and underground
 * partners so a single-lane trace never crosses a side feed into a different lane.
 */
function traceStretchWithoutSideFeeds(pieces: readonly RoutePiece[], start_entity_number: number): { traced: RoutePiece[]; stops: Point[] } {
    const by_number = new Map(pieces.map(piece => [piece.entity_number, piece]));
    if (!by_number.has(start_entity_number)) return { traced: [...pieces], stops: [] };
    const visited = new Set<number>([start_entity_number]);
    const queue: number[] = [start_entity_number];
    const stops: Point[] = [];
    const seen_stops = new Set<string>();
    const addStop = (a: RoutePiece, b: RoutePiece) => {
        const x = (a.x + b.x) / 2;
        const y = (a.y + b.y) / 2;
        const stop_key = `${x.toFixed(3)},${y.toFixed(3)}`;
        if (seen_stops.has(stop_key)) return;
        seen_stops.add(stop_key);
        stops.push({ x, y });
    };
    const visit = (entity_number: number) => {
        if (!visited.has(entity_number) && by_number.has(entity_number)) {
            visited.add(entity_number);
            queue.push(entity_number);
        }
    };
    while (queue.length > 0) {
        const current = by_number.get(queue.shift()!)!;
        if (current.partner !== undefined) visit(current.partner);
        for (const next_number of current.outputs ?? []) {
            const next = by_number.get(next_number);
            if (next === undefined) continue;
            if (isSideFeedEdge(current, next)) {
                addStop(current, next);
                continue;
            }
            visit(next_number);
        }
        for (const prev_number of current.inputs ?? []) {
            const prev = by_number.get(prev_number);
            if (prev === undefined) continue;
            if (isSideFeedEdge(prev, current)) {
                addStop(prev, current);
                continue;
            }
            visit(prev_number);
        }
    }
    return { traced: pieces.filter(piece => visited.has(piece.entity_number)), stops };
}

function inserterHitsPieces(scene: RouteScene, entity_key: string | undefined, role: 'pickup' | 'drop', pieces: readonly RoutePiece[]): boolean {
    if (entity_key === undefined) return false;
    const item = scene.by_key.get(entity_key);
    if (item?.kind !== 'inserter') return false;
    const point = inserterEndsOf(item.inserter)?.[role];
    if (point === undefined) return false;
    return pieces.some(piece =>
        Math.abs(point.x - piece.x) <= piece.width / 2 + 1e-6
        && Math.abs(point.y - piece.y) <= piece.height / 2 + 1e-6);
}

function formatSummary(lane: 1 | 2, inserter_count: number, machine_count: number, uncertain_count: number, stopped_at_side_feed: boolean): string {
    const parts = [
        `Lane ${lane}: ${inserter_count} ${inserter_count === 1 ? 'inserter' : 'inserters'} · ${machine_count} ${machine_count === 1 ? 'machine' : 'machines'}`,
    ];
    if (uncertain_count > 0) parts.push('Dashed outlines show uncertain pickups.');
    if (stopped_at_side_feed) parts.push('Stopped at side feed.');
    return parts.join(' · ');
}

/**
 * Single source for picture and settings: traces a belt or one physical lane (`1` or `2`) from
 * `belt.entity_number` using `scene.pieces`, `facts.drop_lanes` (never `sink.drop`),
 * `beltConnectionsOf`, and `itemWayOf`. When following one lane, the trace stops at side feeds
 * rather than re-deriving engine side-load landing rules.
 */
export function beltTraceRouteOf(
    scene: RouteScene,
    entities: readonly EditorEntity[],
    belt: EntityOf<'belt'>,
    lane: 1 | 2 | null,
    facts: Pick<BuildFacts, 'beltOf' | 'whole_rows' | 'drop_lanes'>,
): BeltTraceRoute {
    const key = beltKeyOf(scene, belt);
    const pieces = entities.flatMap(entity => entity.kind === 'belt' && beltKeyOf(scene, entity) === key ? scene.by_entity.get(entity.entity_number) ?? [] : []);
    const own = new Set(pieces.map(piece => piece.entity_number));
    const rectsOf = (numbers: ReadonlySet<number>) => entities.flatMap((entity): TileRect[] => {
        const rect = numbers.has(entity.entity_number) ? scene.by_key.get(entity.key)?.rect : undefined;
        return rect === undefined ? [] : [rect];
    });
    const gatesOf = (list: readonly RoutePiece[], owned: ReadonlySet<number>) => rectsOf(new Set(
        list.flatMap(({ inputs = [], outputs = [] }) => [...inputs, ...outputs])
            .filter(entity_number => !owned.has(entity_number) && ['splitter', 'loader'].includes(scene.by_entity.get(entity_number)?.kind ?? '')),
    ));

    if (lane === null) {
        const links = scene.links.filter(({ from }) => own.has(from.entity_number));
        const way_entities = itemWayOf(entities, belt).flat().filter(({ kind }) => kind !== 'belt');
        const beside_numbers = new Set(way_entities.map(entity => entity.entity_number));
        const inserter_count = way_entities.filter(entity => entity.kind === 'inserter').length;
        const machine_count = way_entities.filter(entity => entity.kind === 'machine').length;
        return {
            pieces,
            rects: rectsOf(own),
            links,
            gates: gatesOf(pieces, own),
            beside_certain: rectsOf(beside_numbers),
            beside_uncertain: [],
            stops: [],
            lane: null,
            inserter_count,
            machine_count,
            uncertain_count: 0,
            stopped_at_side_feed: false,
            summary: '',
        };
    }

    const { traced, stops } = traceStretchWithoutSideFeeds(pieces, belt.entity_number);
    const stopped_at_side_feed = stops.length > 0;
    const traced_own = new Set(traced.map(piece => piece.entity_number));
    const links = scene.links.filter(({ from, to }) => traced_own.has(from.entity_number) && traced_own.has(to.entity_number));
    const gates = gatesOf(traced, traced_own);
    const rects = rectsOf(traced_own);

    const stated_belt = facts.beltOf(belt);
    const at = stated_belt?.lanes[lane - 1].at ?? null;
    const lane_info = collectLaneItems(traced, lane);
    const other_info = collectLaneItems(traced, lane === 1 ? 2 : 1);
    const connections = beltConnectionsOf(belt, entities, facts);
    const read_rows = belt.row !== null ? rowsOf(entities) : facts.whole_rows;
    const inserter_row_by_id = new Map((read_rows?.inserters ?? []).map(row => [row.id, row]));

    // Map real-read drop lanes (`layout.drop_lanes`) onto the traced pieces by entity number.
    const drop_lane_by_inserter = new Map<number, number | null>();
    const drops_elsewhere = new Set<number>();
    for (const drop of facts.drop_lanes ?? []) {
        if (traced_own.has(drop.piece)) drop_lane_by_inserter.set(drop.inserter, drop.line);
        else drops_elsewhere.add(drop.inserter);
    }

    const entity_by_ref = new Map<string, number>();
    const entity_key_by_ref = new Map<string, string>();
    for (const entity of entities) {
        if (entity.id !== null) {
            const key_of_ref = refKey({ type: entity.kind, id: entity.id });
            entity_by_ref.set(key_of_ref, entity.entity_number);
            entity_key_by_ref.set(key_of_ref, entity.key);
        }
    }

    const certain_numbers = new Set<number>();
    const uncertain_numbers = new Set<number>();
    const linked_other_state = new Map<number, boolean>(); // entity_number -> is_certain
    const recordOther = (ref: RowRef | undefined, is_certain: boolean) => {
        if (ref === undefined) return;
        const entity_number = entity_by_ref.get(refKey(ref));
        if (entity_number === undefined) return;
        linked_other_state.set(entity_number, (linked_other_state.get(entity_number) ?? false) || is_certain);
    };

    let inserter_count = 0;
    const machine_refs = new Set<string>();

    const addConnection = (ref: RowRef, other_end: RowRef | undefined, is_certain: boolean) => {
        const entity_number = entity_by_ref.get(refKey(ref));
        if (entity_number !== undefined) {
            if (is_certain) certain_numbers.add(entity_number);
            else uncertain_numbers.add(entity_number);
        }
        if (ref.type === 'inserter') inserter_count++;
        if (other_end?.type === 'machine') machine_refs.add(refKey(other_end));
        recordOther(other_end, is_certain);
    };

    // Incoming inserters: use `layout.drop_lanes` from the real read, never `sink.drop`.
    for (const entry of connections.incoming_inserters) {
        const inserter_number = entity_by_ref.get(refKey(entry.ref));
        if (inserter_number !== undefined && drop_lane_by_inserter.has(inserter_number)) {
            const drop_line = drop_lane_by_inserter.get(inserter_number);
            if (drop_line === 1 || drop_line === 2) {
                if (drop_line === lane) addConnection(entry.ref, entry.other_end, true);
            } else {
                addConnection(entry.ref, entry.other_end, false);
            }
            continue;
        }
        if (inserter_number !== undefined && drops_elsewhere.has(inserter_number)) continue;
        if (stopped_at_side_feed && !inserterHitsPieces(scene, entity_key_by_ref.get(refKey(entry.ref)), 'drop', traced)) continue;
        addConnection(entry.ref, entry.other_end, false);
    }

    // Incoming drills: drop tile is not in `layout.drop_lanes`, so skip when stopped at a side feed
    if (!stopped_at_side_feed) {
        for (const entry of connections.incoming_drills) {
            if (entry.lane !== undefined && at !== null) {
                if (entry.lane === at + 1) addConnection(entry.ref, undefined, true);
            } else {
                addConnection(entry.ref, undefined, false);
            }
        }
    }

    // Outgoing inserters: never guess a pickup lane
    const lane_known_empty = lane_info.items.length === 0 && !lane_info.not_known && traced.some(piece => piece.lanes !== undefined);
    const other_known_empty = other_info.items.length === 0 && !other_info.not_known && traced.some(piece => piece.lanes !== undefined);
    for (const entry of connections.outgoing_inserters) {
        if (stopped_at_side_feed && !inserterHitsPieces(scene, entity_key_by_ref.get(refKey(entry.ref)), 'pickup', traced)) continue;
        if (lane_known_empty) continue;
        const row = inserter_row_by_id.get(entry.ref.id);
        const filters = row?.filters?.filter(isItemRef) ?? [];
        if (filters.length > 0 && row?.filter_mode === 'blacklist') {
            const allowed_lane = lane_info.items.filter(item => !matchesAny([item], filters));
            const allowed_other = other_info.items.filter(item => !matchesAny([item], filters));
            if (!lane_info.not_known && lane_info.items.length > 0 && allowed_lane.length === 0) continue;
            const certain = allowed_lane.length > 0 && allowed_other.length === 0 && !other_info.not_known && !lane_info.not_known;
            addConnection(entry.ref, entry.other_end, certain);
        } else if (filters.length > 0) {
            const hits_lane = matchesAny(lane_info.items, filters);
            const hits_other = matchesAny(other_info.items, filters);
            if (!lane_info.not_known && lane_info.items.length > 0 && !hits_lane) continue;
            const certain = hits_lane && !hits_other && !other_info.not_known && !lane_info.not_known;
            addConnection(entry.ref, entry.other_end, certain);
        } else {
            // Without whitelist filters, pickup is certain only when the other lane is known empty
            const certain = other_known_empty && !lane_info.not_known && lane_info.items.length > 0;
            addConnection(entry.ref, entry.other_end, certain);
        }
    }

    for (const [entity_number, is_certain] of linked_other_state) {
        if (is_certain) certain_numbers.add(entity_number);
        else uncertain_numbers.add(entity_number);
    }

    // Ensure no entity appears in both sets (certain wins if reached by at least one certain link)
    for (const entity_number of certain_numbers) uncertain_numbers.delete(entity_number);

    const machine_count = machine_refs.size;
    const uncertain_count = uncertain_numbers.size;
    return {
        pieces: traced,
        rects,
        links,
        gates,
        beside_certain: rectsOf(certain_numbers),
        beside_uncertain: rectsOf(uncertain_numbers),
        stops,
        lane,
        inserter_count,
        machine_count,
        uncertain_count,
        stopped_at_side_feed,
        summary: formatSummary(lane, inserter_count, machine_count, uncertain_count, stopped_at_side_feed),
    };
}
