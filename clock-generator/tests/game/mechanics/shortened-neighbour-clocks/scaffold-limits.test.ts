import {expect, test} from "vitest";
import {scaffoldProblems, type ScaffoldOutput} from "./scaffold-limits";

const steady = {protocol: {steady: 4000, finals: [1, 2, 3, 4]}};
/** Two copies with an output inserter in each of two rows: 64 a copy, 64 a row, 128 in all, in each window cycle after the first */
const holds = (): ScaffoldOutput => ({
    clock_sha256: "a", period: 80, sample_count: 240, target: {copy: 64, build: 128, final_machines: 4, copies: 2},
    cycles: [{start: 0, end: 80, items: 0}, {start: 80, end: 160, items: 128}, {start: 160, end: 240, items: 130}],
    rows: [{y: 0, output_inserters: 2, moved: [0, 64, 65]}, {y: 9, output_inserters: 2, moved: [0, 64, 65]}],
    copies: [{output_inserters: 2, moved: [0, 64, 66]}, {output_inserters: 2, moved: [0, 64, 64]}],
});

test("a run at its target or over it has no problem, whatever its first window cycle moved", () => {
    expect(scaffoldProblems(steady, holds())).toEqual([]);
});

test.each<[string, (output: ScaffoldOutput) => void]>([
    ["copy 2 moved 63 of 64 in the window cycle from sample 160", it => {it.copies![1].moved[2] = 63;}],
    ["the row at y=9 moved 63 of 64 in the window cycle from sample 80", it => {it.rows[1].moved[1] = 63;}],
    ["the build moved 127 of 128 in the window cycle from sample 160", it => {it.cycles[2].items = 127;}],
    ["a window cycle is not 80 ticks", it => {it.cycles[1].end = 159;}],
    ["the copies do not have the same number of output inserters", it => {it.copies![1].output_inserters = 1;}],
])("%s", (problem, change) => {
    const output = holds();
    change(output);
    expect(scaffoldProblems(steady, output)).toEqual([problem]);
});

test("a run that never got steady, that counted other machines or whose copies were not found has a problem", () => {
    expect(scaffoldProblems({protocol: {error: "x"}}, holds())).toEqual(["the probe failed: x", "no steady state", "the probe did not count 4 final machines"]);
    expect(scaffoldProblems(steady, {...holds(), copies: undefined})).toContain("0 copies, not 2");
    expect(scaffoldProblems(steady, {...holds(), rows: [], cycles: []})).toEqual(["no whole window cycle", "no row of output inserters"]);
});
