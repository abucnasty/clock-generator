import {expect, test} from "vitest";
import {outputPerWindowCycle} from "../../../../src/harness/recording-output";
import type {Recording} from "../../../../src/verification/recording";
import {fitting, heldChanges, keptCopies, movedPerWindowCycle} from "./staged-start";

const held = [0, 16, 16, 4, 0, 16, 12, 0, 0, 16];

test("the kept hands give what the output inserter moved in each window cycle, as the recording does", () => {
    const recording = {
        sample_count: held.length, clock: {values: held.map((_, tick) => tick % 5)}, config: {inserters: [], belts: []},
        machines: [{id: 1, recipe: "agricultural-science-pack"}],
        inserters: [{id: 7, unit_number: 70, source: {type: "machine", id: 1}, sink: {type: "chest", id: 1}, samples: {held_count: held}}],
    } as unknown as Recording;
    const [copy] = keptCopies(recording, [new Map([[11, 70]])]);
    expect(copy.held[11]).toEqual([0, 0, 1, 16, 2, 4, 1, 0, 1, 16, 1, 12, 1, 0, 2, 16]);
    expect(movedPerWindowCycle(copy.held[11], held.length, 5)).toEqual([16, 16]);
    expect(outputPerWindowCycle(recording, ["agricultural-science-pack"]).map(it => it.items)).toEqual([16, 16]);
});

test("a hand that is full in the first sample has put nothing down, and a window cycle that is cut off is left out", () => {
    expect(movedPerWindowCycle(heldChanges([16, 0, 16, 0, 16, 0]), 6, 4)).toEqual([32]);
});

test("a recording that is too large leaves out the hands and names them", () => {
    const recording = {packs: [[400]], copies: [{held: {5: heldChanges(held)}}]};
    expect(fitting(recording)).toBe(recording);
    expect(fitting(recording, 10)).toEqual({packs: [[400]], left_out: "copies"});
});
