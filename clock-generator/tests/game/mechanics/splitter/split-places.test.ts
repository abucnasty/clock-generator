import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { JoinModel, type JoinLayout, type JoinLine } from "../../../../src/entities/belt/join/join-model";
import { CURVE_INNER_LINE_LENGTH as INNER, CURVE_OUTER_LINE_LENGTH as OUTER, STRAIGHT_LINE_LENGTH as BELT, UNDERGROUND_END_LINE_LENGTH as HALF } from "../../../../src/entities/belt/join/join-rules";
import { loadPaths, pairsAt, type KeptPath } from "../belt-drop-timing/path-splits";

/** A lane that does not end at a splitter: its lines, the most upstream one first, and the indexes of those that take drops and side loads */
interface TouchedLane {
    lines: JoinLine[];
    ends: "loader" | "dead" | "side";
    drops: [line: number, spot: number][];
    side_loads: number[];
    /** The indexes of the underground entrances */
    entrances: number[];
}

function layoutOf({ lines, ends, drops, side_loads, entrances }: TouchedLane): JoinLayout {
    const last = lines.length - 1;
    return {
        lines: [
            ...lines.map((line, index) => ({ ...line, ...(index < last ? { feeds: lines[index + 1].id } : ends === "loader" ? { end: "loader" as const } : ends === "dead" ? { end: "shut" as const } : {}) })),
            ...side_loads.map(index => ({ id: `side ${index}`, length: BELT })),
            { id: "receiver", length: BELT, end: "shut" },
        ],
        side_loads: [
            ...side_loads.map(index => ({ sender: `side ${index}`, receiver: lines[index].id,
                ...(entrances.includes(index) ? { lane: "upstream" as const, entity: "underground-entrance" as const } : { lane: "downstream" as const, entity: "belt" as const }) })),
            ...(ends === "side" ? [{ sender: lines[last].id, receiver: "receiver", lane: "downstream" as const, entity: "belt" as const }] : []),
        ],
        drops: drops.map(([line, spot]) => ({ line: lines[line].id, spot })),
    };
}

/** The split places that the model of a layout holds by the id of a lane's last line; a lane that is not in it moves line by line */
const piecesOf = (model: JoinModel) => (model as unknown as { pieces: Map<{ id: string }, number[]> }).pieces;
/** The places at which the model splits the lane, null where it does not know them */
const modelSplits = (lane: TouchedLane): number[] | null => [...piecesOf(new JoinModel(layoutOf(lane)))].find(([line]) => line.id === lane.lines.at(-1)!.id)?.[1] ?? null;

/** Where a hand puts its stacks down, as `dropSpotOn` has it for one beside an underground end, and the middle of every other line */
const spotOn = (length: number, entrance: boolean) => entrance ? 0 : length === HALF ? HALF - 1 : Math.floor(length / 2);

const lengthOf = (lines: readonly JoinLine[]) => lines.reduce((sum, { length }) => sum + length, 0);

/** A lane of `paths-turbo` with the touches up to a tick, its lines named as the import names them, and the places of the bars in the recording */
function recordedLane(kept: KeptPath, lane: 1 | 2, tick: number): TouchedLane & { splits: number[] } {
    const index = (piece: number) => piece - 1 + kept.pieces.slice(0, piece - 1).filter(it => it.startsWith("i")).length;
    const ids = [...kept.pieces.flatMap((piece, at) => piece.startsWith("i") ? [`${at + 1}/${lane}`, `${at + 1}/${lane + 2}`] : [`${at + 1}/${lane}`]), `${kept.pieces.length + 1}/${lane}`];
    const lines = kept.lengths[lane - 1].map((length, at) => ({ id: ids[at], length }));
    const entrances = kept.pieces.flatMap((piece, at) => piece.startsWith("i") ? [index(at + 1)] : []);
    const touched = (kind: "drop" | "side") => kept.touches.filter(touch => touch.lane === lane && touch.kind === kind && touch.first <= tick).map(({ piece }) => index(piece));
    return {
        lines, entrances, ends: kept.ends === "loader" ? "loader" : kept.ends === "sink" ? "dead" : "side",
        drops: touched("drop").map(line => [line, spotOn(lines[line].length, entrances.includes(line))]), side_loads: touched("side"),
        splits: [...pairsAt(kept, lane, tick)].flatMap((joined, at) => joined === "0" ? [lengthOf(lines.slice(at + 1))] : []).reverse(),
    };
}

/** The touches of the second moment come after this tick (path-splits.test.ts) */
const LATER = 640;
/** Every lane of `AT_THE_END` and `AFTER_THE_FIRST` in path-splits.test.ts that does not end at a splitter */
const RECORDED = loadPaths("paths-turbo").paths.filter(({ ends }) => !ends.startsWith("splitter")).flatMap(kept => ([1, 2] as const).flatMap(lane => {
    const later = kept.touches.filter(touch => touch.lane === lane && touch.first > LATER).map(({ first }) => first);
    return [
        { name: `${kept.name}, lane ${lane}`, ...recordedLane(kept, lane, kept.end) },
        ...(later.length ? [{ name: `${kept.name}, lane ${lane}, before its later touch`, ...recordedLane(kept, lane, Math.min(...later) - 1) }] : []),
    ];
}));

test("the recording has 48 lanes that do not end at a splitter, 12 of them also before a later touch", () => {
    expect(RECORDED).toHaveLength(60);
    expect(RECORDED.filter(({ splits }) => !splits.length).map(({ name }) => name)).toEqual([
        "automation-across, lane 1", "utility-out, lane 2", "lithium-feed, lane 1",
        "short-before-loader, lane 1", "short-before-loader, lane 2", "short-before-sink, lane 1", "short-before-sink, lane 2",
    ]);
});
test.each(RECORDED)("$name: the join model splits it where the game does", lane => expect(modelSplits(lane)).toEqual(lane.splits));

/**
 * The core's test (split_places_tests.rs) reads these lanes and the game's places from this file. Write it again:
 *
 *   SPLIT_PLACES_WRITE=1 npm test -- tests/game/mechanics/splitter/split-places.test.ts
 */
test("the core's file has these lanes and the game's places", () => {
    const lanes = RECORDED.map(({ name, lines, ends, drops, side_loads, entrances, splits }) =>
        JSON.stringify({ name, lines: lines.map(({ id, length }) => [id, length]), ends, drops, side_loads, entrances, splits }));
    const file = path.join(__dirname, "split-places.json"), text = `[\n${lanes.join(",\n")}\n]\n`;
    if (process.env.SPLIT_PLACES_WRITE === "1") fs.writeFileSync(file, text);
    expect(fs.readFileSync(file, "utf8") === text, "run this file with SPLIT_PLACES_WRITE=1").toBe(true);
});

/** A lane in the words of split-places.ts, a touched piece with "+d" for a drop, "+s" for a side load or "+sd" for both. "long" is a line of two belts */
function laneOf(text: string, idOf = (piece: number, index: number) => `${piece}/${index}`): TouchedLane {
    const words = text.split(" ").map(word => word.split("+")), LENGTHS: Record<string, number> = { b: BELT, in: INNER, out: OUTER, long: 2 * BELT };
    const ends = (["loader", "side"] as const).find(end => end === words.at(-1)![0]) ?? "dead", pieces = ends === "side" ? words.slice(0, -1) : words;
    const lines = pieces.map(([word], at) => word[0] === "t" ? { id: idOf(at, 3), length: (Number(word.slice(1)) + 1) * BELT } : { id: idOf(at + 1, 1), length: LENGTHS[word] ?? HALF });
    const at = (which: (word: string, touch: string) => boolean) => pieces.flatMap(([word, touch = ""], index) => which(word, touch) ? [index] : []);
    const entrances = at(word => /^i\d/.test(word));
    return { lines, ends, entrances, side_loads: at((_, touch) => touch.includes("s")), drops: at((_, touch) => touch.includes("d")).map(line => [line, spotOn(lines[line].length, entrances.includes(line))]) };
}
const belts = (count: number) => Array(count).fill("b").join(" ");

// tunnels-turbo, as cut-places.test.ts has its places
test("two drops, the second on an entrance with 1 free tile, one or four belts behind the first: the recorded places", () => {
    expect(modelSplits(laneOf("b b b b b+d i1+d t1 o b b b b"))).toEqual([1152]);
    expect(modelSplits(laneOf("b b+d b b b i1+d t1 o b b b b"))).toEqual([1024, 2048]);
});

describe("lanes whose split places are not known: decisions, not recordings", () => {
    test.each([
        ["a turn right behind the two belts after a drop", "b b+d b b in b b"],
        ["another pair of turns", "b+d in in b b"],
        ["a drop, then an entrance with another number of free tiles", "b+d i2 t2 o b b"],
        ["a side load, then an entrance with another number of free tiles", "b+s i3 t3 o b b"],
        ["a drop on an entrance with a number of free tiles between two that are listed", "i7+d t7 o b b"],
        ["a side load on an entrance with a number of free tiles between two that are listed", "i5+s t5 o b b"],
        ["a turn right before a loader", "b+d b in loader"],
        ["a second drop on the second belt before an entrance that takes drops and has 1 free tile", "b b b b+d b i1+d t1 o b b b b"],
        ["a second drop on the third belt before it", "b b b+d b b i1+d t1 o b b b b"],
        ["a side load and a drop on one entrance", "b i2+sd t2 o b b"],
        ["a side load and a drop on one entrance, before the split of an earlier drop", "b+d i3+sd t3 o b b"],
        ["a side load and a drop on one exit", "i2 t2 o+sd b b b"],
        ["one shape in no list behind one that is recorded", "b+d b b b b+d in in b b"],
        ["a longer piece behind the last split of a touched lane than was seen", `b+d b b ${belts(54)}`],
        ["a longer piece before the first split", `${belts(51)} b+d b b b`],
        ["a longer lane without a touch than was seen", belts(70)],
        ["a touch on a line longer than one piece", "b long+d b b b"],
        ["a shape that reaches a line longer than one piece", "b+d b long b"],
        ["half a tile that is next to no tunnel, in the middle of a lane", "b+d b o b"],
    ])("%s", (_, text) => expect(modelSplits(laneOf(text))).toBeNull());

    test("the lanes of the longest pieces that were seen are known", () => {
        expect(modelSplits(laneOf(`b+d b b ${belts(53)}`))).toEqual([53 * BELT]);
        expect(modelSplits(laneOf(belts(69)))).toEqual([]);
    });

    test("a touch on a line with an entrance mark, or a shape that reaches it", () => {
        for (const entrance of ["whole tile", "own half"] as const) for (const [text, marked] of [["b b+d b b b", 1], ["b+d b b b b", 2]] as const) {
            const lane = laneOf(text);
            expect(modelSplits(lane)).not.toBeNull();
            lane.lines[marked].entrance = entrance;
            expect(modelSplits(lane)).toBeNull();
            // a mark that no touch meets changes nothing
            expect(modelSplits({ ...lane, drops: [] })).toEqual([]);
        }
    });

    test("a tunnel, or half a tile, in a lane whose ids are not the import's, where a touch or a shape meets it", () => {
        const other = (piece: number, index: number) => `line ${piece} ${index}`;
        for (const text of ["b+s i1 t1 o b", "i2+s t2 o b b", "i0+s t0 o b b", "o+s b b b", "b i2 t2 o b+s b b"]) {
            expect(modelSplits(laneOf(text)), text).not.toBeNull();
            expect(modelSplits(laneOf(text, other)), text).toBeNull();
        }
        expect(modelSplits(laneOf("b i1 t1 o b b+s b b loader", other))).toEqual([BELT + HALF]);
        expect(modelSplits(laneOf("b b+d b b loader", other))).toEqual([]);
    });

    test("a half at the lane's start that takes a stack where only an entrance does", () => {
        expect(modelSplits(laneOf("o+d b b b"))).toEqual([BELT]);
        expect(modelSplits({ ...laneOf("o b b b"), drops: [[0, 0]] })).toBeNull();
        expect(modelSplits({ ...laneOf("o+s b b b"), entrances: [0] })).toBeNull();
    });

    test("a lane with two lines before one", () => {
        const layout = layoutOf(laneOf("b b+d b b b"));
        const splits = (each: JoinLayout) => [...piecesOf(new JoinModel(each)).keys()].map(({ id }) => id);
        expect(splits(layout)).toContain("5/1");
        expect(splits({ ...layout, lines: [...layout.lines, { id: "9/1", length: BELT, feeds: "3/1" }] })).not.toContain("5/1");
    });
});

/** close-stacks.test.ts has this row: `bend-right-beside-onto-along-long` of joins-turbo, ticks 1613 and 1614, a lane whose front stack the receiving belt refuses */
describe("two close stacks before a side load that refuses the front one", () => {
    const BEFORE = [0, 64, 103, 175, 655], GAME = [0, 64, 128, 192, 623];
    /** The lane's stacks after a tick, with the model's own places or with no entry for any lane */
    const moved = (text: string, no_entry = false) => {
        const lane = laneOf(text), model = new JoinModel(layoutOf(lane)), from_end = [...lane.lines].reverse();
        if (no_entry) piecesOf(model).clear();
        const put_ons = BEFORE.map(position => {
            let at = 0;
            for (; position >= from_end[at].length; at++) position -= from_end[at].length;
            return { line: from_end[at].id, position, time: "after-movement" as const };
        });
        model.tick({ put_ons: [...put_ons, ...[0, 64, 128, 192].map(position => ({ line: "receiver", position, time: "after-movement" as const }))] });
        model.tick();
        return from_end.flatMap(({ id }, at) => model.positionsOn(id).map(position => position + lengthOf(from_end.slice(0, at))));
    };
    test("on a lane whose split places are known they move as in the game", () => expect(moved("b b+d b in+d side")).toEqual(GAME));
    test("on the same lane with two belts as one line, whose places are not known, they move line by line as a lane without an entry", () => {
        const line_by_line = moved("b b+d b in+d side", true);
        expect(line_by_line).toEqual([0, 64, 103, 167, 623]);
        expect(moved("b long+d in+d side")).toEqual(line_by_line);
        expect(moved("b long+d in+d side", true)).toEqual(line_by_line);
    });
});
