import fs from "fs";
import { describe, expect, test } from "vitest";
import { COPIES, layoutOf } from "./cases";
import { expectedRecordedLines } from "./pck-audit";
import { PROMOTED_PCK_COPIES, TIER_STEP } from "./pck-cases";
import { dropLinesOf, loadKept, RECORDINGS_DIR, replay } from "./recording";
import { replayTier } from "./tier-replay";

/**
 * The kept copies of the belt join family (join.game.test.ts, probe.lua), read without Factorio: the join model fed with
 * each copy's put-on events and end changes gives every stack's line and position in every tick. See README.md.
 */
const kept = COPIES.filter(copy => copy.kept);

describe("the kept copies are what cases.ts says", () => {
    test.each(kept.map(copy => copy.name))("%s: recorded in Factorio 2.1 with stacks of 4, its lines as long as the model's", name => {
        const copy = COPIES.find(c => c.name === name)!;
        const recording = loadKept(name);
        expect(recording.factorio).toMatch(/^2\.1\./);
        expect(recording.belt_stack_size).toBe(4);
        const lengths = new Map(recording.lines);
        for (const line of layoutOf(copy).lines) expect(lengths.get(line.id), line.id).toBe(line.length);
    });
});

describe("the join model gives the game's rows", () => {
    test.each(kept.map(copy => copy.name))("%s: every stack's line and position in every tick", name => {
        const recording = loadKept(name);
        expect(replay(COPIES.find(c => c.name === name)!, recording)).toBeNull();
    });
});

describe("the new recordings are present and agree with the model for their belt tier", () => {
    test("the recording directory holds the original and promoted copies", () => {
        expect(PROMOTED_PCK_COPIES).toHaveLength(28);
        const names = [...kept, ...PROMOTED_PCK_COPIES].map(copy => `${copy.name}.json.zst`).sort();
        expect(fs.readdirSync(RECORDINGS_DIR).sort()).toEqual(names);
    });

    test.each(PROMOTED_PCK_COPIES)("$name: the recorded setup and every tick match", copy => {
        const recording = loadKept(copy.name);
        expect(recording.factorio).toBe("2.1.24");
        expect(recording.belt_tier).toBe(copy.tier);
        expect(recording.belt_stack_size).toBe(copy.belt_stack_size_bonus + 1);
        expect(recording.drop_lines).toEqual(dropLinesOf(copy));
        expect(recording.rows.length).toBe(copy.ticks + 1);
        const lengths = expectedRecordedLines(copy);
        expect(recording.lines).toHaveLength(lengths.size);
        expect(new Map(recording.lines)).toEqual(lengths);
        const difference = copy.tier === "turbo" ? replay(copy, recording)
            : replayTier(copy.layout, recording, TIER_STEP[copy.tier]);
        expect(difference).toBeNull();
    });
});
