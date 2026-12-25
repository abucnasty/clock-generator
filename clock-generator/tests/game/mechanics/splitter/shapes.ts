import type { JoinLayout, JoinLine, JoinSplitter } from "../../../../src/entities/belt/join/join-model";
import { LOADER_LINE_LENGTH, SPLITTER_INPUT_LINE_LENGTH, SPLITTER_OUTPUT_LINE_LENGTH, STRAIGHT_LINE_LENGTH } from "../../../../src/entities/belt/join/join-rules";
import type { ShapeEntity } from "../belt-join/cases";
import type { Side } from "./cases";

/**
 * Shapes of the splitter family that the belt join family does not have: the splitter with another number of belts, two
 * splitters in a row, each of them turned to any direction, and two splitters that face each other. A tile, a line's name
 * and a position are as in ../belt-join/cases.ts: a line is `x,y/n`, with the piece's top-left tile.
 */

export interface Shape {
    entities: ShapeEntity[];
    layout: JoinLayout;
    /** The first belt of each input, the piece that streams go onto */
    feeds: Record<Side, string>;
    /** The end chest behind each output, and the loader before it */
    ends: Record<Side, { chest: [number, number]; loader: string }>;
}

/** A piece of a shape: its entity, and its size in tiles */
interface Piece { entity: ShapeEntity; width: number; height: number }

const ROW: Record<Side, 0 | 1> = { left: 0, right: 1 };
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const LANES = [1, 2] as const;

export const beltAt = (x: number, y: number, direction: number): Piece =>
    ({ entity: { name: "turbo-transport-belt", x: x + 0.5, y: y + 0.5, direction }, width: 1, height: 1 });

const topLeft = ({ entity, width, height }: Piece): [number, number] => [entity.x - width / 2, entity.y - height / 2];

/** A splitter's lines by its top-left tile: 1 to 4 are its inputs, 5 to 8 its outputs, left before right as it faces */
export const splitterAt = (key: string): JoinSplitter => ({
    inputs: { left: [`${key}/1`, `${key}/2`], right: [`${key}/3`, `${key}/4`] },
    outputs: { left: [`${key}/5`, `${key}/6`], right: [`${key}/7`, `${key}/8`] },
    input_priority: "none", output_priority: "none",
});

/**
 * Two rows of belts that head east from tile 0 to `last`, with a splitter over both rows at each tile of `splitters`, and
 * a loader and an end chest behind each row; without the belts, loader and chest behind the last splitter's output `bare`.
 */
function rows(splitters: number[], last: number, bare?: Side): { pieces: Piece[]; shape: Shape } {
    const pieces: Piece[] = splitters.map(x => ({ entity: { name: "turbo-splitter", x: x + 0.5, y: 1, direction: 4 }, width: 1, height: 2 }));
    const lines: JoinLine[] = [];
    for (const side of ["left", "right"] as const) {
        const y = ROW[side];
        const tiles = range(0, side === bare ? splitters.at(-1)! : last);
        for (const x of tiles) if (!splitters.includes(x)) pieces.push(beltAt(x, y, 4));
        if (side !== bare) pieces.push(
            { entity: { name: "turbo-loader", x: last + 2, y: y + 0.5, direction: 4, type: "input" }, width: 2, height: 1 },
            { entity: { name: "infinity-chest", x: last + 3.5, y: y + 0.5, chest: "end" }, width: 1, height: 1 });
        for (const lane of LANES) {
            const into = (x: number) => (splitters.includes(x) ? `${x},0/${2 * y + lane}` : `${x},${y}/${lane}`);
            for (const x of tiles) {
                const next = x < tiles.at(-1)! || side !== bare ? { feeds: into(x + 1) } : { end: "shut" as const };
                if (!splitters.includes(x)) lines.push({ id: into(x), length: STRAIGHT_LINE_LENGTH, ...next });
                else lines.push({ id: into(x), length: SPLITTER_INPUT_LINE_LENGTH }, { id: `${x},0/${4 + 2 * y + lane}`, length: SPLITTER_OUTPUT_LINE_LENGTH, ...next });
            }
            if (side !== bare) lines.push({ id: into(last + 1), length: LOADER_LINE_LENGTH, end: "loader" });
        }
    }
    const end = (side: Side) => ({ chest: [last + 3, ROW[side]] as [number, number], loader: `${last + 1},${ROW[side]}` });
    return { pieces, shape: {
        entities: pieces.map(piece => piece.entity), layout: { lines, splitters: splitters.map(x => splitterAt(`${x},0`)) },
        feeds: { left: "0,0", right: "0,1" }, ends: { left: end("left"), right: end("right") },
    } };
}

export type Facing = "east" | "south" | "west" | "north";
const QUARTERS: Record<Facing, number> = { east: 0, south: 1, west: 2, north: 3 };

/** `rows` turned clockwise to face another way. Lines keep their numbers, which count from the left as the piece faces; tiles move. */
export function facing(to: Facing, splitters: number[], last: number, bare?: Side): Shape {
    let { pieces, shape } = rows(splitters, last, bare);
    for (let quarter = 0; quarter < QUARTERS[to]; quarter++) {
        const height = Math.max(...pieces.map(piece => topLeft(piece)[1] + piece.height));
        const tile = new Map<string, [number, number]>();
        pieces = pieces.map(piece => {
            const { entity, width, height: own } = piece;
            const turned: Piece = { width: own, height: width, entity: { ...entity, x: height - entity.y, y: entity.x,
                ...(entity.direction !== undefined && { direction: (entity.direction + 4) % 16 }) } };
            tile.set(topLeft(piece).join(), topLeft(turned));
            return turned;
        });
        const key = (at: string) => tile.get(at)!.join();
        const line = (id: string) => `${key(id.split("/")[0])}/${id.split("/")[1]}`;
        const lanes = (sides: Record<Side, [string, string]>): Record<Side, [string, string]> =>
            ({ left: [line(sides.left[0]), line(sides.left[1])], right: [line(sides.right[0]), line(sides.right[1])] });
        // the bare output has no chest: its end stays as it is and is not used
        const end = (side: Side) => (side === bare ? shape.ends[side] : { chest: tile.get(shape.ends[side].chest.join())!, loader: key(shape.ends[side].loader) });
        shape = {
            entities: pieces.map(piece => piece.entity),
            layout: {
                lines: shape.layout.lines.map(l => ({ ...l, id: line(l.id), ...(l.feeds !== undefined && { feeds: line(l.feeds) }) })),
                splitters: shape.layout.splitters!.map(s => ({ ...s, inputs: lanes(s.inputs), outputs: lanes(s.outputs) })),
            },
            feeds: { left: key(shape.feeds.left), right: key(shape.feeds.right) },
            ends: { left: end("left"), right: end("right") },
        };
    }
    return shape;
}

/**
 * The crossed feeds: a splitter that faces east (tile 6,7) and one that faces west (tile 12,7), two belts behind each
 * output, and between them, on column 9, a belt that heads north from row 7 and one that heads south from row 8. Each of
 * these takes both lanes of an output of each splitter from its two sides, one splitter's lanes onto one lane. One belt
 * feeds each splitter, its left input: from the west on row 7, from the east on row 8. `feeds.left` and `ends.left` are
 * the splitter's that faces east and the belt's that heads north.
 */
export function crossed(): Shape {
    const pieces: Piece[] = [
        ...range(0, 5).map(x => beltAt(x, 7, 4)), ...range(13, 18).map(x => beltAt(x, 8, 12)),
        { entity: { name: "turbo-splitter", x: 6.5, y: 8, direction: 4 }, width: 1, height: 2 },
        { entity: { name: "turbo-splitter", x: 12.5, y: 8, direction: 12 }, width: 1, height: 2 },
        ...[7, 8].flatMap(y => [beltAt(7, y, 4), beltAt(8, y, 4), beltAt(11, y, 12), beltAt(10, y, 12)]),
        ...range(3, 7).map(y => beltAt(9, y, 0)), ...range(8, 12).map(y => beltAt(9, y, 8)),
        { entity: { name: "turbo-loader", x: 9.5, y: 2, direction: 0, type: "input" }, width: 1, height: 2 },
        { entity: { name: "infinity-chest", x: 9.5, y: 0.5, chest: "end" }, width: 1, height: 1 },
        { entity: { name: "turbo-loader", x: 9.5, y: 14, direction: 8, type: "input" }, width: 1, height: 2 },
        { entity: { name: "infinity-chest", x: 9.5, y: 15.5, chest: "end" }, width: 1, height: 1 },
    ];
    const lines: JoinLine[] = [];
    const chain = (ids: string[], last: Partial<JoinLine>, first_length = STRAIGHT_LINE_LENGTH) => ids.forEach((id, i) =>
        lines.push({ id, length: i === 0 ? first_length : STRAIGHT_LINE_LENGTH, ...(i < ids.length - 1 ? { feeds: ids[i + 1] } : last) }));
    const side_loads: NonNullable<JoinLayout["side_loads"]> = [];
    for (const lane of LANES) {
        chain(range(0, 5).map(x => `${x},7/${lane}`), { feeds: `6,7/${lane}` });
        chain(range(13, 18).reverse().map(x => `${x},8/${lane}`), { feeds: `12,7/${lane}` });
        for (const splitter of ["6,7", "12,7"]) for (const n of [lane, lane + 2]) lines.push({ id: `${splitter}/${n}`, length: SPLITTER_INPUT_LINE_LENGTH });
        chain(range(3, 7).reverse().map(y => `9,${y}/${lane}`), { feeds: `9,1/${lane}` });
        chain(range(8, 12).map(y => `9,${y}/${lane}`), { feeds: `9,13/${lane}` });
        for (const loader of ["9,1", "9,13"]) lines.push({ id: `${loader}/${lane}`, length: LOADER_LINE_LENGTH, end: "loader" });
        for (const y of [7, 8]) {
            const north = y === 7;
            // facing east the left output is on the north row, facing west the right one
            chain([`6,7/${(north ? 4 : 6) + lane}`, `7,${y}/${lane}`, `8,${y}/${lane}`], {}, SPLITTER_OUTPUT_LINE_LENGTH);
            chain([`12,7/${(north ? 6 : 4) + lane}`, `11,${y}/${lane}`, `10,${y}/${lane}`], {}, SPLITTER_OUTPUT_LINE_LENGTH);
            // the belt from the west has its lane 1 in the north, the one from the east in the south; the west side of a belt
            // that heads north is its lane 1, of one that heads south its lane 2
            side_loads.push({ sender: `8,${y}/${lane}`, receiver: `9,${y}/${north ? 1 : 2}`, lane: (lane === 1) === north ? "downstream" : "upstream", entity: "belt" },
                { sender: `10,${y}/${lane}`, receiver: `9,${y}/${north ? 2 : 1}`, lane: (lane === 2) === north ? "downstream" : "upstream", entity: "belt" });
        }
    }
    return { entities: pieces.map(piece => piece.entity), layout: { lines, side_loads, splitters: [splitterAt("6,7"), splitterAt("12,7")] },
        feeds: { left: "0,7", right: "18,8" }, ends: { left: { chest: [9, 0], loader: "9,1" }, right: { chest: [9, 15], loader: "9,13" } } };
}
