import fs from "fs";
import path from "path";
import { describe, expect, test } from "vitest";
import { differences, loadRecording, replay } from "./recording";
import { MeasuredCut, Rule, RULE } from "./reference";
import { setupOf, SOUND_SETUP } from "./run-game";
import { plannedPutOns, SIDE_LOAD_CUTS, SIDE_LOAD_FIRST_DIFFERENCES, SIDE_LOAD_KEPT } from "./side-load-cases";

/** The recordings with side loads, drops and an output that still moves, read without Factorio, against the rule of reference.ts. See README.md. */
const DIR = path.join(__dirname, "side-load-recordings");
const copies = SIDE_LOAD_KEPT.map(copy => ({ name: copy.name, copy, recording: loadRecording(copy.name, DIR) }));
type Kept = typeof copies[number];
const lanesOf = ({ copy, recording }: Kept, cuts: MeasuredCut[] = [], rule: Partial<Rule> = {}) =>
    differences(recording, replay(copy, recording, { ...RULE, ...rule }, [], cuts)).map(({ lane, t }) => ({ lane, t }));

test("every copy is kept", () => {
    expect(fs.readdirSync(DIR).sort()).toEqual(copies.map(({ name }) => `${name}.json.zst`).sort());
});

describe.each(copies)("$name", kept => {
    const { name, copy, recording } = kept;
    const expected = SIDE_LOAD_FIRST_DIFFERENCES[name] ?? [];
    test("recorded with its priorities, every stack put on at its tick and spot", () => {
        expect(recording.factorio).toMatch(/^2\.1\./);
        expect(setupOf(copy, recording)).toEqual({ ...SOUND_SETUP, priority: copy.priority });
        expect(recording.put_ons).toEqual(plannedPutOns(copy));
    });
    test("the rule with the measured cuts gives every stack's line, position and number in every tick, but for the differences named", () => {
        expect(lanesOf(kept, SIDE_LOAD_CUTS[name])).toEqual(expected);
    });
});

/** From when on and up to where stacks count, so that a rule for the tick or the place can be set against these numbers */
describe.each(copies.filter(({ name }) => SIDE_LOAD_CUTS[name] && !SIDE_LOAD_FIRST_DIFFERENCES[name]))("the last cut of $name", kept => {
    const cuts = SIDE_LOAD_CUTS[kept.name], last = cuts.at(-1)!;
    const withLast = (cut: Partial<MeasuredCut>) => lanesOf(kept, [...cuts.slice(0, -1), { ...last, ...cut }]);
    test("its latest tick gives the rows too, and a tick before the first or after the latest does not", () => {
        expect(withLast({ from: last.to })).toEqual([]);
        expect(withLast({ from: last.from - 1 })).not.toEqual([]);
        expect(withLast({ from: last.to + 1 })).not.toEqual([]);
    });
});

test("the game's rows refute: an output that still moves sends the front stack to the other output like a full one", () => {
    expect(lanesOf(copies.find(({ name }) => name === "moving-free-drawn-1")!, [], { refusing_output: "any" })).not.toEqual([]);
});
