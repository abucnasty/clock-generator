// A user saves a build and opens it again: each machine still has all that its blueprint and the user stated, and nothing more.
import { describe, expect, it } from "vitest";
import { comparable, readEntity, samplesOf, throughRecord } from "../../../tests/import/entity-records";
import { at } from "../../../tests/import/layout-builds";
import { readRecord } from "../../build/read-record";
import { itemRef } from "../../data/item-ref";
import { MODULE_INVENTORY } from "../../import/speeds";
import { MACHINE, type MachineRecord } from "./record";

const raw = at(5, "assembling-machine-3", 1.5, 2.5, { direction: 4, mirror: true, quality: "rare", recipe: "iron-gear-wheel", recipe_quality: "epic",
    items: [{ id: { name: "speed-module-3", quality: "legendary" }, items: { in_inventory: [{ inventory: 4, stack: 0 }, { inventory: 4, stack: 2 }] } }] });
const stored = { entity_number: 5, kind: "machine", prototype: "assembling-machine-3", position: { x: 1.5, y: 2.5 } };
const gear = itemRef("iron-gear-wheel");
const refusalOf = (more: object) => readRecord(MACHINE, { ...stored, ...more }, ["entities", 3]);

describe("the record of a machine", () => {
    it("gives every machine of the samples back to its blueprint", () => {
        const samples = samplesOf(MACHINE);
        expect(samples.length).toBeGreaterThan(900);
        for (const { file, raw, wired } of samples) {
            expect(readEntity(MACHINE, raw, wired).wrong, file).toEqual([]);
            expect(comparable(throughRecord(MACHINE, raw, wired) as typeof raw), file).toEqual(comparable(raw));
        }
    });

    it("has each field that the blueprint states", () => {
        const module = { name: "speed-module-3", quality: "legendary" };
        expect(readEntity(MACHINE, raw)).toEqual({ kind: "record", wrong: [], record: {
            ...stored, direction: 4, mirror: true, quality: "rare", recipe: "iron-gear-wheel", recipe_quality: "epic", modules: [module, null, module],
        } });
        expect(throughRecord(MACHINE, raw)).toEqual(raw);
        expect(MACHINE.items?.module_inventory).toBe(MODULE_INVENTORY.machine);
    });

    it("states nothing that the blueprint leaves out", () => {
        expect(readEntity(MACHINE, at(5, "assembling-machine-3", 1.5, 2.5)).record).toStrictEqual(stored);
    });

    it("keeps an owned key with a wrong value, and names it", () => {
        const wrong = { direction: 16, mirror: "yes", quality: null, recipe: 7, recipe_quality: false, items: [{ id: {} }] };
        const broken = at(5, "assembling-machine-3", 1.5, 2.5, wrong);
        const read = readEntity(MACHINE, broken);
        expect(read.record).toEqual({ ...stored, blueprint_rest: wrong });
        expect(Object.fromEntries(read.wrong.map(({ path, value }) => [path.join("."), value]))).toEqual(wrong);
        expect(throughRecord(MACHINE, broken)).toEqual(broken);
    });

    it("keeps that a circuit sets the recipe, with the saved recipe and without the circuit", () => {
        const circuit = { ...raw, control_behavior: { set_recipe: true, circuit_condition: {} } };
        expect(readEntity(MACHINE, circuit, true).record).toMatchObject({ recipe: "iron-gear-wheel", circuit_set: { recipe: null } });
        expect(throughRecord(MACHINE, circuit, true)).toEqual(raw);
        const stopped = { set_recipe: true, circuit_enabled: true };
        expect(readEntity(MACHINE, { ...raw, control_behavior: stopped }, true).record.circuit_set).toStrictEqual({ enabled: true, recipe: null });
        expect(readEntity(MACHINE, at(5, "electric-furnace", 1.5, 2.5, { control_behavior: { circuit_enabled: true } }), true).record.circuit_set).toStrictEqual({ enabled: true });
        expect(readEntity(MACHINE, { ...raw, control_behavior: stopped }).record).not.toHaveProperty("circuit_set");
        // with no wire the flag does nothing in the game
        expect(readEntity(MACHINE, circuit).record).not.toHaveProperty("circuit_set");
        expect(readEntity(MACHINE, { ...raw, control_behavior: { read_contents: true } }, true).record).not.toHaveProperty("circuit_set");
    });
});

describe("a stored machine", () => {
    it("keeps what the user stated, also a zero", () => {
        const record: MachineRecord = { ...stored, kind: "machine", number: 7, fuel: itemRef("coal"), circuit_set: { recipe: gear }, overrides: { crafting_speed: 2.5, productivity: 0, energy_consumption_bonus: -80 } };
        expect(readRecord(MACHINE, record)).toEqual({ kind: "record", record });
    });

    it("keeps none, null, false, 0 and an empty list apart", () => {
        const records = [{}, { mirror: false }, { direction: 0 }, { modules: [] }, { modules: [null] }, { item_requests: [] }, { circuit_set: { recipe: null } }, { circuit_set: { enabled: true } }, { overrides: {} }, { overrides: { productivity: 0 } }, { blueprint_rest: {} }, { blueprint_rest: { note: null } }]
            .map(more => ({ ...stored, ...more }));
        for (const record of records) expect(readRecord(MACHINE, record)).toStrictEqual({ kind: "record", record });
        expect(readEntity(MACHINE, { ...at(5, "assembling-machine-3", 1.5, 2.5), items: [], mirror: false, direction: 0 }).record).toStrictEqual({ ...stored, item_requests: [], mirror: false, direction: 0 });
        expect(throughRecord(MACHINE, at(5, "assembling-machine-3", 1.5, 2.5, { items: [] }))).toHaveProperty("items", []);
    });

    it.each([
        [{ speed: 1 }, "speed"], [{ position: { x: 1, y: 1, z: 1 } }, "position.z"], [{ modules: [{ ...gear, level: 1 }] }, "modules.0.level"],
        [{ item_requests: [{ item: { ...gear, level: 1 } }] }, "item_requests.0.item.level"], [{ item_requests: [{ item: gear, stack: 1 }] }, "item_requests.0.stack"],
        [{ circuit_set: { recipe: null, filters: [] } }, "circuit_set.filters"], [{ circuit_set: { recipe: { ...gear, level: 1 } } }, "circuit_set.recipe.level"],
        [{ fuel: { ...gear, count: 1 } }, "fuel.count"], [{ overrides: { speed: 1 } }, "overrides.speed"],
    ])("refuses the unknown field in %j", (more, field) => {
        expect(refusalOf(more)).toEqual({ kind: "refused", path: `entities.3.${field}`, reason: `The build has a field that this version does not know: entities.3.${field}.` });
    });

    it("takes an unknown field in each blueprint_rest", () => {
        const blueprint_rest = { new_key: { deep: [1] } };
        const record = { ...stored, position: { x: 1, y: 1, blueprint_rest }, item_requests: [{ item: { ...gear, blueprint_rest }, blueprint_rest }], blueprint_rest };
        expect(readRecord(MACHINE, record)).toEqual({ kind: "record", record });
    });

    it.each([
        [{ entity_number: 1.5 }, "entity_number"], [{ kind: "drill" }, "kind"], [{ prototype: null }, "prototype"], [{ position: { x: 1, y: "1" } }, "position.y"], [{ direction: 16 }, "direction"], [{ mirror: null }, "mirror"],
        [{ quality: 1 }, "quality"], [{ number: 0 }, "number"], [{ number: 1_000_001 }, "number"], [{ recipe: null }, "recipe"], [{ recipe_quality: 1 }, "recipe_quality"], [{ modules: [1] }, "modules.0"], [{ modules: [{ name: "speed-module", count: 2 }] }, "modules.0.count"],
        [{ item_requests: [{ item: gear, slot: 1 }] }, "item_requests.0"], [{ circuit_set: null }, "circuit_set"], [{ circuit_set: { enabled: false } }, "circuit_set.enabled"], [{ circuit_set: { recipe: 1 } }, "circuit_set.recipe"], [{ fuel: null }, "fuel"], [{ fuel: { name: "a/b", quality: "normal" } }, "fuel.name"], [{ fuel: { name: "coal", quality: "a mod's" } }, "fuel.quality"], [{ overrides: { crafting_speed: 0 } }, "overrides.crafting_speed"],
        [{ overrides: { productivity: -1 } }, "overrides.productivity"], [{ overrides: { energy_consumption_bonus: -81 } }, "overrides.energy_consumption_bonus"], [{ blueprint_rest: [] }, "blueprint_rest"],
    ])("refuses the wrong value in %j", (more, field) => {
        expect(refusalOf(more)).toEqual({ kind: "refused", path: `entities.3.${field}`, reason: `The field entities.3.${field} has a wrong value.` });
    });

    it("names a missing field", () => {
        expect(readRecord(MACHINE, { ...stored, position: undefined })).toEqual({ kind: "refused", path: "position", reason: "The build does not have the field position." });
        // a quality is never added for the user
        expect(refusalOf({ fuel: { name: "coal" } })).toMatchObject({ reason: "The build does not have the field entities.3.fuel.quality." });
        expect(refusalOf({ circuit_set: { recipe: { name: "pipe" } } })).toMatchObject({ reason: "The build does not have the field entities.3.circuit_set.recipe.quality." });
    });

    it("refuses a recipe for a circuit where the blueprint saved one", () => {
        expect(refusalOf({ recipe: "iron-gear-wheel", circuit_set: { recipe: gear } })).toEqual({ kind: "refused", path: "entities.3.circuit_set.recipe",
            reason: "A circuit sets the recipe of entity 5, and its blueprint has a recipe too. The build cannot state one more recipe for it." });
    });

    it.each([
        [{ blueprint_rest: { recipe: "iron-gear-wheel" } }, "blueprint_rest.recipe"], [{ recipe: "pipe", blueprint_rest: { recipe: "iron-gear-wheel" } }, "blueprint_rest.recipe"], [{ blueprint_rest: { items: [] } }, "blueprint_rest.items"],
        [{ blueprint_rest: { name: "lab" } }, "blueprint_rest.name"], [{ blueprint_rest: { control_behavior: {} } }, "blueprint_rest.control_behavior"], [{ position: { x: 1, y: 1, blueprint_rest: { x: 2 } } }, "position.blueprint_rest.x"],
        [{ item_requests: [{ item: { ...gear, blueprint_rest: { name: "pipe" } } }] }, "item_requests.0.item.blueprint_rest.name"], [{ item_requests: [{ item: gear, blueprint_rest: { id: {} } }] }, "item_requests.0.blueprint_rest.id"],
        [{ item_requests: [{ item: gear, blueprint_rest: { items: { in_inventory: [{ inventory: 4, stack: 0 }] } } }] }, "item_requests.0.blueprint_rest.items.in_inventory"],
    ])("refuses an owned value in the rest in %j", (more, field) => {
        expect(refusalOf(more)).toEqual({ kind: "refused", path: `entities.3.${field}`, reason: `The field entities.3.${field} is in the wrong place: blueprint_rest holds only what this version does not read.` });
    });

    it("takes a wrong value in the rest, which is how the blueprint had it", () => {
        expect(readRecord(MACHINE, { ...stored, blueprint_rest: { recipe: 7, items: {} } })).toMatchObject({ kind: "record" });
    });
});
