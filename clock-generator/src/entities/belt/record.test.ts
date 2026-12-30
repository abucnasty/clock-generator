// A user states what a belt carries and saves the build: each statement is still there, on each kind of belt piece.
import { describe, expect, it } from "vitest";
import { expectOwned, expectStored, expectThroughRecord, readEntity, refusedAt, samplesOf, throughRecord } from "../../../tests/import/entity-records";
import { at } from "../../../tests/import/layout-builds";
import { itemRef } from "../../data/item-ref";
import { LOADER } from "../loader/record";
import type { RecordKind } from "../record/kind";
import { SPLITTER } from "../splitter/record";
import { UNDERGROUND_BELT } from "../underground-belt/record";
import { BELT, type BeltRecord } from "./record";

const plate = itemRef("iron-plate", "rare");
const NAME = "turbo-transport-belt";

it("gives every belt of the samples back to its blueprint", () => {
    const samples = samplesOf(BELT);
    expect(samples.length).toBeGreaterThan(4000);
    expectThroughRecord(BELT, samples);
});

it("has what each entity has, and nothing that the blueprint leaves out", () => {
    expectOwned(BELT, NAME, [{ direction: 4 }, { direction: 0 }, { quality: "legendary" }, { mirror: false }]);
});

it("keeps that a circuit can stop the belt, without the circuit", () => {
    const raw = at(5, NAME, 0.5, 0.5, { control_behavior: { circuit_enabled: true, circuit_condition: { constant: 8 } } });
    expect(readEntity(BELT, raw, true).record).toHaveProperty("circuit_set", { enabled: true });
    expect(throughRecord(BELT, raw, true)).toEqual(at(5, NAME, 0.5, 0.5));
    // the flag does nothing with no wire, and a belt that a circuit only reads runs on
    expect(readEntity(BELT, raw).record).not.toHaveProperty("circuit_set");
    expect(readEntity(BELT, { ...raw, control_behavior: { circuit_read_hand_contents: true, circuit_contents_read_mode: 2 } }, true).record).not.toHaveProperty("circuit_set");
});

describe.each<[RecordKind, string]>([[BELT, NAME], [UNDERGROUND_BELT, "underground-belt"], [SPLITTER, "splitter"], [LOADER, "loader"]])("what the user states on a belt piece (%#)", (kind, name) => {
    it("opens as it was saved, with none, null and a value apart", () => {
        const lane: NonNullable<BeltRecord["lanes"]>[1] = { item: plate, supply_rate: 7.5, lane_end: "infinite", sharing: "per_copy", stack_size: 4, secondary_setpoint: 2 };
        expectStored(kind, name, [{ flow_direction: 0 }, { flow_direction: 12 }, { lanes: { 1: lane, 2: { item: null } } }, { lanes: { 2: {} } }, { lanes: {} },
            { lanes: { 1: { lane_end: "dead_end" } } }, { lanes: { 1: { lane_end: "unknown", sharing: "shared" } } }]);
    });

    it.each([
        [{ flow_direction: 2 }, "wrong flow_direction"], [{ flow_direction: null }, "wrong flow_direction"], [{ lanes: [] }, "wrong lanes"], [{ lanes: { 3: {} } }, "unknown lanes.3"],
        [{ lanes: { 1: { item: { name: "iron-plate" } } } }, "missing lanes.1.item.quality"], [{ lanes: { 1: { item: "iron-plate" } } }, "wrong lanes.1.item"],
        [{ lanes: { 1: { supply_rate: 0 } } }, "wrong lanes.1.supply_rate"], [{ lanes: { 2: { lane_end: { kind: "infinite" } } } }, "wrong lanes.2.lane_end"],
        [{ lanes: { 1: { sharing: "own" } } }, "wrong lanes.1.sharing"], [{ lanes: { 1: { stack_size: 1.5 } } }, "wrong lanes.1.stack_size"],
        [{ lanes: { 1: { secondary_setpoint: -1 } } }, "wrong lanes.1.secondary_setpoint"], [{ lanes: { 1: { export_rate: 1 } } }, "unknown lanes.1.export_rate"],
    ])("is refused with a wrong value: %j", (more, refused) => {
        expect(refusedAt(kind, name, more)).toBe(refused);
    });
});

it.each([[{ circuit_set: { enabled: false } }, "wrong circuit_set.enabled"], [{ circuit_set: {} }, "missing circuit_set.enabled"], [{ type: "input" }, "unknown type"]])("refuses a belt with %j", (more, refused) => {
    expect(refusedAt(BELT, NAME, more)).toBe(refused);
});
