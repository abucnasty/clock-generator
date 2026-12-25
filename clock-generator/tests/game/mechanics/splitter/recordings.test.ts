import fs from "fs";
import { describe, expect, test } from "vitest";
import { EXTRA_STEPS, NO_PRIORITY } from "./cases";
import { differences, loadRecording, RECORDINGS_DIR, replay } from "./recording";
import { OTHER_RULES, RULE } from "./reference";
import { setupOf, SOUND_SETUP } from "./run-game";
import { SECOND_RUN_KEPT } from "./second-run";
import { THIRD_RUN_KEPT } from "./third-run";

/**
 * The first run's recordings (splitter.game.test.ts), read without Factorio, against the rule of reference.ts. The second
 * run's are in held-out.test.ts, the third's in every-phase.test.ts. See README.md.
 */
const copies = NO_PRIORITY.map(copy => ({ name: copy.name, copy, recording: loadRecording(copy.name) }));

test("every copy is kept", () => {
    expect(fs.readdirSync(RECORDINGS_DIR).sort()).toEqual([...NO_PRIORITY, ...SECOND_RUN_KEPT, ...THIRD_RUN_KEPT].map(copy => `${copy.name}.json.zst`).sort());
});

test.each(copies)("$name: recorded without priority, its lines as long as the layout's", ({ copy, recording }) => {
    expect(recording.factorio).toMatch(/^2\.1\./);
    expect(recording.belt_stack_size).toBe(4);
    expect(setupOf(copy, recording)).toEqual(SOUND_SETUP);
});

describe("the rule gives the game's rows: every stack's line, position and number in every tick", () => {
    test.each(copies.filter(({ name }) => !EXTRA_STEPS[name]))("$name", ({ copy, recording }) => {
        expect(differences(recording, replay(copy, recording))).toEqual([]);
    });
    test.each(copies.filter(({ name }) => EXTRA_STEPS[name]))("$name: but for one step of one stack on the splitter's input", ({ name, copy, recording }) => {
        expect(differences(recording, replay(copy, recording))).toMatchObject([{ lane: 2, t: 184, game: ["8,0/4@146#4"], model: ["8,0/4@178#4"] }]);
        expect(differences(recording, replay(copy, recording, RULE, EXTRA_STEPS[name]))).toEqual([]);
    });
});

/** For each other rule one copy whose recorded rows refute it; README.md names the others */
const REFUTED_BY: Record<keyof typeof OTHER_RULES, string> = {
    "first output left": "one-into-two-left-lane-1",
    "first input right": "two-into-two-full",
    "the output switches after every stack": "shut-left-fed-left",
    "one output always first": "one-into-two-right-lane-2",
    "one input always first": "two-into-right-full",
    "both lanes share the memories": "lane-memory-1-then-2",
    "the first input goes to the back end": "shut-right-fed-both",
    "both inputs go to the back end": "shut-right-fed-right",
};

test.each(Object.entries(OTHER_RULES))("the game's rows refute: %s", (rule, part) => {
    const { copy, recording } = copies.find(({ name }) => name === REFUTED_BY[rule])!;
    expect(differences(recording, replay(copy, recording, { ...RULE, ...part }))).not.toEqual([]);
});
