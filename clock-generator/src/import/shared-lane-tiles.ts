/**
 * The tiles of a belt lane that several inserters take from, as the paste shows them: the belt from its first feeder to its
 * first taker (`supply_tiles`) and the underground entrances along it (`underground_entrances`).
 */
import { beltPiece, incomingOf, lineLengthOf, onGrid, stepTiles, type BuildGeometry } from "./geometry-paths";
import type { BeltPiece, BuildWorld } from "./world";

/** An inserter that takes the lane's item: the piece it takes from, the physical lane there, and the tiles it reaches along it */
export interface LaneTaker {
    piece: number;
    lane: 1 | 2;
    length: number;
}

export interface SharedLaneTiles {
    supply_tiles?: number;
    underground_entrances?: number[];
}

/** The piece that `piece` hands its items on to without a side load: null at a splitter, a loader, a side load or the end */
function nextInLine(world: BuildWorld, piece: BeltPiece): BeltPiece | null {
    const outputs = world.lineAfter(piece);
    if (outputs.length !== 1 || !beltPiece(outputs[0]) || piece.side_loads.length > 0) return null;
    return incomingOf(outputs[0]) === piece.direction ? outputs[0] : null;
}

/** The piece that feeds `piece` from behind, or through its tunnel */
function previousInLine(world: BuildWorld, piece: BeltPiece): BeltPiece | null {
    const tunnel = piece.kind === "underground" && piece.end === "output" && piece.partner !== null ? world.piece(piece.partner) : undefined;
    const feeders = tunnel === undefined ? world.inputsOf(piece) : [tunnel];
    return feeders.find(feeder => beltPiece(feeder) && nextInLine(world, feeder) === piece) ?? null;
}

/** The pieces of the one belt lane through `start`, from upstream to downstream; null for a loop, which has no first piece */
function chainThrough(world: BuildWorld, start: BeltPiece): BeltPiece[] | null {
    const chain = [start];
    for (let piece = previousInLine(world, start); piece !== null; piece = previousInLine(world, piece)) {
        if (piece === start) return null;
        chain.unshift(piece);
    }
    for (let piece = nextInLine(world, start); piece !== null; piece = nextInLine(world, piece)) chain.push(piece);
    return chain;
}

/**
 * The tiles of the lane that the takers share, from the middle of the pickup tile of the most upstream one. Neither length is
 * known where the takers do not all stand on one belt. No entrance is given where the belt turns between them. The supply length is left out where the paste does not show the first
 * place where items come onto the lane.
 */
export function sharedLaneTilesOf(world: BuildWorld, { landings }: Pick<BuildGeometry, "landings">, takers: readonly LaneTaker[]): SharedLaneTiles {
    const start = takers.length === 0 ? undefined : world.piece(takers[0].piece);
    const chain = beltPiece(start) ? chainThrough(world, start) : null;
    if (chain === null) return {};
    const { lane } = takers[0];
    // an underground end counts its whole tile here: the game's half line and the tunnel together are the tiles between the ends
    const lengthOf = (piece: BeltPiece) => piece.kind === "underground" ? 1 : lineLengthOf(world, piece.entity_number, lane) ?? 1;
    const middle_of = new Map<number, number>();
    let middle = 0;
    chain.forEach((piece, index) => {
        const before = chain[index - 1];
        if (before !== undefined) middle += before.partner === piece.entity_number ? stepTiles(world, before, piece) : (lengthOf(before) + lengthOf(piece)) / 2;
        middle_of.set(piece.entity_number, middle);
    });
    const reaches = takers.flatMap(({ piece, length }) => {
        const at = middle_of.get(piece);
        return at === undefined ? [] : [{ at, end: at + length / 2, tile: world.entity(piece)!.position }];
    });
    if (reaches.length < takers.length) return {};
    const first = Math.min(...reaches.map(({ at }) => at));
    const last_end = Math.max(...reaches.map(({ end }) => end));

    // the copies of a row are placed by the map, so a lane that turns between its takers has no entrances in their tiles
    const first_tile = reaches.find(({ at }) => at === first)!.tile;
    const straight = (["x", "y"] as const).some(axis => reaches.every(({ at, tile }) =>
        Math.abs(Math.abs(tile[axis] - first_tile[axis]) - (at - first)) < 1e-6));
    const entrances = !straight ? [] : chain.filter(piece => piece.kind === "underground" && piece.end === "input" && piece.partner !== null)
        .map(piece => middle_of.get(piece.entity_number)!).filter(at => at < last_end).map(at => onGrid(at - first));

    const upstream = chain.filter(piece => middle_of.get(piece.entity_number)! <= first);
    // an exit with no entrance gets its items from outside the paste, and every other input comes from a splitter or a side load
    const fed_by_chain = !(upstream[0].kind === "underground" && upstream[0].end === "output")
        && upstream.every((piece, index) => piece.inputs.every(input => input === upstream[index - 1]?.entity_number));
    const before_first = new Map(upstream.slice(0, -1).map(piece => [piece.entity_number, middle_of.get(piece.entity_number)!]));
    const landed = landings.filter(landing => before_first.has(landing.piece) && (landing.line === null || landing.line === lane));
    const supply = fed_by_chain && landed.length > 0 && landed.every(landing => landing.line !== null)
        ? onGrid(first - Math.min(...landed.map(landing => before_first.get(landing.piece)!))) : 0;
    // the schema refuses items that come onto the lane inside a pickup
    const shown = supply > 0 && supply >= Math.max(...takers.map(({ length }) => length)) / 2;
    return { ...(shown && { supply_tiles: supply }), ...(entrances.length > 0 && { underground_entrances: entrances }) };
}
