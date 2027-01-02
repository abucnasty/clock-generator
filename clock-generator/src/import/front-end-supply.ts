import { ofKind, type BuildEntity } from "./build-entity";
import { infinityChestSupply } from "./chest-offer";
import type { Landing } from "./geometry-paths";
import type { BeltPiece, BuildWorld } from "./world";

/**
 * Whether what takes from an entity brings items from outside the build: it is an infinity chest that supplies itself.
 */
export function stocksItems(world: BuildWorld, entity_number: number | undefined, reads: ReadonlyMap<number, BuildEntity>): boolean {
    if (entity_number === undefined || world.entity(entity_number)?.prototype !== "infinity-container") return false;
    return infinityChestSupply(ofKind(reads.get(entity_number), "chest")).kind === "itself";
}

/**
 * Whether the build itself fills the belt that a pickup is on: something other than a taker of a stocked infinity chest
 * puts items on the piece or on one upstream of it. The build then decides if the belt stays full, so nothing is assumed.
 */
export function isFilledByBuild(world: BuildWorld, landings: readonly Landing[], pickup: BeltPiece): boolean {
    const filled = new Set(landings.filter(landing => !landing.from_stock).map(landing => landing.piece));
    const seen = new Set<number>();
    const pending = [pickup];
    for (let piece = pending.pop(); piece !== undefined; piece = pending.pop()) {
        if (seen.has(piece.entity_number)) continue;
        seen.add(piece.entity_number);
        if (filled.has(piece.entity_number)) return true;
        pending.push(...world.inputsOf(piece));
        // the graph joins the two ends of an underground pair as partners, not as an input
        const entrance = piece.end === "output" && piece.partner !== null ? world.piece(piece.partner) : undefined;
        if (entrance !== undefined) pending.push(entrance);
    }
    return false;
}
