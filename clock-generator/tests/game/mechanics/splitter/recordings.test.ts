import fs from "fs";
import { describe, expect, test } from "vitest";
import { COPIES as JOIN_COPIES } from "../belt-join/cases";
import { loadKept } from "../belt-join/recording";
import { controlCopy, EXTRA_STEPS, NO_PRIORITY } from "./cases";
import { CROSSED } from "./held-out-cases";
import { OPENED_AT } from "./every-phase-cases";
import { choicesOf, isWrong } from "./judge";
import { differences, LaneDifference, loadRecording, RECORDINGS_DIR, replay } from "./recording";
import { OTHER_RULES, RULE } from "./reference";
import { setupOf, SOUND_SETUP } from "./run-game";
import { NOT_DECIDED, OTHER_CHOICES, SECOND_RUN_KEPT, seenPutOns } from "./second-run";
import { OPENED_AT_OTHER_CHOICES, THIRD_RUN_KEPT } from "./third-run";

/** The recordings of the three runs, read without Factorio, against the rule of reference.ts. See README.md. */
const KEPT = [...NO_PRIORITY, ...SECOND_RUN_KEPT, ...THIRD_RUN_KEPT];
const copies = KEPT.map(copy => ({ name: copy.name, copy, recording: loadRecording(copy.name) }));

test("every copy is kept", () => {
    expect(fs.readdirSync(RECORDINGS_DIR).sort()).toEqual(KEPT.map(copy => `${copy.name}.json.zst`).sort());
});

test.each(copies)("$name: recorded without priority, on the layout's lines", ({ copy, recording }) => {
    expect(recording.factorio).toMatch(/^2\.1\./);
    expect(recording.belt_stack_size).toBe(4);
    expect(setupOf(copy, recording)).toEqual(SOUND_SETUP);
});

/** The copies whose rows first differ from the rule's before the splitter: every lane's first difference, and for how many ticks it differs */
const DIFFERENT: Record<string, LaneDifference[]> = {
    "two-into-two-half-full": [{ lane: 2, t: 184, ticks: 75, game: ["8,0/4@146#4"], model: ["8,0/4@178#4"] }],
    "two-into-left-full": [{ lane: 2, t: 184, ticks: 537, game: ["8,0/4@146#4"], model: ["8,0/4@178#4"] }],
    "south-free": [{ lane: 1, t: 340, ticks: 51, game: ["0,5/1@146#1"], model: ["0,5/1@178#1"] }],
    "spot-247-shut-left": [
        { lane: 1, t: 445, ticks: 305, game: ["0,1/1@255#291"], model: ["0,1/1@247#291"] },
        { lane: 2, t: 445, ticks: 305, game: ["0,1/2@255#292"], model: ["0,1/2@247#292"] },
    ],
    "spot-231-shut-right": [
        { lane: 1, t: 445, ticks: 456, game: ["0,1/1@255#291"], model: ["0,1/1@231#291"] },
        { lane: 2, t: 445, ticks: 456, game: ["0,1/2@255#292"], model: ["0,1/2@231#292"] },
    ],
};
const crossed = [...CROSSED, ...OPENED_AT].map(copy => copy.name);

describe("the rule gives the game's rows: every stack's line, position and number in every tick", () => {
    const whole = copies.filter(({ name }) => !crossed.includes(name));
    test.each(whole.filter(({ name }) => !DIFFERENT[name]))("$name", ({ copy, recording }) => {
        expect(differences(recording, replay(copy, recording))).toEqual([]);
    });
    test.each(whole.filter(({ name }) => DIFFERENT[name]))("$name: but for a stack before the splitter", ({ name, copy, recording }) => {
        expect(differences(recording, replay(copy, recording))).toEqual(DIFFERENT[name]);
        // with the one step more, or with the stacks put on where they are first seen, the rule gives every row
        const step = name === "south-free" ? { t: 340, stack: 1 } : EXTRA_STEPS[name];
        const put_ons = step ? recording.put_ons : seenPutOns(recording);
        expect(differences(recording, replay(copy, { ...recording, put_ons }, RULE, step))).toEqual([]);
    });
    test("the copies that differ are the two of the first run and the held-out ones that are not decided", () => {
        const kept = NOT_DECIDED.filter(name => KEPT.some(copy => copy.name === name));
        expect(Object.keys(DIFFERENT).sort()).toEqual([...Object.keys(EXTRA_STEPS), ...kept].sort());
    });
});

test.each(copies.filter(({ name }) => crossed.includes(name)))("$name: the choices at both splitters are the rule's, but for the ones named", ({ name, copy, recording }) => {
    const choices = choicesOf(copy, recording);
    expect(new Set(choices.map(choice => choice.splitter)).size).toBe(2);
    expect(choices.filter(isWrong)).toEqual({ ...OTHER_CHOICES, ...OPENED_AT_OTHER_CHOICES }[name] ?? []);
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

describe("with priorities the reference is the belt join family's splitter, so its movement is the game's", () => {
    test.each(JOIN_COPIES.filter(copy => copy.shape === "splitter" && copy.kept))("$name: every stack's line and position in every tick", copy => {
        const recording = loadKept(copy.name);
        const { lines, rows } = replay(controlCopy(copy), recording);
        // these recordings have no numbers for the stacks; a row is each stack's line and position as one number
        const places = (stacks: number[][]) => stacks.map(([line, position]) => line * 1000 + position).sort((a, b) => a - b).join();
        expect(lines).toEqual(recording.lines);
        expect(rows.map(places)).toEqual(recording.rows.map(places));
    });
});
