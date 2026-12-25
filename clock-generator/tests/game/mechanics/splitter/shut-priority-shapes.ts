import type { JoinLayout, JoinLine, SideLoad } from "../../../../src/entities/belt/join/join-model";
import {
    CURVE_INNER_LINE_LENGTH, CURVE_OUTER_LINE_LENGTH, LOADER_LINE_LENGTH, SIDE_LOAD_POINT, SPLITTER_INPUT_LINE_LENGTH, SPLITTER_OUTPUT_LINE_LENGTH,
    STRAIGHT_LINE_LENGTH, TUNNEL_LINE_LENGTH_A_TILE, UNDERGROUND_END_LINE_LENGTH,
} from "../../../../src/entities/belt/join/join-rules";
import type { ShapeEntity } from "../belt-join/cases";
import { ROW, Side, SIDES } from "./cases";

/**
 * A splitter that faces east with other belts than eight straight ones before its inputs: turns, an underground belt, a side
 * belt, an inserter. Behind each output are eight belts, a loader and an end chest, as in the belt join family's splitter
 * shape, or one output goes onto a crossing belt from the side, so that it drains slowly. A tile
 * and a line's name are as in ../belt-join/cases.ts, with every tile moved so that none is negative.
 */

/** A piece of the way to an input, in the order in which a stack passes it. An underground belt has 3 or 6 tiles between its ends */
type Piece = "belt" | "turn-left" | "turn-right" | "underground-3" | "underground-6" | "belt-with-side-belt"
    | "belt-with-left-side-belt" | "belt-with-right-side-belt" | "belt-with-left-inserter" | "belt-with-right-inserter";
export type Way = Piece[];

/** A side belt's belts. Without a side in its name it goes onto its tile from the outer side: from the north onto the left input's belt, from the south onto the right one's */
const SIDE_BELT_TILES = 3;
/**
 * An output that goes onto a crossing belt turns away from the other one on tile `turn`, has `behind_turn` belts more and
 * comes onto the crossing belt, which heads east, from the side. That belt has `before` belts before the tile and `behind` after it.
 */
const CROSSING = { turn: 11, behind_turn: 2, before: 3, behind: 2 };

/** Where stacks are put on for a lane of an input: the first line, and the way from its start to the end of the splitter's input line */
export interface Feed { line: string; way: number }

type SideFeeds = Record<"downstream" | "upstream", Feed>;

export interface WayShape {
    entities: ShapeEntity[];
    layout: JoinLayout;
    /** By input and lane */
    feeds: Record<Side, [Feed, Feed]>;
    /** By input, its side belt's lane that goes onto the belt from the downstream or the upstream side */
    side_feeds: Partial<Record<Side, SideFeeds>>;
    /** The same for every side belt, by its place in the input's way, with the lane that it goes onto */
    side_belts: Record<Side, Map<number, { onto: 1 | 2; feeds: SideFeeds }>>;
    /** The line that the inserter drops onto */
    drop_line?: string;
    /** The lane of the crossing belt that the output goes onto */
    crossing?: Feed;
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

/** Which side of its way a piece has its side belt or its inserter on */
const besideOf = (piece: Piece, input: Side): Side | null =>
    piece === "belt-with-side-belt" ? input : piece.includes("-left-") ? "left" : piece.includes("-right-") ? "right" : null;

/** `crossing`: the output that goes onto a crossing belt */
export function wayShape(ways: Record<Side, Way>, priority: [Side, Side], crossing?: Side): WayShape {
    const own = { left: placed(ways.left, 7, ROW.left), right: placed(ways.right, 7, ROW.right) };
    // the direction from a piece to what is beside it on that side
    const towards = (side: Side, { direction }: Placed) => (direction + (side === "left" ? 12 : 4)) % 16;
    const beside = (side: Side, p: Placed, tiles: number): [number, number] => {
        const [sx, sy] = STEPS[towards(side, p)];
        return [p.x + sx * tiles, p.y + sy * tiles];
    };
    /** A side belt's tiles, in the order in which its stacks pass them */
    const sideTiles = (side: Side, p: Placed) => Array.from({ length: SIDE_BELT_TILES }, (_, i) => beside(side, p, SIDE_BELT_TILES - i));
    const cross = crossing && { away: crossing === "left" ? -1 : 1, y: ROW[crossing] + (crossing === "left" ? -1 : 1) * (CROSSING.behind_turn + 1) };
    const with_sides = SIDES.flatMap(side => own[side].flatMap(p => {
        const at = besideOf(p.piece, side);
        // the power source beside the inserter takes three tiles more to that side at most
        return [[p.x, p.y], ...(at ? sideTiles(at, p) : [])];
    }));
    if (cross) with_sides.push([CROSSING.turn, cross.y]);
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
    }] }, feeds: {} as WayShape["feeds"], side_feeds: {}, side_belts: { left: new Map(), right: new Map() }, chests: { left: [19 + dx, dy], right: [19 + dx, 1 + dy] } };
    entity("turbo-splitter", 8.5, 1, { direction: 4 });
    for (const side of SIDES) {
        const y = ROW[side];
        if (cross && crossing === side) crossingBelt(cross);
        else {
            for (let x = 9; x <= 16; x++) belt(x, y, 4);
            entity("turbo-loader", 18, y + 0.5, { direction: 4, type: "input" });
            entity("infinity-chest", 19.5, y + 0.5, { chest: "end" });
        }
        for (const p of own[side]) {
            const [sx, sy] = STEPS[p.direction];
            if (!p.piece.startsWith("underground")) belt(p.x, p.y, p.direction);
            else for (const [type, back] of [["output", 0], ["input", Number(p.piece.at(-1)) + 1]] as const) {
                entity("turbo-underground-belt", p.x - sx * back + 0.5, p.y - sy * back + 0.5, { direction: p.direction, type });
            }
            const at = besideOf(p.piece, side);
            if (at && p.piece.endsWith("inserter")) inserter(at, p);
            else if (at) for (const [side_x, side_y] of sideTiles(at, p)) belt(side_x, side_y, (towards(at, p) + 8) % 16);
        }
        shape.feeds[side] = ([1, 2] as const).map((lane): Feed => {
            const input = `${splitter}/${2 * y + lane}`, output = `${splitter}/${4 + 2 * y + lane}`;
            lines.push({ id: input, length: SPLITTER_INPUT_LINE_LENGTH }, { id: output, length: SPLITTER_OUTPUT_LINE_LENGTH, feeds: `${key(9, y)}/${lane}` });
            if (crossing !== side) {
                for (let x = 9; x <= 16; x++) lines.push({ id: `${key(x, y)}/${lane}`, length: STRAIGHT_LINE_LENGTH, feeds: `${key(x + 1, y)}/${lane}` });
                lines.push({ id: `${key(17, y)}/${lane}`, length: LOADER_LINE_LENGTH, end: "loader" });
            }
            let next = input, way = SPLITTER_INPUT_LINE_LENGTH;
            const line = (id: string, length: number) => {
                lines.push({ id, length, feeds: next });
                next = id;
                way += length;
            };
            for (const [i, p] of [...own[side].entries()].reverse()) {
                const id = `${key(p.x, p.y)}/${lane}`;
                if (p.piece.startsWith("underground")) {
                    const hidden = Number(p.piece.at(-1)), entrance = key(p.x - STEPS[p.direction][0] * (hidden + 1), p.y - STEPS[p.direction][1] * (hidden + 1));
                    line(id, UNDERGROUND_END_LINE_LENGTH);
                    line(`${entrance}/${lane + 2}`, TUNNEL_LINE_LENGTH_A_TILE * (hidden + 1));
                    line(`${entrance}/${lane}`, UNDERGROUND_END_LINE_LENGTH);
                } else if (p.piece.startsWith("turn")) {
                    // lane 1 is the left lane: the inner one of a left turn
                    line(id, (lane === 1) === (p.piece === "turn-left") ? CURVE_INNER_LINE_LENGTH : CURVE_OUTER_LINE_LENGTH);
                } else {
                    const at = besideOf(p.piece, side);
                    if (at && p.piece.endsWith("inserter")) {
                        // it drops onto the far lane
                        if (lane === (at === "left" ? 2 : 1)) shape.drop_line = id;
                    } else if (at && lane === (at === "left" ? 1 : 2)) {
                        // a side belt goes onto the lane on its side with both of its own
                        const feeds = sideBelt(at, p, id, way);
                        shape.side_belts[side].set(i, { onto: lane, feeds });
                        shape.side_feeds[side] = feeds;
                    }
                    line(id, STRAIGHT_LINE_LENGTH);
                }
            }
            return { line: next, way };
        }) as [Feed, Feed];
    }
    return shape;

    /** An inserter beside a belt that heads east, with a chest that the probe fills and its own power */
    function inserter(at: Side, p: Placed): void {
        if (p.direction !== 4) throw new Error("an inserter stands only beside a belt that heads east");
        const [x, y] = beside(at, p, 1), [chest_x, chest_y] = beside(at, p, 2), out = Math.sign(y - p.y);
        entity("stack-inserter", x + 0.5, y + 0.5, { direction: towards(at, p) });
        entity("infinity-chest", chest_x + 0.5, chest_y + 0.5, { chest: "inserter" });
        entity("small-electric-pole", x - 0.5, y + 0.5, {});
        entity("electric-energy-interface", x - 2, y + 0.5 + out * 1.5, {});
    }

    /** The output's belts up to the crossing belt, that belt with its loader and chest, and the lines of all of them */
    function crossingBelt({ away, y }: NonNullable<typeof cross>): void {
        const { turn, behind_turn, before, behind } = CROSSING, row = y - away * (behind_turn + 1), heading = away < 0 ? 0 : 8;
        const straight = [9, 10].map((x): [number, number] => [x, row]);
        const output: [number, number][] = [...straight, [turn, row], ...Array.from({ length: behind_turn }, (_, i): [number, number] => [turn, row + away * (i + 1)])];
        for (const [x, at] of output) belt(x, at, x < turn ? 4 : heading);
        const across = Array.from({ length: before + 1 + behind }, (_, i) => turn - before + i), loader = across.at(-1)! + 1;
        for (const x of across) belt(x, y, 4);
        entity("turbo-loader", loader + 1, y + 0.5, { direction: 4, type: "input" });
        entity("infinity-chest", loader + 2.5, y + 0.5, { chest: "end" });
        // the output comes from the south onto the right lane, or from the north onto the left one; its own lane on that side of the turn is the outer one
        const onto = away < 0 ? 2 : 1;
        for (const lane of [1, 2]) {
            output.forEach(([x, at], i) => lines.push({ id: `${key(x, at)}/${lane}`, ...(i + 1 < output.length && { feeds: `${key(...output[i + 1])}/${lane}` }),
                length: x !== turn || at !== row ? STRAIGHT_LINE_LENGTH : lane === onto ? CURVE_OUTER_LINE_LENGTH : CURVE_INNER_LINE_LENGTH }));
            for (const x of across) lines.push({ id: `${key(x, y)}/${lane}`, length: STRAIGHT_LINE_LENGTH, feeds: `${key(x + 1, y)}/${lane}` });
            lines.push({ id: `${key(loader, y)}/${lane}`, length: LOADER_LINE_LENGTH, end: "loader" });
            side_loads.push({ sender: `${key(...output.at(-1)!)}/${lane}`, receiver: `${key(turn, y)}/${onto}`, lane: lane === onto ? "downstream" : "upstream", entity: "belt" });
        }
        shape.crossing = { line: `${key(across[0], y)}/${onto}`, way: across.length * STRAIGHT_LINE_LENGTH };
    }

    function sideBelt(side: Side, p: Placed, receiver: string, way: number): SideFeeds {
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
