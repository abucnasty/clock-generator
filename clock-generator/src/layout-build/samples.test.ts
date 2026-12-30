// A sample paste is saved as a build and read again: the user finds the build that the paste gave, circuits and answers included.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readStored, saved, settle, takenOf } from "../../tests/import/layout-builds";
import type { ImportBuild, ImportInputs } from "../import";

const SAMPLES = path.resolve(__dirname, "../../resources/config-samples");

/** What the page takes, without the numbers that only name a belt or a drill to the user */
function withoutLabels(build: ImportBuild): unknown {
    return JSON.parse(JSON.stringify(takenOf(build), (key, value) => key === "label" || key === "place" ? undefined : value));
}

function expectSameBuild(text: string, change: Partial<ImportInputs>, known: ImportInputs["answers"] = {}): { build: ImportBuild; answers: ImportInputs["answers"] } {
    const { build, inputs } = settle(text, change, known);
    const stored = saved(text, inputs, build);
    const read = readStored(stored);
    expect(withoutLabels(read.build)).toEqual(withoutLabels(build));
    // a question of a paste counts the belts that inserters reach, and one of a build has the number of the row
    for (const { place, belt } of read.build.layout.lines) if (belt !== null) expect(place).toBe(belt);
    expect(read.unused).toEqual([]);
    // the numbers of the paste, and those of the belts that wait for an answer; a second read is this read again
    expect(read.numbers).toMatchObject(stored.numbers!);
    expect(readStored({ ...stored, numbers: read.numbers })).toEqual(read);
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
