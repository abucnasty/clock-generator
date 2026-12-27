import type { JoinLayout, JoinLine, LineEnd } from "./join-model";
import {
    CURVE_INNER_LINE_LENGTH, CURVE_OUTER_LINE_LENGTH, LOADER_LINE_LENGTH, SIDE_LOAD_POINT, STRAIGHT_LINE_LENGTH, TUNNEL_LINE_LENGTH_A_TILE, UNDERGROUND_END_LINE_LENGTH,
} from "./join-rules";

/**
 * Where the game splits a lane that does not end at a splitter, or null where that is not known. The core has the same lists
 * (split_places.rs). Recorded in tests/game/mechanics/belt-drop-timing (README.md, "Lines of any pieces: where the game splits a lane"),
 * on turbo belts; tests/game/mechanics/splitter/split-places.test.ts holds the lanes against the recording. No shape is guessed: one touch
 * whose shape is in no list makes the whole lane not known.
 *
 * The words of the lists, along the travel: b a belt, in and out a turn of which this lane is the inner or the outer one, i<n> an entrance's
 * own half and t<n> its tunnel with n free tiles, o an exit's half, loader, and end where the lane stops or runs onto another belt from the
 * side. A bar is the split; a list without one has no split.
 */

/** Behind a belt, a turn or an exit that takes a drop */
const DROP = [
    "b b | b", "in b b | b", "b out | b", "b in b | b", "i3 | t3", "b i3 | t3", "in out i10 | t10", "out in i10 | t10", "out in i7 | t7", "i1 t1 | o",
    "b b loader", "b loader", "loader", "b b end", "b end", "end", "b in end", "b out end", "in end", "out end", "in out end", "out in end",
];
/** Behind a belt or an exit that takes a side load, and a drop too on a belt */
const SIDE_LOAD = [
    "b | b", "in b | b", "out | b", "in | out", "out | in", "b in | b", "i1 | t1", "i2 | t2", "i6 | t6", "i7 | t7", "i8 | t8", "i10 | t10", "b | out end",
    "b loader", "loader", "b end", "end", "b in end", "in end",
];
/** Behind an entrance that takes a drop */
const ENTRANCE_DROP = ["| t2", "| t3", "| t4", "| t6", "| t8", "| t9", "t1 o | b", "t0 o b | b"];
/** Behind an entrance that takes a side load */
const ENTRANCE_SIDE_LOAD = ["| t1", "| t2", "| t3", "| t4", "| t7", "| t10", "t0 o | b"];

/** The longest pieces that were seen unsplit, in a lane with a touch (`long-stretches`, lane 1) and in one without (`utility-out`, lane 2) */
const LONGEST_PIECE = { touched: 13_696, untouched: 17_664 };

/** What this reads of a line of the join model */
interface LaneLine {
    id: string;
    length: number;
    end: LineEnd | "opening" | null;
    entrance: JoinLine["entrance"];
    ups: LaneLine[];
    senders: { side: { point: number } | null }[];
}

/** The index in the id that the import writes: `<entity number>/<transport line index>`. Null for an id of another form */
const transportLineOf = ({ id }: LaneLine): number | null => {
    const index = /^\d+\/(\d+)$/.exec(id)?.[1];
    return index === undefined ? null : Number(index);
};

/** The free tiles of an underground whose tunnel this line is; the transport lines 3 and 4 are the lanes of a tunnel. Null for every other line */
function freeTilesOf(line: LaneLine | undefined): number | null {
    if (!line || line.length % TUNNEL_LINE_LENGTH_A_TILE !== 0) return null;
    const index = transportLineOf(line);
    return index === 3 || index === 4 ? line.length / TUNNEL_LINE_LENGTH_A_TILE - 1 : null;
}

/** The word for a line of a lane, `at` its index along the travel; "?" where the line does not show its piece */
function wordOf(lane: readonly LaneLine[], at: number): string {
    const line = lane[at], before = at > 0 ? lane[at - 1] : null;
    if (line.entrance) return "?";
    if (line.end === "loader") return line.length === LOADER_LINE_LENGTH ? "loader" : "?";
    const free = freeTilesOf(line);
    if (free !== null) return `t${free}`;
    if (line.length === CURVE_INNER_LINE_LENGTH) return "in";
    if (line.length === CURVE_OUTER_LINE_LENGTH) return "out";
    const index = transportLineOf(line);
    if (line.length === STRAIGHT_LINE_LENGTH) {
        // without the import's index, the line behind an underground end can be a tunnel
        return index === null && before && (before.entrance || before.length === UNDERGROUND_END_LINE_LENGTH) ? "?" : "b";
    }
    if (line.length !== UNDERGROUND_END_LINE_LENGTH) return "?";
    const behind = freeTilesOf(lane[at + 1]);
    if (behind !== null) return `i${behind}`;
    // a lane can start at an exit whose tunnel brings nothing; the transport lines 5 to 8 are a splitter's outputs
    return (before ? freeTilesOf(before) !== null : index === 1 || index === 2) ? "o" : "?";
}

/** The list for a touched piece, null where no list has it */
function listOf(word: string, drops: readonly number[], points: readonly number[]): readonly string[] | null {
    if (word.startsWith("i") && word !== "in") return !points.length ? ENTRANCE_DROP : drops.length ? null : ENTRANCE_SIDE_LOAD;
    // a half at the lane's start that takes a stack where only an entrance does is no exit
    if (word === "o" && (points.includes(SIDE_LOAD_POINT["underground-entrance"].upstream!) || drops.some(spot => spot < UNDERGROUND_END_LINE_LENGTH / 2))) return null;
    if (points.length) return word === "b" || word === "o" && !drops.length ? SIDE_LOAD : null;
    return ["b", "in", "out", "o"].includes(word) ? DROP : null;
}

/** How many pieces behind a touched one the lane is split, `behind` the words from there on; null without a split, undefined where no shape of the list fits */
function piecesToSplit(list: readonly string[], behind: readonly string[]): number | null | undefined {
    for (const shape of list) {
        const words = shape.split(" "), bar = words.indexOf("|");
        if (bar >= 0) words.splice(bar, 1);
        if (words.every((word, index) => word === behind[index])) return bar < 0 ? null : bar;
    }
    return undefined;
}

/**
 * The places from the lane's end at which the game splits the lane that ends with line `last`, the nearest first, or null where they are not
 * known. Along the travel, a touch between an earlier touch and that one's split makes none of its own. The game makes the splits
 * some time after the latest touch, the model has them from the start.
 */
export function splitPlaces(last: LaneLine, drops: NonNullable<JoinLayout["drops"]>): number[] | null {
    const lane = [last];
    for (let line = last; line.ups.length; lane.unshift(line)) {
        if (line.ups.length > 1) return null;
        line = line.ups[0];
    }
    const touches = lane.map(line => ({
        spots: drops.filter(drop => drop.line === line.id).map(drop => drop.spot),
        points: line.senders.map(({ side }) => side!.point),
    }));
    const total = lane.reduce((sum, line) => sum + line.length, 0);
    if (touches.every(({ spots, points }) => !spots.length && !points.length)) return total <= LONGEST_PIECE.untouched ? [] : null;

    const words = [...lane.map((_, at) => wordOf(lane, at)), "end"];
    const places: number[] = [];
    /** The place of the last split, and the index of the first line behind it */
    let split = total, open = 0;
    for (const [at, { spots, points }] of touches.entries()) {
        if (!spots.length && !points.length) continue;
        const list = listOf(words[at], spots, points);
        if (!list) return null;
        if (at < open) continue;
        const pieces = piecesToSplit(list, words.slice(at + 1));
        if (pieces === undefined) return null;
        if (pieces === null) continue;
        open = at + 1 + pieces;
        const place = lane.slice(open).reduce((sum, line) => sum + line.length, 0);
        if (split - place > LONGEST_PIECE.touched) return null;
        places.unshift(split = place);
    }
    return split <= LONGEST_PIECE.touched ? places : null;
}
