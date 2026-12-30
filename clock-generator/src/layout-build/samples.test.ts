// A sample paste is saved as a build and read again: the user finds the build that the paste gave, circuits and answers included.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readStored, saved, settle, takenOf } from "../../tests/import/layout-builds";
import type { ImportBuild, ImportInputs } from "../import";

const SAMPLES = path.resolve(__dirname, "../../resources/config-samples");

function expectSameBuild(text: string, change: Partial<ImportInputs>, known: ImportInputs["answers"] = {}): { build: ImportBuild; answers: ImportInputs["answers"] } {
    const { build, inputs } = settle(text, change, known);
    const stored = saved(text, inputs, build);
    const read = readStored(stored);
    expect(takenOf(read.build)).toEqual(takenOf(build));
    expect(read.unused).toEqual([]);
    // the same numbers, so a second read is this read again
    expect(read.numbers).toEqual(stored.numbers);
    return { build, answers: inputs.answers };
}

const samples = (fs.readdirSync(SAMPLES, { recursive: true }) as string[]).filter(file => /\.(scaffold|blueprint)$/.test(file)).sort();

describe("a sample saved as a build", () => {
    it.each(samples)("%s gives the rows of its paste, also with 2 copies and for one section", file => {
        const text = fs.readFileSync(path.join(SAMPLES, file), "utf8").trim();
        const { build: { parts }, answers } = expectSameBuild(text, {});
        expectSameBuild(text, { setpoint: { copies: 2 } }, answers);
        if (parts.length > 1) expectSameBuild(text, { selection: [parts[1].key] }, answers);
    });
});
