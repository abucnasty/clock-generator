// A sample paste is saved as a build and read again: the user finds the build that the paste gave, circuits and answers included.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { inPasteNumbers, readStored, saved, settle, takenOf, withoutLabels } from "../../tests/import/layout-builds";
import type { ImportBuild, ImportInputs, ImportList, ImportNumbers } from "../import";

const SAMPLES = path.resolve(__dirname, "../../resources/config-samples");

/** The samples with something that has a number and no row, by list: the numbers of a paste close up there, and those of a build do not */
const WITH_GAPS: Readonly<Record<string, readonly ImportList[]>> = {
    "gleba/rocket-fuel/rocket-fuel-60-build.blueprint": ["inserters", "belts"],
    "gleba/rocket-fuel/rocket-fuel-60.scaffold": ["inserters", "belts"],
    "science/logistic/logistic-240-build.blueprint": ["belts"],
    "science/logistic/logistic-240-owner-test-build.blueprint": ["belts"],
    "science/logistic/logistic-240.scaffold": ["belts"],
    "science/military/military-240-build.blueprint": ["belts"],
    "science/military/military-240.scaffold": ["belts"],
};

function expectSameBuild(text: string, change: Partial<ImportInputs>, known: ImportInputs["answers"] = {}): { build: ImportBuild; answers: ImportInputs["answers"]; numbers: ImportNumbers; renumbered: ImportList[] } {
    const { build, inputs } = settle(text, change, known);
    const stored = saved(text, inputs, build);
    const read = readStored(stored);
    const { taken, renumbered } = inPasteNumbers(read.build, build);
    expect(withoutLabels(taken)).toEqual(withoutLabels(takenOf(build)));
    // a question of a paste counts the belts that inserters reach, and one of a build has the number of the row
    for (const { place, belt } of read.build.layout.lines) if (belt !== null) expect(place).toBe(belt);
    expect(read.unused).toEqual([]);
    expect(read.numbers).toEqual(stored.numbers);
    // the first table is the same without the answers, the section and the setpoint, and with none stored
    const { additions: _additions, section: _section, numbers: _numbers, ...bare } = stored;
    expect(readStored(bare).numbers).toEqual(read.numbers);
    return { build, answers: inputs.answers, numbers: read.numbers, renumbered };
}

const samples = (fs.readdirSync(SAMPLES, { recursive: true }) as string[]).filter(file => /\.(scaffold|blueprint)$/.test(file)).sort();

describe("a sample saved as a build", () => {
    it.each(samples)("%s gives the rows of its paste, also with 2 copies and for one section", file => {
        const text = fs.readFileSync(path.join(SAMPLES, file), "utf8").trim();
        const { build: { parts }, answers, numbers, renumbered } = expectSameBuild(text, {});
        expect(renumbered).toEqual(WITH_GAPS[file] ?? []);
        const copies = expectSameBuild(text, { setpoint: { copies: 2 } }, answers);
        expect([copies.numbers, copies.renumbered]).toEqual([numbers, renumbered]);
        // a paste numbers the rows of a section from 1, and a build keeps the numbers of the whole
        if (parts.length > 1) expect(expectSameBuild(text, { selection: [parts[1].key] }, answers).numbers).toEqual(numbers);
    });
});
