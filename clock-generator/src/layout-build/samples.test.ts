// A sample paste is saved as a build and read again: the user finds the build that the paste gave, circuits and answers included.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { inEachList, inPasteNumbers, readStored, saved, settle, takenOf, withoutLabels } from "../../tests/import/layout-builds";
import type { LayoutBuildRead } from "./read";
import type { ImportBuild, ImportInputs, ImportList, ImportNumbers } from "../import";
const unusedOf = (read: { stated: readonly { entity_number: number; field: string; state: string; lane?: 1 | 2 }[] }) => read.stated.filter(e => e.state === "unused" && e.field !== "override_stack_size").map(e => ({ entity_number: e.entity_number, field: e.field, ...("lane" in e && e.lane !== undefined && { lane: e.lane }) }));

const SAMPLES = path.resolve(__dirname, "../../resources/config-samples");

/** The samples with something that has a number and no row, by list: the numbers of a paste close up there, and those of a build do not */
const WITH_GAPS: Readonly<Record<string, readonly ImportList[]>> = {
    "gleba/rocket-fuel/rocket-fuel-60-build.blueprint": ["inserters", "belts"],
    "gleba/rocket-fuel/rocket-fuel-60.scaffold": ["inserters", "belts"],
};

/** The tiles of a belt have together, on each lane, the item that the row of the belt has there */
function expectItemsOfRows({ build, belt_tiles }: LayoutBuildRead): void {
    const { layout, belts } = build.whole ?? build;
    for (const { first, belt, lane_lines } of layout.lines) {
        const row = belts.find(({ id }) => id === belt);
        const tiles = belt_tiles.filter(({ line }) => line === first);
        if (row !== undefined) for (const [index, { ingredient }] of row.lanes.entries()) {
            const names = tiles.flatMap(({ lanes }) => lanes[lane_lines![index] - 1].items.map(({ name, quality }) => `${name}/${quality}`));
            expect([first, index, ...new Set(names)]).toEqual([first, index, ...(ingredient === null ? [] : [`${ingredient.name}/${ingredient.quality}`])]);
        }
    }
}

function expectSameBuild(text: string, change: Partial<ImportInputs>, known: ImportInputs["answers"] = {}): { build: ImportBuild; answers: ImportInputs["answers"]; numbers: ImportNumbers; renumbered: ImportList[] } {
    const { build, inputs } = settle(text, change, known);
    const stored = saved(text, inputs, build);
    const read = readStored(stored);
    const { taken, renumbered } = inPasteNumbers(read.build, build);
    expect(withoutLabels(taken)).toEqual(withoutLabels(takenOf(build)));
    // a question of a paste counts the belts that inserters reach, and one of a build has the number of the row
    for (const { place, belt } of read.build.layout.lines) if (belt !== null) expect(place).toBe(belt);
    expect(unusedOf(read)).toEqual([]);
    expectItemsOfRows(read);
    expect(read.numbers).toEqual(inEachList(stored.numbers));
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

it("fills the belts of the logistic science sample from the first drop on, and both lanes only behind a merge", () => {
    const text = fs.readFileSync(path.join(SAMPLES, "science/logistic/logistic-240-build.blueprint"), "utf8").trim();
    const { build, inputs } = settle(text);
    const { belt_tiles } = readStored(saved(text, inputs, build));
    // the packs drop onto the tiles 31, 49, 67, 87, 105, 133, 151, 171, 190, 208 and 226, on one lane each
    const packs = belt_tiles.filter(({ line }) => [31, 226, 235].includes(line))
        .map(({ entity_number, lanes }) => ({ entity_number, filled: lanes.filter(({ items }) => items.length > 0).length }));
    expect(packs.filter(({ filled }) => filled === 0).map(({ entity_number }) => entity_number)).toEqual([111]);
    // the belt of tile 182 side-loads onto the exit 181, whose other lane is filled already
    expect(packs.filter(({ filled }) => filled === 2).map(({ entity_number }) => entity_number)).toEqual([181, 187, 218, 224, 241, 244, 245, 246, 247, 248]);
    expect(packs.filter(({ filled }) => filled === 1)).toHaveLength(packs.length - 11);
});
