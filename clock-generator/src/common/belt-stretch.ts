import type { ImportLayout, LayoutBeltTouch } from "../import/outcome";
import type { BeltShape, EndType, PieceKind } from "../import/world";

function assertNever(value: never): never {
    throw new Error(`Unhandled belt piece value: ${String(value)}`);
}

/** Minimal geometry of a placed route piece needed to detect internal side feeds, loops, and line boundaries. */
export interface BeltStretchPiece {
    readonly entity_number: number;
    readonly line: number;
    readonly kind: PieceKind;
    readonly direction: number;
    readonly shape?: BeltShape;
    readonly end?: EndType;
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
 * Picture-derived boundary facts for one modeled config belt line, gathered from the whole read before any section cut
 * or left-out rule. Every field defaults to incomplete when missing.
 */
export interface BeltLineConnections {
    readonly belt_id: number;
    /** True when another belt line (such as a splitter) feeds into this line. */
    readonly has_incoming_line: boolean;
    /** True when this line feeds into another belt line (such as a splitter). */
    readonly has_outgoing_line: boolean;
    /** True when walking backward through incoming cross-line feeders reaches a line with no build drops or an unmodeled entry. */
    readonly has_outside_incoming_line: boolean;
    /** True when an in-line piece (output/unknown loader), unknown upstream neighbour, or uncounted entity (left-out/other-part arm, left-out drill, recycler) can add items to this line. */
    readonly has_unmodeled_entry: boolean;
    /** True when an in-line piece (input/unknown loader), unknown downstream neighbour, or uncounted entity (left-out/other-part arm) can remove items from this line. */
    readonly has_unmodeled_exit: boolean;
    /** True when a sibling copy unit of the same equal-recipe chosen part drops onto this line (counted only when copies > 1). */
    readonly has_sibling_copy_entry: boolean;
    /** True when a sibling copy unit of the same equal-recipe chosen part takes from this line (counted only when copies > 1). */
    readonly has_sibling_copy_exit: boolean;
    /** True when the belt line feeds back into itself in a directed cycle (items circulate round the line). */
    readonly has_self_loop: boolean;
}

/** Read-derived drop landings, pre-side-feed drops, and picture-level line boundary facts for at-target belt rates. */
export interface BeltRateHints {
    /** Known drop landings `(inserter_id, lane)` on stretches whose lanes are the belt's own. */
    readonly drop_landings: readonly BeltDropLanding[];
    /** Modeled config inserter IDs whose drop lands on a stub upstream of an internal side feed (lanes swap there). */
    readonly pre_side_feed_inserters: readonly number[];
    /** Picture-level boundary facts for each modeled config belt; belts missing from this list are treated as incomplete. */
    readonly line_connections: readonly BeltLineConnections[];
}

/** Minimal read shape needed by `beltRateHintsOf`; satisfied directly by `ImportBuild`. */
export interface BeltRateHintsBuild {
    readonly layout: Pick<ImportLayout, "drop_lanes" | "inserter_lines" | "lines" | "drills" | "route_pieces" | "belt_touches">;
    readonly whole?: {
        readonly layout: Pick<ImportLayout, "drop_lanes" | "inserter_lines" | "drills" | "route_pieces" | "belt_touches">;
        readonly machines?: readonly { readonly id: number; readonly recipe: { readonly name: string; readonly quality?: string } }[];
        readonly entities?: readonly { readonly entity_number: number; readonly row?: { readonly list: string; readonly id: number } }[];
    } | null;
    readonly selection?: { readonly units: readonly number[]; readonly parts: readonly number[] } | null;
    readonly units?: readonly {
        readonly key: number;
        readonly part: number;
        readonly machines: readonly number[];
        readonly drills: readonly number[];
        readonly inserters: readonly number[];
    }[];
    readonly parts?: readonly { readonly key: number; readonly units: readonly number[]; readonly copies?: number }[];
}

/** Exhaustive classification of whether an in-line route piece can introduce or remove items outside the transfer plan. */
function pieceUnmodeledBoundary(piece: Pick<BeltStretchPiece, "kind" | "end">): { readonly entry: boolean; readonly exit: boolean } {
    switch (piece.kind) {
        case "belt":
        case "underground":
            return { entry: false, exit: false };
        case "splitter":
            return { entry: true, exit: true };
        case "loader": {
            const end = piece.end;
            if (end === undefined) return { entry: true, exit: true };
            switch (end) {
                case "output":
                    return { entry: true, exit: false };
                case "input":
                    return { entry: false, exit: true };
                default:
                    return assertNever(end);
            }
        }
        default:
            return assertNever(piece.kind);
    }
}

/**
 * True when `from` runs from the side into a straight belt or underground end, where its items change lanes.
 * Shared between layout lane tracing, belt labels, and at-target lane rates so all three agree on where lanes swap.
 */
export function isSideFeedEdge(
    from: Pick<BeltStretchPiece, "kind" | "direction" | "end">,
    to: Pick<BeltStretchPiece, "kind" | "direction" | "shape">,
): boolean {
    switch (from.kind) {
        case "splitter":
            return false;
        case "underground":
            if (from.end === "input") return false;
            break;
        case "belt":
        case "loader":
            break;
        default:
            return assertNever(from.kind);
    }
    switch (to.kind) {
        case "splitter":
        case "loader":
            return false;
        case "belt":
            if (to.shape === "left" || to.shape === "right") return false;
            break;
        case "underground":
            break;
        default:
            return assertNever(to.kind);
    }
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

/** True when the pieces of one belt line form a directed cycle (items circulate back into the line itself). */
function hasSelfLoop(pieces: readonly BeltStretchPiece[]): boolean {
    const in_line = new Map(pieces.map(piece => [piece.entity_number, piece]));
    const color = new Map<number, 1 | 2>();
    const dfs = (entity_number: number): boolean => {
        color.set(entity_number, 1);
        const piece = in_line.get(entity_number);
        if (piece !== undefined) {
            for (const next of piece.outputs ?? []) {
                if (!in_line.has(next)) continue;
                const state = color.get(next);
                if (state === 1) return true;
                if (state === undefined && dfs(next)) return true;
            }
            if (piece.kind === "underground" && piece.end === "input" && piece.partner !== undefined && in_line.has(piece.partner)) {
                const state = color.get(piece.partner);
                if (state === 1) return true;
                if (state === undefined && dfs(piece.partner)) return true;
            }
        }
        color.set(entity_number, 2);
        return false;
    };
    for (const piece of pieces) {
        if (color.get(piece.entity_number) === undefined && dfs(piece.entity_number)) return true;
    }
    return false;
}

function siblingCopyEntitiesOf(source: BeltRateHintsBuild): {
    readonly inserters: ReadonlySet<number>;
    readonly drills: ReadonlySet<number>;
} {
    const inserters = new Set<number>();
    const drills = new Set<number>();
    const selection = source.selection;
    const whole = source.whole;
    if (selection === null || selection === undefined || whole === null || whole === undefined) {
        return { inserters, drills };
    }
    const units = source.units ?? [];
    if (units.length === 0) return { inserters, drills };

    const whole_modeled_inserters = new Set(whole.layout.inserter_lines.filter(a => !a.held_back).map(a => a.entity_number));
    const whole_modeled_drills = new Set(whole.layout.drills.filter(d => d.drill !== null).map(d => d.entity_number));
    const selected_unit_keys = new Set(selection.units);
    const selected_part_keys = new Set(selection.parts);
    const equal_copy_parts = new Set((source.parts ?? []).filter(part => part.copies !== undefined).map(part => part.key));

    const machine_recipe_by_id = new Map(
        (whole.machines ?? []).map(machine => [machine.id, `${machine.recipe.name}@${machine.recipe.quality ?? "normal"}`]),
    );
    const machine_id_by_entity = new Map<number, number>();
    for (const entity of whole.entities ?? []) {
        if (entity.row?.list === "machines") machine_id_by_entity.set(entity.entity_number, entity.row.id);
    }
    const recipeSignatureOf = (unit: NonNullable<BeltRateHintsBuild["units"]>[number]): string | null => {
        if (unit.machines.length === 0) return null;
        const recipes = new Set<string>();
        for (const entity_number of unit.machines) {
            const id = machine_id_by_entity.get(entity_number);
            const recipe = id === undefined ? undefined : machine_recipe_by_id.get(id);
            if (recipe === undefined) return null;
            recipes.add(recipe);
        }
        return [...recipes].sort().join("|");
    };

    const selected_signatures = new Set<string>();
    for (const unit of units) {
        if (!selected_unit_keys.has(unit.key)) continue;
        const sig = recipeSignatureOf(unit);
        if (sig !== null) selected_signatures.add(sig);
    }

    for (const unit of units) {
        if (selected_unit_keys.has(unit.key)) continue;
        if (!selected_part_keys.has(unit.part)) continue;
        const same_part_copy = equal_copy_parts.has(unit.part)
            || (() => {
                const sig = recipeSignatureOf(unit);
                return sig !== null && selected_signatures.has(sig);
            })();
        if (!same_part_copy) continue;
        for (const ins of unit.inserters) if (whole_modeled_inserters.has(ins)) inserters.add(ins);
        for (const drill of unit.drills) if (whole_modeled_drills.has(drill)) drills.add(drill);
    }
    return { inserters, drills };
}

/**
 * Extracts picture-first drop landings `(inserter_id, lane)`, pre-side-feed drop inserters, and belt line boundary
 * facts from the read (`drop_lanes`, `inserter_lines`, `lines`, `drills`, `route_pieces`, and `belt_touches`).
 *
 * Picture-first completeness: starting from the whole read before any section cut or left-out rule, every inserter,
 * drill, recycler, loader, neighbour piece, and self-loop on a belt line is inspected. Any touching entity that is not
 * in the modeled unit (nor a sibling copy of the same equal-recipe chosen part when `copies > 1`) marks its side
 * incomplete; missing `route_pieces`, missing `belt_touches`, or unknown neighbours yield no complete connection entry.
 *
 * Copy matching: a whole blueprint read (`whole.layout`) holds all copies' `drop_lanes`, `route_pieces`, and
 * `belt_touches` when a section is cut, whereas `layout.inserter_lines` (`!held_back`) lists only the modeled unit's
 * arms with their config `inserter_id` and `sink_line`. Joining `drop_lanes` by `drop.inserter === arm.entity_number`
 * selects the modeled unit's arms and omits an `inserter_id` on conflicting lanes. Pre-side-feed drops are recorded in
 * `pre_side_feed_inserters` so config stub-side direction is never used where physical lanes swap.
 */
export function beltRateHintsOf(source: BeltRateHintsBuild): BeltRateHints {
    const layout = source.layout;
    const whole_layout = source.whole?.layout ?? layout;
    const pieces = whole_layout.route_pieces ?? layout.route_pieces ?? [];
    const drop_lanes = whole_layout.drop_lanes;
    const belt_touches = whole_layout.belt_touches;
    if (pieces.length === 0 || belt_touches === undefined) {
        return { drop_landings: [], pre_side_feed_inserters: [], line_connections: [] };
    }

    const arm_by_entity = new Map<number, { readonly id: number; readonly sink_line: number }>();
    const modeled_inserters = new Set<number>();
    for (const arm of layout.inserter_lines) {
        if (arm.held_back) continue;
        modeled_inserters.add(arm.entity_number);
        if (arm.sink_line !== null) {
            arm_by_entity.set(arm.entity_number, { id: arm.id, sink_line: arm.sink_line });
        }
    }
    const modeled_drills = new Set(layout.drills.filter(d => d.drill !== null).map(d => d.entity_number));
    const sibling_copies = siblingCopyEntitiesOf(source);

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

    const uncounted_entry_lines = new Set<number>();
    const uncounted_exit_lines = new Set<number>();
    const sibling_copy_entry_lines = new Set<number>();
    const sibling_copy_exit_lines = new Set<number>();

    const recordTouch = (touch: LayoutBeltTouch): void => {
        switch (touch.kind) {
            case "inserter": {
                for (const line of touch.unknown_lines ?? []) {
                    uncounted_entry_lines.add(line);
                    uncounted_exit_lines.add(line);
                }
                if (modeled_inserters.has(touch.entity_number)) return;
                if (sibling_copies.inserters.has(touch.entity_number)) {
                    if (touch.sink_line !== null) sibling_copy_entry_lines.add(touch.sink_line);
                    if (touch.source_line !== null) sibling_copy_exit_lines.add(touch.source_line);
                    return;
                }
                if (touch.sink_line !== null) uncounted_entry_lines.add(touch.sink_line);
                if (touch.source_line !== null) uncounted_exit_lines.add(touch.source_line);
                return;
            }
            case "drill": {
                if (modeled_drills.has(touch.entity_number)) return;
                if (sibling_copies.drills.has(touch.entity_number)) {
                    sibling_copy_entry_lines.add(touch.sink_line);
                    return;
                }
                uncounted_entry_lines.add(touch.sink_line);
                return;
            }
            case "recycler": {
                uncounted_entry_lines.add(touch.sink_line);
                return;
            }
            default:
                assertNever(touch);
        }
    };
    for (const touch of belt_touches) recordTouch(touch);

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
    const hasUnknownEntryNeighbour = (first: number): boolean =>
        (pieces_by_line.get(first) ?? []).some(piece =>
            (piece.inputs ?? []).some(before => !piece_by_number.has(before))
            || (piece.partner !== undefined && !piece_by_number.has(piece.partner)),
        );
    const hasUnknownExitNeighbour = (first: number): boolean =>
        (pieces_by_line.get(first) ?? []).some(piece =>
            (piece.outputs ?? []).some(next => !piece_by_number.has(next))
            || (piece.partner !== undefined && !piece_by_number.has(piece.partner)),
        );
    const hasUnmodeledEntry = (first: number): boolean =>
        uncounted_entry_lines.has(first)
        || hasUnknownEntryNeighbour(first)
        || (pieces_by_line.get(first) ?? []).some(piece => pieceUnmodeledBoundary(piece).entry);
    const hasUnmodeledExit = (first: number): boolean =>
        uncounted_exit_lines.has(first)
        || hasUnknownExitNeighbour(first)
        || (pieces_by_line.get(first) ?? []).some(piece => pieceUnmodeledBoundary(piece).exit);

    const hasOutsideUpstream = (start: number): boolean => {
        const visited = new Set<number>([start]);
        const stack = incomingLinesOf(start);
        while (stack.length > 0) {
            const current = stack.pop()!;
            if (visited.has(current)) continue;
            visited.add(current);
            const current_pieces = pieces_by_line.get(current) ?? [];
            const is_splitter = current_pieces.length > 0 && current_pieces.every(piece => piece.kind === "splitter");
            if (!is_splitter && hasUnmodeledEntry(current)) return true;
            if (!is_splitter && hasSelfLoop(current_pieces)) return true;
            const prev_lines = incomingLinesOf(current);
            if (!is_splitter && prev_lines.length === 0 && !lines_with_drops.has(current)) return true;
            for (const prev of prev_lines) if (!visited.has(prev)) stack.push(prev);
        }
        return false;
    };

    const connections_by_belt = new Map<number, BeltLineConnections>();
    for (const line of layout.lines) {
        if (line.belt === null) continue;
        const line_pieces = pieces_by_line.get(line.first);
        if (line_pieces === undefined || line_pieces.length === 0) continue;
        const incoming = incomingLinesOf(line.first);
        const has_incoming_line = incoming.length > 0;
        const has_outgoing_line = hasOutgoingLine(line.first);
        const has_outside_incoming_line = has_incoming_line && hasOutsideUpstream(line.first);
        const has_unmodeled_entry = hasUnmodeledEntry(line.first);
        const has_unmodeled_exit = hasUnmodeledExit(line.first);
        const has_sibling_copy_entry = sibling_copy_entry_lines.has(line.first);
        const has_sibling_copy_exit = sibling_copy_exit_lines.has(line.first);
        const has_self_loop = hasSelfLoop(line_pieces);
        const prev = connections_by_belt.get(line.belt);
        connections_by_belt.set(line.belt, {
            belt_id: line.belt,
            has_incoming_line: (prev?.has_incoming_line ?? false) || has_incoming_line,
            has_outgoing_line: (prev?.has_outgoing_line ?? false) || has_outgoing_line,
            has_outside_incoming_line: (prev?.has_outside_incoming_line ?? false) || has_outside_incoming_line,
            has_unmodeled_entry: (prev?.has_unmodeled_entry ?? false) || has_unmodeled_entry,
            has_unmodeled_exit: (prev?.has_unmodeled_exit ?? false) || has_unmodeled_exit,
            has_sibling_copy_entry: (prev?.has_sibling_copy_entry ?? false) || has_sibling_copy_entry,
            has_sibling_copy_exit: (prev?.has_sibling_copy_exit ?? false) || has_sibling_copy_exit,
            has_self_loop: (prev?.has_self_loop ?? false) || has_self_loop,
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
