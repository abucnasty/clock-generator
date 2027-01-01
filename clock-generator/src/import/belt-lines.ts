/**
 * The belt lines of a world: pieces joined through their inputs, outputs and underground partners. A splitter joins no
 * piece, so it is a line alone and the belts at its sides are lines of their own. This file loads nothing.
 */
import type { BuildWorld } from "./world";

/** The pieces of each line, sorted, by the first of them: entity numbers of the blueprint */
export function beltLinesOf(world: BuildWorld): Map<number, number[]> {
    const parent = new Map<number, number>();
    const find = (n: number): number => {
        let r = n;
        while (parent.get(r) !== r) r = parent.get(r)!;
        parent.set(n, r);
        return r;
    };
    const join = (a: number, b: number) => {
        if (!parent.has(a) || !parent.has(b)) return;
        if (world.piece(a)!.kind === "splitter" || world.piece(b)!.kind === "splitter") return;
        const ra = find(a), rb = find(b);
        if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
    };
    for (const p of world.pieces) parent.set(p.entity_number, p.entity_number);
    for (const p of world.pieces) {
        for (const q of [...p.inputs, ...p.outputs]) join(p.entity_number, q);
        if (p.partner !== null) join(p.entity_number, p.partner);
    }
    // the pieces of a world are sorted by entity number, so each line is too
    const lines = new Map<number, number[]>();
    for (const p of world.pieces) {
        const r = find(p.entity_number);
        const line = lines.get(r);
        if (line) line.push(p.entity_number);
        else lines.set(r, [p.entity_number]);
    }
    return lines;
}
