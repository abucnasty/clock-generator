import type { ItemRef } from "../data/item-ref";
/**
 * The numbers that the questions of a pasted blueprint call its belts and drills by, and what the layout view needs to
 * draw those belts and drills while a question is open: every belt line with the belt id it has, the pieces inserters
 * reach, the line at each belt end of an inserter, and the rows that an open question keeps out of the five lists.
 *
 * Pure and total, like the steps it reads. Nothing here is written into the configuration: the labels and the layout
 * read the same places, so a belt shows the number its question uses.
 */
import { knownLaneItem, type BuildFlows } from "./flows-helpers";
import type { BuildGeometry } from "./geometry-paths";
import type { BuildIds, ChestId, DrillId, EndId, InserterId } from "./ids";
import type { LayoutBeltTouch, LayoutDrill, LayoutInserterLines, LayoutLine, LayoutPiece, LayoutRoutePiece } from "./outcome";
import type { BuildWorld, Point } from "./world";

const byNumber = (a: number, b: number) => a - b;

export type Places = {
    /** A drill's place among the drills of the blueprint, from 1, by entity number */
    drill_places: Map<number, number>;
    /** The lines that inserters reach, by first piece */
    arm_lines: number[];
    /** A line's place, from 1: the lines that inserters reach, then the others */
    belt_places: Map<number, number>;
    /** The first piece of the line each piece is on */
    line_of_piece: Map<number, number>;
};

/** The places of the blueprint's drills and belt lines: the numbers of "Drill n" and "Belt n" */
export function placesOf(world: BuildWorld, geometry: BuildGeometry, drill_types: readonly string[]): Places {
    const line_of_piece = new Map<number, number>();
    for (const line of geometry.lines) for (const piece of line.pieces) line_of_piece.set(piece, line.first);
    const drill_places = new Map(world.entities.filter((e) => e.prototype !== null && drill_types.includes(e.prototype)).map((e, index) => [e.entity_number, index + 1]));
    const arm_lines = [...new Set([...geometry.pickups.map((p) => p.piece), ...geometry.drops.map((d) => d.piece)].map((piece) => line_of_piece.get(piece)).filter((n): n is number => n !== undefined))].sort(byNumber);
    const other_lines = geometry.lines.map((l) => l.first).filter((n) => !arm_lines.includes(n));
    const belt_places = new Map([...arm_lines, ...other_lines].map((first, index) => [first, index + 1]));
    return { drill_places, arm_lines, belt_places, line_of_piece };
}

/** What the layout reads of the blueprint's own entities */
export type PlacedRead = { position: Point; direction: number };

export type QuestionLayoutParts = {
    world: BuildWorld;
    geometry: BuildGeometry;
    flows: BuildFlows;
    ids: BuildIds;
    places: Places;
    /** The blueprint's entities by entity number */
    entity_of: ReadonlyMap<number, PlacedRead>;
    /** The inserters and chests that the lists hold, after the ones left out for a chest with no slot */
    kept_inserters: readonly InserterId[];
    kept_chests: readonly ChestId[];
    /** Supply inserters the cut can leave out even when a lane is still open. */
    omitted_inserters?: ReadonlySet<number>;
    /** The number of each inserter of a saved build. Without it a held-back inserter gets one after the kept ids. */
    inserter_numbers?: Readonly<Record<number, number>>;
    /** Include all placed belt-network pieces as `route_pieces` for full-route display. */
    include_route_geometry?: boolean;
};

/** A line with an open lane, as a belt row of its own: the item of each lane, empty where the lane is asked */
export type HeldBeltPlan = { first: number; place: number; items: [ItemRef | null, ItemRef | null] };

export type QuestionLayout = {
    lines: LayoutLine[];
    drills: LayoutDrill[];
    inserter_lines: LayoutInserterLines[];
    /** Every inserter, drill, and recycler touching a belt line in `geometry.ends` and `flows`, before left-out filtering. */
    belt_touches: LayoutBeltTouch[];
    /** All placed belt-network pieces, sorted by entity_number, when requested. */
    route_pieces?: LayoutRoutePiece[];
    /** The rows to build, in the layout view's numbers: inserters and drills as the ids steps give their kept ones */
    held: { belts: HeldBeltPlan[]; inserters: InserterId[]; drills: DrillId[] };
};

/** The layout keys of the import */
export function questionLayoutOf(parts: QuestionLayoutParts): QuestionLayout {
    const { world, geometry, flows, ids, places, entity_of, kept_inserters, kept_chests } = parts;
    const { belt_places, drill_places, line_of_piece } = places;
    const line_id_of = new Map(ids.lines.map((l) => [l.line, l]));
    const belt_of = new Map(ids.belts.map((b) => [b.id, b]));
    const placeOf = (first: number) => belt_places.get(first) as number;

    // every belt line, with the pieces that an inserter end reaches
    const reached = new Set<number>();
    for (const end of geometry.ends) for (const side of [end.source, end.sink]) if (side && side.target === "belt") reached.add(side.entity_number);
    const pieceOf = (n: number): LayoutPiece => {
        const placed = entity_of.get(n) as PlacedRead;
        return { entity_number: n, x: placed.position.x, y: placed.position.y, direction: placed.direction, shape: world.piece(n)?.shape ?? null };
    };
    const lane_flow = new Map(flows.lanes.map((f) => [`${f.line}:${f.lane}`, f]));
    const lines: LayoutLine[] = [...geometry.lines].sort((a, b) => a.first - b.first).map((line) => {
        const belt = line_id_of.get(line.first)?.belt ?? null;
        const drop_fed_lanes = ([1, 2] as const).filter((lane) => lane_flow.get(`${line.first}:${lane}`)?.source === "drops");
        const filled_lanes = ([1, 2] as const).filter((lane) => lane_flow.get(`${line.first}:${lane}`)?.filled === true);
        return {
            first: line.first,
            place: placeOf(line.first),
            belt,
            lane_lines: belt === null ? [1, 2] : (belt_of.get(belt)?.lane_lines ?? null),
            ...(drop_fed_lanes.length > 0 && { drop_fed_lanes }),
            ...(filled_lanes.length > 0 && { filled_lanes }),
            pieces: line.pieces.filter((n) => reached.has(n) && entity_of.has(n)).sort(byNumber).map(pieceOf),
        };
    });

    // the drills, and the drills that wait for an answer
    const drill_id_of = new Map(ids.drills.map((d) => [d.entity_number, d.id]));
    const drills: LayoutDrill[] = [...drill_places].map(([entity_number, place]) => ({ entity_number, place, drill: drill_id_of.get(entity_number) ?? null })).sort((a, b) => a.entity_number - b.entity_number);
    const machine_id_of = new Map(ids.machines.map((m) => [m.entity_number, m.id]));
    const chest_id_of = new Map(kept_chests.map((c) => [c.entity_number, c.id]));
    const flow_of = new Map(flows.drills.map((d) => [d.entity_number, d]));
    const held_drills: DrillId[] = ids.left_out_drills.flatMap((d): DrillId[] => {
        const flow = flow_of.get(d.entity_number);
        if (flow === undefined) return [];
        const row = { id: drill_places.get(d.entity_number) as number, entity_number: d.entity_number, name: d.name };
        if (flow.target.kind === "belt") {
            // the belt waits for the drill's ore, or for another answer about its line
            const first = line_of_piece.get(flow.target.entity_number);
            return first === undefined || line_id_of.get(first)?.why !== "open" ? [] : [{ ...row, target: { type: "belt" as const, id: placeOf(first) } }];
        }
        if (d.reason !== "no-ore") return [];
        const machine = machine_id_of.get(flow.target.entity_number);
        const chest = chest_id_of.get(flow.target.entity_number);
        const target = machine !== undefined ? { type: "machine" as const, id: machine } : chest !== undefined ? { type: "chest" as const, id: chest } : null;
        return target === null ? [] : [{ ...row, target }];
    });

    // the lines with an open lane, as belt rows of their own
    const itemOf = (first: number, lane: 1 | 2) => knownLaneItem(flows, first, lane);
    const isOpen = (first: number) => line_id_of.get(first)?.why === "open";
    const held_belts: HeldBeltPlan[] = lines.filter((l) => isOpen(l.first)).map((l) => ({ first: l.first, place: l.place, items: [itemOf(l.first, 1), itemOf(l.first, 2)] }));

    // each inserter by the line at its belt ends; the ones left out for an open line are held back
    const ends_of = new Map(geometry.ends.map((e) => [e.inserter, e]));
    const lineAt = (end: { target: string; entity_number: number } | null | undefined): number | null => (end && end.target === "belt" ? (line_of_piece.get(end.entity_number) ?? null) : null);
    const kept_numbers = new Set(kept_inserters.map((i) => i.entity_number));
    const inserter_lines: LayoutInserterLines[] = kept_inserters.map((i) => {
        const ends = ends_of.get(i.entity_number);
        return { entity_number: i.entity_number, id: i.id, held_back: false, source_line: lineAt(ends?.source), sink_line: lineAt(ends?.sink) };
    });
    const endOf = (end: (typeof geometry.ends)[number]["source"]): { id: EndId; open: boolean } | null => {
        if (end === null || end === undefined) return null;
        if (end.target === "belt") {
            const first = line_of_piece.get(end.entity_number);
            const line = first === undefined ? undefined : line_id_of.get(first);
            if (first === undefined || line === undefined || (line.belt === null && line.why !== "open")) return null;
            return { id: { type: "belt", id: placeOf(first) }, open: line.belt === null };
        }
        const id = end.target === "chest" ? chest_id_of.get(end.entity_number) : machine_id_of.get(end.entity_number);
        return id === undefined ? null : { id: { type: end.target === "chest" ? "chest" : "machine", id }, open: false };
    };
    let next_id = kept_inserters.reduce((most, i) => Math.max(most, i.id), 0);
    const held_inserters: InserterId[] = [];
    for (const end of [...geometry.ends].sort((a, b) => a.inserter - b.inserter)) {
        if (kept_numbers.has(end.inserter) || parts.omitted_inserters?.has(end.inserter)) continue;
        const source = endOf(end.source);
        const sink = endOf(end.sink);
        if (source === null || sink === null || !(source.open || sink.open)) continue;
        const id = parts.inserter_numbers?.[end.inserter] ?? ++next_id;
        held_inserters.push({ id, entity_number: end.inserter, source: source.id, sink: sink.id });
        inserter_lines.push({ entity_number: end.inserter, id, held_back: true, source_line: lineAt(end.source), sink_line: lineAt(end.sink) });
    }
    if (parts.inserter_numbers === undefined) inserter_lines.sort((a, b) => a.id - b.id);

    const belt_touches: LayoutBeltTouch[] = [];
    for (const end of [...geometry.ends].sort((a, b) => a.inserter - b.inserter)) {
        const source_line = lineAt(end.source);
        const sink_line = lineAt(end.sink);
        const unknown = new Set<number>();
        if (end.source === null) {
            for (const candidate of end.source_candidates) {
                const line = line_of_piece.get(candidate);
                if (line !== undefined) unknown.add(line);
            }
        }
        if (end.sink === null) {
            for (const candidate of end.sink_candidates) {
                const line = line_of_piece.get(candidate);
                if (line !== undefined) unknown.add(line);
            }
        }
        const unknown_lines = [...unknown].sort(byNumber);
        if (source_line !== null || sink_line !== null || unknown_lines.length > 0) {
            belt_touches.push({
                kind: "inserter",
                entity_number: end.inserter,
                source_line,
                sink_line,
                ...(unknown_lines.length > 0 && { unknown_lines }),
            });
        }
    }
    const seen_drills = new Set<number>();
    const drill_touches: { entity_number: number; sink_line: number }[] = [];
    const recycler_touches: { entity_number: number; sink_line: number }[] = [];
    for (const d of flows.drills) {
        if (d.target.kind !== "belt") continue;
        const sink_line = line_of_piece.get(d.target.entity_number);
        if (sink_line !== undefined) {
            seen_drills.add(d.entity_number);
            drill_touches.push({ entity_number: d.entity_number, sink_line });
        }
    }
    for (const drop of flows.direct_belt_drops ?? []) {
        const sink_line = line_of_piece.get(drop.piece);
        if (sink_line === undefined) continue;
        if (drop.kind === "drill") {
            if (!seen_drills.has(drop.entity_number)) {
                seen_drills.add(drop.entity_number);
                drill_touches.push({ entity_number: drop.entity_number, sink_line });
            }
        } else {
            recycler_touches.push({ entity_number: drop.entity_number, sink_line });
        }
    }
    drill_touches.sort((a, b) => a.entity_number - b.entity_number);
    for (const touch of drill_touches) belt_touches.push({ kind: "drill", ...touch });
    recycler_touches.sort((a, b) => a.entity_number - b.entity_number);
    for (const touch of recycler_touches) belt_touches.push({ kind: "recycler", ...touch });

    const route_pieces: LayoutRoutePiece[] | undefined = parts.include_route_geometry ? [...world.pieces]
        .sort((a, b) => a.entity_number - b.entity_number)
        .flatMap((piece): LayoutRoutePiece[] => {
            const entity = world.entity(piece.entity_number);
            const line = line_of_piece.get(piece.entity_number);
            if (entity === undefined || !entity.placed || entity.tiles.length === 0 || line === undefined) return [];
            const width = entity.tiles.length === 1 ? 1 : new Set(entity.tiles.map((t) => t.x)).size;
            const height = entity.tiles.length === 1 ? 1 : new Set(entity.tiles.map((t) => t.y)).size;
            return [{
                entity_number: piece.entity_number,
                name: piece.name,
                line,
                kind: piece.kind,
                x: entity.position.x,
                y: entity.position.y,
                width,
                height,
                direction: piece.direction,
                ...(piece.shape !== null && { shape: piece.shape }),
                ...(piece.end !== null && { end: piece.end }),
                ...(piece.partner !== null && { partner: piece.partner }),
                ...(piece.outputs.length > 0 && { outputs: [...piece.outputs].sort(byNumber) }),
                ...(piece.inputs.length > 0 && { inputs: [...piece.inputs].sort(byNumber) }),
                ...(reached.has(piece.entity_number) && entity_of.has(piece.entity_number) && { reached: true as const }),
            }];
        }) : undefined;

    return {
        lines,
        drills,
        inserter_lines,
        belt_touches,
        ...(route_pieces !== undefined && { route_pieces }),
        held: { belts: held_belts, inserters: held_inserters, drills: held_drills },
    };
}
