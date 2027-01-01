// A user saves a build with splitters and opens it again: the items still go the same way at each of them, also at one that a circuit sets.
import { describe, expect, it } from "vitest";
import { expectOwned, expectStored, expectThroughRecord, expectWrong, readEntity, refusedAt, samplesOf, throughRecord } from "../../../tests/import/entity-records";
import { at } from "../../../tests/import/layout-builds";
import { SPLITTER, type SplitterRecord } from "./record";

const filter = { name: "nutrients", quality: "normal", comparator: "=" };

it("gives every splitter of the samples back to its blueprint", () => {
    const samples = samplesOf(SPLITTER);
    expect(samples.length).toBeGreaterThan(30);
    expectThroughRecord(SPLITTER, samples);
});

it("has each field that the blueprint states", () => {
    expectOwned(SPLITTER, "splitter", [{ input_priority: "left", output_priority: "right" }, { input_priority: "none", output_priority: "none" },
        { filter }, { filter: { name: "a-mod-item" } }, { filter: { quality: "rare", comparator: "≥" } }, { filter: {} }]);
    expectWrong(SPLITTER, "splitter", [{ input_priority: "middle" }, { output_priority: 1 }, { filter: "nutrients" }, { filter: null }]);
    expect(readEntity(SPLITTER, at(5, "splitter", 1, 0.5, { filter: { name: 1, quality: 2, comparator: 3, new: 4 } })))
        .toMatchObject({ record: { filter: { blueprint_rest: { name: 1, quality: 2, comparator: 3, new: 4 } } }, wrong: [{ path: ["filter", "name"] }, { path: ["filter", "quality"] }, { path: ["filter", "comparator"] }] });
});

describe("a splitter that a circuit sets", () => {
    const raw = at(5, "splitter", 1, 0.5, { output_priority: "left", filter });
    const circuitSet = (control_behavior: object, wired = true) => readEntity(SPLITTER, { ...raw, control_behavior }, wired).record.circuit_set;

    it("keeps that, beside the saved filter and without the circuit", () => {
        const circuit = { ...raw, control_behavior: { set_filter: true, input_networks: { red: true } } };
        expect(readEntity(SPLITTER, circuit, true).record).toMatchObject({ output_priority: "left", filter, circuit_set: { filter: true } });
        expect(throughRecord(SPLITTER, circuit, true)).toEqual(raw);
    });

    it("counts on no filter with any circuit, as the import, and names the sides that the circuit sets", () => {
        expect(circuitSet({})).toEqual({ filter: true });
        expect(circuitSet({ set_input_side: true, set_output_side: false })).toEqual({ filter: true, input_priority: true });
        expect(circuitSet({ set_filter: true, set_input_side: true, set_output_side: true })).toEqual({ filter: true, input_priority: true, output_priority: true });
        expect(circuitSet({ set_filter: true, set_output_side: true }, false)).toBeUndefined();
        expect(readEntity(SPLITTER, raw, true).record).not.toHaveProperty("circuit_set");
    });
});

it("opens a stored splitter as it was saved, and refuses a wrong value", () => {
    const stored: Partial<SplitterRecord>[] = [{ circuit_set: { filter: true } }, { circuit_set: { filter: true, input_priority: true, output_priority: true } }];
    expectStored(SPLITTER, "splitter", stored);
    for (const [more, refused] of [
        [{ input_priority: "up" }, "wrong input_priority"], [{ output_priority: null }, "wrong output_priority"], [{ filter: { name: 1 } }, "wrong filter.name"], [{ filter: { quality: 1 } }, "wrong filter.quality"],
        [{ filter: { comparator: 1 } }, "wrong filter.comparator"], [{ filter: { index: 1 } }, "unknown filter.index"], [{ filter: { blueprint_rest: { name: "coal" } } }, "misplaced filter.blueprint_rest.name"],
        [{ circuit_set: { filter: false } }, "wrong circuit_set.filter"], [{ circuit_set: { input_priority: true } }, "missing circuit_set.filter"], [{ circuit_set: { filter: true, output_priority: "left" } }, "wrong circuit_set.output_priority"],
        [{ circuit_set: { filter: true, input_priority: false } }, "wrong circuit_set.input_priority"],
    ] as const) expect(refusedAt(SPLITTER, "splitter", more)).toBe(refused);
});
