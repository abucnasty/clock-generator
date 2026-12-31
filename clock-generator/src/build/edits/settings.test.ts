// Settings, modules and refusals: what an edit takes, and the reason that a user gets for one that it does not.
import { describe, expect, it } from "vitest";
import { EDITS, type LayoutEdit } from "../../../tests/import/edited-builds";
import { arm, at, belts, buildOf, DATA, type RawEntity, readStored, type CaseBuild } from "../../../tests/import/layout-builds";
import type { EditRefusal } from "./types";
import { editDataOf } from "../../stored-build/edit-data";

const EDIT_DATA = editDataOf(DATA);
const module = (name: string, quality: "normal" | "rare" = "normal") => ({ name, quality });
const SPEED = module("speed-module-3");
const RATE = module("productivity-module");

function edited(build: CaseBuild, apply: LayoutEdit): CaseBuild {
    const outcome = apply(build, EDIT_DATA);
    if (outcome.kind === "refused") throw new Error(`${outcome.code}: ${outcome.reason}`);
    return outcome.build;
}
const entityOf = (build: CaseBuild, number: number) => (build.blueprint.entities as RawEntity[]).find(entity => entity.entity_number === number)!;

const { copyEntities, drawBelt, editInOneStep, moveEntities, placeEntities, removeEntities, setBeltLine, setEntityAdditions, setModules, setValues, turnEntities } = EDITS;

describe("the modules", () => {
    it.each([
        ["assembling-machine-3", 4, 1.5], ["electric-mining-drill", 2, 1.5], ["rocket-silo", 4, 4.5], ["beacon", 1, 1.5],
    ] as const)("of a %s go into inventory %i, slot by slot", (name, inventory, middle) => {
        const build = edited(buildOf([at(1, name, middle, middle)]), setModules([1], [SPEED, SPEED]));
        expect(entityOf(build, 1).items).toEqual([{ id: { name: "speed-module-3" }, items: { in_inventory: [{ inventory, stack: 0 }, { inventory, stack: 1 }] } }]);
    });

    it("replace those that were there, leave other requests and count in the machine's speed", () => {
        const fuel = { id: { name: "nutrients" }, items: { in_inventory: [{ inventory: 1, stack: 0, count: 5 }] } };
        const old = { id: { name: "speed-module" }, items: { in_inventory: [{ inventory: 4, stack: 0 }] } };
        const build = edited(buildOf([at(1, "assembling-machine-3", 1.5, 1.5, { recipe: "iron-gear-wheel", items: [old, fuel] }), arm(2, 1.5, -0.5), arm(3, 1.5, 3.5), ...belts(11, 3, 0.5, -1.5), ...belts(21, 3, 0.5, 4.5)]),
            setModules([1], [null, module("speed-module-3", "rare"), RATE]));
        // the game reads the requests in any order
        const items = [fuel, { id: { name: "speed-module-3", quality: "rare" }, items: { in_inventory: [{ inventory: 4, stack: 1 }] } }, { id: { name: "productivity-module" }, items: { in_inventory: [{ inventory: 4, stack: 2 }] } }];
        expect(entityOf(build, 1).items).toHaveLength(items.length);
        expect(entityOf(build, 1).items).toEqual(expect.arrayContaining(items));
        // 1.25 x (1 + 0.5 x 1.6 - 0.05)
        expect(readStored(build).build.machines[0].crafting_speed).toBeCloseTo(2.1875);
        expect("items" in entityOf(edited(edited(buildOf([at(1, "beacon", 1.5, 1.5)]), setModules([1], [SPEED])), setModules([1], [null, null])), 1)).toBe(false);
    });
});

it("a setting is changed by the game's own key and removed by undefined, and a chest can become another kind of chest", () => {
    const build = buildOf([arm(1, 0.5, 0.5, { override_stack_size: 4 }), at(2, "steel-chest", 1.5, 0.5, { bar: 5 })]);
    expect(entityOf(edited(build, setValues([1], { override_stack_size: undefined, mirror: true })), 1)).toEqual(arm(1, 0.5, 0.5, { mirror: true }));
    expect(entityOf(edited(build, setValues([2], { name: "requester-chest" })), 2)).toEqual(at(2, "requester-chest", 1.5, 0.5, { bar: 5 }));
});

it("sets and clears recipe_quality on a rocket silo across read and refuses a wrong value", () => {
    const base = buildOf([
        at(1, "rocket-silo", 4.5, 4.5),
        arm(2, 4.5, 9.5),
        at(3, "infinity-chest", 4.5, 10.5, { infinity_settings: { filters: [{ index: 1, name: "iron-plate", quality: "normal", count: 100, mode: "at-least" }], remove_unfiltered_items: false } }),
    ]);
    const set = edited(base, setValues([1], { recipe_quality: "rare" }));
    expect(entityOf(set, 1)).toMatchObject({ name: "rocket-silo", recipe_quality: "rare" });
    expect(readStored(set).build.chests.find(chest => chest.type === "rocket-silo")).toMatchObject({ recipe_quality: "rare" });
    const cleared = edited(set, setValues([1], { recipe_quality: undefined }));
    expect(entityOf(cleared, 1)).not.toHaveProperty("recipe_quality");
    expect(readStored(cleared).build.chests.find(chest => chest.type === "rocket-silo")).toMatchObject({ recipe_quality: "normal" });
    expect(setValues([1], { recipe_quality: 1 as unknown as string })(base, EDIT_DATA)).toMatchObject({ kind: "refused", code: "wrong-value", entities: [1] });
    expect(EDIT_DATA["steel-chest"].inventory_size).toBe(48);
    expect(EDIT_DATA["cargo-wagon"].inventory_size_by_quality).toEqual({ normal: 40, uncommon: 50, rare: 60, epic: 70, legendary: 100 });
});

it("clears leftover request_filters and infinity_settings after switching a chest to steel-chest, while still refusing them when absent", () => {
    const req = buildOf([at(1, "requester-chest", 0.5, 0.5, { request_filters: { sections: [{ index: 1, filters: [{ index: 1, name: "iron-plate", count: 50 }] }] } })]);
    const switched_req = edited(req, setValues([1], { name: "steel-chest" }));
    expect(entityOf(edited(switched_req, setValues([1], { request_filters: undefined })), 1)).not.toHaveProperty("request_filters");
    expect(setValues([1], { request_filters: undefined })(buildOf([at(1, "steel-chest", 0.5, 0.5)]), EDIT_DATA)).toMatchObject({ kind: "refused", code: "not-a-setting", entities: [1] });

    const inf = buildOf([at(1, "infinity-chest", 0.5, 0.5, { infinity_settings: { filters: [{ index: 1, name: "iron-plate", count: 50, mode: "at-least" }], remove_unfiltered_items: true } })]);
    const switched_inf = edited(inf, setValues([1], { name: "steel-chest" }));
    expect(entityOf(edited(switched_inf, setValues([1], { infinity_settings: undefined })), 1)).not.toHaveProperty("infinity_settings");
    expect(setValues([1], { infinity_settings: undefined })(buildOf([at(1, "steel-chest", 0.5, 0.5)]), EDIT_DATA)).toMatchObject({ kind: "refused", code: "not-a-setting", entities: [1] });
});

/** A machine with four modules, an inserter with circuit filters, a pair of undergrounds seven tiles apart and a belt that two others feed from its sides */
const BUILD = buildOf([
    at(1, "assembling-machine-3", 1.5, 1.5, { items: [{ id: { name: "productivity-module" }, items: { in_inventory: [0, 1, 2, 3].map(stack => ({ inventory: 4, stack })) } }] }),
    arm(2, 1.5, 3.5), at(3, "steel-chest", 1.5, 4.5),
    at(4, "fast-underground-belt", 10.5, 0.5, { direction: 4, type: "input" }), at(5, "fast-underground-belt", 17.5, 0.5, { direction: 4, type: "output" }),
    ...belts(11, 2, 10.5, 5.5), at(13, "turbo-transport-belt", 12.5, 5.5), at(14, "turbo-transport-belt", 13.5, 5.5, { direction: 12 }), at(15, "small-electric-pole", 20.5, 5.5),
], { circuit_set: { 2: ["filters"] } });

describe("a refusal", () => {
    it.each<[string, LayoutEdit, Partial<EditRefusal>]>([
        ["a move onto another entity", moveEntities([3], { by: { x: 0, y: -1 } }), { code: "occupied", entities: [3, 2], tile: { x: 1, y: 3 } }],
        ["a new entity on a pole, which has no size in the data", placeEntities([{ name: "wooden-chest", position: { x: 20.5, y: 5.5 } }]), { code: "occupied", entities: [15], tile: { x: 20, y: 5 } }],
        ["a drag through a chest", drawBelt("transport-belt", [{ x: 0, y: 4 }, { x: 1, y: 4 }]), { code: "occupied", entities: [3], tile: { x: 1, y: 4 } }],
        ["a chest between two tiles", placeEntities([{ name: "wooden-chest", position: { x: 30, y: 30.5 } }]), { code: "off-grid", entities: [] }],
        ["a move by half a tile", moveEntities([3], { by: { x: 0.5, y: 0 } }), { code: "off-grid", entities: [3] }],
        ["an entity that the data does not have", placeEntities([{ name: "no-such-thing", position: { x: 30.5, y: 30.5 } }]), { code: "unknown-entity", entities: [] }],
        ["an entity that is gone", removeEntities([3, 99]), { code: "no-entity", entities: [99] }],
        ["an inserter that faces between two ways", placeEntities([{ name: "inserter", position: { x: 30.5, y: 30.5 }, direction: 2 }]), { code: "bad-direction", entities: [] }],
        ["a drag that jumps over a tile", drawBelt("transport-belt", [{ x: 30, y: 30 }, { x: 32, y: 30 }]), { code: "not-a-path", entities: [] }],
        ["an inserter in the place of a chest", setValues([3], { name: "inserter" }), { code: "other-kind", entities: [3] }],
        ["a recipe for a chest", setValues([3], { recipe: "pipe" }), { code: "not-a-setting", entities: [3] }],
        ["a recipe as an addition where no circuit sets it", setEntityAdditions([1], { recipe: { name: "pipe", quality: "normal" } }), { code: "not-a-setting", entities: [1] }],
        ["filters that a circuit sets", setValues([2], { filters: [] }), { code: "circuit-sets-it", entities: [2] }],
        ["one module too many", setModules([1], [SPEED, SPEED, SPEED, SPEED, SPEED]), { code: "no-module-room", entities: [1] }],
        ["a machine with fewer slots than its modules take", setValues([1], { name: "assembling-machine-2" }), { code: "no-module-room", entities: [1] }],
        ["modules for a chest", setModules([3], [RATE]), { code: "no-module-room", entities: [3] }],
        ["a tier whose undergrounds do not reach as far", setBeltLine(4, { name: "transport-belt" }), { code: "underground-too-far", entities: [4, 5] }],
        ["the way back of a belt that is fed from two sides", setBeltLine(13, { reverse: true }), { code: "belt-branches", entities: [13] }],
        ["a copy onto what is copied", copyEntities([3], { by: { x: 0, y: 0 } }), { code: "occupied", entities: [3], tile: { x: 1, y: 4 } }],
    ])("of %s names its reason", (_what, apply, refusal) => {
        const outcome = apply(BUILD, EDIT_DATA);
        expect(outcome).toMatchObject({ kind: "refused", ...refusal });
        expect((outcome as EditRefusal).reason).toMatch(/^[A-Z][^\d]*\.$/);
    });

    it("of a module that a beacon does not take names the module's code", () => {
        expect(setModules([1], [RATE])(buildOf([at(1, "beacon", 1.5, 1.5)]), EDIT_DATA)).toMatchObject({ kind: "refused", code: "module-not-allowed", entities: [1] });
        // a quality malus that no machine counts is no reason
        expect(setModules([1], [SPEED])(buildOf([at(1, "oil-refinery", 2.5, 2.5)]), EDIT_DATA).kind).toBe("edited");
    });
});

it("a pair that overlapped in the paste blocks no edit of either, and turning one alone is not refused for it", () => {
    const build = buildOf([at(1, "assembling-machine-3", 1.5, 1.5), at(2, "steel-chest", 1.5, 1.5)]);
    expect(turnEntities([1], 1)(build, EDIT_DATA).kind).toBe("edited");
});

describe("a vehicle", () => {
    const car = (entity_number: number, x: number, y: number, orientation = 0) => at(entity_number, "car", x, y, { orientation });
    const placed = (name: string, x: number, y: number, more: object = {}) => placeEntities([{ name, position: { x, y }, ...more }]);

    it.each<[string, RawEntity[], LayoutEdit, number[]]>([
        ["a car on a machine", [at(1, "assembling-machine-3", 1.5, 1.5)], placed("car", 1.5, 1.5), [1]],
        ["a machine on a car", [car(1, 1.5, 1.5)], placed("assembling-machine-3", 1.5, 1.5), [1]],
        ["a copy of a car onto itself", [car(1, 1.5, 1.5)], copyEntities([1], { by: { x: 0, y: 0 } }), [1]],
        ["a car that turns into the chest beside it", [car(1, 1, 1), at(2, "steel-chest", 2.2 + 0.3, 1.5)], (build, data) => editInOneStep([moveEntities([1], { by: { x: 0, y: 0 }, quarter_turns: 1 }), moveEntities([1], { by: { x: 1, y: 0 } })])(build, data), [1, 2]],
        ["a car on a pole", [at(1, "small-electric-pole", 1.5, 1.5)], placed("car", 1.5, 1.5), [1]],
        ["a wagon on a locomotive", [at(1, "locomotive", 0, 0, { orientation: 0 })], placed("cargo-wagon", 0, 3, { orientation: 0 }), [1]],
        ["a car on a wagon", [at(1, "cargo-wagon", 0, 0, { orientation: 0.25 })], placed("car", 2, 0), [1]],
    ])("is refused: %s", (_what, entities, apply, there) => {
        expect(apply(buildOf(entities), EDIT_DATA)).toMatchObject({ kind: "refused", code: "occupied", entities: there });
    });

    it.each<[string, RawEntity[], LayoutEdit]>([
        // the game's collision layers: a car drives over belts and rails, and a wagon meets only other vehicles
        ["a car on belts of each kind", [...belts(1, 1, 0.5, 0.5), at(2, "splitter", 1, 1.5), at(3, "underground-belt", 1.5, 0.5, { type: "input" })], placed("car", 1, 1)],
        ["a car on a rail", [at(1, "straight-rail", 1, 1)], placed("car", 1, 1)],
        ["a belt under a car", [car(1, 1, 1)], drawBelt("transport-belt", [{ x: 0, y: 0 }, { x: 1, y: 0 }])],
        ["a car close to a machine", [at(1, "assembling-machine-3", 1.5, 1.5)], placed("car", 3.45, 1.5)],
        ["a wagon whose box reaches into a machine", [at(1, "assembling-machine-3", 1.5, 1.5)], placed("cargo-wagon", 3, 1.5, { orientation: 0 })],
        ["a wagon coupled to another", [at(1, "cargo-wagon", 0, 0, { orientation: 0 })], placed("cargo-wagon", 0, 7, { orientation: 0 })],
        ["a car across the corner of a machine", [at(1, "assembling-machine-3", 1.5, 1.5)], placed("car", 3.6, 3.6, { orientation: 0.375 })],
    ])("can stand there: %s", (_what, entities, apply) => {
        expect(apply(buildOf(entities), EDIT_DATA).kind).toBe("edited");
    });
});

describe("a chain", () => {
    const machine = placeEntities([{ name: "assembling-machine-3", position: { x: 31.5, y: 31.5 }, recipe: "pipe" }]);

    it("lets a later edit use what an earlier one placed, and gives one build", () => {
        const outcome = editInOneStep([machine, (build, data, placed) => setModules(placed!, [SPEED])(build, data), drawBelt("transport-belt", [{ x: 40, y: 0 }]), (build, data, placed) => removeEntities([placed![1]])(build, data)])(BUILD, EDIT_DATA);
        expect(outcome).toMatchObject({ kind: "edited", placed: [16], belt_notices: [] });
        expect(entityOf((outcome as { build: CaseBuild }).build, 16).items).toHaveLength(1);
    });

    it("names the edit that refuses, and changes nothing", () => {
        expect(editInOneStep([machine, removeEntities([3]), machine])(BUILD, EDIT_DATA)).toMatchObject({ kind: "refused", code: "occupied", edit: 2 });
    });
});
