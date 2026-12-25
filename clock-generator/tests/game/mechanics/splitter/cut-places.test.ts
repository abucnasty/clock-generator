import { describe, expect, test } from "vitest";
import { JoinModel, type JoinLayout } from "../../../../src/entities/belt/join/join-model";
import { CURVE_INNER_LINE_LENGTH as INNER, CURVE_OUTER_LINE_LENGTH as OUTER, SPLITTER_INPUT_LINE_LENGTH, STRAIGHT_LINE_LENGTH as BELT } from "../../../../src/entities/belt/join/join-rules";
import { loadRecording, type TrimmedRecording } from "../belt-drop-timing/recording";

/**
 * Where a drop, or a drop and a side load, cut a lane in the recordings of belt-drop-timing, against where the join model cuts it
 * before a splitter (`cutBefore`). Those lanes have no splitter: they run into a sink. The model gets the same lane with a
 * splitter's input line after its last belt. That takes for granted that the place depends on the belts near the drop and the
 * side load, not on what the lane runs into.
 */
interface Shape {
    name: string;
    run: "bends-turbo" | "lanes-turbo";
    cells: RegExp;
    /** The lane's lines, the most upstream one first, as the probe builds them */
    lane: number[];
    drop: number;
    side_load?: number;
    /** Where the recording and the model cut the lane, as the distance to the end of its last belt, and in how many cells the recording has a cut */
    recorded: number;
    model: number;
    cut_cells: number;
}

const STRAIGHT = Array<number>(8).fill(BELT);
const BEND = [BELT, BELT, BELT, INNER, BELT, BELT, BELT];
/** A side belt that brings stacks; with `-by-empty` it brings none */
const FED = "(?!.*-by-empty)";

const SHAPES: Shape[] = [
    { name: "a drop on a straight belt", run: "bends-turbo", cells: /^at-none-left-/, lane: STRAIGHT, drop: 3, recorded: 512, model: 512, cut_cells: 13 },
    { name: "a drop on the inner lane of a turn", run: "bends-turbo", cells: /^bend-(left|right)-(beside|facing)-/, lane: BEND, drop: 3, recorded: 256, model: 256, cut_cells: 160 },
    { name: "a drop on the outer lane of a turn, right behind an inner one", run: "lanes-turbo", cells: /^bend-(left|right)-behind-/, lane: [BELT, BELT, INNER, OUTER, BELT, BELT, BELT], drop: 3, recorded: 256, model: 256, cut_cells: 9 },
    { name: "a side load on the belt after the drop", run: "bends-turbo", cells: RegExp(`^before-loaded-left-${FED}`), lane: STRAIGHT, drop: 2, side_load: 3, recorded: 768, model: 768, cut_cells: 23 },
    // the game cuts the three below at another place than the model
    { name: "a drop on the outer lane of a turn, right before an inner one", run: "lanes-turbo", cells: /^bend-(left|right)-over-/, lane: [BELT, BELT, BELT, OUTER, INNER, BELT, BELT, BELT], drop: 3, recorded: 256, model: 512, cut_cells: 16 },
    { name: "a side load on the belt before the drop", run: "bends-turbo", cells: RegExp(`^after-loaded-left-${FED}`), lane: STRAIGHT, drop: 4, side_load: 3, recorded: 768, model: 256, cut_cells: 19 },
    { name: "a side load on the belt of the drop", run: "bends-turbo", cells: RegExp(`^at-loaded-(left|right)-${FED}`), lane: STRAIGHT, drop: 3, side_load: 3, recorded: 768, model: 512, cut_cells: 69 },
];

const recordings = new Map<string, TrimmedRecording>();
function recordingOf(run: string): TrimmedRecording {
    let recording = recordings.get(run);
    if (!recording) recordings.set(run, recording = loadRecording(run));
    return recording;
}

/** The distance from the end of each line's start: where a cut between it and the line before it lies */
const startOf = (lane: number[], index: number) => lane.slice(index).reduce((sum, length) => sum + length, 0);

/** The cut a cell has last, by the cell; the game holds the lane as one line from its first ticks on, or it is not counted */
function recordedCuts({ run, cells, lane }: Shape): Record<string, number[]> {
    const cuts: Record<string, number[]> = {};
    for (const [name, { lane: kept }] of Object.entries(recordingOf(run).scenarios)) {
        if (!cells.test(name)) continue;
        const joins = kept!.joins!.map(([, digits]) => digits);
        expect(joins[0], name).toHaveLength(lane.length - 1);
        const whole = joins.findIndex(digits => !digits.includes("0"));
        const cut = whole < 0 ? undefined : joins.slice(whole).filter(digits => digits.includes("0")).at(-1);
        if (cut) cuts[name] = [...cut].flatMap((digit, index) => digit === "0" ? [startOf(lane, index + 1)] : []);
    }
    return cuts;
}

/** The model's cut before a splitter's input line: the nearest place at which a third stack no longer holds a refused front stack back */
function modelCut({ lane, drop, side_load }: Shape): number | null {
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
        drops: [{ line: `lane${drop}`, spot: 128 }],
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
