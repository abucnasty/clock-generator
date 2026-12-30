// A user saves a build with underground belts and opens it again: each end is still the end it was.
import { expect, it } from "vitest";
import { expectOwned, expectStored, expectThroughRecord, expectWrong, refusedAt, samplesOf } from "../../../tests/import/entity-records";
import { OUTPUT_END_ANSWERS } from "../../import/outcome";
import { UNDERGROUND_BELT, type UndergroundBeltRecord } from "./record";

const NAME = "underground-belt";

it("gives every underground belt of the samples back to its blueprint", () => {
    const samples = samplesOf(UNDERGROUND_BELT);
    expect(samples.length).toBeGreaterThan(2000);
    expectThroughRecord(UNDERGROUND_BELT, samples);
});

it("has the end that the blueprint states, and adds none", () => {
    expectOwned(UNDERGROUND_BELT, NAME, [{ type: "input" }, { type: "output" }]);
    expectWrong(UNDERGROUND_BELT, NAME, [{ type: "sideways" }, { type: null }]);
    expect(refusedAt(UNDERGROUND_BELT, NAME, { type: "sideways" })).toBe("wrong type");
    expect(refusedAt(UNDERGROUND_BELT, NAME, { blueprint_rest: { type: "input" } })).toBe("misplaced blueprint_rest.type");
});

it("keeps what the user stated for an entrance with no exit, in each way that the import can ask for", () => {
    const stated: Partial<UndergroundBeltRecord>[] = OUTPUT_END_ANSWERS.map(output_end => ({ output_end }));
    expectStored(UNDERGROUND_BELT, NAME, stated);
    expect(refusedAt(UNDERGROUND_BELT, NAME, { output_end: "open" })).toBe("wrong output_end");
    expect(refusedAt(UNDERGROUND_BELT, NAME, { circuit_set: { enabled: true } })).toBe("unknown circuit_set");
});
