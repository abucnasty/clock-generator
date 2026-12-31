// What only a build of records has: the values of `blueprint_rest`, the answers in `circuit_set`, and the names of its fields.
import { describe, expect, it } from "vitest";
import { expectSound, recordsOf } from "../../../tests/import/edited-builds";
import { at, belts, blueprintOf, buildOf, DATA, type RawEntity } from "../../../tests/import/layout-builds";
import { editDataOf } from "../../stored-build/edit-data";
import type { StoredBuild } from "../build";
import { setBeltAdditions, setEntityAdditions } from "./additions";
import { setBeltLine } from "./belt-line";
import { drawBelt } from "./draw-belt";
import { copyEntities, moveEntities, placeEntities, removeEntities, turnEntities } from "./entities";
import { setAdvanced } from "./head";
import { inserterEndsIn } from "./inserter-ends";
import { setModules } from "./modules";
import { editInOneStep } from "./one-step";
import type { Edited, LayoutEdit } from "./records";
import { setValues } from "./values";

const EDIT_DATA = editDataOf(DATA);
const IRON = { name: "iron-plate", quality: "normal" as const };

function edit(build: StoredBuild, ...edits: LayoutEdit[]): Edited {
    let result: Edited = { kind: "edited", build, placed: [], belt_notices: [] };
    for (const apply of edits) {
        const outcome = apply(result.build, EDIT_DATA);
        if (outcome.kind === "refused") throw new Error(`${outcome.code}: ${outcome.reason}`);
        expectSound(outcome.build);
        result = outcome;
    }
    return result;
}
const recordsAfter = (entities: readonly RawEntity[], ...edits: LayoutEdit[]) => edit(recordsOf(buildOf(entities)), ...edits).build.entities;
const paste = (...entities: RawEntity[]) => recordsOf(buildOf(entities)).entities;

describe("a value that the game does not write", () => {
    it.each<[string, RawEntity, LayoutEdit, RawEntity]>([
        ["is gone when its setting is set", at(1, "steel-chest", 0.5, 0.5, { bar: -1, tags: 1 }), setValues([1], { bar: 5 }), at(1, "steel-chest", 0.5, 0.5, { bar: 5, tags: 1 })],
        ["is gone when its setting is cleared", at(1, "steel-chest", 0.5, 0.5, { bar: -1 }), setValues([1], { bar: undefined }), at(1, "steel-chest", 0.5, 0.5)],
        ["in a row goes with the row", at(1, "stack-inserter", 0.5, 0.5, { filters: [{ index: 1, name: 5 }] }), setValues([1], { filters: [{ index: 1, name: "pipe" }] }), at(1, "stack-inserter", 0.5, 0.5, { filters: [{ index: 1, name: "pipe" }] })],
        ["is gone from a row that the page gives back with it", at(1, "stack-inserter", 0.5, 0.5), setValues([1], { filters: [{ index: 1, name: "pipe", blueprint_rest: { name: 5, more: 1 } }] }), at(1, "stack-inserter", 0.5, 0.5, { filters: [{ index: 1, name: "pipe", more: 1 }] })],
        ["is gone for an inventory of nothing", at(1, "cargo-wagon", 0.5, 0.5, { inventory: null }), setValues([1], { inventory: { bar: 5 } }), at(1, "cargo-wagon", 0.5, 0.5, { inventory: { bar: 5 } })],
        ["is gone for a trunk that is cleared", at(1, "car", 0.5, 0.5, { trunk_inventory: null }), setValues([1], { trunk_inventory: null }), at(1, "car", 0.5, 0.5)],
        ["is gone with the requests of modules", at(1, "assembling-machine-3", 1.5, 1.5, { items: 5 }), setModules([1], [IRON].map(() => ({ name: "speed-module", quality: "normal" }))), at(1, "assembling-machine-3", 1.5, 1.5, { items: [{ id: { name: "speed-module" }, items: { in_inventory: [{ inventory: 4, stack: 0 }] } }] })],
        ["is gone with the last module", at(1, "assembling-machine-3", 1.5, 1.5, { items: 5 }), setModules([1], []), at(1, "assembling-machine-3", 1.5, 1.5)],
        ["for a direction is gone when it turns", at(1, "steel-chest", 0.5, 0.5, { direction: 99 }), turnEntities([1], 1), at(1, "steel-chest", 0.5, 0.5)],
    ])("%s", (_what, entity, apply, expected) => {
        const [record] = recordsAfter([entity], apply);
        // a chest has no direction to turn, so only what the wrong one leaves counts
        expect(record.blueprint_rest).toEqual(paste(expected)[0].blueprint_rest);
        if (!("direction" in entity)) expect(record).toStrictEqual(paste(expected)[0]);
    });

    it("stays where the edit is about another field", () => {
        expect(recordsAfter([at(1, "steel-chest", 0.5, 0.5, { bar: -1 })], setValues([1], { quality: "rare" }))).toStrictEqual(paste(at(1, "steel-chest", 0.5, 0.5, { bar: -1, quality: "rare" })));
        expect(recordsAfter([at(1, "steel-chest", 0.5, 0.5, { bar: -1 })], moveEntities([1], { by: { x: 1, y: 0 } }))).toStrictEqual(paste(at(1, "steel-chest", 1.5, 0.5, { bar: -1 })));
    });
});

it("automatic requests of a silo that are switched off leave no key", () => {
    expect(recordsAfter([at(1, "rocket-silo", 4.5, 4.5, { use_transitional_requests: true })], setValues([1], { use_transitional_requests: false }))).toStrictEqual(paste(at(1, "rocket-silo", 4.5, 4.5)));
});

describe("what is stated and then cleared", () => {
    it.each<[string, RawEntity, Parameters<typeof setEntityAdditions>[1]]>([
        ["the speed of a machine", at(1, "assembling-machine-3", 1.5, 1.5), { crafting_speed: 2, fuel: IRON }],
        ["the rule of an inserter", at(1, "stack-inserter", 0.5, 0.5), { enable_control: { mode: "ALWAYS" } as never, front_end_supply: "moving" }],
        ["the ore of a drill", at(1, "electric-mining-drill", 1.5, 1.5), { ore: IRON, speed_bonus: 5 }],
        ["the contents of a wagon", at(1, "cargo-wagon", 0.5, 0.5), { contents: [{ slot: 1, item: IRON, count: 5 }] }],
        ["the end of an underground belt", at(1, "underground-belt", 0.5, 0.5, { type: "input" }), { output_end: "shut" }],
    ])("leaves nothing behind: %s", (_what, entity, patch) => {
        const given = recordsOf(buildOf([entity]));
        const stated = edit(given, setEntityAdditions([1], patch)).build;
        expect(stated).not.toEqual(given);
        expect(edit(stated, setEntityAdditions([1], Object.fromEntries(Object.keys(patch).map(key => [key, undefined])))).build).toStrictEqual(given);
    });

    it("leaves that a circuit sets it", () => {
        const given = recordsOf(buildOf([at(1, "assembling-machine-3", 1.5, 1.5), at(2, "stack-inserter", 9.5, 0.5)], { circuit_set: { 1: ["recipe"], 2: ["filters"] } }));
        const stated = edit(given, setEntityAdditions([1], { recipe: { name: "pipe", quality: "normal" } }), setEntityAdditions([2], { filters: [] })).build;
        expect(stated.entities.map(record => "circuit_set" in record && record.circuit_set)).toEqual([{ recipe: { name: "pipe", quality: "normal" } }, { filters: [] }]);
        expect(edit(stated, setEntityAdditions([1], { recipe: undefined }), setEntityAdditions([2], { filters: undefined })).build).toStrictEqual(given);
    });

    it("leaves no Advanced settings", () => {
        const given = recordsOf(buildOf([]));
        const stated = edit(given, setAdvanced({ terminal_swing_count: 3, judged_start: "cold" })).build;
        expect(stated.head.advanced).toStrictEqual({ setpoint_swing_count: 3, judged_start: "cold" });
        // the page gives all of the settings, so one that it leaves out is gone
        expect(edit(stated, setAdvanced({ search_for_fewer_wake_ups: true })).build.head.advanced).toStrictEqual({ search_for_fewer_wake_ups: true });
        expect(edit(stated, setAdvanced({})).build).toStrictEqual(given);
    });
});

describe("a refusal that only a build of records has", () => {
    it("is one for a recipe where the blueprint has a recipe too", () => {
        const given = recordsOf(buildOf([at(1, "assembling-machine-3", 1.5, 1.5, { recipe: "pipe" })], { circuit_set: { 1: ["recipe"] } }));
        const outcome = setEntityAdditions([1], { recipe: { name: "pipe", quality: "normal" } })(given, EDIT_DATA);
        expect(outcome).toMatchObject({ kind: "refused", code: "not-a-setting", entities: [1] });
        expect("reason" in outcome && outcome.reason).toMatch(/recipe.*paste the build again\.$/);
        expect(setEntityAdditions([1], { recipe: undefined })(given, EDIT_DATA)).toMatchObject({ kind: "edited", build: given });
    });

    it.each(["HAND_QUANTITY", "INSERTER_STACK_SIZE"])("is one for the rule of a drill that reads %s", type => {
        const rules = [{ left: { type }, operator: ">", right: { type: "CONSTANT", value: 1 } }];
        const outcome = setEntityAdditions([1], { enable_control: { mode: "CONDITIONAL", rule_set: { operator: "AND", rules } } as never })(recordsOf(buildOf([at(1, "electric-mining-drill", 1.5, 1.5)])), EDIT_DATA);
        expect(outcome).toMatchObject({ kind: "refused", code: "wrong-value", entities: [1], reason: expect.stringContaining("has no hand") as string });
    });

    it.each<[string, LayoutEdit]>([
        ["ore for a chest", setEntityAdditions([1], { ore: IRON })],
        ["a field that nothing has", setEntityAdditions([1], { colour: 1 } as never)],
        ["modules in a new entity", placeEntities([{ name: "assembling-machine-3", position: { x: 9.5, y: 9.5 }, items: [] } as never])],
        ["an orientation for a chest", placeEntities([{ name: "steel-chest", position: { x: 9.5, y: 9.5 }, orientation: 0.5 }])],
    ])("is one for %s", (_what, apply) => {
        expect(apply(recordsOf(buildOf([at(1, "steel-chest", 0.5, 0.5)])), EDIT_DATA)).toMatchObject({ kind: "refused", code: "not-a-setting" });
    });
});

it("clearing what a kind does not have changes nothing", () => {
    const given = recordsOf(buildOf([at(1, "steel-chest", 0.5, 0.5), ...belts(2, 1, 3.5, 0.5)]));
    expect(edit(given, setEntityAdditions([1, 2], { ore: undefined, crafting_speed: undefined, recipe: undefined })).build).toStrictEqual(given);
});

it("a new entity is the record that its paste gives", () => {
    const placed = { name: "stack-inserter", position: { x: 4.5, y: 4.5 }, direction: 0, quality: "rare", filters: [{ index: 1, name: "pipe" }], use_filters: true };
    const { direction: _direction, name, position: { x, y }, ...values } = placed;
    expect(recordsAfter([], placeEntities([placed]))).toStrictEqual(paste(at(1, name, x, y, values)));
    expect(recordsAfter([], placeEntities([{ name: "cargo-wagon", position: { x: 4, y: 4 }, orientation: 0.25, inventory: null }]))).toStrictEqual(paste(at(1, "cargo-wagon", 4, 4, { orientation: 0.25 })));
});

describe("the other statements of a circuit and of the rest", () => {
    it("go with a copy, and the number does not", () => {
        const [chest] = paste(at(1, "steel-chest", 0.5, 0.5, { bar: -1, tags: { by: "a mod" } }));
        const given: StoredBuild = { ...recordsOf(buildOf([])), entities: [{ ...chest, number: 4, circuit_set: { enabled: true } } as never] };
        const { build: { entities: [first, second] } } = edit(given, copyEntities([1], { by: { x: 2, y: 0 } }));
        expect(first).toBe(given.entities[0]);
        const { number: _number, ...unnumbered } = first;
        expect(second).toStrictEqual({ ...unnumbered, entity_number: 2, position: { x: 2.5, y: 0.5 } });
    });
});

it("a removed entity is gone from the wrong rows of the head too", () => {
    const poles = [1, 2, 3].map(number => at(number, "small-electric-pole", number + 0.5, 0.5));
    // a connector that is text is a row that the game does not write
    const wires = [[1, 5, 2, 5], [2, 5, 3, 5], [1, "5", 3, 5]] as never;
    const given = recordsOf(buildOf([], { blueprint: blueprintOf(poles, { wires }) }));
    const { build: { head } } = edit(given, removeEntities([1]));
    expect([head.wires, head.blueprint_rest?.wires]).toEqual([[[2, 5, 3, 5]], undefined]);
});

describe("a blueprint with numbers that the game does not write", () => {
    it("gets no entity with a number that does not open again", () => {
        const full = recordsOf(buildOf([at(Number.MAX_SAFE_INTEGER, "steel-chest", 0.5, 0.5)])), almost = recordsOf(buildOf([at(Number.MAX_SAFE_INTEGER - 1, "steel-chest", 0.5, 0.5)]));
        const chest = (x: number) => ({ name: "steel-chest", position: { x, y: 0.5 } });
        for (const outcome of [placeEntities([chest(2.5)])(full, EDIT_DATA), copyEntities([Number.MAX_SAFE_INTEGER], { by: { x: 2, y: 0 } })(full, EDIT_DATA), placeEntities([chest(2.5), chest(3.5)])(almost, EDIT_DATA)]) {
            expect(outcome).toMatchObject({ kind: "refused", code: "no-number-left", reason: expect.stringMatching(/^[A-Z][^\d]*\.$/) as string });
        }
        expect(edit(almost, placeEntities([chest(2.5)])).placed).toEqual([Number.MAX_SAFE_INTEGER]);
    });

    it.each([["steel-chest", 0.5, 0.5], ["car", 0.5, 0.5]])("finds a %s at the end of an inserter by any number", (name, x, y) => {
        for (const number of [-1, 0]) {
            const ends = (at_y: number) => inserterEndsIn(recordsOf(buildOf([at(number, name, x, y)])), EDIT_DATA, { name: "stack-inserter", position: { x: 0.5, y: at_y } });
            expect([ends(1.5)?.from, ends(-0.5)?.to]).toEqual([[number], [number]]);
        }
    });

    it("counts a request for a huge number of modules", () => {
        const items = [{ id: { name: "speed-module" }, items: { in_inventory: [{ inventory: 4, stack: 0, count: 4294967296 }] } }];
        const outcome = setValues([1], { name: "assembling-machine-2" })(recordsOf(buildOf([at(1, "assembling-machine-3", 1.5, 1.5, { items })])), EDIT_DATA);
        expect(outcome).toMatchObject({ kind: "refused", code: "no-module-room", entities: [1] });
    });

    it("is not moved to where no number reaches", () => {
        expect(moveEntities([1], { by: { x: 1.7e308, y: 0 } })(recordsOf(buildOf([at(1, "steel-chest", 1.7e308, 0.5)])), EDIT_DATA)).toMatchObject({ kind: "refused", code: "off-grid" });
    });
});

describe("belt edits on records", () => {
    it.each<[string, RawEntity, LayoutEdit, RawEntity]>([
        ["clears a wrong direction when reversing a belt", at(1, "transport-belt", 0.5, 0.5, { direction: 99 }), setBeltLine(1, { reverse: true }), at(1, "transport-belt", 0.5, 0.5, { direction: 8 })],
        ["clears a wrong type and direction when reversing an underground belt", at(1, "underground-belt", 0.5, 0.5, { type: "sideways", direction: 99 }), setBeltLine(1, { reverse: true }), at(1, "underground-belt", 0.5, 0.5, { type: "output", direction: 8 })],
        ["keeps blueprint_rest when only renaming a belt", at(1, "transport-belt", 0.5, 0.5, { direction: 99, tags: { from: "a mod" } }), setBeltLine(1, { name: "fast-transport-belt" }), at(1, "fast-transport-belt", 0.5, 0.5, { direction: 99, tags: { from: "a mod" } })],
        ["clears wrong quality and direction when redrawing a belt", at(1, "transport-belt", 0.5, 0.5, { quality: 5, direction: 99 }), drawBelt("fast-transport-belt", [{ x: 0, y: 0 }], { quality: "rare", direction: 4 }), at(1, "fast-transport-belt", 0.5, 0.5, { quality: "rare", direction: 4 })],
        ["removes quality when redrawing without one", at(1, "transport-belt", 0.5, 0.5, { quality: "legendary", direction: 4 }), drawBelt("fast-transport-belt", [{ x: 0, y: 0 }], { direction: 4 }), at(1, "fast-transport-belt", 0.5, 0.5, { direction: 4 })],
    ])("%s", (_what, entity, apply, expected) => {
        expect(recordsAfter([entity], apply)).toStrictEqual(paste(expected));
    });

    it("draws over an existing belt even at the highest safe entity number", () => {
        const at_max = recordsOf(buildOf([at(Number.MAX_SAFE_INTEGER, "transport-belt", 0.5, 0.5, { direction: 4 })]));
        expect(edit(at_max, drawBelt("fast-transport-belt", [{ x: 0, y: 0 }], { direction: 8 })).placed).toEqual([]);
        expect(drawBelt("fast-transport-belt", [{ x: 0, y: 0 }, { x: 1, y: 0 }])(at_max, EDIT_DATA)).toMatchObject({ kind: "refused", code: "no-number-left" });
    });

    it("refuses a non-string quality when drawing a belt", () => {
        expect(drawBelt("transport-belt", [{ x: 0, y: 0 }], { quality: 5 as never })(recordsOf(buildOf([])), EDIT_DATA)).toMatchObject({ kind: "refused", code: "wrong-value" });
    });

    it.each<[string, RawEntity]>([
        ["belt", at(1, "transport-belt", 0.5, 0.5, { direction: 4 })],
        ["underground belt", at(1, "underground-belt", 0.5, 0.5, { direction: 4, type: "input" })],
        ["splitter", at(1, "splitter", 0.5, 1, { direction: 4 })],
        ["loader", at(1, "loader", 0.5, 1, { direction: 4, type: "output" })],
    ])("states and clears belt additions on a %s", (_what, entity) => {
        const given = recordsOf(buildOf([entity]));
        const stated = edit(given, setBeltAdditions(1, { flow_direction: 4, lane_1: { item: IRON, supply_rate: 10 }, lane_2: { export_rate: 5 } })).build;
        expect(stated.entities[0]).toMatchObject({ flow_direction: 4, lanes: { 1: { item: IRON, supply_rate: 10 }, 2: { secondary_setpoint: 5 } } });
        expect(edit(stated, setBeltAdditions(1, { flow_direction: undefined, lane_1: undefined, lane_2: { export_rate: undefined } })).build).toStrictEqual(given);
    });

    it("changes nothing when clearing unstated belt fields or a lane, and refuses unknown keys or non-object lanes", () => {
        const given = recordsOf(buildOf([at(1, "transport-belt", 0.5, 0.5, { direction: 4 })]));
        expect(edit(given, setBeltAdditions(1, { flow_direction: undefined, lane_1: undefined, lane_2: { supply_rate: undefined } })).build).toStrictEqual(given);
        expect(setBeltAdditions(1, { colour: 1 } as never)(given, EDIT_DATA)).toMatchObject({ kind: "refused", code: "not-a-setting" });
        expect(setBeltAdditions(1, { lane_1: { colour: 1 } } as never)(given, EDIT_DATA)).toMatchObject({ kind: "refused", code: "not-a-setting" });
        expect(setBeltAdditions(1, { lane_1: null } as never)(given, EDIT_DATA)).toMatchObject({ kind: "refused", code: "wrong-value" });
    });

    it("leaves no step marks in the records after editInOneStep", () => {
        const given = recordsOf(buildOf(belts(1, 4, 0.5, 0.5), { additions: { belts: { 1: { lane_1: { supply_rate: 5, lane_end: "infinite" } } } } }));
        const outcome = edit(given, editInOneStep([removeEntities([2]), setBeltAdditions(4, { lane_1: { supply_rate: 10 } })]));
        expect(outcome.build.entities.flatMap(record => "lanes" in record ? Object.keys(record.lanes?.[1] ?? {}) : [])).toEqual(["supply_rate", "lane_end", "supply_rate"]);
        expect(outcome.belt_notices).toEqual([{ kind: "calculated", entity_number: 1, lane: 1, field: "lane_end" }]);
    });
});
