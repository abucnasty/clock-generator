import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { outputBeltGeometry, OutputBeltSchema } from "../../../../src/config/output-belt";
import { JoinModel, type JoinLayout, type JoinLine } from "../../../../src/entities/belt/join/join-model";
import { CURVE_INNER_LINE_LENGTH as INNER, CURVE_OUTER_LINE_LENGTH as OUTER, SPLITTER_INPUT_LINE_LENGTH, STRAIGHT_LINE_LENGTH as BELT, UNDERGROUND_END_LINE_LENGTH as END } from "../../../../src/entities/belt/join/join-rules";
import { outputBeltJoinOf } from "../../../../src/entities/belt/join/output-belt-join";
import { loadPaths, pairsAt, type KeptPath } from "../belt-drop-timing/path-splits";
import { loadRecording, type TrimmedRecording } from "../belt-drop-timing/recording";

/** What touches a lane, for the model: its lines, the most upstream one first, and the indexes of the lines that take the drops and the side loads */
interface TouchedLane {
    lane: number[];
    drops: number[];
    side_loads?: number[];
    /** The indexes of the lines that are underground entrances */
    entrances?: number[];
}

/**
 * Where drops and side loads cut a lane in the recordings of belt-drop-timing, and where the join model cuts it before a
 * splitter (`cutsBefore`). Nearly all of those lanes have no splitter: they run into a sink, a loader or another belt. The model
 * gets the same lane with a splitter's input line after its last belt. That takes for granted that the place depends on the
 * pieces near the drop and the side load, not on what the lane runs into.
 */
interface Shape extends TouchedLane {
    name: string;
    runs: ("age-turbo" | "ends-turbo" | "bends-turbo" | "lanes-turbo" | "tunnels-turbo")[];
    cells: RegExp;
    /** The game never held these lanes as one line before the cut, so the last cut in the log counts without that */
    never_whole?: true;
    /** Where the recording cuts the lane, and the model with it, as the distance to the end of its last belt, and in how many cells the recording has a cut */
    recorded: number;
    cut_cells: number;
}

const STRAIGHT = Array<number>(8).fill(BELT);
const BEND = [BELT, BELT, BELT, INNER, BELT, BELT, BELT];
/** An entrance, its tunnel with so many free tiles, the exit and four belts */
const entrance = (free: number) => [END, (free + 1) * BELT, END, BELT, BELT, BELT, BELT];
/** The belts before the entrance in tunnels-turbo */
const LEAD = Array<number>(5).fill(BELT);
/** A side belt that brings stacks; with `-by-empty` it brings none */
const FED = "(?!.*-by-empty)";

const SHAPES: Shape[] = [
    { name: "a drop on a straight belt", runs: ["bends-turbo"], cells: /^at-none-left-/, lane: STRAIGHT, drops: [3], recorded: 512, cut_cells: 13 },
    { name: "a drop on the inner lane of a turn", runs: ["bends-turbo"], cells: /^bend-(left|right)-(beside|facing)-/, lane: BEND, drops: [3], recorded: 256, cut_cells: 160 },
    { name: "a drop on the outer lane of a turn, right behind an inner one", runs: ["lanes-turbo"], cells: /^bend-(left|right)-behind-/, lane: [BELT, BELT, INNER, OUTER, BELT, BELT, BELT], drops: [3], recorded: 256, cut_cells: 9 },
    { name: "a side load on the belt after the drop", runs: ["bends-turbo"], cells: RegExp(`^before-loaded-left-${FED}`), lane: STRAIGHT, drops: [2], side_loads: [3], recorded: 768, cut_cells: 23 },
    { name: "a drop on the outer lane of a turn, right before an inner one", runs: ["lanes-turbo"], cells: /^bend-(left|right)-over-/, lane: [BELT, BELT, BELT, OUTER, INNER, BELT, BELT, BELT], drops: [3], recorded: 256, cut_cells: 16 },
    { name: "a side load on the belt before the drop", runs: ["bends-turbo"], cells: RegExp(`^after-loaded-left-${FED}`), lane: STRAIGHT, drops: [4], side_loads: [3], recorded: 768, cut_cells: 19 },
    { name: "a side load on the belt of the drop", runs: ["bends-turbo"], cells: RegExp(`^at-loaded-(left|right)-${FED}`), lane: STRAIGHT, drops: [3], side_loads: [3], recorded: 768, cut_cells: 69 },
    { name: "a side load and a drop on the lane's first belt, the inserter in line with it", runs: ["bends-turbo"], cells: RegExp(`^at-loaded-back-${FED}`), lane: STRAIGHT, drops: [0], side_loads: [0], recorded: 1536, cut_cells: 10 },
    { name: "a drop on an underground entrance, 2 free tiles", runs: ["age-turbo", "ends-turbo"], cells: /^entrance-(?!.*-tunnel\d)(?!(left|right|from-downstream)-.*-(lead3-|long[13]$))/, lane: entrance(2), drops: [0], entrances: [0], recorded: 1920, cut_cells: 118 },
    { name: "a drop on an underground entrance, 2 free tiles, three belts before it", runs: ["age-turbo", "ends-turbo"], cells: /^entrance-(left|right|from-downstream)-.*-(lead3-|long[13]$)/, lane: [BELT, BELT, BELT, ...entrance(2)], drops: [3], entrances: [3], recorded: 1920, cut_cells: 7 },
    { name: "a drop on an underground entrance, 6 free tiles", runs: ["age-turbo"], cells: /^entrance-.*-tunnel6-early$/, never_whole: true, lane: entrance(6), drops: [0], entrances: [0], recorded: 2944, cut_cells: 1 },
    { name: "a drop on an underground entrance, 1 free tile", runs: ["age-turbo"], cells: /^entrance-.*-tunnel1-early$/, never_whole: true, lane: entrance(1), drops: [0], entrances: [0], recorded: 1024, cut_cells: 1 },
    { name: "a drop on an underground entrance, no free tile", runs: ["age-turbo"], cells: /^entrance-.*-tunnel0-early$/, never_whole: true, lane: entrance(0), drops: [0], entrances: [0], recorded: 768, cut_cells: 1 },
    ...[[0, 768], [1, 1024], [2, 1920], [3, 2176], [4, 2432]].map(([free, recorded]): Shape => (
        { name: `a drop for a long time on an underground entrance, ${free} free tiles`, runs: ["tunnels-turbo"], cells: RegExp(`^entrance-(left|right)-.*-tunnel${free}-alone$`), lane: [...LEAD, ...entrance(free)], drops: [5], entrances: [5], recorded, cut_cells: 2 })),
    ...[[1, 1152], [2, 1664]].map(([before, recorded]): Shape => (
        { name: `a drop on an underground entrance, 1 free tile, and one ${before} belts before it`, runs: ["tunnels-turbo"], cells: RegExp(`^entrance-.*-tunnel1-second${before}$`), lane: [...LEAD, ...entrance(1)], drops: [5 - before, 5], entrances: [5], recorded, cut_cells: 2 })),
];

/** A lane of `paths-turbo` with the touches of its form alone, by the number of the piece that takes them: most of these lanes have others too. The place is as in Shape */
interface PathLane {
    line: string;
    lane: 1 | 2;
    drops?: number[];
    side_load?: number;
    recorded: number;
}
const PATHS: Record<string, PathLane[]> = {
    "a drop with two belts between its tile and the splitter": [
        { line: "short-before-splitter", lane: 2, drops: [3], recorded: 0 },
    ],
    "a drop on an underground entrance, 8 or 9 free tiles": [
        { line: "iron-plate-feed", lane: 2, drops: [1], recorded: 4842 },
        { line: "lithium-feed", lane: 2, drops: [1], recorded: 5866 },
    ],
    "a side load onto an underground entrance, 1 to 4 or 7 free tiles": [
        { line: "logistic-out", lane: 1, side_load: 16, recorded: 1408 },
        { line: "side-loads-on-underground-ends", lane: 1, side_load: 2, recorded: 2176 },
        { line: "lithium-out", lane: 1, side_load: 1, recorded: 1408 },
        { line: "lithium-out", lane: 2, side_load: 1, recorded: 1408 },
        { line: "automation-out", lane: 1, side_load: 1, recorded: 13073 },
        { line: "military-out", lane: 1, side_load: 10, recorded: 2432 },
        { line: "military-out", lane: 2, side_load: 10, recorded: 2432 },
    ],
    "a side load onto an underground entrance, no free tile": [
        { line: "side-loads-on-close-underground-ends", lane: 1, side_load: 2, recorded: 1280 },
    ],
    "a side load, then a turn with this lane inside, then a turn with this lane outside": [
        { line: "electromagnetic-out", lane: 2, side_load: 2, recorded: 11047 },
        { line: "flying-robot-out", lane: 2, side_load: 14, recorded: 1575 },
    ],
    "a side load, then a straight belt, then a turn with this lane inside, then a straight belt": [
        { line: "lithium-feed", lane: 2, side_load: 5, recorded: 1792 },
    ],
    "a drop, then a straight belt, then a turn with this lane inside, then a straight belt": [
        { line: "automation-left-input", lane: 2, drops: [1], recorded: 2811 },
    ],
    "a drop, then a left and a right turn, then an underground entrance": [
        { line: "flying-robot-out", lane: 1, drops: [7], recorded: 6417 },
        { line: "flying-robot-out", lane: 2, drops: [7], recorded: 6417 },
        { line: "automation-out", lane: 2, drops: [4], recorded: 10624 },
        { line: "logistic-left-feed", lane: 1, drops: [13], side_load: 16, recorded: 3239 },
        { line: "logistic-left-feed", lane: 2, drops: [13], side_load: 16, recorded: 3050 },
    ],
    "two drops, on neighbouring belts": [
        { line: "two-drops-1-apart", lane: 1, drops: [3, 4], recorded: 1280 },
        { line: "two-drops-1-apart", lane: 2, drops: [3, 4], recorded: 1280 },
        { line: "three-touches", lane: 1, drops: [2, 3], recorded: 2304 },
    ],
    "two drops with one belt between": [
        { line: "two-drops-2-apart", lane: 1, drops: [3, 5], recorded: 1536 },
        { line: "two-drops-2-apart", lane: 2, drops: [3, 5], recorded: 1536 },
    ],
    "a drop, then an underground entrance with 3 free tiles": [
        { line: "flying-robot-out", lane: 1, drops: [5], recorded: 8098 },
        { line: "flying-robot-out", lane: 2, drops: [5], recorded: 8098 },
        { line: "flying-robot-feed", lane: 1, drops: [1], recorded: 3050 },
        { line: "flying-robot-feed", lane: 2, drops: [1], recorded: 3239 },
    ],
    "a drop, then an underground entrance with 1 free tile": [
        { line: "lithium-feed", lane: 2, drops: [2], recorded: 2538 },
    ],
};

const recordings = new Map<string, TrimmedRecording>();
function recordingOf(run: string): TrimmedRecording {
    let recording = recordings.get(run);
    if (!recording) recordings.set(run, recording = loadRecording(run));
    return recording;
}

/** The distance from the end of each line's start: where a cut between it and the line before it lies */
const startOf = (lane: number[], index: number) => lane.slice(index).reduce((sum, length) => sum + length, 0);

/** The places at which a lane is cut, from what the log has for each pair of neighbouring lines */
const placesOf = (lane: number[], pairs: string) => [...pairs].flatMap((digit, index) => digit === "0" ? [startOf(lane, index + 1)] : []);

/** The cut a cell has last, by the cell; the game holds the lane as one line before the cut, or it is not counted, except with `never_whole` */
function recordedCuts({ runs, cells, lane, never_whole }: Shape): Record<string, number[]> {
    const cuts: Record<string, number[]> = {};
    for (const [name, { lane: kept }] of runs.flatMap(run => Object.entries(recordingOf(run).scenarios))) {
        if (!cells.test(name)) continue;
        const joins = kept!.joins!.map(([, digits]) => digits);
        expect(joins[0], name).toHaveLength(lane.length - 1);
        const whole = joins.findIndex(digits => never_whole ? digits.includes("1") : !digits.includes("0"));
        const cut = whole < 0 ? undefined : joins.slice(whole).filter(digits => digits.includes("0")).at(-1);
        if (cut) cuts[name] = placesOf(lane, cut);
    }
    return cuts;
}

/** Where an inserter beside a line puts its stacks down (`dropSpotOn`): on an entrance at its end, on an exit at its start */
const spotOn = (lane: number[], entrances: number[], line: number) => entrances.includes(line) ? 0 : lane[line] === END ? 127 : 128;

/** The model's cut before a splitter's input line: the nearest place at which a third stack no longer holds a refused front stack back */
function modelCut({ lane, drops, side_loads = [], entrances = [] }: TouchedLane): number | null {
    return modelCutOf(lane.map((length, index) => ({ id: `lane${index}`, length })), {
        side_loads: side_loads.map(line => ({ sender: `side${line}`, receiver: `lane${line}`,
            ...(entrances.includes(line) ? { lane: "upstream", entity: "underground-entrance" } : { lane: "downstream", entity: "belt" }) })),
        drops: drops.map(line => ({ line: `lane${line}`, spot: spotOn(lane, entrances, line) })),
    });
}

/** The same for lines that a layout has, the most upstream one first, with the side loads and the drops of that layout onto them */
function modelCutOf(lane: JoinLine[], touches: Pick<JoinLayout, "side_loads" | "drops">): number | null {
    const way = lane.map((line, index) => ({ ...line, feeds: index + 1 < lane.length ? lane[index + 1].id : "in-left1" }));
    const side_loads = touches.side_loads!.filter(({ receiver }) => lane.some(({ id }) => id === receiver));
    const ends = ["in-left2", "in-right1", "in-right2"].map(id => ({ id, length: SPLITTER_INPUT_LINE_LENGTH }));
    const layout: JoinLayout = {
        lines: [...way, { id: "in-left1", length: SPLITTER_INPUT_LINE_LENGTH }, ...ends,
            ...["right1", "right2"].map(id => ({ id: `out-${id}`, length: 128, end: "shut" as const })),
            ...["left1", "left2"].map(id => ({ id: `out-${id}`, length: 128, end: "loader" as const })),
            ...side_loads.map(({ sender }) => ({ id: sender, length: BELT }))],
        splitters: [{ inputs: { left: ["in-left1", "in-left2"], right: ["in-right1", "in-right2"] }, outputs: { left: ["out-left1", "out-left2"], right: ["out-right1", "out-right2"] },
            input_priority: "left", output_priority: "right" }],
        side_loads,
        drops: touches.drops,
    };
    const goes = (third: number) => {
        const lines = [{ id: "in-left1", length: SPLITTER_INPUT_LINE_LENGTH }, ...[...way].reverse()];
        const put_ons = [0, 80, third].map(position => {
            let at = 0;
            for (; position >= lines[at].length; at++) position -= lines[at].length;
            return { line: lines[at].id, position, time: "after-movement" as const };
        });
        const model = new JoinModel(layout);
        model.tick({ put_ons: [...[0, 64, 127].map(position => ({ line: "out-right1", position, time: "after-movement" as const })), ...put_ons] });
        model.tick({});
        return model.stacks().some(({ line }) => line === "out-left1");
    };
    for (let place = 176; place < SPLITTER_INPUT_LINE_LENGTH + startOf(way.map(({ length }) => length), 0); place++) if (goes(place)) return place - SPLITTER_INPUT_LINE_LENGTH;
    return null;
}

describe.each(SHAPES)("$name", shape => {
    test(`the game cuts the lane ${shape.recorded} before the end of its last belt`, () => {
        const cuts = Object.entries(recordedCuts(shape));
        expect(cuts.filter(([, places]) => places.join() !== String(shape.recorded))).toEqual([]);
        expect(cuts).toHaveLength(shape.cut_cells);
    });
    test("the join model cuts it there too", () => expect(modelCut(shape)).toBe(shape.recorded));
});

const paths = loadPaths("paths-turbo").paths;
/** The index of a piece's line; the tunnel of an entrance is a line of its own */
const lineOf = ({ pieces }: KeptPath, piece: number) => piece - 1 + pieces.slice(0, piece - 1).filter(it => it.startsWith("i")).length;
/** A lane of the recording with some of its touches, without the line of the loader or the splitter behind its last belt, and its cuts, the nearest to its end last */
function touchedLane(kept: KeptPath, lane: 1 | 2, touches: KeptPath["touches"]): TouchedLane & { cuts: number[] } {
    const all = kept.lengths[lane - 1], ends_behind = kept.ends === "loader" || kept.ends.startsWith("splitter"), lines = ends_behind ? all.slice(0, -1) : all;
    const touched = (kind: "drop" | "side") => touches.filter(touch => touch.kind === kind).map(({ piece }) => lineOf(kept, piece));
    return { lane: lines, drops: touched("drop"), side_loads: touched("side"), entrances: kept.pieces.flatMap((piece, index) => piece.startsWith("i") ? [lineOf(kept, index + 1)] : []),
        cuts: placesOf(lines, pairsAt(kept, lane, kept.end)) };
}
function pathOf({ line, lane, drops = [], side_load }: PathLane) {
    const kept = paths.find(({ name }) => name === line)!;
    const touches = kept.touches.filter(touch => touch.lane === lane && (touch.kind === "drop" ? drops.includes(touch.piece) : touch.piece === side_load));
    expect(touches, line).toHaveLength(drops.length + (side_load === undefined ? 0 : 1));
    return touchedLane(kept, lane, touches);
}

describe.each(Object.entries(PATHS))("%s", (_, lanes) => {
    test.each(lanes)("$line, lane $lane: the game cuts it $recorded before the end of its last belt", lane => expect(pathOf(lane).cuts).toContain(lane.recorded));
    test.each(lanes)("$line, lane $lane: the join model cuts it there too", lane => expect(modelCut(pathOf(lane))).toBe(lane.recorded));
});

test("a drop on an underground entrance with 1 free tile, and another 3 or 4 belts before it", () => {
    const cuts = (before: number) => Object.values(recordedCuts({ runs: ["tunnels-turbo"], cells: RegExp(`^entrance-.*-tunnel1-second${before}$`), lane: [...LEAD, ...entrance(1)] } as Shape));
    const model = (before: number) => modelCut({ lane: [...LEAD, ...entrance(1)], drops: [5 - before, 5], entrances: [5] });
    expect(cuts(4)).toEqual([[2048, 1024], [2048, 1024]]);
    expect(model(4)).toBe(1024);
    // the game cuts this one at the end of the entrance, the model where it does without the second drop
    expect(cuts(3)).toEqual([[1664], [1664]]);
    expect(model(3)).toBe(1024);
});

describe("an output belt that a config states in tiles", () => {
    /** The cut on the right lane of a stretch with these points and then the splitter, `tiles` further on */
    const cut = (points: object[], tiles: number) => {
        const onward = (side: string) => ({ points: [{ splitter_output: side }, { tiles: 3, lane_end: { kind: "infinite" } }] });
        const { layout } = outputBeltJoinOf(outputBeltGeometry(OutputBeltSchema.parse({ side_belt: { lane: "left", tiles: 4 }, splitter: { input_priority: "left", output_priority: "right" },
            stretches: [{ points: [...points, { tiles, splitter_input: "left" }] }, onward("left"), onward("right")] }), 0));
        const lane = [];
        for (let to = "the splitter's left input, right lane"; ;) {
            const line = layout.lines.find(({ feeds }) => feeds === to);
            if (!line) return modelCutOf(lane, layout);
            lane.unshift(line);
            to = line.id;
        }
    };
    test("has the cut at its entrance, or behind the exit where the stretch is too short for a longer tunnel", () => {
        expect([2, 3, 8].map(tiles => cut([{ side_load: [1], lane: "right", layout: "side-entrance" }], tiles))).toEqual([0, 512 + 128, 1792 + 128]);
        for (const inserter of ["beside", "upstream", "downstream"]) {
            expect([3, 4, 8].map(tiles => cut([{ drop: 1, lane: "right", drop_tile: { underground: "entrance", inserter } }], tiles)), inserter).toEqual([0, 768 + 128, 1792 + 128]);
        }
    });
    // four belts lie between the entrance and the splitter, so the entrance's own half ends at 1024 + 128
    test.each([
        ["takes a side load on the other lane", { side_load: [2], lane: "left", layout: "side-entrance" }],
        ["takes a drop on the other lane", { drop: 2, lane: "left", drop_tile: { underground: "entrance", inserter: "beside" } }],
    ])("counts the belts before an entrance that %s from the end of the entrance's own half", (_, entrance) => {
        const before = (first: object, tiles: number) => cut([first, { tiles, ...entrance }], 5);
        expect([1, 2, 3, 4, 5].map(tiles => before({ drop: 1, lane: "right" }, tiles))).toEqual([1024, 1152, 1280, 1536, 1792]);
        expect([1, 2, 3, 4].map(tiles => before({ side_load: [1], lane: "right", layout: "side-straight" }, tiles))).toEqual([1152, 1280, 1536, 1792]);
    });
});

// no layout has this lane, since a tunnel needs an exit, but the core must give the same place for it (output_belt_splitter.rs)
test("a drop on an underground entrance right before the splitter cuts the lane at the end of the entrance", () => {
    for (const length of [BELT, 2 * BELT]) {
        expect(modelCutOf([{ id: "lane", length, entrance: "whole tile" }], { side_loads: [], drops: [{ line: "lane", spot: BELT / 2 }] })).toBe(END);
    }
});

/**
 * The lanes that the game does not cut behind their last touch, though the model does before a splitter: right behind it they run onto another belt from the side,
 * into a loader or to a dead end. `short-before-splitter` has the touches of the last four before a splitter, where the game makes that cut.
 */
const WHOLE_BEHIND_THE_LAST = ["electromagnetic-across, lane 1", "flying-robot-feed, lane 1", "flying-robot-feed, lane 2",
    "short-before-loader, lane 1", "short-before-loader, lane 2", "short-before-sink, lane 1", "short-before-sink, lane 2"];
/** Every lane of `paths-turbo` with all its touches, or all but the last */
const ALL_TOUCHES = paths.flatMap(kept => ([1, 2] as const).map(lane => {
    const name = `${kept.name}, lane ${lane}`, touches = kept.touches.filter(touch => touch.lane === lane).sort((a, b) => a.piece - b.piece);
    return { name, ...touchedLane(kept, lane, WHOLE_BEHIND_THE_LAST.includes(name) ? touches.slice(0, -1) : touches) };
}));

test.each(ALL_TOUCHES)("$name: with its touches together, the join model cuts it at the game's place nearest to the splitter", lane => {
    expect(modelCut(lane)).toBe(lane.cuts.at(-1) ?? null);
});

/**
 * The core's test (output_belt_splitter.rs) reads the lanes above and the game's places from this file. Write it again:
 *
 *   CUT_PLACES_WRITE=1 npm test -- tests/game/mechanics/splitter/cut-places.test.ts
 */
test("the core's file has these lanes and the game's places", () => {
    const lanes = [
        ...SHAPES.map(shape => ({ ...shape, cut: shape.recorded as number | null })),
        ...Object.entries(PATHS).flatMap(([form, each]) => each.map(it => ({ ...pathOf(it), name: `${it.line}, lane ${it.lane}: ${form}`, cut: it.recorded as number | null }))),
        ...ALL_TOUCHES.map(lane => ({ ...lane, name: `${lane.name}: its touches together`, cut: lane.cuts.at(-1) ?? null })),
    ].map(({ name, lane, drops, side_loads = [], entrances = [], cut }) => JSON.stringify({ name, lane, drops: drops.map(line => [line, spotOn(lane, entrances, line)]), side_loads, entrances, cut }));
    const file = path.join(__dirname, "cut-places.json"), text = `[\n${lanes.join(",\n")}\n]\n`;
    if (process.env.CUT_PLACES_WRITE === "1") fs.writeFileSync(file, text);
    expect(fs.readFileSync(file, "utf8") === text, "run this file with CUT_PLACES_WRITE=1").toBe(true);
});

/** The lanes of a run that were one line, then cut: `again` the tick from which on one is one line again, if it is */
const cutLanes = (run: string) => Object.entries(recordingOf(run).scenarios).flatMap(([name, { lane, hands }]) => {
    const joins = lane!.joins!, whole = joins.findIndex(([, digits]) => !digits.includes("0"));
    if (whole < 0 || !joins.slice(whole).some(([, digits]) => digits.includes("0"))) return [];
    const [tick, digits] = joins.at(-1)!;
    return [{ name, again: digits.includes("0") ? undefined : tick, drops: hands.flatMap(hand => hand.drops) }];
});

test("33 lanes whose last drop is in the log were one line again, 3,002 ticks or more after it", () => {
    // the chest has 64 items: with fewer put down, the log ends before the last drop
    const after_the_last_drop = ["bends-turbo", "ends-turbo"].flatMap(cutLanes).flatMap(({ again, drops }) =>
        again !== undefined && drops.reduce((sum, drop) => sum + drop[4], 0) === 64 ? [again - drops.at(-1)![0]] : []);
    expect(after_the_last_drop).toHaveLength(33);
    expect(Math.min(...after_the_last_drop)).toBe(3002);
});

test("a lane stays cut while the drops or the side belt's stacks go on", () => {
    const ofLanes = (pattern: RegExp) => cutLanes("bends-turbo").filter(({ name }) => pattern.test(name)).map(({ again }) => again);
    expect(ofLanes(/-long$/)).toEqual(Array(9).fill(undefined));
    expect(ofLanes(/-loaded-.*-by-d\d/)).toEqual(Array(49).fill(undefined));
});
