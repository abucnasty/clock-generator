// A user saves a build with beacons and opens it again: each one still has its modules, on which the speed of the machines near it depends.
import { expect, it } from "vitest";
import { expectStored, expectThroughRecord, readEntity, refusedAt, samplesOf, storedOf, throughRecord } from "../../../tests/import/entity-records";
import { at } from "../../../tests/import/layout-builds";
import { MODULE_INVENTORY } from "../../import/speeds";
import { BEACON, type BeaconRecord } from "./record";

const module = { name: "speed-module-3", quality: "legendary" };

it("gives every beacon of the samples back to its blueprint", () => {
    const samples = samplesOf(BEACON);
    expect(samples.length).toBeGreaterThan(3000);
    expectThroughRecord(BEACON, samples);
});

it("has its modules by slot, and all else that is requested beside them", () => {
    const raw = at(5, "beacon", 1.5, 1.5, { items: [{ id: module, items: { in_inventory: [{ inventory: 1, stack: 0 }, { inventory: 1, stack: 1, count: 2 }] } }] });
    // two modules in one slot are no module by slot
    expect(readEntity(BEACON, raw).record).toMatchObject({ modules: [module], item_requests: [{ item: module, inventory: 1, slot: 1, count: 2 }] });
    expect(throughRecord(BEACON, raw)).toStrictEqual(raw);
    expect(BEACON.items?.module_inventory).toBe(MODULE_INVENTORY.beacon);
    expect(readEntity(BEACON, at(5, "beacon", 0.5, 0.5)).record).toStrictEqual(storedOf(BEACON, "beacon"));
    expect(readEntity(BEACON, at(5, "beacon", 0.5, 0.5, { items: null })).wrong).toEqual([{ path: ["items"], value: null }]);
});

it("opens as it was saved, and is refused with a wrong value", () => {
    const stored: Partial<BeaconRecord>[] = [{ modules: [] }, { modules: [null, module] }, { item_requests: [] }];
    expectStored(BEACON, "beacon", stored);
    for (const [more, refused] of [
        [{ modules: {} }, "wrong modules"], [{ modules: [{ quality: "rare" }] }, "missing modules.0.name"], [{ item_requests: [{ item: 1 }] }, "wrong item_requests.0.item"], [{ circuit_set: {} }, "unknown circuit_set"], [{ overrides: {} }, "unknown overrides"],
    ] as const) expect(refusedAt(BEACON, "beacon", more)).toBe(refused);
});
