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

/** Cross-line connections of one modeled config belt line, used to judge whether its drop or take balance is complete. */
export interface BeltLineConnections {
    readonly belt_id: number;
    /** True when another belt line (such as a splitter or loader) feeds into this line. */
    readonly has_incoming_line: boolean;
    /** True when this line feeds into another belt line (such as a splitter or loader). */
    readonly has_outgoing_line: boolean;
    /** True when walking backward through incoming cross-line feeders reaches a line with no build drops (outside supply). */
    readonly has_outside_incoming_line: boolean;
}

/** Read-derived drop landings, pre-side-feed drops, and line boundary connections for at-target belt rates. */
export interface BeltRateHints {
    /** Known drop landings `(inserter_id, lane)` on stretches whose lanes are the belt's own. */
    readonly drop_landings: readonly BeltDropLanding[];
    /** Modeled config inserter IDs whose drop lands on a stub upstream of an internal side feed (lanes swap there). */
    readonly pre_side_feed_inserters: readonly number[];
    /** Cross-line incoming/outgoing connections for each modeled config belt. */
    readonly line_connections: readonly BeltLineConnections[];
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
 * Extracts drop landings `(inserter_id, lane)`, pre-side-feed drop inserters, and cross-line belt connections from
 * the reader's `drop_lanes`, `inserter_lines`, `lines` (`lane_lines`), and `route_pieces`.
 *
 * Copy matching: a whole blueprint read (`whole_layout`) may contain arms from every repeated copy and holds
 * `route_pieces` when a repeated section is cut, whereas `config.inserters` models one unit. `layout.inserter_lines`
 * (`!held_back`) lists only the modeled unit's arms with their config `inserter_id` and `sink_line`, so joining
 * `drop_lanes` by `drop.inserter === arm.entity_number` selects the modeled unit's arms and omits an `inserter_id`
 * if multiple drops ever map to conflicting lanes. A landing on a splitter or upstream of an internal side feed is
 * never handed over as a belt lane because physical lanes swap or split there; pre-side-feed drops are recorded in
 * `pre_side_feed_inserters` so the rate calculation never uses their stub-side direction from the config.
 */
export function beltRateHintsOf(
    layout: Pick<ImportLayout, "drop_lanes" | "inserter_lines" | "lines" | "route_pieces">,
    whole_layout?: Pick<ImportLayout, "drop_lanes" | "route_pieces">,
): BeltRateHints {
    const pieces = layout.route_pieces ?? whole_layout?.route_pieces ?? [];
    const drop_lanes = whole_layout?.drop_lanes ?? layout.drop_lanes;
    if (pieces.length === 0) {
        return { drop_landings: [], pre_side_feed_inserters: [], line_connections: [] };
    }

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
    const pre_side_feed_inserters = new Set<number>();
    const lines_with_drops = new Set<number>();

    for (const drop of drop_lanes) {
        const piece = piece_by_number.get(drop.piece);
        if (piece !== undefined) lines_with_drops.add(piece.line);
        const arm = arm_by_entity.get(drop.inserter);
        if (arm === undefined || piece === undefined) continue;
        if (piece.line === arm.sink_line && pre_side_feed.has(drop.piece)) {
            pre_side_feed_inserters.add(arm.id);
            continue;
        }
        if (drop.line !== 1 && drop.line !== 2) continue;
        if (conflicted.has(arm.id)) continue;
        if (piece.kind !== "belt" && piece.kind !== "underground") continue;
        if (piece.line !== arm.sink_line) continue;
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

    const incomingLinesOf = (first: number): number[] => {
        const incoming = new Set<number>();
        for (const piece of pieces_by_line.get(first) ?? []) {
            for (const before of piece.inputs ?? []) {
                const prev = piece_by_number.get(before);
                if (prev !== undefined && prev.line !== first) incoming.add(prev.line);
            }
        }
        return [...incoming];
    };
    const hasOutgoingLine = (first: number): boolean =>
        (pieces_by_line.get(first) ?? []).some(piece =>
            (piece.outputs ?? []).some(next => {
                const after = piece_by_number.get(next);
                return after !== undefined && after.line !== first;
            }),
        );
    const hasOutsideUpstream = (start: number): boolean => {
        const visited = new Set<number>([start]);
        const stack = incomingLinesOf(start);
        while (stack.length > 0) {
            const current = stack.pop()!;
            if (visited.has(current)) continue;
            visited.add(current);
            const current_pieces = pieces_by_line.get(current) ?? [];
            const is_splitter = current_pieces.length > 0 && current_pieces.every(piece => piece.kind === "splitter");
            const prev_lines = incomingLinesOf(current);
            if (!is_splitter && prev_lines.length === 0 && !lines_with_drops.has(current)) return true;
            for (const prev of prev_lines) if (!visited.has(prev)) stack.push(prev);
        }
        return false;
    };

    const connections_by_belt = new Map<number, BeltLineConnections>();
    for (const line of layout.lines) {
        if (line.belt === null) continue;
        const incoming = incomingLinesOf(line.first);
        const has_incoming_line = incoming.length > 0;
        const has_outgoing_line = hasOutgoingLine(line.first);
        const has_outside_incoming_line = has_incoming_line && hasOutsideUpstream(line.first);
        const prev = connections_by_belt.get(line.belt);
        connections_by_belt.set(line.belt, {
            belt_id: line.belt,
            has_incoming_line: (prev?.has_incoming_line ?? false) || has_incoming_line,
            has_outgoing_line: (prev?.has_outgoing_line ?? false) || has_outgoing_line,
            has_outside_incoming_line: (prev?.has_outside_incoming_line ?? false) || has_outside_incoming_line,
        });
    }

    return {
        drop_landings: [...resolved.entries()]
            .sort(([a], [b]) => a - b)
            .map(([inserter_id, lane]) => ({ inserter_id, lane })),
        pre_side_feed_inserters: [...pre_side_feed_inserters].sort((a, b) => a - b),
        line_connections: [...connections_by_belt.values()].sort((a, b) => a.belt_id - b.belt_id),
    };
}
