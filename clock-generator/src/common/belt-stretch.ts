import type { ImportLayout } from "../import/outcome";

/** Minimal geometry of a placed route piece needed to detect internal side feeds on a belt line. */
export interface BeltStretchPiece {
    readonly entity_number: number;
    readonly line: number;
    readonly kind: string;
    readonly direction: number;
    readonly shape?: string;
    readonly end?: string;
    readonly partner?: number;
    readonly inputs?: readonly number[];
    readonly outputs?: readonly number[];
}

/** Known drop landing of one modeled config inserter onto a lane (`1 | 2`) of its config belt. */
export interface BeltDropLanding {
    readonly inserter_id: number;
    readonly lane: 1 | 2;
}

/**
 * True when `from` runs from the side into a straight belt or underground end, where its items change lanes.
 * Shared between layout lane tracing, belt labels, and at-target lane rates so all three agree on where lanes swap.
 */
export function isSideFeedEdge(
    from: Pick<BeltStretchPiece, "kind" | "direction" | "end">,
    to: Pick<BeltStretchPiece, "kind" | "direction" | "shape">,
): boolean {
    if (from.kind === "splitter" || to.kind === "splitter" || to.kind === "loader") return false;
    if (from.kind === "underground" && from.end === "input") return false;
    if (to.kind === "belt" && (to.shape === "left" || to.shape === "right")) return false;
    return (from.direction - to.direction) % 8 !== 0;
}

/**
 * Pieces on a single belt line that lie upstream of an internal side feed: on those stretches, physical lanes do not
 * match the downstream numbered belt's lanes.
 */
export function preSideFeedPiecesOf(pieces: readonly BeltStretchPiece[]): ReadonlySet<number> {
    const by_number = new Map(pieces.map(piece => [piece.entity_number, piece]));
    const upstream = new Set<number>();
    const pending: number[] = [];
    for (const from of pieces) {
        for (const next of from.outputs ?? []) {
            const to = by_number.get(next);
            if (to !== undefined && isSideFeedEdge(from, to)) pending.push(from.entity_number);
        }
    }
    for (let number = pending.pop(); number !== undefined; number = pending.pop()) {
        if (upstream.has(number)) continue;
        const piece = by_number.get(number);
        if (piece === undefined) continue;
        upstream.add(number);
        if (piece.partner !== undefined && piece.end === "output" && by_number.has(piece.partner)) {
            pending.push(piece.partner);
        }
        for (const before of piece.inputs ?? []) if (by_number.has(before)) pending.push(before);
    }
    return upstream;
}

/**
 * Known drop landings `(inserter_id, lane)` built from the reader's `drop_lanes`, `inserter_lines`, `lines`
 * (`lane_lines`), and `route_pieces`.
 *
 * Copy matching: a whole blueprint read (`whole_layout`) may contain arms from every repeated copy and holds
 * `route_pieces` when a repeated section is cut, whereas `config.inserters` models one unit. `layout.inserter_lines`
 * (`!held_back`) lists only the modeled unit's arms with their config `inserter_id` and `sink_line`, so joining
 * `drop_lanes` by `drop.inserter === arm.entity_number` selects the modeled unit's arms and omits an `inserter_id`
 * if multiple drops ever map to conflicting lanes. A landing on a splitter or upstream of an internal side feed is
 * never handed over because physical lanes swap or split there.
 */
export function knownDropLandingsOf(
    layout: Pick<ImportLayout, "drop_lanes" | "inserter_lines" | "lines" | "route_pieces">,
    whole_layout?: Pick<ImportLayout, "drop_lanes" | "route_pieces">,
): BeltDropLanding[] {
    const pieces = layout.route_pieces ?? whole_layout?.route_pieces ?? [];
    const drop_lanes = whole_layout?.drop_lanes ?? layout.drop_lanes;
    if (drop_lanes.length === 0 || pieces.length === 0) return [];

    const arm_by_entity = new Map<number, { readonly id: number; readonly sink_line: number }>();
    for (const arm of layout.inserter_lines) {
        if (!arm.held_back && arm.sink_line !== null) {
            arm_by_entity.set(arm.entity_number, { id: arm.id, sink_line: arm.sink_line });
        }
    }

    const piece_by_number = new Map<number, BeltStretchPiece>();
    const pieces_by_line = new Map<number, BeltStretchPiece[]>();
    for (const piece of pieces) {
        piece_by_number.set(piece.entity_number, piece);
        const list = pieces_by_line.get(piece.line);
        if (list === undefined) pieces_by_line.set(piece.line, [piece]);
        else list.push(piece);
    }

    const pre_side_feed = new Set<number>();
    for (const line_pieces of pieces_by_line.values()) {
        for (const number of preSideFeedPiecesOf(line_pieces)) pre_side_feed.add(number);
    }

    const line_by_first = new Map(layout.lines.map(line => [line.first, line]));
    const resolved = new Map<number, 1 | 2>();
    const conflicted = new Set<number>();

    for (const drop of drop_lanes) {
        if (drop.line !== 1 && drop.line !== 2) continue;
        const arm = arm_by_entity.get(drop.inserter);
        if (arm === undefined || conflicted.has(arm.id)) continue;
        const piece = piece_by_number.get(drop.piece);
        if (piece === undefined || (piece.kind !== "belt" && piece.kind !== "underground")) continue;
        if (piece.line !== arm.sink_line || pre_side_feed.has(drop.piece)) continue;
        const line = line_by_first.get(arm.sink_line);
        if (line === undefined || line.belt === null || line.lane_lines === null) continue;
        const lane_index = line.lane_lines.indexOf(drop.line);
        if (lane_index !== 0 && lane_index !== 1) continue;
        const lane = (lane_index + 1) as 1 | 2;
        const prev = resolved.get(arm.id);
        if (prev !== undefined && prev !== lane) {
            resolved.delete(arm.id);
            conflicted.add(arm.id);
        } else {
            resolved.set(arm.id, lane);
        }
    }

    return [...resolved.entries()]
        .sort(([a], [b]) => a - b)
        .map(([inserter_id, lane]) => ({ inserter_id, lane }));
}
