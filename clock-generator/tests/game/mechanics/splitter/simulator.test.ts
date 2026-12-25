import fs from "fs";
import { describe, expect, test } from "vitest";
import { compressed, decompressed } from "../belt-join/recording";
import { differences } from "./recording";
import { CORE_FIXTURE, coreFixtureText, recordingOfCopy, SIMULATED, simulate } from "./simulator";

/**
 * The simulator's join model gives the game's rows of the recorded splitters with priorities (simulator.ts). After a change to a
 * copy, write the core's fixture again:
 *
 *   SPLITTER_CORE_FIXTURE_WRITE=1 npx vitest run --project unit tests/game/mechanics/splitter/simulator.test.ts
 */
describe.each(SIMULATED.map(each => ({ name: each.copy.name, each })))("$name", ({ each }) => {
    const recording = recordingOfCopy(each);
    const firstDifferences = (from?: number) => differences(recording, { lines: recording.lines, rows: simulate(each.copy, recording, from) }).map(({ lane, t }) => ({ lane, t }));
    test("from the build on, every stack is where the game has it, but for the differences named", () => {
        expect(firstDifferences()).toEqual(each.from_build);
    });
    if (each.cut_by > 0) test("from the game's stacks at the cut on, every stack is where the game has it, but for the differences named", () => {
        expect(firstDifferences(each.cut_by)).toEqual(each.from_cut);
    });
});

test("the core's fixture is what these copies give", () => {
    const text = coreFixtureText();
    if (process.env.SPLITTER_CORE_FIXTURE_WRITE === "1") fs.writeFileSync(CORE_FIXTURE, compressed(text));
    expect(decompressed(CORE_FIXTURE) === text, "run this file with SPLITTER_CORE_FIXTURE_WRITE=1").toBe(true);
});
