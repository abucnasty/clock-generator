import { describe, expect, test } from "vitest";
import { JoinModel, type JoinLayout } from "../../../../src/entities/belt/join/join-model";
import { CURVE_INNER_LINE_LENGTH as INNER, CURVE_OUTER_LINE_LENGTH as OUTER, SPLITTER_INPUT_LINE_LENGTH, STRAIGHT_LINE_LENGTH as BELT } from "../../../../src/entities/belt/join/join-rules";
import { loadPaths, pairsAt } from "../belt-drop-timing/path-splits";
import { loadRecording, type TrimmedRecording } from "../belt-drop-timing/recording";

/** What touches a lane, for the model: its lines, the most upstream one first, and the indexes of the lines that take the drops and the side load */
interface TouchedLane {
    lane: number[];
    drops: number[];
    side_load?: number;
}

/**
 * Where drops and side loads cut a lane in the recordings of belt-drop-timing, against where the join model cuts it before a
 * splitter (`cutBefore`). Nearly all of those lanes have no splitter: they run into a sink, a loader or another belt. The model
 * gets the same lane with a splitter's input line after its last belt. That takes for granted that the place depends on the
 * pieces near the drop and the side load, not on what the lane runs into.
 */
interface Shape extends TouchedLane {
    name: string;
    runs: ("age-turbo" | "ends-turbo" | "bends-turbo" | "lanes-turbo")[];
    cells: RegExp;
    /** The game never held these lanes as one line before the cut, so the last cut in the log counts without that */
    never_whole?: true;
    /** Where the recording and the model cut the lane, as the distance to the end of its last belt, and in how many cells the recording has a cut */
    recorded: number;
    model: number;
    cut_cells: number;
}

const STRAIGHT = Array<number>(8).fill(BELT);
const BEND = [BELT, BELT, BELT, INNER, BELT, BELT, BELT];
/** An entrance, its tunnel with so many free tiles, the exit and four belts */
const entrance = (free: number) => [128, (free + 1) * BELT, 128, BELT, BELT, BELT, BELT];
/** A side belt that brings stacks; with `-by-empty` it brings none */
const FED = "(?!.*-by-empty)";

const SHAPES: Shape[] = [
    { name: "a drop on a straight belt", runs: ["bends-turbo"], cells: /^at-none-left-/, lane: STRAIGHT, drops: [3], recorded: 512, model: 512, cut_cells: 13 },
    { name: "a drop on the inner lane of a turn", runs: ["bends-turbo"], cells: /^bend-(left|right)-(beside|facing)-/, lane: BEND, drops: [3], recorded: 256, model: 256, cut_cells: 160 },
    { name: "a drop on the outer lane of a turn, right behind an inner one", runs: ["lanes-turbo"], cells: /^bend-(left|right)-behind-/, lane: [BELT, BELT, INNER, OUTER, BELT, BELT, BELT], drops: [3], recorded: 256, model: 256, cut_cells: 9 },
    { name: "a side load on the belt after the drop", runs: ["bends-turbo"], cells: RegExp(`^before-loaded-left-${FED}`), lane: STRAIGHT, drops: [2], side_load: 3, recorded: 768, model: 768, cut_cells: 23 },
    // the game cuts the ones below at another place than the model
    { name: "a drop on the outer lane of a turn, right before an inner one", runs: ["lanes-turbo"], cells: /^bend-(left|right)-over-/, lane: [BELT, BELT, BELT, OUTER, INNER, BELT, BELT, BELT], drops: [3], recorded: 256, model: 512, cut_cells: 16 },
    { name: "a side load on the belt before the drop", runs: ["bends-turbo"], cells: RegExp(`^after-loaded-left-${FED}`), lane: STRAIGHT, drops: [4], side_load: 3, recorded: 768, model: 256, cut_cells: 19 },
    { name: "a side load on the belt of the drop", runs: ["bends-turbo"], cells: RegExp(`^at-loaded-(left|right)-${FED}`), lane: STRAIGHT, drops: [3], side_load: 3, recorded: 768, model: 512, cut_cells: 69 },
    { name: "a drop on an underground entrance, 2 free tiles", runs: ["age-turbo", "ends-turbo"], cells: /^entrance-(?!.*-tunnel\d)(?!(left|right|from-downstream)-.*-(lead3-|long[13]$))/, lane: entrance(2), drops: [0], recorded: 1920, model: 1408, cut_cells: 118 },
    { name: "a drop on an underground entrance, 2 free tiles, three belts before it", runs: ["age-turbo", "ends-turbo"], cells: /^entrance-(left|right|from-downstream)-.*-(lead3-|long[13]$)/, lane: [BELT, BELT, BELT, ...entrance(2)], drops: [3], recorded: 1920, model: 1408, cut_cells: 7 },
    { name: "a drop on an underground entrance, 6 free tiles", runs: ["age-turbo"], cells: /^entrance-.*-tunnel6-early$/, never_whole: true, lane: entrance(6), drops: [0], recorded: 2944, model: 2432, cut_cells: 1 },
    { name: "a drop on an underground entrance, 1 free tile", runs: ["age-turbo"], cells: /^entrance-.*-tunnel1-early$/, never_whole: true, lane: entrance(1), drops: [0], recorded: 1024, model: 1152, cut_cells: 1 },
    { name: "a drop on an underground entrance, no free tile", runs: ["age-turbo"], cells: /^entrance-.*-tunnel0-early$/, never_whole: true, lane: entrance(0), drops: [0], recorded: 768, model: 1024, cut_cells: 1 },
];

/** A lane of `paths-turbo` with the touches of its form alone, by the number of the piece that takes them: most of these lanes have others too. The places are as in Shape */
interface PathLane {
    line: string;
    lane: 1 | 2;
    drops?: number[];
    side_load?: number;
    recorded: number;
    model: number;
}
const PATHS: Record<string, PathLane[]> = {
    "a drop with two belts between its tile and the splitter": [
        { line: "short-before-splitter", lane: 2, drops: [3], recorded: 0, model: 0 },
    ],
    // the game cuts the ones below at another place than the model
    "a drop on an underground entrance, 8 or 9 free tiles": [
        { line: "iron-plate-feed", lane: 2, drops: [1], recorded: 4842, model: 4330 },
        { line: "lithium-feed", lane: 2, drops: [1], recorded: 5866, model: 5354 },
    ],
    "a side load onto an underground entrance, 1 to 4 or 7 free tiles": [
        { line: "logistic-out", lane: 1, side_load: 16, recorded: 1408, model: 1152 },
        { line: "side-loads-on-underground-ends", lane: 1, side_load: 2, recorded: 2176, model: 1920 },
        { line: "lithium-out", lane: 1, side_load: 1, recorded: 1408, model: 1152 },
        { line: "lithium-out", lane: 2, side_load: 1, recorded: 1408, model: 1152 },
        { line: "automation-out", lane: 1, side_load: 1, recorded: 13073, model: 12817 },
        { line: "military-out", lane: 1, side_load: 10, recorded: 2432, model: 2176 },
        { line: "military-out", lane: 2, side_load: 10, recorded: 2432, model: 2176 },
    ],
    "a side load onto an underground entrance, no free tile": [
        { line: "side-loads-on-close-underground-ends", lane: 1, side_load: 2, recorded: 1280, model: 1408 },
    ],
    "a side load, then a turn with this lane inside, then a turn with this lane outside": [
        { line: "electromagnetic-out", lane: 2, side_load: 2, recorded: 11047, model: 10752 },
        { line: "flying-robot-out", lane: 2, side_load: 14, recorded: 1575, model: 1280 },
    ],
    "a side load, then a straight belt, then a turn with this lane inside, then a straight belt": [
        { line: "lithium-feed", lane: 2, side_load: 5, recorded: 1792, model: 1898 },
    ],
    "a drop, then a straight belt, then a turn with this lane inside, then a straight belt": [
        { line: "automation-left-input", lane: 2, drops: [1], recorded: 2811, model: 3067 },
    ],
    "a drop, then a left and a right turn, then an underground entrance": [
        { line: "flying-robot-out", lane: 1, drops: [7], recorded: 6417, model: 6545 },
        { line: "flying-robot-out", lane: 2, drops: [7], recorded: 6417, model: 6545 },
        { line: "automation-out", lane: 2, drops: [4], recorded: 10624, model: 10752 },
        { line: "logistic-left-feed", lane: 1, drops: [13], side_load: 16, recorded: 3239, model: 2983 },
        { line: "logistic-left-feed", lane: 2, drops: [13], side_load: 16, recorded: 3050, model: 2794 },
    ],
    "two drops, on neighbouring belts": [
        { line: "two-drops-1-apart", lane: 1, drops: [3, 4], recorded: 1280, model: 1024 },
        { line: "two-drops-1-apart", lane: 2, drops: [3, 4], recorded: 1280, model: 1024 },
        { line: "three-touches", lane: 1, drops: [2, 3], recorded: 2304, model: 2048 },
    ],
    "two drops with one belt between": [
        { line: "two-drops-2-apart", lane: 1, drops: [3, 5], recorded: 1536, model: 1024 },
        { line: "two-drops-2-apart", lane: 2, drops: [3, 5], recorded: 1536, model: 1024 },
    ],
    "a drop, then an underground entrance with 3 free tiles": [
        { line: "flying-robot-out", lane: 1, drops: [5], recorded: 8098, model: 7842 },
        { line: "flying-robot-out", lane: 2, drops: [5], recorded: 8098, model: 7842 },
        { line: "flying-robot-feed", lane: 1, drops: [1], recorded: 3050, model: 2794 },
        { line: "flying-robot-feed", lane: 2, drops: [1], recorded: 3239, model: 2983 },
    ],
    "a drop, then an underground entrance with 1 free tile": [
        { line: "lithium-feed", lane: 2, drops: [2], recorded: 2538, model: 2794 },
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

/** The model's cut before a splitter's input line: the nearest place at which a third stack no longer holds a refused front stack back */
function modelCut({ lane, drops, side_load }: TouchedLane): number | null {
    const way = lane.map((length, index) => ({ id: `lane${index}`, length, feeds: index + 1 < lane.length ? `lane${index + 1}` : "in-left1" }));
    const ends = ["in-left2", "in-right1", "in-right2"].map(id => ({ id, length: SPLITTER_INPUT_LINE_LENGTH }));
    const layout: JoinLayout = {
        lines: [...way, { id: "in-left1", length: SPLITTER_INPUT_LINE_LENGTH }, ...ends,
            ...["right1", "right2"].map(id => ({ id: `out-${id}`, length: 128, end: "shut" as const })),
            ...["left1", "left2"].map(id => ({ id: `out-${id}`, length: 128, end: "loader" as const })),
            ...(side_load === undefined ? [] : [{ id: "side", length: BELT }])],
        splitters: [{ inputs: { left: ["in-left1", "in-left2"], right: ["in-right1", "in-right2"] }, outputs: { left: ["out-left1", "out-left2"], right: ["out-right1", "out-right2"] },
            input_priority: "left", output_priority: "right" }],
        side_loads: side_load === undefined ? [] : [{ sender: "side", receiver: `lane${side_load}`, lane: "downstream", entity: "belt" }],
        drops: drops.map(drop => ({ line: `lane${drop}`, spot: 128 })),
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
    for (let place = 176; place < SPLITTER_INPUT_LINE_LENGTH + startOf(lane, 0); place++) if (goes(place)) return place - SPLITTER_INPUT_LINE_LENGTH;
    return null;
}

describe.each(SHAPES)("$name", shape => {
    test(`the game cuts the lane ${shape.recorded} before the end of its last belt`, () => {
        const cuts = Object.entries(recordedCuts(shape));
        expect(cuts.filter(([, places]) => places.join() !== String(shape.recorded))).toEqual([]);
        expect(cuts).toHaveLength(shape.cut_cells);
    });
    test(`the join model cuts it at ${shape.model}`, () => expect(modelCut(shape)).toBe(shape.model));
});

const paths = loadPaths("paths-turbo").paths;
/** The lane of the recording, without the line of the loader or the splitter behind its last belt; the tunnel of an entrance is a line of its own */
function pathOf({ line, lane, drops = [], side_load }: PathLane): TouchedLane & { cuts: number[] } {
    const kept = paths.find(({ name }) => name === line)!, all = kept.lengths[lane - 1];
    const ends_behind = kept.ends === "loader" || kept.ends.startsWith("splitter"), lines = ends_behind ? all.slice(0, -1) : all;
    const lineOf = (kind: "drop" | "side", piece: number) => {
        expect(kept.touches.some(touch => touch.kind === kind && touch.piece === piece && touch.lane === lane), `${line} ${kind} ${piece}`).toBe(true);
        return piece - 1 + kept.pieces.slice(0, piece - 1).filter(it => it.startsWith("i")).length;
    };
    return { lane: lines, drops: drops.map(piece => lineOf("drop", piece)), side_load: side_load === undefined ? undefined : lineOf("side", side_load), cuts: placesOf(lines, pairsAt(kept, lane, kept.end)) };
}

describe.each(Object.entries(PATHS))("%s", (_, lanes) => {
    test.each(lanes)("$line, lane $lane: the game cuts it $recorded before the end of its last belt", lane => expect(pathOf(lane).cuts).toContain(lane.recorded));
    test.each(lanes)("$line, lane $lane: the join model cuts it at $model", lane => expect(modelCut(pathOf(lane))).toBe(lane.model));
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
