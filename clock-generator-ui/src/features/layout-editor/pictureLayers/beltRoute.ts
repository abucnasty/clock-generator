import { isItemRef, sameItem, type ItemRef } from 'clock-generator/light';
import { laneTracksOf, type PieceTrack } from '@/utils/layoutBeltArt';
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
    lane: 1 | 2 | null;
    inserter_count: number;
    machine_count: number;
    uncertain_count: number;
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
 * Traces a belt or one physical lane (`1` or `2`) using the page's existing `scene.pieces`,
 * `beltConnectionsOf`, `facts.beltOf` (`at`), and `itemWayOf`. Uncertain pickups/drops are kept
 * separate so the overlay draws them dashed instead of guessing.
 */
export function beltTraceRouteOf(
    scene: RouteScene,
    entities: readonly EditorEntity[],
    belt: EntityOf<'belt'>,
    lane: 1 | 2 | null,
    facts: Pick<BuildFacts, 'beltOf' | 'whole_rows'>,
): BeltTraceRoute {
    const key = beltKeyOf(scene, belt);
    const pieces = entities.flatMap(entity => entity.kind === 'belt' && beltKeyOf(scene, entity) === key ? scene.by_entity.get(entity.entity_number) ?? [] : []);
    const own = new Set(pieces.map(piece => piece.entity_number));
    const gate_numbers = new Set(pieces.flatMap(({ inputs = [], outputs = [] }) => [...inputs, ...outputs])
        .filter(entity_number => !own.has(entity_number) && ['splitter', 'loader'].includes(scene.by_entity.get(entity_number)?.kind ?? '')));
    const rectsOf = (numbers: ReadonlySet<number>) => entities.flatMap((entity): TileRect[] => {
        const rect = numbers.has(entity.entity_number) ? scene.by_key.get(entity.key)?.rect : undefined;
        return rect === undefined ? [] : [rect];
    });
    const links = scene.links.filter(({ from }) => own.has(from.entity_number));
    const gates = rectsOf(gate_numbers);
    const rects = rectsOf(own);

    if (lane === null) {
        const way_entities = itemWayOf(entities, belt).flat().filter(({ kind }) => kind !== 'belt');
        const beside_numbers = new Set(way_entities.map(entity => entity.entity_number));
        const inserter_count = way_entities.filter(entity => entity.kind === 'inserter').length;
        const machine_count = way_entities.filter(entity => entity.kind === 'machine').length;
        return { pieces, rects, links, gates, beside_certain: rectsOf(beside_numbers), beside_uncertain: [], lane: null, inserter_count, machine_count, uncertain_count: 0 };
    }

    const stated_belt = facts.beltOf(belt);
    const at = stated_belt?.lanes[lane - 1].at ?? null;
    const lane_info = collectLaneItems(pieces, lane);
    const other_info = collectLaneItems(pieces, lane === 1 ? 2 : 1);
    const connections = beltConnectionsOf(belt, entities, facts);
    const read_rows = belt.row !== null ? rowsOf(entities) : facts.whole_rows;
    const inserter_row_by_id = new Map((read_rows?.inserters ?? []).map(row => [row.id, row]));

    const entity_by_ref = new Map<string, number>();
    for (const entity of entities) {
        if (entity.id !== null) entity_by_ref.set(refKey({ type: entity.kind, id: entity.id }), entity.entity_number);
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

    // Incoming inserters: drop lane is exact when mapped via `at`
    for (const entry of connections.incoming_inserters) {
        if (entry.lane !== undefined) {
            if (at !== null) {
                if (entry.lane === at + 1) addConnection(entry.ref, entry.other_end, true);
            } else {
                addConnection(entry.ref, entry.other_end, false);
            }
        } else {
            addConnection(entry.ref, entry.other_end, false);
        }
    }

    // Incoming drills: drop lane is exact when mapped via `at`
    for (const entry of connections.incoming_drills) {
        if (entry.lane !== undefined) {
            if (at !== null) {
                if (entry.lane === at + 1) addConnection(entry.ref, undefined, true);
            } else {
                addConnection(entry.ref, undefined, false);
            }
        } else {
            addConnection(entry.ref, undefined, false);
        }
    }

    // Outgoing inserters: never guess a pickup lane
    const lane_known_empty = lane_info.items.length === 0 && !lane_info.not_known && pieces.some(piece => piece.lanes !== undefined);
    const other_known_empty = other_info.items.length === 0 && !other_info.not_known && pieces.some(piece => piece.lanes !== undefined);
    for (const entry of connections.outgoing_inserters) {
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

    return {
        pieces,
        rects,
        links,
        gates,
        beside_certain: rectsOf(certain_numbers),
        beside_uncertain: rectsOf(uncertain_numbers),
        lane,
        inserter_count,
        machine_count: machine_refs.size,
        uncertain_count: uncertain_numbers.size,
    };
}
