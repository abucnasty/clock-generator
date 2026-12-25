import fs from "fs";
import path from "path";
import { describe, expect, test } from "vitest";
import { STRAIGHT_LINE_LENGTH } from "../../../../src/entities/belt/join/join-rules";
import { streamTicks } from "../belt-join/cases";
import { differences, loadRecording, replay } from "./recording";
import { Rule, RULE } from "./reference";
import { setupOf } from "./run-game";
import { SHUT_PRIORITY_KEPT } from "./shut-priority-cases";
import { SHAPE_COPIES_KEPT, SIDE_BELT_FIRST_DIFFERENCE } from "./shut-priority-shape-cases";

/** The recordings of a splitter whose output with the priority is shut, read without Factorio, against the rule of reference.ts. See README.md. */
const DIR = path.join(__dirname, "shut-priority-recordings");
const KEPT = [...SHUT_PRIORITY_KEPT, ...SHAPE_COPIES_KEPT];
const copies = KEPT.map(copy => ({ name: copy.name, copy, recording: loadRecording(copy.name, DIR) }));

test("every copy is kept", () => {
    expect(fs.readdirSync(DIR).sort()).toEqual(KEPT.map(copy => `${copy.name}.json.zst`).sort());
});

describe.each(copies)("$name", ({ copy, recording }) => {
    test("recorded with its priorities, every stack put on at its tick and spot", () => {
        expect(recording.factorio).toMatch(/^2\.1\./);
        expect(recording.belt_stack_size).toBe(4);
        expect(setupOf(copy, recording)).toEqual({ priority: copy.priority, strange_moves: [], other_lengths: [] });
        const planned = copy.streams.flatMap(s => streamTicks(s).map(t => [t, s.line, s.spot ?? STRAIGHT_LINE_LENGTH - 1, 0]));
        expect(recording.put_ons).toEqual(planned.sort((a, b) => Number(a[0]) - Number(b[0])));
    });
    test("the rule gives every stack's line, position and number in every tick, but on a lane with a side load only up to a known tick", () => {
        const found = differences(recording, replay(copy, recording)).map(({ lane, t }) => ({ lane, t }));
        expect(found).toEqual([SIDE_BELT_FIRST_DIFFERENCE[copy.name] ?? []].flat());
    });
});

/** The simulator's answer, and the wait without the part of the step that is left. One copy is enough; README.md has the others. */
test.each<Rule["refused_head"]>(["at-once", "next-at-64"])("the game's rows refute: %s", refused_head => {
    const [{ copy, recording }] = copies;
    expect(differences(recording, replay(copy, recording, { ...RULE, refused_head })).map(({ lane }) => lane)).toEqual([1, 2]);
});

test("the game's rows refute: any stack on the other input lets the front stack go", () => {
    const { copy, recording } = copies.find(({ name }) => name === "both-inputs-right-left-chosen")!;
    expect(differences(recording, replay(copy, recording, { ...RULE, other_input: "any" })).map(({ lane }) => lane)).toEqual([1, 2]);
});
