import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { outputLinesProblems, type OutputLinesGraph } from "../config/output-lines";

/**
 * The merge order of fixture k (two senders onto lane 2/1, the higher transport line first): the model takes the order of
 * the senders from `lines`, so `side_loads` list them in that order. Both lists reversed together are another merge
 * order the checks take; one of them reversed alone is refused. The core runs both orders (build/output_lines_model_tests.rs).
 */
const FIXTURE = path.join(__dirname, "fixtures", "output-lines", "k");
const read = <T>(file: string): T => JSON.parse(fs.readFileSync(path.join(FIXTURE, file), "utf8")) as T;
const lists = read<Parameters<typeof outputLinesProblems>[1]>("lists.json");

/** Fixture k with the senders onto 2/1 swapped in `lines`, in `side_loads`, or both */
function swapped(lines: boolean, side_loads: boolean): OutputLinesGraph {
    const section = read<OutputLinesGraph>("output_lines.json");
    if (lines) {
        const [a, b] = ["6/2", "6/1"].map(id => section.lines.findIndex(line => line.id === id));
        [section.lines[a], section.lines[b]] = [section.lines[b], section.lines[a]];
    }
    if (side_loads) section.side_loads.reverse();
    return section;
}

describe("the merge order of two senders onto one lane", () => {
    it("is taken as the fixture lists it, and reversed in both lists", () => {
        expect(swapped(false, false).side_loads.map(load => load.sender)).toEqual(["6/2", "6/1"]);
        expect(outputLinesProblems(swapped(false, false), lists)).toEqual([]);
        expect(outputLinesProblems(swapped(true, true), lists)).toEqual([]);
        expect(swapped(true, true).side_loads.map(load => load.sender)).toEqual(["6/1", "6/2"]);
    });

    it("is refused where only one of the lists is reversed", () => {
        for (const [lines, side_loads] of [[true, false], [false, true]] as const) {
            expect(outputLinesProblems(swapped(lines, side_loads), lists).map(problem => problem.message)).toEqual([expect.stringMatching(
                /^The side loads onto "2\/1" list their senders .*: list the senders of each receiving line in the order of the lines\.$/)]);
        }
    });
});
