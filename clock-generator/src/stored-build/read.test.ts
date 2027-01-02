// A build of records is opened: it has the rows of its paste where circuits set something, and what the user stated is on its row.
import { describe, expect, it } from "vitest";
import { arm, at, belts, blueprintOf, DATA, encode, importOf, RESEARCH, settle, type Blueprint, type Raw, type RawEntity } from "../../tests/import/layout-builds";
import { CIRCUITS, filtered, GEAR, GEARS, loader, ORE, outputAt, pumped, requester, ROCKET, STICKS, STORES, wiredFoundries } from "../../tests/import/made-builds";
import { expectPasteAgain, readJson, storedJson } from "../../tests/import/stored-builds";
import { itemRef, recipeRef } from "../data/item-ref";
import { importBlueprint, type ImportBuild, type ImportInputs } from "../import";
import { storedBuildOfPaste } from "./of-paste";
import { readStoredBuild } from "./read";
const unusedOf = (read: { stated: readonly { entity_number: number; field: string; state: string; lane?: 1 | 2 }[] }) => read.stated.filter(e => e.state === "unused" && e.field !== "override_stack_size").map(e => ({ entity_number: e.entity_number, field: e.field, ...("lane" in e && e.lane !== undefined && { lane: e.lane }) }));

const BURNER = [
    at(130, "stone-furnace", 75, 1),
    at(131, "infinity-chest", 74.5, -1.5, { infinity_settings: { filters: [{ index: 1, name: "iron-ore", quality: "normal", count: 50, mode: "exactly" }] } }),
    arm(132, 74.5, -0.5),
];
const EVERYTHING = blueprintOf([...GEARS, ...CIRCUITS.map(entity => entity.entity_number === 9 ? { ...entity, recipe: "electronic-circuit" } : entity), ...ROCKET, ...STORES, ...outputAt(50, 103), ...STICKS, ...BURNER]);

/** This blueprint with `more` on some of its entities, and a red wire from each of these to a combinator if `wired` */
const changed = (blueprint: Blueprint, more: Readonly<Record<number, Raw>>, wired = false): Blueprint => ({
    ...blueprint, entities: [...blueprint.entities.map(entity => ({ ...entity, ...more[entity.entity_number] })), ...(wired ? [at(200, "constant-combinator", 90.5, 90.5)] : [])],
    ...(wired && { wires: Object.keys(more).map(entity => [Number(entity), 1, 200, 1]) }),
});
type JsonRecord = Raw & { entity_number: number };
type JsonBuild = Raw & { entities: JsonRecord[] };
/** The saved build with these fields on the record of an entity */
const withFields = (json: Raw, entity_number: number, fields: Raw): JsonBuild =>
    ({ ...json, entities: (json as JsonBuild).entities.map(record => record.entity_number === entity_number ? { ...record, ...fields } : record) });

/** Belts through a splitter with a filter, and an inserter behind each of its two outputs. A drop of gears comes onto its one input. */
const SORTED = blueprintOf([
    at(1, "assembling-machine-3", 1.5, 1.5, { recipe: "iron-gear-wheel" }), at(2, "bulk-inserter", 3.5, 1.5, { direction: 12 }), ...belts(10, 3, 4.5, 1.5),
    at(20, "turbo-splitter", 7.5, 2, { direction: 4, filter: { name: "iron-plate", quality: "normal", comparator: "=" }, output_priority: "left" }),
    ...belts(30, 2, 8.5, 1.5), ...belts(40, 2, 8.5, 2.5),
    at(50, "bulk-inserter", 9.5, 0.5, { direction: 8 }), at(51, "steel-chest", 9.5, -0.5), at(52, "bulk-inserter", 9.5, 3.5), at(53, "steel-chest", 9.5, 4.5),
]);

/** The machine two times, four tiles apart, on the same belts */
const COPIES = blueprintOf([...belts(31, 8, -0.5, -1.5), ...belts(41, 8, -0.5, 4.5), ...[0, 4].flatMap(x => [
    at(1 + x, "assembling-machine-3", x + 1.5, 1.5, { recipe: "iron-gear-wheel" }), arm(2 + x, x + 1.5, -0.5), arm(3 + x, x + 1.5, 3.5),
])]);

describe("a paste with circuits", () => {
    /** Foundry 2 has the flag too, and no wire */
    const no_wire = [{ code: "circuit:recipe", entity_number: 2 }];
    it.each<[string, Blueprint, Partial<ImportInputs>, typeof no_wire?]>([
        ["a recipe that is not chosen", wiredFoundries(), {}, no_wire],
        ["a recipe that the user chose", wiredFoundries(), { circuit_recipes: { 1: recipeRef("casting-steel") } }, no_wire],
        ["a recipe where the blueprint has one too", changed(wiredFoundries(), { 1: { recipe: "casting-iron" } }), {}, no_wire],
        ["a recipe that the user chose where the blueprint has one too", changed(wiredFoundries(), { 1: { recipe: "casting-iron" } }), { circuit_recipes: { 1: recipeRef("casting-steel") } }, no_wire],
        ["filters", filtered, {}],
        ["filters that the user cleared", filtered, { inserterFilters: { 12: [] } }],
        ["filters that the user chose", filtered, { inserterFilters: { 12: [itemRef("iron-plate")] } }],
        ["the requests of a chest", requester, {}],
        ["the enable condition of a pump", pumped, {}],
        ["the enable condition of an editor loader", loader, {}],
        ["the filter of a splitter", changed(SORTED, { 20: { control_behavior: { set_filter: true } } }, true), {}],
        ["what no clock is calculated with", changed(EVERYTHING, {
            1: { control_behavior: { circuit_enabled: true } }, 12: { control_behavior: { circuit_enabled: true, circuit_set_stack_size: true } },
            20: { control_behavior: { circuit_enabled: true } }, 31: { control_behavior: { circuit_enabled: true } }, 76: { control_behavior: { circuit_condition_enabled: true } },
        }, true), {}],
        ["the filters and the enable condition of a loader, and the sides of a splitter", changed(blueprintOf([...SORTED.entities, at(60, "turbo-loader", 11, 1.5, { direction: 4, type: "input" })]), {
            60: { control_behavior: { circuit_enabled: true, circuit_set_filters: true } }, 20: { control_behavior: { set_input_side: true, set_output_side: true } },
        }, true), {}],
    ])("gives the same again where a circuit sets %s", (_, blueprint, change, gone) => {
        expectPasteAgain(blueprint, change, { gone });
        expectPasteAgain(blueprint, settle(encode(blueprint), change).inputs, { gone });
    });

    it("lets the items through both sides of a splitter whose filter a circuit can change", () => {
        const itemsBehind = (blueprint: Blueprint) => {
            const text = encode(blueprint), { belt_tiles } = readJson(storedJson(text, { research: RESEARCH, answers: {} }, importOf(text)));
            return [30, 40].map(tile => belt_tiles.find(({ entity_number }) => entity_number === tile)!.lanes.flatMap(({ items }) => items.map(({ name }) => name)));
        };
        // iron plates leave at the left side, so gears leave at the right one
        expect(itemsBehind(SORTED)).toEqual([[], ["iron-gear-wheel"]]);
        expect(itemsBehind(changed(SORTED, { 20: { control_behavior: { set_filter: true } } }, true))).toEqual([["iron-gear-wheel"], ["iron-gear-wheel"]]);
    });

    it("loses only the notes on a flag that has no wire", () => {
        const flags = changed(blueprintOf([...GEARS, at(60, "turbo-loader", 31, 1.5, { direction: 4, type: "input" })]), { 1: { control_behavior: { set_recipe: true } }, 60: { control_behavior: { circuit_set_filters: true } } });
        expectPasteAgain(flags, {}, { gone: [{ code: "circuit:recipe", entity_number: 1 }, { code: "circuit:filters", entity_number: 60 }] });
    });

    it("compares two copies without a flag that has no wire", () => {
        const copies = changed(COPIES, { 1: { control_behavior: { set_recipe: true } } });
        const { copy_offset } = expectPasteAgain(copies, { setpoint: { item: GEAR, copies: 2 } }, { gone: [{ code: "circuit:recipe", entity_number: 1 }, { code: "unread:copy-offset", entity_number: 0 }] });
        expect(copy_offset).toEqual(importOf(encode(COPIES), { research: RESEARCH, answers: {}, setpoint: { item: GEAR, copies: 2 } }).copy_offset);
    });

    it("loses the notes on what a circuit sets on an entity that the game data does not have", () => {
        const of_mods = changed(blueprintOf([...GEARS, at(60, "a-mod-machine", 31.5, 1.5), at(61, "a-mod-inserter", 35.5, 1.5)]), { 60: { control_behavior: { set_recipe: true } }, 61: { control_behavior: { circuit_set_filters: true } } }, true);
        expectPasteAgain(of_mods, {}, {
            gone: [{ code: "circuit:wired-recipe", entity_number: 60 }, { code: "circuit:filters", entity_number: 61 }],
            // the paste tells of the machine by its note only, and the build among the entities that it ignores
            differs: ({ ignored }) => { expect(ignored).toEqual([{ name: "a-mod-inserter", count: 1 }, { name: "constant-combinator", count: 1 }]); ignored.push({ name: "a-mod-machine", count: 1 }); ignored.sort((a, b) => a.name < b.name ? -1 : 1); },
        });
    });
});

describe("a paste with what the user added", () => {
    it("gives the same again for 2 copies, with each answer and a product", () => {
        const text = encode(EVERYTHING), { inputs } = settle(text, { setpoint: { item: GEAR, copies: 2 } });
        expect(Object.keys(inputs.answers).map(key => key.split(":")[0])).toEqual(expect.arrayContaining(["drill-ore", "lane-item", "lane-sharing"]));
        expectPasteAgain(EVERYTHING, inputs);
        expectPasteAgain(EVERYTHING, { ...inputs, product: GEAR });
        expectPasteAgain(EVERYTHING, { ...inputs, selection: [1, 70, 103], sectionProduct: GEAR });
        expectPasteAgain(blueprintOf(outputAt(0, 3)));
        expectPasteAgain(blueprintOf(outputAt(0, 3)), { answers: { "output-end:9": "shut" } });
    });

    const { inputs } = settle(encode(EVERYTHING)), paste = importOf(encode(EVERYTHING), inputs), json = storedJson(encode(EVERYTHING), inputs, paste);
    const LISTS = ["machines", "drills", "inserters", "belts", "chests"] as const;
    /** The rows of the paste, with these values in the row of one entity */
    const pasteWith = (entity_number: number, valuesOf: (row: Raw) => Raw) => {
        const { list, id } = paste.entities.find(entity => entity.entity_number === entity_number)!.row!;
        return Object.fromEntries(LISTS.map(name => [name, (paste[name] as unknown as Raw[]).map(row => name === list && row.id === id ? { ...row, ...valuesOf(row) } : row)]));
    };
    const rowsOf = (build: ImportBuild) => Object.fromEntries(LISTS.map(name => [name, build[name]]));
    const laneWith = (values: Raw, gone: string[] = []) => (row: Raw): Raw => ({ lanes: (row.lanes as Raw[]).map((lane, index) => index === 0 ? { ...Object.fromEntries(Object.entries(lane).filter(([key]) => !gone.includes(key))), ...values } : lane) });

    it.each<[string, number, Raw, (row: Raw) => Raw]>([
        ["the speed and productivity of a machine", 1, { overrides: { crafting_speed: 5, productivity: 40 } },
            () => ({ crafting_speed: 5, productivity: 40 })],
        ["the fuel and energy of a burner machine", 130, { fuel: itemRef("coal"), overrides: { energy_consumption_bonus: 80 } }, () => ({ fuel: itemRef("coal"), energy_consumption_bonus: 80 })],
        ["the control of an inserter", 12, { overrides: { enable_control: { mode: "ALWAYS" } } }, () => ({ overrides: { enable_control: { mode: "ALWAYS" } } })],
        ["the supply at the front of a belt", 125, { front_end_supply: "moving" }, ({ source }) => ({ source: { ...source as Raw, front_end_supply: "moving" } })],
        ["the speed, productivity and control of a drill", 20, { ore: ORE, overrides: { speed_bonus: 1.5, productivity: 30, enable_control: { mode: "ALWAYS" } } },
            () => ({ mined_item_name: ORE, speed_bonus: 1.5, productivity: 30, overrides: { enable_control: { mode: "ALWAYS" } } })],
        ["what a wagon holds", 24, { contents: [{ slot: 1, item: ORE, count: 10 }] }, () => ({ contents: [{ slot: 1, item: ORE, count: 10 }] })],
        ["the speed, productivity and load of a silo", 26, { overrides: { crafting_speed: 2, productivity: 10 }, contents: [{ item: ORE, count: 10 }], remove_cargo: true },
            () => ({ crafting_speed: 2, productivity: 10, contents: [{ item: ORE, count: 10 }], remove_cargo: true })],
        ["the direction of a belt", 33, { flow_direction: 12 }, () => ({ flow_direction: 12 })],
        ["the end, supply and stacks of a lane", 33, { lanes: { 1: { lane_end: "dead_end", supply_rate: 12, stack_size: 3 } } }, laneWith({ lane_end: { kind: "dead_end" }, supply_rate: 12, stack_size: 3 })],
        ["the secondary setpoint of a lane", 33, { lanes: { 1: { secondary_setpoint: 2 } } }, row => ({ ...laneWith({ consumption_per_second: 2 }, ["lane_end", "supply_tiles", "underground_entrances"])(row), strategy: "export" })],
        ["a lane that each copy has to itself", 33, { lanes: { 1: { sharing: "per_copy" } } }, laneWith({ sharing: "per_copy" }, ["supply_tiles", "underground_entrances"])],
    ])("has %s on its row, and all else as the paste gives it", (_, entity_number, fields, valuesOf) => {
        const read = readJson(withFields(json, entity_number, fields));
        expect(rowsOf(read.build)).toEqual(pasteWith(entity_number, valuesOf));
        expect(unusedOf(read)).toEqual([]);
    });

    it("has the settings of the head in the configuration", () => {
        const read = readJson({ ...json, advanced: { setpoint_swing_count: 2, search_for_fewer_wake_ups: true, judged_start: "cold" },
            setpoint: { item: GEAR, items_per_second: { numerator: 20, denominator: 3 }, copies: 1, copy_offset: { x: 0, y: 20 }, counts: "made" } });
        expect(read.status).toBe("ready");
        if (read.status === "ready") {
            expect(read.config).toMatchObject({ setpoint: { item: GEAR, items_per_second: { numerator: 20, denominator: 3 }, copies: 1, copy_offset: { x: 0, y: 20 }, counts: "made" },
                overrides: { terminal_swing_count: 2, search_for_fewer_wake_ups: true, judged_start: "cold" } });
        }
        const chosen = storedBuildOfPaste(encode(EVERYTHING), inputs, paste, DATA, { name: "Mine", items_per_second: 10, advanced: { terminal_swing_count: 2 }, machines: { 1: { crafting_speed: 9 } } });
        expect(chosen).toMatchObject({ format: "3.0", name: "Mine", advanced: { setpoint_swing_count: 2 }, entities: expect.arrayContaining([expect.objectContaining({ entity_number: 1, overrides: { crafting_speed: 9 } })]) });
        expect(chosen).not.toHaveProperty("advanced.terminal_swing_count");

        const with_item = { ...inputs, setpoint: { item: GEAR, copies: 1 } };
        const filtered_overrides = storedBuildOfPaste(encode(EVERYTHING), with_item, paste, DATA, { items_per_second: 10, advanced: { check_start_dependence: true, kick_start_items: 10, search_for_fewer_wake_ups: true } });
        expect(filtered_overrides).toMatchObject({ format: "3.0", advanced: { search_for_fewer_wake_ups: true } });
        expect(filtered_overrides).not.toHaveProperty("advanced.check_start_dependence");
        expect(filtered_overrides).not.toHaveProperty("advanced.kick_start_items");
        const read_filtered = readJson(filtered_overrides);
        expect(read_filtered.status).toBe("ready");
        if (read_filtered.status === "ready") expect(read_filtered.config.overrides).toEqual({ search_for_fewer_wake_ups: true });

        const only_dropped = storedBuildOfPaste(encode(EVERYTHING), with_item, paste, DATA, { items_per_second: 10, advanced: { check_start_dependence: true } });
        expect(only_dropped).not.toHaveProperty("advanced");
        const read_dropped = readJson(only_dropped);
        expect(read_dropped.status).toBe("ready");
        if (read_dropped.status === "ready") expect(read_dropped.config.overrides).toBeUndefined();
    });

    it("keeps the numbers that it was saved with, and names each statement that nothing uses", () => {
        const read = readJson(withFields(withFields(withFields(json, 1, { number: 7, fuel: itemRef("coal") }), 25, { front_end_supply: "moving" }), 76, { circuit_set: { enabled: true } }));
        expect(read.build.entities.find(({ entity_number }) => entity_number === 1)?.row).toEqual({ list: "machines", id: 7 });
        expect(unusedOf(read)).toEqual([{ entity_number: 1, field: "fuel" }, { entity_number: 25, field: "front_end_supply" }]);
        const with_loader = blueprintOf([...GEARS, at(60, "turbo-loader", 31, 1.5, { direction: 4, type: "input" })]);
        const stored = storedJson(encode(with_loader), { research: RESEARCH, answers: {} }, importOf(encode(with_loader)));
        expect(unusedOf(readJson(withFields(stored, 60, { circuit_set: { filters: [ORE] } })))).toEqual([{ entity_number: 60, field: "filters" }]);
    });
});

describe("a paste with a value that the game does not write", () => {
    const under = at(35, "turbo-underground-belt", 3.5, -1.5, { direction: 4 });
    it.each<[string, RawEntity[]]>([
        ["an end of an underground belt that is neither", [...GEARS, { ...under, type: "sideways" }]],
        ["a direction between two", [...GEARS, { ...under, direction: 99 }]],
        ["a filter mode, a spoil priority and a hand size", GEARS.map(entity => entity.entity_number === 12 ? { ...entity, filter_mode: "none", spoil_priority: "any", override_stack_size: 1.5 } : entity)],
        ["a red bar below 0, and an empty trunk", [...GEARS, at(76, "steel-chest", 1.5, 6.5, { bar: -1 }), at(77, "car", 20, 20, { trunk_inventory: null })]],
        ["automatic requests that are off, and modules of a silo in two inventories", ROCKET.map(entity => entity.entity_number === 26 ? { ...entity, use_transitional_requests: false,
            items: [{ id: { name: "speed-module-3" }, items: { in_inventory: [{ inventory: 4, stack: 0 }, { inventory: 9, stack: 1 }] } }] } : entity)],
        ["an entity that the game data does not have", [...GEARS, at(60, "a-mod-machine", 20.5, 1.5, { recipe: "iron-gear-wheel", orientation: 0.5 })]],
    ])("gives the same again: %s", (_, entities) => {
        expectPasteAgain(blueprintOf(entities));
    });

    it("loses the second of two entities with one number, and the note on it", () => {
        const second = at(1, "small-lamp", 9.5, 9.5);
        const text = encode(blueprintOf([...GEARS, second])), build = importOf(text);
        const { notes } = readJson(storedJson(text, { research: RESEARCH, answers: {} }, build)).build;
        expect(build.notes.filter(({ code }) => code === "world:duplicate-number")).toHaveLength(1);
        expect(notes).toEqual(build.notes.filter(({ code }) => code !== "world:duplicate-number"));
    });

    it("is no build where the import refuses it, also when a file has the value", () => {
        const refused = changed(blueprintOf(GEARS), { 1: { recipe: 5 } }), good = blueprintOf(GEARS), inputs = { research: RESEARCH, answers: {} };
        const problem = { kind: "problem", problem: "not-a-blueprint" };
        expect(importBlueprint(encode(refused), inputs, DATA)).toEqual(problem);
        expect(storedBuildOfPaste(encode(refused), inputs, importOf(encode(good)), DATA, { items_per_second: 10 })).toEqual(problem);
        const { recipe: _recipe, ...record } = (storedJson(encode(good), inputs, importOf(encode(good))) as JsonBuild).entities[0];
        const file = { ...storedJson(encode(good), inputs, importOf(encode(good))), entities: [{ ...record, blueprint_rest: { recipe: 5 } }] };
        expect(readStoredBuild(file, DATA)).toEqual({ kind: "refused", reason: "The build has a value that the game does not write.", path: "entities" });
    });

    it("gives the reason of the import for a blueprint with no entities or of an older game", () => {
        const json = storedJson(encode(blueprintOf(GEARS)), { research: RESEARCH, answers: {} }, importOf(encode(blueprintOf(GEARS))));
        expect(readStoredBuild({ ...json, entities: [] }, DATA)).toEqual({ kind: "problem", problem: "no-entities" });
        expect(readStoredBuild({ ...json, blueprint_version: 281474976710656 }, DATA)).toEqual({ kind: "problem", problem: "game-version" });
    });
});
