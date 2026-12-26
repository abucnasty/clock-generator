import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {afterEach, beforeEach, expect, test} from "vitest";
import {lossesOf, reportFile} from "./losses";

let directory: string;
beforeEach(() => {directory = fs.mkdtempSync(path.join(os.tmpdir(), "losses-"));});
afterEach(() => fs.rmSync(directory, {recursive: true, force: true}));
const write = (file: string, value: unknown) => {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, JSON.stringify(value));
};

test("a run that never got steady is kept, without the verdict it has none of", () => {
    const report = {protocol: {result: "no steady state within 36000 ticks"}};
    write(reportFile(directory), report);
    write(path.join(directory, "summary.json"), {steady: null});
    expect(lossesOf(directory)).toEqual({report, opening: null, summary: {steady: null}, verdict: null, controls_entry: null});
});

test("nothing is kept of a run without a result", () => {
    expect(lossesOf(directory)).toBeUndefined();
    write(reportFile(directory), {protocol: {error: "the probe failed"}});
    expect(lossesOf(directory)).toBeUndefined();
});
