import type { JoinLayout, JoinLine, SideLoad } from "../../../../src/entities/belt/join/join-model";
import {
    CURVE_INNER_LINE_LENGTH, CURVE_OUTER_LINE_LENGTH, LOADER_LINE_LENGTH, SIDE_LOAD_POINT, SPLITTER_INPUT_LINE_LENGTH, SPLITTER_OUTPUT_LINE_LENGTH,
    STRAIGHT_LINE_LENGTH, TUNNEL_LINE_LENGTH_A_TILE, UNDERGROUND_END_LINE_LENGTH,
} from "../../../../src/entities/belt/join/join-rules";
import type { ShapeEntity } from "../belt-join/cases";
import { ROW, Side, SIDES } from "./cases";

/**
 * A splitter that faces east with other belts than eight straight ones before its inputs: turns, an underground belt, a side
 * belt. Behind each output are eight belts, a loader and an end chest, as in the belt join family's splitter shape. A tile
 * and a line's name are as in ../belt-join/cases.ts, with every tile moved so that none is negative.
 */

/** A piece of the way to an input, in the order in which a stack passes it. An underground belt has 3 or 6 tiles between its ends */
type Piece = "belt" | "turn-left" | "turn-right" | "underground-3" | "underground-6" | "belt-with-side-belt";
export type Way = Piece[];

/** The side belt goes onto its tile from the outer side: from the north onto the left input's belt, from the south onto the right one's */
const SIDE_BELT_TILES = 3;

/** Where stacks are put on for a lane of an input: the first line, and the way from its start to the end of the splitter's input line */
export interface Feed { line: string; way: number }

export interface WayShape {
    entities: ShapeEntity[];
    layout: JoinLayout;
    /** By input and lane */
    feeds: Record<Side, [Feed, Feed]>;
    /** By input, its side belt's lane that goes onto the belt from the downstream or the upstream side */
    side_feeds: Partial<Record<Side, Record<"downstream" | "upstream", Feed>>>;
    chests: Record<Side, [number, number]>;
}

const STEPS: Record<number, [number, number]> = { 0: [0, -1], 4: [1, 0], 8: [0, 1], 12: [-1, 0] };
interface Placed { piece: Piece; x: number; y: number; direction: number }

/** The tiles of a way that ends on tile `x`, `y` heading east; of an underground belt, its exit's */
function placed(way: Way, x: number, y: number): Placed[] {
    let direction = 4;
    return [...way].reverse().map(piece => {
        const at = { piece, x, y, direction };
        const hidden = piece.startsWith("underground") ? Number(piece.at(-1)) + 1 : 0;
        // the direction in which the stacks come onto the piece
        direction = (direction + (piece === "turn-left" ? 4 : piece === "turn-right" ? 12 : 0)) % 16;
        x -= STEPS[direction][0] * (hidden + 1);
        y -= STEPS[direction][1] * (hidden + 1);
        return at;
    }).reverse();
}

export function wayShape(ways: Record<Side, Way>, priority: [Side, Side]): WayShape {
    const own = { left: placed(ways.left, 7, ROW.left), right: placed(ways.right, 7, ROW.right) };
    const sideTiles = (side: Side, { x, y }: Placed) => Array.from({ length: SIDE_BELT_TILES }, (_, i): [number, number] =>
        [x, side === "left" ? y - SIDE_BELT_TILES + i : y + SIDE_BELT_TILES - i]);
    const with_sides = SIDES.flatMap(side => own[side].flatMap(p => [[p.x, p.y], ...(p.piece === "belt-with-side-belt" ? sideTiles(side, p) : [])]));
    // an entrance is never the outermost tile of the ways used here, as a way starts with a belt
    const dx = -Math.min(0, ...with_sides.map(([x]) => x)), dy = -Math.min(0, ...with_sides.map(([, y]) => y));
    const key = (x: number, y: number) => `${x + dx},${y + dy}`;
    const entities: ShapeEntity[] = [], lines: JoinLine[] = [], side_loads: SideLoad[] = [];
    const entity = (name: string, x: number, y: number, rest: Partial<ShapeEntity>) => entities.push({ name, x: x + dx, y: y + dy, ...rest });
    const belt = (x: number, y: number, direction: number) => entity("turbo-transport-belt", x + 0.5, y + 0.5, { direction });
    const splitter = key(8, 0);
    const shape: WayShape = { entities, layout: { lines, side_loads, splitters: [{
        inputs: { left: [`${splitter}/1`, `${splitter}/2`], right: [`${splitter}/3`, `${splitter}/4`] },
        outputs: { left: [`${splitter}/5`, `${splitter}/6`], right: [`${splitter}/7`, `${splitter}/8`] },
        input_priority: priority[0], output_priority: priority[1],
    }] }, feeds: {} as WayShape["feeds"], side_feeds: {}, chests: { left: [19 + dx, dy], right: [19 + dx, 1 + dy] } };
    entity("turbo-splitter", 8.5, 1, { direction: 4 });
    for (const side of SIDES) {
        const y = ROW[side];
        for (let x = 9; x <= 16; x++) belt(x, y, 4);
        entity("turbo-loader", 18, y + 0.5, { direction: 4, type: "input" });
        entity("infinity-chest", 19.5, y + 0.5, { chest: "end" });
        for (const p of own[side]) {
            const [sx, sy] = STEPS[p.direction];
            if (!p.piece.startsWith("underground")) belt(p.x, p.y, p.direction);
            else for (const [type, back] of [["output", 0], ["input", Number(p.piece.at(-1)) + 1]] as const) {
                entity("turbo-underground-belt", p.x - sx * back + 0.5, p.y - sy * back + 0.5, { direction: p.direction, type });
            }
            if (p.piece === "belt-with-side-belt") for (const [side_x, side_y] of sideTiles(side, p)) belt(side_x, side_y, side === "left" ? 8 : 0);
        }
        shape.feeds[side] = ([1, 2] as const).map((lane): Feed => {
            const input = `${splitter}/${2 * y + lane}`, output = `${splitter}/${4 + 2 * y + lane}`;
            lines.push({ id: input, length: SPLITTER_INPUT_LINE_LENGTH }, { id: output, length: SPLITTER_OUTPUT_LINE_LENGTH, feeds: `${key(9, y)}/${lane}` });
            for (let x = 9; x <= 16; x++) lines.push({ id: `${key(x, y)}/${lane}`, length: STRAIGHT_LINE_LENGTH, feeds: `${key(x + 1, y)}/${lane}` });
            lines.push({ id: `${key(17, y)}/${lane}`, length: LOADER_LINE_LENGTH, end: "loader" });
            let next = input, way = SPLITTER_INPUT_LINE_LENGTH;
            const line = (id: string, length: number) => {
                lines.push({ id, length, feeds: next });
                next = id;
                way += length;
            };
            for (const p of [...own[side]].reverse()) {
                const id = `${key(p.x, p.y)}/${lane}`;
                if (p.piece.startsWith("underground")) {
                    const hidden = Number(p.piece.at(-1)), entrance = key(p.x - STEPS[p.direction][0] * (hidden + 1), p.y - STEPS[p.direction][1] * (hidden + 1));
                    line(id, UNDERGROUND_END_LINE_LENGTH);
                    line(`${entrance}/${lane + 2}`, TUNNEL_LINE_LENGTH_A_TILE * (hidden + 1));
                    line(`${entrance}/${lane}`, UNDERGROUND_END_LINE_LENGTH);
                } else if (p.piece.startsWith("turn")) {
                    // lane 1 is the left lane: the inner one of a left turn
                    line(id, (lane === 1) === (p.piece === "turn-left") ? CURVE_INNER_LINE_LENGTH : CURVE_OUTER_LINE_LENGTH);
                } else if (p.piece === "belt-with-side-belt") {
                    // a side belt goes onto the lane on its side with both of its own
                    if (lane === (side === "left" ? 1 : 2)) shape.side_feeds[side] = sideBelt(side, p, id, way);
                    line(id, STRAIGHT_LINE_LENGTH);
                } else line(id, STRAIGHT_LINE_LENGTH);
            }
            return { line: next, way };
        }) as [Feed, Feed];
    }
    return shape;

    function sideBelt(side: Side, p: Placed, receiver: string, way: number): Record<"downstream" | "upstream", Feed> {
        const tiles = sideTiles(side, p).map(([x, y]) => key(x, y));
        const of = (from: "downstream" | "upstream"): Feed => {
            const lane = (side === "left") === (from === "downstream") ? 1 : 2;
            tiles.forEach((tile, i) => lines.push({ id: `${tile}/${lane}`, length: STRAIGHT_LINE_LENGTH, ...(i < tiles.length - 1 && { feeds: `${tiles[i + 1]}/${lane}` }) }));
            side_loads.push({ sender: `${tiles.at(-1)}/${lane}`, receiver, lane: from, entity: "belt" });
            return { line: `${tiles[0]}/${lane}`, way: way + SIDE_LOAD_POINT.belt[from]! + tiles.length * STRAIGHT_LINE_LENGTH };
        };
        return { downstream: of("downstream"), upstream: of("upstream") };
    }
}
