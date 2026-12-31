// Settings, modules and refusals: what an edit takes, and the reason that a user gets for one that it does not.
import { describe, expect, it, vi } from "vitest";
import { EDITS, type LayoutEdit } from "../../../tests/import/edited-builds";
import { arm, at, belts, buildOf, DATA, recordsOf, type RawEntity, readStored, type CaseBuild } from "../../../tests/import/layout-builds";
import * as world_module from "../../import/world";
import { worldOf } from "../../import/world";
import { standingOf } from "./records";
import type { EditRefusal } from "./types";
import { setValues as setRecordValues } from "./values";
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

describe("changing an entity to a type of another size", () => {
    const drill_types = Object.keys(DATA["mining-drill"]);
    const machine_types = Object.keys(DATA.crafting_machine);
    const onGridAt = (name: string, direction = 0) => {
        const row = EDIT_DATA[name];
        const turned = direction === 4 || direction === 12;
        const width = turned ? row.tile_height! : row.tile_width!;
        const height = turned ? row.tile_width! : row.tile_height!;
        return { x: 10 + (width % 2) * 0.5, y: 10 + (height % 2) * 0.5, width, height };
    };
    const isOnGrid = (record: { entity_number: number; prototype: string; position: { x: number; y: number }; direction?: number }) => {
        const world = worldOf([standingOf(record as never)], EDIT_DATA);
        return world.entity(record.entity_number)?.placed === true && !world.problems.some(problem => problem.code === "off-grid");
    };
    const pair_groups: [string, readonly string[]][] = [
        ["drill", drill_types],
        ["machine and furnace", machine_types],
    ];

    it.each(pair_groups)("allows every pair of %s types in both directions in clear space, on the grid, preserving every other field", (_label, types) => {
        for (const from of types) {
            for (const to of types) {
                if (from === to) continue;
                const start = onGridAt(from);
                const to_row = EDIT_DATA[to];
                const same_x = start.width % 2 === to_row.tile_width! % 2;
                const same_y = start.height % 2 === to_row.tile_height! % 2;
                const base = recordsOf(buildOf([at(1, from, start.x, start.y, { quality: "rare", direction: 8, tags: { kept: true } })]));
                const before = base.entities[0];

                const forward = setRecordValues([1], { name: to })(base, EDIT_DATA);
                expect(forward.kind, `${from} -> ${to}`).toBe("edited");
                if (forward.kind !== "edited") continue;
                const after = forward.build.entities[0];
                expect(isOnGrid(after), `${from} -> ${to} on grid`).toBe(true);
                expect(Math.abs(after.position.x - before.position.x), `${from} -> ${to} dx`).toBe(same_x ? 0 : 0.5);
                expect(Math.abs(after.position.y - before.position.y), `${from} -> ${to} dy`).toBe(same_y ? 0 : 0.5);
                // Whole record comparison: only prototype and position may differ
                expect(after, `${from} -> ${to} record`).toStrictEqual({ ...before, prototype: to, position: after.position });

                // And back to the original prototype
                const back = setRecordValues([1], { name: from })(forward.build, EDIT_DATA);
                expect(back.kind, `${to} -> ${from}`).toBe("edited");
                if (back.kind !== "edited") continue;
                const returned = back.build.entities[0];
                expect(isOnGrid(returned), `${to} -> ${from} on grid`).toBe(true);
                expect(returned, `${to} -> ${from} record`).toStrictEqual({ ...before, position: returned.position });
            }
        }
    });

    it("uses the rotated width and height parity for asymmetric machines facing east", () => {
        // crusher facing east (direction 4) is 3x2 (odd width, even height); assembling-machine-3 is 3x3 (odd x odd)
        const start = onGridAt("crusher", 4);
        const build = buildOf([at(1, "crusher", start.x, start.y, { direction: 4 })]);
        const grown = edited(build, setValues([1], { name: "assembling-machine-3" }));
        expect(entityOf(grown, 1).position).toEqual({ x: start.x, y: start.y - 0.5 });
        const shrunk = edited(grown, setValues([1], { name: "crusher" }));
        expect(entityOf(shrunk, 1).position).toEqual({ x: start.x, y: start.y - 1 });
    });

    it.each<[string, RawEntity[], { x: number; y: number }]>([
        ["up-left", [at(2, "steel-chest", 11.5, 9.5), at(3, "steel-chest", 9.5, 11.5)], { x: 9.5, y: 9.5 }],
        ["up-right", [at(2, "steel-chest", 8.5, 9.5), at(3, "steel-chest", 10.5, 11.5)], { x: 10.5, y: 9.5 }],
        ["down-left", [at(2, "steel-chest", 11.5, 10.5), at(3, "steel-chest", 9.5, 8.5)], { x: 9.5, y: 10.5 }],
        ["down-right", [at(2, "steel-chest", 8.5, 10.5), at(3, "steel-chest", 10.5, 8.5)], { x: 10.5, y: 10.5 }],
    ])("picks %s when only that side has room", (_side, blockers, expected) => {
        const build = buildOf([at(1, "stone-furnace", 10, 10), ...blockers]);
        const outcome = edited(build, setValues([1], { name: "electric-furnace" }));
        expect(entityOf(outcome, 1).position).toEqual(expected);
    });

    it("refuses as occupied and names the blocker at up-left when none of the four places has room", () => {
        const build = buildOf([
            at(1, "stone-furnace", 10, 10),
            at(2, "steel-chest", 8.5, 8.5),
            at(3, "steel-chest", 11.5, 8.5),
            at(4, "steel-chest", 8.5, 11.5),
            at(5, "steel-chest", 11.5, 11.5),
        ]);
        expect(setValues([1], { name: "electric-furnace" })(build, EDIT_DATA)).toMatchObject({
            kind: "refused", code: "occupied", entities: [1, 2], tile: { x: 8, y: 8 },
        });
    });

    it.each<[string, RawEntity, { x: number; y: number }]>([
        // Shrinking 3x3 (tiles 9..11, 9..11) to 2x2: inserter end on each side pulls the 2x2 to keep it
        ["top", arm(2, 10.5, 8.5, { direction: 8 }), { x: 10, y: 10 }],
        ["right", arm(2, 12.5, 10.5, { direction: 12 }), { x: 11, y: 10 }],
        ["bottom", arm(2, 10.5, 12.5, { direction: 0 }), { x: 10, y: 11 }],
        ["left", arm(2, 8.5, 10.5, { direction: 4 }), { x: 10, y: 10 }],
        ["bottom-right corner", arm(2, 12.5, 11.5, { direction: 12 }), { x: 11, y: 11 }],
    ])("keeps an inserter on the %s side when shrinking 3x3 to 2x2", (_side, inserter, expected) => {
        const build = buildOf([at(1, "electric-furnace", 10.5, 10.5), inserter]);
        expect(entityOf(edited(build, setValues([1], { name: "stone-furnace" })), 1).position).toEqual(expected);
    });

    it.each<[string, RawEntity, { x: number; y: number }]>([
        // Growing 2x2 (tiles 9..10, 9..10) to 3x3: inserter beside each side stays clear and connected
        ["north", arm(2, 9.5, 8.5, { direction: 8 }), { x: 9.5, y: 10.5 }],
        ["east", arm(2, 11.5, 9.5, { direction: 12 }), { x: 9.5, y: 9.5 }],
        ["south", arm(2, 9.5, 11.5, { direction: 0 }), { x: 9.5, y: 9.5 }],
        ["west", arm(2, 8.5, 9.5, { direction: 4 }), { x: 10.5, y: 9.5 }],
    ])("keeps an inserter on the %s side when growing 2x2 to 3x3", (_side, inserter, expected) => {
        const build = buildOf([at(1, "stone-furnace", 10, 10), inserter]);
        expect(entityOf(edited(build, setValues([1], { name: "electric-furnace" })), 1).position).toEqual(expected);
    });

    it("counts only inserter ends that were on the entity before, not an unrelated inserter touched afterwards", () => {
        // Inserter 2 at (12.5, 10.5) dir 4 picks up from (13, 10) and drops onto (11, 10) — NOT on the 2x2 furnace (tiles 9..10, 9..10) before!
        // Growing to 3x3 must NOT prefer up-right (10.5, 9.5) just because it would touch (11, 10); tie breaks to up-left (9.5, 9.5).
        const build = buildOf([at(1, "stone-furnace", 10, 10), arm(2, 12.5, 10.5, { direction: 4 })]);
        expect(entityOf(edited(build, setValues([1], { name: "electric-furnace" })), 1).position).toEqual({ x: 9.5, y: 9.5 });
    });

    it("keeps a fuel inserter on a drill when shrinking electric-mining-drill to burner-mining-drill", () => {
        const build = buildOf([at(1, "electric-mining-drill", 10.5, 10.5, { direction: 0 }), arm(2, 12.5, 11.5, { direction: 12 })]);
        expect(entityOf(edited(build, setValues([1], { name: "burner-mining-drill" })), 1).position).toEqual({ x: 11, y: 11 });
    });

    it.each<[string, number, RawEntity[], { x: number; y: number }, { x: number; y: number }]>([
        // burner at (10, 10) drops onto: N (9,8), E (11,9), S (10,11), W (8,10).
        // Each belt stands on that drop tile; growing to electric keeps dropping onto that belt line, and shrinking back keeps it too.
        ["north", 0, [at(2, "transport-belt", 9.5, 8.5, { direction: 0 })], { x: 9.5, y: 10.5 }, { x: 10, y: 10 }],
        ["east", 4, [at(2, "transport-belt", 11.5, 9.5, { direction: 4 })], { x: 9.5, y: 9.5 }, { x: 10, y: 10 }],
        ["south", 8, [at(2, "transport-belt", 10.5, 11.5, { direction: 8 })], { x: 10.5, y: 9.5 }, { x: 10, y: 10 }],
        ["west", 12, [at(2, "transport-belt", 8.5, 10.5, { direction: 12 })], { x: 10.5, y: 10.5 }, { x: 10, y: 10 }],
    ])("keeps a drill dropping onto its belt on the %s side when switching burner -> electric and back", (_side, direction, belt, grown_pos, back_pos) => {
        const build = buildOf([at(1, "burner-mining-drill", 10, 10, { direction }), ...belt]);
        const grown = edited(build, setValues([1], { name: "electric-mining-drill" }));
        expect(entityOf(grown, 1).position).toEqual(grown_pos);
        const back = edited(grown, setValues([1], { name: "burner-mining-drill" }));
        expect(entityOf(back, 1).position).toEqual(back_pos);
    });

    it("counts a kept own drop onto a multi-piece belt line or a chest, and handles mixed-parity chests", () => {
        // Burner at (10, 10) facing south drops onto tile (10, 11), which is part of an east-west belt line running across (9, 11) and (10, 11)
        // Up-left (9.5, 9.5) drops onto (9, 11) (same belt line!), up-right (10.5, 9.5) drops onto (10, 11) (same belt line!) -> tie breaks to up-left (9.5, 9.5)
        const line_build = buildOf([
            at(1, "burner-mining-drill", 10, 10, { direction: 8 }),
            at(2, "transport-belt", 9.5, 11.5, { direction: 4 }),
            at(3, "transport-belt", 10.5, 11.5, { direction: 4 }),
        ]);
        expect(entityOf(edited(line_build, setValues([1], { name: "electric-mining-drill" })), 1).position).toEqual({ x: 9.5, y: 9.5 });

        // Burner at (10, 10) facing south drops onto a chest at (10, 11): only up-right (10.5, 9.5) keeps dropping onto that chest
        const chest_build = buildOf([
            at(1, "burner-mining-drill", 10, 10, { direction: 8 }),
            at(2, "steel-chest", 10.5, 11.5),
        ]);
        const grown_chest = edited(chest_build, setValues([1], { name: "electric-mining-drill" }));
        expect(entityOf(grown_chest, 1).position).toEqual({ x: 10.5, y: 9.5 });
        const shrunk_chest = edited(grown_chest, setValues([1], { name: "burner-mining-drill" }));
        expect(entityOf(shrunk_chest, 1).position).toEqual({ x: 10, y: 10 });

        // Mixed-parity container (3x2 wreck -> 1x1 steel-chest): only height parity changes (x stays, y shifts -0.5)
        const wreck = buildOf([at(1, "crash-site-spaceship-wreck-big-1", 10.5, 10)]);
        expect(entityOf(edited(wreck, setValues([1], { name: "steel-chest" })), 1).position).toEqual({ x: 10.5, y: 9.5 });
    });

    it("matches the import's result-drop eligibility, 12/256 vehicle reach, and sink-over-belt precedence", () => {
        // 1. Car extends only 8/256 into tile (10, 11) (< 12/256 DROP_TILE_REACH), so (10, 10) loses the car; (10, 11) keeps it
        const reach_build = buildOf([
            at(1, "electric-mining-drill", 10.5, 10.5, { direction: 8 }),
            at(2, "car", 10.5, 12.96875, { orientation: 0 }),
        ]);
        expect(entityOf(edited(reach_build, setValues([1], { name: "burner-mining-drill" })), 1).position).toEqual({ x: 10, y: 11 });

        // 2. Car over eastbound belts is the sink before the edit; (10.5, 9.5) keeps the car whereas (9.5, 9.5) only hits the belt
        const precedence_build = buildOf([
            at(1, "burner-mining-drill", 10, 10, { direction: 8 }),
            at(2, "transport-belt", 9.5, 11.5, { direction: 4 }),
            at(3, "transport-belt", 10.5, 11.5, { direction: 4 }),
            at(4, "car", 11, 12.5, { orientation: 0 }),
        ]);
        expect(entityOf(edited(precedence_build, setValues([1], { name: "electric-mining-drill" })), 1).position).toEqual({ x: 10.5, y: 9.5 });

        // 3. An inserter on the drop tile is not a result-drop receiver, so tie breaks to up-left (9.5, 9.5)
        const non_receiver_build = buildOf([
            at(1, "burner-mining-drill", 10, 10, { direction: 8 }),
            arm(2, 10.5, 11.5, { direction: 4 }),
        ]);
        expect(entityOf(edited(non_receiver_build, setValues([1], { name: "electric-mining-drill" })), 1).position).toEqual({ x: 9.5, y: 9.5 });
    });

    it("processes two entities in one edit by entity number, each seeing the earlier one, and refuses all when one has no room", () => {
        // Two adjacent 2x2 drills passed in reverse order [2, 1]: entity 1 moves up-left to (9.5, 9.5), so entity 2 sees it and takes up-right (12.5, 9.5)
        const pair = buildOf([at(1, "burner-mining-drill", 10, 10), at(2, "burner-mining-drill", 12, 10)]);
        const both = edited(pair, setValues([2, 1], { name: "electric-mining-drill" }));
        expect(entityOf(both, 1).position).toEqual({ x: 9.5, y: 9.5 });
        expect(entityOf(both, 2).position).toEqual({ x: 12.5, y: 9.5 });

        // If entity 2 is boxed in on all four sides, the whole edit is refused and entity 1 is untouched
        const blocked = buildOf([
            at(1, "burner-mining-drill", 10, 10),
            at(2, "burner-mining-drill", 20, 10),
            at(3, "steel-chest", 18.5, 8.5),
            at(4, "steel-chest", 21.5, 8.5),
            at(5, "steel-chest", 18.5, 11.5),
            at(6, "steel-chest", 21.5, 11.5),
        ]);
        expect(setValues([2, 1], { name: "electric-mining-drill" })(blocked, EDIT_DATA)).toMatchObject({
            kind: "refused", code: "occupied", entities: [2, 3], tile: { x: 18, y: 8 },
        });
    });

    it("keeps the centre unchanged for same-parity changes and off-grid vehicles, without shifting around a blocker", () => {
        // Same parity 3x3 -> 5x5 with chest at (12, 10) must be refused rather than shifted away
        const blocked_same = buildOf([at(1, "electric-mining-drill", 10.5, 10.5), at(2, "steel-chest", 12.5, 10.5)]);
        expect(setValues([1], { name: "big-mining-drill" })(blocked_same, EDIT_DATA)).toMatchObject({
            kind: "refused", code: "occupied", entities: [1, 2],
        });
        // Same parity 2x2 -> 4x4 keeps exact centre
        const even_same = buildOf([at(1, "stone-furnace", 10, 10)]);
        expect(entityOf(edited(even_same, setValues([1], { name: "electromagnetic-plant" })), 1).position).toEqual({ x: 10, y: 10 });
        // Off-grid vehicle car (2x2) -> tank (2x3) keeps exact centre
        const vehicle = buildOf([at(1, "car", 10.25, 10.75, { orientation: 0 })]);
        expect(entityOf(edited(vehicle, setValues([1], { name: "tank" })), 1).position).toEqual({ x: 10.25, y: 10.75 });
    });

    it("builds the world a constant number of times when changing 50 entities at once (same parity, different parity, and mixed)", () => {
        const makeBatch = (kinds: readonly string[]) => {
            const raw: RawEntity[] = [];
            for (let i = 0; i < kinds.length; i += 1) {
                const name = kinds[i];
                const odd = EDIT_DATA[name].tile_width! % 2;
                const x = (i % 10) * 6 + odd * 0.5;
                const y = Math.floor(i / 10) * 6 + odd * 0.5;
                raw.push(at(i + 1, name, x, y));
            }
            const numbers = raw.map(entity => entity.entity_number);
            raw.push(...belts(100, 20, 80.5, 0.5), arm(200, 2.5, 0.5, { direction: 12 }));
            return { build: recordsOf(buildOf(raw)), numbers };
        };

        const same = makeBatch(Array.from({ length: 50 }, () => "assembling-machine-2"));
        const shifted = makeBatch(Array.from({ length: 50 }, () => "stone-furnace"));
        const mixed = makeBatch(Array.from({ length: 50 }, (_, index) => index % 2 === 0 ? "stone-furnace" : "assembling-machine-2"));

        const spy = vi.spyOn(world_module, "worldOf");
        try {
            spy.mockClear();
            const same_out = setRecordValues(same.numbers, { name: "assembling-machine-3" })(same.build, EDIT_DATA);
            expect(same_out.kind).toBe("edited");
            expect(spy.mock.calls.length).toBe(2);

            spy.mockClear();
            const shifted_out = setRecordValues(shifted.numbers, { name: "electric-furnace" })(shifted.build, EDIT_DATA);
            expect(shifted_out.kind).toBe("edited");
            expect(spy.mock.calls.length).toBe(3);

            spy.mockClear();
            const mixed_out = setRecordValues(mixed.numbers, { name: "electric-furnace" })(mixed.build, EDIT_DATA);
            expect(mixed_out.kind).toBe("edited");
            expect(spy.mock.calls.length).toBe(4);
        } finally {
            spy.mockRestore();
        }
    });
});
