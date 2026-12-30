// A user saves a build with loaders and opens it again: each one still has its end and its filters, also the one of the mod Editor Extensions.
import { describe, expect, it } from "vitest";
import { expectOwned, expectStored, expectThroughRecord, expectWrong, readEntity, refusedAt, samplesOf, throughRecord } from "../../../tests/import/entity-records";
import { at } from "../../../tests/import/layout-builds";
import { itemRef } from "../../data/item-ref";
import { LOADER, type LoaderRecord } from "./record";

const EDITOR = "ee-infinity-loader";
const coal = { name: "coal", quality: "normal", comparator: "=" };

it("gives every loader of the samples back to its blueprint", () => {
    const samples = samplesOf(LOADER);
    expect(samples.length).toBeGreaterThan(50);
    expectThroughRecord(LOADER, samples);
});

it.each(["loader-1x1", EDITOR])("has each field that the blueprint of a %s states", name => {
    expectOwned(LOADER, name, [{ type: "input" }, { type: "output" }, { use_filters: true }, { use_filters: false }, { filter_mode: "whitelist" }, { filter_mode: "blacklist" },
        { filters: [] }, { filters: [{ index: 1, ...coal }, { index: 2 }, { index: 3, name: "coal" }, { index: 4, quality: "rare", comparator: "≥" }] }]);
    expectWrong(LOADER, name, [{ type: "both" }, { use_filters: 1 }, { filter_mode: "none" }, { filters: {} }, { filters: [{ name: "coal" }] }]);
    // nothing reads it, and it comes back
    expect(readEntity(LOADER, at(5, name, 0.5, 0.5, { belt_stack_size_override: 2 })).record.blueprint_rest).toEqual({ belt_stack_size_override: 2 });
});

describe("a loader that a circuit sets", () => {
    const circuitSet = (name: string, control_behavior: object, wired: boolean) => readEntity(LOADER, at(5, name, 0.5, 0.5, { control_behavior }), wired).record.circuit_set;

    it("keeps what the circuit sets where a wire is on it", () => {
        expect(circuitSet("loader", { circuit_enabled: true }, true)).toStrictEqual({ enabled: true });
        expect(circuitSet("loader", { circuit_set_filters: true }, true)).toStrictEqual({ filters: null });
        expect(circuitSet("loader", { circuit_enabled: true, circuit_set_filters: true }, true)).toStrictEqual({ enabled: true, filters: null });
        expect(circuitSet("loader", { circuit_enabled: true, circuit_set_filters: true }, false)).toBeUndefined();
        expect(circuitSet("loader", { circuit_read_transfers: true }, true)).toBeUndefined();
    });

    it("counts each circuit setting of the editor loader, as the import does, which then takes no item from it", () => {
        expect(circuitSet(EDITOR, {}, false)).toStrictEqual({ enabled: true });
        const raw = at(5, EDITOR, 0.5, 0.5, { type: "output", filters: [{ index: 1, ...coal }] });
        expect(throughRecord(LOADER, { ...raw, control_behavior: {} })).toEqual(raw);
    });
});

it("opens a stored loader as it was saved, and refuses a wrong value", () => {
    const stored: Partial<LoaderRecord>[] = [{ circuit_set: { enabled: true } }, { circuit_set: { filters: null } }, { circuit_set: { filters: [] } }, { circuit_set: { enabled: true, filters: [itemRef("coal")] } }];
    expectStored(LOADER, "loader", stored);
    for (const [more, refused] of [
        [{ type: null }, "wrong type"], [{ use_filters: "yes" }, "wrong use_filters"], [{ filter_mode: "all" }, "wrong filter_mode"], [{ filters: [{ index: "1" }] }, "wrong filters.0.index"], [{ filters: [{}] }, "missing filters.0.index"],
        [{ filters: [{ index: 1, name: null }] }, "wrong filters.0.name"], [{ filters: [{ index: 1, quality: 1 }] }, "wrong filters.0.quality"], [{ filters: [{ index: 1, comparator: 1 }] }, "wrong filters.0.comparator"],
        [{ filters: [{ index: 1, count: 1 }] }, "unknown filters.0.count"], [{ circuit_set: { enabled: false } }, "wrong circuit_set.enabled"], [{ circuit_set: { filters: true } }, "wrong circuit_set.filters"],
        [{ circuit_set: { filters: [{ name: "coal" }] } }, "missing circuit_set.filters.0.quality"],
    ] as const) expect(refusedAt(LOADER, "loader", more)).toBe(refused);
});
