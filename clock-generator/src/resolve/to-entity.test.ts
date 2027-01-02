// The steps of the import take an entity by its kind. Nothing that they read of a blueprint may be missing there.
import { describe, expect, it } from "vitest";
import { sampleBlueprints } from "../../tests/import/entity-records";
import { at, blueprintOf, DATA, encode, type RawEntity } from "../../tests/import/layout-builds";
import { STORES } from "../../tests/import/made-builds";
import type { EntityRecord } from "../entities/record/all";
import type { BlueprintEntityRead } from "../import/blueprint-entities";
import { decodeBlueprint, decodeBlueprintJson } from "../import/decode";
import { circuitsOfPaste, circuitsOfRecord, toEntity } from "./to-entity";

function readsOf(entities: readonly RawEntity[]): BlueprintEntityRead[] {
    const decoded = decodeBlueprint(encode(blueprintOf(entities)));
    if (decoded.kind === "problem") throw new Error(decoded.problem);
    return decoded.entities;
}
const entityOf = (read: BlueprintEntityRead) => toEntity(read, circuitsOfPaste(read), DATA.entity_footprint[read.name]?.type);

/** Expects each value of a read entity in its new form. Only the empty defaults, which the decoder gives to every kind, can be left out. */
function expectAllHeld(read: BlueprintEntityRead): void {
    const { name, control_behavior: _control, wired: _wired, ...values } = read;
    const { kind: _kind, prototype, circuit_set: _set, ...held } = entityOf(read);
    expect(prototype).toBe(name);
    expect({ requests: [], filters: [], use_filters: false, ...held }).toStrictEqual(values);
}

describe("an entity of the import by its kind", () => {
    it("holds all that was read of each entity in the samples", () => {
        let count = 0;
        for (const { blueprint } of sampleBlueprints()) {
            const decoded = decodeBlueprintJson(blueprint);
            if (decoded.kind === "problem") throw new Error(decoded.problem);
            for (const read of decoded.entities) expectAllHeld(read);
            count += decoded.entities.length;
        }
        expect(count).toBeGreaterThan(16_000);
    });

    it("holds what no sample has", () => {
        const filter = { quality: "rare", comparator: "=" };
        for (const read of readsOf([
            ...STORES, at(1, "turbo-loader", 0, 0, { type: "output", use_filters: true, filters: [{ index: 1, ...filter }], filter_mode: "blacklist" }),
            at(2, "ee-infinity-loader", 0, 0, { type: "output", filters: [{ index: 1, name: "coal", ...filter }] }), at(3, "turbo-splitter", 0, 0, { input_priority: "left", output_priority: "right", filter }),
            at(4, "cargo-wagon", 0, 0, { orientation: 0.25, inventory: { bar: 3, filters: [{ index: 1, name: "coal" }] } }), at(5, "locomotive", 0, 0, { orientation: 0.25 }),
            at(6, "rocket-silo", 0, 0, { recipe: "rocket-part", recipe_quality: "rare", use_transitional_requests: true }), at(7, "infinity-pipe", 0, 0, { infinity_settings: { name: "water", mode: "exactly", percentage: 1, temperature: 15 } }),
            at(8, "fast-inserter", 0, 0, { spoil_priority: "fresh-first" }), at(9, "a-mod-thing", 0, 0, { mirror: true, direction: 4, quality: "mythic" }), at(10, "turbo-underground-belt", 0, 0, { type: "sideways" }), at(11, "other-infinity-loader", 0, 0, { type: "output" }),
            at(12, "tank", 0, 0, { request_filters: { sections: [{ index: 1, filters: [{ index: 1, name: "coal", count: 5, ...filter }] }] } }),
            at(13, "linked-chest", 0, 0, { link_id: 7 }),
        ])) expectAllHeld(read);
    });

    it.each<[string, string, object, object | undefined]>([
        ["a recipe", "assembling-machine-3", { set_recipe: true }, { recipe: true }],
        ["filters", "fast-inserter", { circuit_set_filters: true }, { filters: true }],
        ["the filters of a loader", "turbo-loader", { circuit_set_filters: true, circuit_enabled: true }, { filters: true }],
        ["anything of an editor loader", "ee-infinity-loader", {}, { enabled: true }],
        ["the recipe of a machine of a mod", "a-mod-machine", { set_recipe: true }, { recipe: true }],
        ["the filters of an inserter of a mod", "a-mod-inserter", { circuit_set_filters: true }, { filters: true }],
        ["requests", "requester-chest", { set_requests: true }, { requests: true }],
        ["a pump", "pump", { circuit_enabled: true }, { enabled: true }],
        ["anything of a splitter", "turbo-splitter", {}, { filter: true }],
        ["what the import does not read", "electric-mining-drill", { circuit_enabled: true }, undefined],
    ])("says that a circuit sets %s, and whether it has a wire", (_, name, control_behavior, set) => {
        const [read] = readsOf([at(1, name, 0, 0, { control_behavior })]);
        for (const wired of [true, false]) {
            expect(entityOf({ ...read, ...(wired && { wired }) }).circuit_set).toEqual(set && Object.fromEntries(Object.keys(set).map(key => [key, { wired }])));
        }
        expect(entityOf({ ...read, control_behavior: undefined, wired: true }).circuit_set).toBeUndefined();
    });

    it("has from a record what its circuits set, whether or not the user chose a value for it", () => {
        const [read] = readsOf([at(1, "fast-inserter", 0, 0)]);
        const setOf = (circuit_set?: object) => toEntity(read, circuitsOfRecord({ kind: "inserter", ...(circuit_set && { circuit_set }) } as EntityRecord), "inserter").circuit_set;
        expect([setOf({ filters: null }), setOf({ filters: [{ name: "coal", quality: "normal" }] })]).toEqual([{ filters: { wired: true } }, { filters: { wired: true } }]);
        expect([setOf({}), setOf()]).toEqual([undefined, undefined]);
    });
});
