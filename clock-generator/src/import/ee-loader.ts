import { EDITOR_LOADER } from "../entities/record/kinds";
import { buildEntitiesOf, endTypeOf, ofKind, type BuildEntity, type EntityInput } from "./build-entity";
import type { BeltLine, BuildGeometry } from "./geometry-paths";
import { tileOf, turnedVector, type BuildWorld, type PlacedEntity } from "./world";

/**
 * Editor Extensions uses a one-tile loader with two per-lane filters
 * mirrored into a hidden chest. Only the common item is evidence here. Keep the
 * loader out of the physical graph, which models a separate chest and belt end.
 */
export function editorLoaderItems(world: BuildWorld, geometry: BuildGeometry, entities: ReadonlyMap<number, EntityInput>) {
    const items = new Map<number, string>();
    const reads = buildEntitiesOf(world, entities.values());
    if (![...reads.values()].some(e => e.prototype === EDITOR_LOADER)) return items;
    const lines = new Map<number, BeltLine>();
    for (const line of geometry.lines) for (const n of line.pieces) lines.set(n, line);
    const drops = new Set(geometry.drops.map(d => d.piece));
    // Unknown outputs are absent from the belt graph. Count them as competing
    // sources even if their filters or direction would not qualify for inference.
    const sources = new Map<BeltLine, { loader: BuildEntity; start: PlacedEntity } | null>();
    const occupied = new Set<string>();
    const overlaps = new Set<string>();
    for (const e of reads.values()) {
        const { x, y } = e.position;
        const key = `${x},${y}`;
        if (occupied.has(key)) overlaps.add(key);
        occupied.add(key);
        if (endTypeOf(e) !== "output" || world.piece(e.entity_number) || ![0, 4, 8, 12].includes(e.direction)) continue;
        const step = turnedVector({ x: 0, y: -1 }, e.direction);
        const start = world.entityAt(tileOf({ x: x + step.x, y: y + step.y }));
        if (!start) continue;
        const line = lines.get(start.entity_number);
        if (!line || !line.pickups.length) continue;
        sources.set(line, sources.has(line) ? null : { loader: e, start });
    }
    for (const [line, source] of sources) {
        if (!source) continue;
        const { start } = source;
        const e = ofKind(source.loader, "loader");
        if (e?.prototype !== EDITOR_LOADER || e.filter_mode !== "whitelist" || e.circuit_set?.enabled || e.mirror
            || e.filters.length !== 2 || !e.explicit_filter_qualities) continue;
        const [a, b] = e.filters;
        if (a.index !== 1 || b.index !== 2 || !a.item || a.item !== b.item || a.quality !== "normal"
            || b.quality !== "normal" || a.comparator !== "=" || b.comparator !== "=") continue;
        const { x, y } = e.position;
        if (!Number.isInteger(x - 0.5) || !Number.isInteger(y - 0.5) || world.entityAt(tileOf(e.position))
            || overlaps.has(`${x},${y}`)) continue;
        if (start.direction !== e.direction) continue;
        // Follow one uninterrupted path covering the entire line, including underground pairs.
        const remaining = new Set(line.pieces);
        let piece = world.piece(start.entity_number);
        let previous: number | undefined;
        while (piece && remaining.delete(piece.entity_number)) {
            const position = world.entity(piece.entity_number)!.position;
            if (overlaps.has(`${position.x},${position.y}`) || drops.has(piece.entity_number)
                || piece.side_loads.length || piece.kind === "splitter" || piece.kind === "loader"
                || piece.inputs.some(n => n !== previous) || (piece.kind === "underground" &&
                    (piece.partner === null || (piece.end === "output" && piece.partner !== previous)))) break;
            const next = world.lineAfter(piece);
            if (!next.length && !remaining.size) items.set(line.first, a.item);
            previous = piece.entity_number;
            piece = next.length === 1 ? next[0] : undefined;
        }
    }
    return items;
}
