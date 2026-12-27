import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {expect, test} from "vitest";
import {CLOCKS, keptOf, movedIn, selectedInRecord} from "./runs";

test("the runs are for the clocks the record selects", () => {
    const jobs = Object.keys(CLOCKS) as (keyof typeof CLOCKS)[];
    expect(Object.fromEntries(jobs.map(job => [job, selectedInRecord(job)]))).toEqual(CLOCKS);
});

test("what the hands lost from the first sample of a window cycle on counts in that cycle", () => {
    const hands = [[16, 0, 16, 16, 8, 0], [0, 4, 0, 0, 0, 4]];
    expect(movedIn(hands, {start: 0, end: 3})).toBe(20);
    expect(movedIn(hands, {start: 3, end: 6})).toBe(16);
    expect(movedIn(hands, {start: 2, end: 3})).toBe(4);
});

test("what a recorder left is kept with the game's report, without the recording, and nothing where the game gave no report", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "neighbour-clocks-"));
    try {
        fs.writeFileSync(path.join(directory, "summary.json"), "{\"steady\":null}");
        fs.writeFileSync(path.join(directory, "recording.json"), "{}");
        expect(keptOf(directory, "clock-speed.json")).toBeUndefined();
        fs.mkdirSync(path.join(directory, "game", "script-output"), {recursive: true});
        fs.writeFileSync(path.join(directory, "game", "script-output", "clock-speed.json"), "{\"protocol\":{}}");
        expect(keptOf(directory, "clock-speed.json")).toEqual({report: {protocol: {}}, summary: {steady: null}});
    } finally {
        fs.rmSync(directory, {recursive: true, force: true});
    }
});
