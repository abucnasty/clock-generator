// A user saves a build with pipes and opens it again: each infinity pipe still gives its fluid, and a pump that can stop is still one.
import { expect, it } from "vitest";
import { expectOwned, expectStored, expectThroughRecord, expectWrong, readEntity, refusedAt, samplesOf, throughRecord } from "../../../tests/import/entity-records";
import { at } from "../../../tests/import/layout-builds";
import { FLUID, type FluidRecord } from "./record";

const settings = { name: "water", mode: "at-least", percentage: 1, temperature: 15 };

it("gives every pipe, tank and pump of the samples back to its blueprint", () => {
    const samples = samplesOf(FLUID);
    expect(samples.length).toBeGreaterThan(2000);
    expectThroughRecord(FLUID, samples);
});

it("has the settings of an infinity pipe, also of one with nothing set", () => {
    expectOwned(FLUID, "infinity-pipe", [{ infinity_settings: settings }, { infinity_settings: { name: "water" } }, { infinity_settings: { name: "water", percentage: 0, temperature: -5 } }, { infinity_settings: {} }]);
    expectWrong(FLUID, "infinity-pipe", [{ infinity_settings: null }, { infinity_settings: "water" }]);
    const wrong = { name: 1, mode: 2, percentage: -1, temperature: "15", new: 5 };
    const read = readEntity(FLUID, at(5, "infinity-pipe", 0.5, 0.5, { infinity_settings: wrong }));
    expect(read.record.infinity_settings).toEqual({ blueprint_rest: wrong });
    expect(read.wrong.map(({ path }) => path.join("."))).toEqual(["infinity_settings.name", "infinity_settings.mode", "infinity_settings.percentage", "infinity_settings.temperature"]);
});

it("keeps that a circuit can stop a pump, without the circuit", () => {
    const raw = at(5, "pump", 0.5, 1, { direction: 8, fluid_filter: { name: "water" } });
    const circuit = { ...raw, control_behavior: { circuit_enabled: true } };
    expect(readEntity(FLUID, circuit, true).record).toMatchObject({ circuit_set: { enabled: true }, blueprint_rest: { fluid_filter: { name: "water" } } });
    expect(throughRecord(FLUID, circuit, true)).toEqual(raw);
    expect(readEntity(FLUID, circuit).record).not.toHaveProperty("circuit_set");
    expect(readEntity(FLUID, { ...raw, control_behavior: {} }, true).record).not.toHaveProperty("circuit_set");
});

it("opens a stored pump as it was saved, and refuses a wrong value", () => {
    const stored: Partial<FluidRecord>[] = [{ circuit_set: { enabled: true } }];
    expectStored(FLUID, "pump", stored);
    for (const [more, refused] of [
        [{ circuit_set: { enabled: null } }, "wrong circuit_set.enabled"], [{ infinity_settings: { name: null } }, "wrong infinity_settings.name"], [{ infinity_settings: { mode: 1 } }, "wrong infinity_settings.mode"],
        [{ infinity_settings: { percentage: -1 } }, "wrong infinity_settings.percentage"], [{ infinity_settings: { temperature: null } }, "wrong infinity_settings.temperature"], [{ infinity_settings: { filters: [] } }, "unknown infinity_settings.filters"],
        [{ infinity_settings: { blueprint_rest: { name: "water" } } }, "misplaced infinity_settings.blueprint_rest.name"],
    ] as const) expect(refusedAt(FLUID, "pump", more)).toBe(refused);
});
