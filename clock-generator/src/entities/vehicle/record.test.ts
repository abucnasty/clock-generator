// A user saves a build with cars, tanks and wagons and opens it again: each one still has its slots, its red bar and what it holds at the start.
import { expect, it } from "vitest";
import { comparable, expectOwned, expectStored, expectWrong, readEntity, refusedAt, samplesOf, throughRecord } from "../../../tests/import/entity-records";
import { at } from "../../../tests/import/layout-builds";
import { itemRef } from "../../data/item-ref";
import { VEHICLE, type VehicleRecord } from "./record";

const filters = [{ index: 1, name: "iron-ore", quality: "normal", comparator: "=" }, { index: 2 }];

it("gives every vehicle of the samples back to its blueprint", () => {
    const samples = samplesOf(VEHICLE);
    expect(new Set(samples.map(({ raw }) => raw.name))).toEqual(new Set(["car", "cargo-wagon"]));
    for (const { file, raw } of samples) {
        // the game writes null for a trunk with no filter and no bar
        expect(readEntity(VEHICLE, raw).wrong, file).toEqual(raw.trunk_inventory === null ? [{ path: ["trunk_inventory"], value: null }] : []);
        expect(comparable(throughRecord(VEHICLE, raw) as typeof raw), file).toEqual(comparable(raw));
    }
});

it.each([["cargo-wagon", "inventory"], ["car", "trunk_inventory"], ["tank", "trunk_inventory"]])("has each field that the blueprint of a %s states", (name, key) => {
    expectOwned(VEHICLE, name, [{ orientation: 0 }, { orientation: 0.25 }, { [key]: {} }, { [key]: { bar: 0 } }, { [key]: { bar: 3, filters } }, { [key]: { filters: [] } }]);
    expectWrong(VEHICLE, name, [{ orientation: "north" }, { [key]: null }, { [key]: [] }]);
    const raw = at(5, name, 0.5, 0.5, { [key]: { bar: -1, filters: [{ name: "coal" }], new: 1 } });
    expect(readEntity(VEHICLE, raw).wrong.map(({ path }) => path.join("."))).toEqual([`${key}.bar`, `${key}.filters`]);
    expect(throughRecord(VEHICLE, raw)).toStrictEqual(raw);
});

it("has what robots bring to a tank", () => {
    const filters = [{ index: 1, count: 50, type: "item", name: "coal", quality: "rare", comparator: "=", max_count: 100 }];
    expectOwned(VEHICLE, "tank", [{ request_filters: {} }, { request_filters: { sections: [{ index: 1, active: false, multiplier: 0.5, filters }], trash_not_requested: true } }]);
    expectWrong(VEHICLE, "tank", [{ request_filters: [] }]);
    expect(refusedAt(VEHICLE, "tank", { request_filters: { sections: [{ index: 1, filters: [{ index: 1 }] }] } })).toBe("missing request_filters.sections.0.filters.0.count");
});

it("has the items that are requested for it", () => {
    const raw = at(5, "car", 0.5, 0.5, { items: [{ id: { name: "coal" }, items: { in_inventory: [{ inventory: 1, stack: 0, count: 5 }] } }] });
    expect(readEntity(VEHICLE, raw).record.item_requests).toStrictEqual([{ item: { name: "coal" }, inventory: 1, slot: 0, count: 5 }]);
    expect(throughRecord(VEHICLE, raw)).toStrictEqual(raw);
});

it("opens as it was saved, and is refused with a wrong value", () => {
    const stored: Partial<VehicleRecord>[] = [{ contents: [] }, { contents: [{ slot: 1, item: itemRef("coal"), count: 50 }] }];
    expectStored(VEHICLE, "car", stored);
    const holding = (more: object) => ({ contents: [{ slot: 1, item: itemRef("coal"), count: 50, ...more }] });
    for (const [more, refused] of [
        [{ orientation: null }, "wrong orientation"], [{ inventory: { bar: 1.5 } }, "wrong inventory.bar"], [{ trunk_inventory: { filters: [{}] } }, "missing trunk_inventory.filters.0.index"], [{ inventory: { size: 1 } }, "unknown inventory.size"],
        [holding({ slot: 0 }), "wrong contents.0.slot"], [holding({ slot: undefined }), "missing contents.0.slot"], [holding({ count: 0.5 }), "wrong contents.0.count"], [holding({ stack: 1 }), "unknown contents.0.stack"],
        // a configuration adds this quality by itself
        [holding({ item: { name: "coal" } }), "missing contents.0.item.quality"],
    ] as const) expect(refusedAt(VEHICLE, "car", more)).toBe(refused);
});
