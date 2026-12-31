// A sample paste is saved as records and opened again: the user finds the rows, the questions and the notes that the paste gave.
import { describe, expect, it } from "vitest";
import { sampleBlueprints } from "../../tests/import/entity-records";
import { encode, settle } from "../../tests/import/layout-builds";
import { expectPasteAgain } from "../../tests/import/stored-builds";
import type { ImportBuild } from "../import";

/**
 * The import asks again where an answer contradicts what an inserter drops there, as the first candidate does in these samples.
 * The row that waits for the question then has the item that the user stated, as in each build that is saved, and not nothing.
 */
function rejectedAnswer({ questions, layout: { held_back: { belts } } }: ImportBuild): void {
    expect(questions).toMatchObject([{ kind: "lane-item", feed_conflict: {} }]);
    const lanes = belts.flatMap(belt => belt.lanes.filter(({ ingredient }) => ingredient === null));
    expect(lanes).toHaveLength(1);
    lanes[0].ingredient = { name: "bioflux", quality: "normal" };
}
const REJECTED = ["gleba/rocket-fuel/rocket-fuel-60-build.blueprint", "gleba/rocket-fuel/rocket-fuel-60.scaffold"];

/** The notes on a recipe that a circuit would set, had the machine a wire. The game does nothing without one, so no record keeps it. */
const WITHOUT_WIRE: Readonly<Record<string, readonly number[]>> = { "science/chemical/chemical-240-shared-foundry.scaffold": [88] };

describe("a sample saved as records", () => {
    it.each(sampleBlueprints().map(({ file, blueprint }) => [file, blueprint] as const))("%s gives what its paste gives: with its questions open, answered, and for one section", (file, blueprint) => {
        const gone = (WITHOUT_WIRE[file] ?? []).map(entity_number => ({ code: "circuit:recipe", entity_number }));
        const { parts } = expectPasteAgain(blueprint, {}, { gone });
        const { inputs } = settle(encode(blueprint));
        expectPasteAgain(blueprint, inputs, { gone, ...(REJECTED.includes(file) && { differs: rejectedAnswer }) });
        if (parts.length > 1) for (const change of [{}, inputs]) expectPasteAgain(blueprint, { ...change, selection: [parts[1].key] }, { gone });
    });
});
