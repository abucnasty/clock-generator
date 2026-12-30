// A user saves a build with a rocket silo and opens it again: it still has its modules, its switch for automatic requests and what the user said about its cargo.
import { expect, it } from "vitest";
import { expectOwned, expectStored, expectThroughRecord, expectWrong, readEntity, refusedAt, samplesOf, storedOf, throughRecord } from "../../../tests/import/entity-records";
import { at } from "../../../tests/import/layout-builds";
import { itemRef } from "../../data/item-ref";
import { ROCKET_SILO, type RocketSiloRecord } from "./record";

const NAME = "rocket-silo";
const module = { name: "productivity-module-3", quality: "legendary" };

it("gives every rocket silo of the samples back to its blueprint", () => {
    const samples = samplesOf(ROCKET_SILO);
    expect(samples.length).toBeGreaterThan(0);
    expectThroughRecord(ROCKET_SILO, samples);
});

it("has each field that the blueprint states", () => {
    expectOwned(ROCKET_SILO, NAME, [{ recipe: "rocket-part" }, { recipe_quality: "a mod's" }, { use_transitional_requests: true }]);
    expectWrong(ROCKET_SILO, NAME, [{ recipe: null }, { recipe_quality: 1 }, { use_transitional_requests: "on" }, { use_transitional_requests: false }]);
    // nothing reads it, and it comes back
    expect(readEntity(ROCKET_SILO, at(5, NAME, 0.5, 0.5, { launch_to_orbit_automatically: true })).record.blueprint_rest).toEqual({ launch_to_orbit_automatically: true });
});

it("has its modules by slot, and a request for another inventory beside them", () => {
    const raw = at(5, NAME, 0.5, 0.5, { items: [{ id: module, items: { in_inventory: [{ inventory: 4, stack: 0 }, { inventory: 4, stack: 3 }, { inventory: 5, stack: 0 }] } }] });
    expect(readEntity(ROCKET_SILO, raw).record).toStrictEqual(storedOf(ROCKET_SILO, NAME, { modules: [module, null, null, module], item_requests: [{ item: module, inventory: 5, slot: 0 }] }));
    expect(throughRecord(ROCKET_SILO, raw)).toStrictEqual(raw);
});

it("opens as it was saved, and is refused with a wrong value", () => {
    const stored: Partial<RocketSiloRecord>[] = [{ contents: [] }, { contents: [{ item: itemRef("iron-plate"), count: 50 }] }, { remove_cargo: true }, { remove_cargo: false }, { overrides: {} }, { overrides: { crafting_speed: 2.5, productivity: 0 } }];
    expectStored(ROCKET_SILO, NAME, stored);
    expectStored(ROCKET_SILO, NAME, [{ use_transitional_requests: true }, { blueprint_rest: { use_transitional_requests: false } }]);
    for (const [more, refused] of [
        [{ recipe: 1 }, "wrong recipe"], [{ recipe_quality: null }, "wrong recipe_quality"], [{ use_transitional_requests: false }, "wrong use_transitional_requests"], [{ modules: [1] }, "wrong modules.0"], [{ remove_cargo: null }, "wrong remove_cargo"], [{ contents: [{ item: itemRef("coal"), count: 0 }] }, "wrong contents.0.count"],
        [{ contents: [{ slot: 1, item: itemRef("coal"), count: 1 }] }, "unknown contents.0.slot"], [{ contents: [{ item: { name: "coal" }, count: 1 }] }, "missing contents.0.item.quality"],
        [{ overrides: { crafting_speed: 0 } }, "wrong overrides.crafting_speed"], [{ overrides: { productivity: -1 } }, "wrong overrides.productivity"], [{ overrides: { speed_bonus: 1 } }, "unknown overrides.speed_bonus"], [{ circuit_set: {} }, "unknown circuit_set"],
    ] as const) expect(refusedAt(ROCKET_SILO, NAME, more)).toBe(refused);
});
