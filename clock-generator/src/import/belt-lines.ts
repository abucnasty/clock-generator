/**
 * The belt lines of a world: pieces joined through their inputs, outputs and underground partners. A splitter joins no
 * piece, so it is a line alone and the belts at its sides are lines of their own. This file loads no game data.
 */
import { ConnectedComponents } from "../common/connected-components";
import type { BuildWorld } from "./world";

/** The pieces of each line, sorted, by the first of them: entity numbers of the blueprint */
export function beltLinesOf(world: BuildWorld): Map<number, number[]> {
    // world.pieces is sorted by entity number, so the first member of each line is its lowest entity number
    const connected = new ConnectedComponents(world.pieces.map(p => p.entity_number));
    const join = (a: number, b: number) => {
        if (!connected.has(a) || !connected.has(b)) return;
        if (world.piece(a)!.kind === "splitter" || world.piece(b)!.kind === "splitter") return;
        connected.join(a, b);
    };
    for (const p of world.pieces) {
        for (const q of [...p.inputs, ...p.outputs]) join(p.entity_number, q);
        if (p.partner !== null) join(p.entity_number, p.partner);
    }
    return new Map(connected.groups().map(line => [line[0], line]));
}
