// A saved build is read: what the user added is on its rows, what cannot be read is refused with a reason, and nothing is lost without a word.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { arm, at, belts, blueprintOf, buildOf, DATA, encode, importOf, readStored, RESEARCH, saved, settle, takenOf, type Raw, type RawEntity } from "../../tests/import/layout-builds";
import { ConfigSchema } from "../config/schema";
import { itemRef, recipeRef } from "../data/item-ref";
import type { ImportBuild, ImportInputs } from "../import";
import { readLayoutBuild } from "./read";
import { withAdditions } from "./rows";
import type { LayoutBuild } from "./schema";

const IRON = itemRef("iron-plate"), CABLE = itemRef("copper-cable"), GEAR = itemRef("iron-gear-wheel"), ORE = itemRef("iron-ore");

/** Gears (machine 1) from belt 31-34 onto belt 41-44 */
const GEARS = [at(1, "assembling-machine-3", 1.5, 1.5, { recipe: "iron-gear-wheel" }), ...belts(31, 4, -0.5, -1.5), arm(12, 1.5, -0.5), arm(13, 1.5, 3.5), ...belts(41, 4, -0.5, 4.5)];
/** A machine of two ingredients (9), fed by belt 51-54, into a wagon (55) by inserter 57 */
const CIRCUITS = [at(9, "assembling-machine-3", 11.5, 1.5), ...belts(51, 4, 9.5, -1.5), arm(56, 11.5, -0.5), arm(57, 11.5, 3.5), at(55, "cargo-wagon", 11.5, 7, { orientation: 0, inventory: null })];
/** A drill (20) into a wagon (24), and an inserter from there into a silo (26) */
const ROCKET = [at(20, "electric-mining-drill", 20.5, 1.5, { direction: 8 }), at(24, "cargo-wagon", 20.5, 6, { orientation: 0, inventory: null }),
    arm(25, 22.5, 6.5, { direction: 12 }), at(26, "rocket-silo", 27.5, 6.5)];

const EVERYTHING = buildOf([...GEARS, ...CIRCUITS, ...ROCKET], {
    name: "Gears",
    setpoint: { item: GEAR, items_per_second: { numerator: 20, denominator: 3 }, copies: 2, copy_offset: { x: 0, y: 20 }, counts: "made" },
    advanced: { terminal_swing_count: 2, search_for_fewer_wake_ups: true, judged_start: "cold" },
    additions: {
        entities: {
            1: { crafting_speed: 5, productivity: 40, energy_consumption_bonus: 80, fuel: itemRef("coal") },
            9: { recipe: recipeRef("electronic-circuit") },
            12: { enable_control: { mode: "ALWAYS" as never } },
            57: { filters: [itemRef("electronic-circuit")] },
            20: { ore: ORE, speed_bonus: 1.5, productivity: 30, enable_control: { mode: "AUTO" as never } },
            24: { contents: [{ slot: 1, item: ORE, count: 10 }] },
            26: { crafting_speed: 2, productivity: 10, contents: [{ item: ORE, count: 10 }] },
        },
        belts: {
            33: { flow_direction: 12, lane_1: { supply_rate: 12, lane_end: "infinite", sharing: "per_copy", stack_size: 3 }, lane_2: { sharing: "shared" } },
            42: { lane_2: { export_rate: 2, sharing: "shared" } },
            51: { lane_1: { item: IRON, sharing: "shared" }, lane_2: { item: CABLE } },
        },
    },
    circuit_set: { 9: ["recipe"], 57: ["filters"] },
});

describe("what the user added", () => {
    it("is all in the configuration, which the schema accepts", () => {
        const { config, unused, questions, numbers } = readStored(EVERYTHING);
        expect({ unused, questions }).toEqual({ unused: [], questions: [] });
        const row = <Row extends { id?: number }>(rows: readonly Row[], list: keyof typeof numbers, entity: number) => rows.find(({ id }) => id === numbers[list][entity]);
        expect(config!.setpoint).toEqual(EVERYTHING.setpoint);
        expect(config!.overrides).toEqual(EVERYTHING.advanced);
        expect(row(config!.machines, "machines", 1)).toMatchObject({ crafting_speed: 5, productivity: 40, energy_consumption_bonus: 80, fuel: itemRef("coal") });
        expect(row(config!.machines, "machines", 9)).toMatchObject({ recipe: recipeRef("electronic-circuit") });
        expect(row(config!.inserters, "inserters", 12)).toMatchObject({ overrides: { enable_control: { mode: "ALWAYS" } } });
        expect(row(config!.inserters, "inserters", 57)).toMatchObject({ filters: [itemRef("electronic-circuit")] });
        expect(row(config!.drills!.configs, "drills", 20)).toMatchObject({ mined_item_name: ORE, speed_bonus: 1.5, productivity: 30, overrides: { enable_control: { mode: "AUTO" } } });
        expect(row(config!.chests!, "chests", 24)).toMatchObject({ contents: [{ slot: 1, item: ORE, count: 10 }] });
        expect(row(config!.chests!, "chests", 26)).toMatchObject({ crafting_speed: 2, productivity: 10, contents: [{ item: ORE, count: 10 }] });
        expect(row(config!.belts, "belts", 33)).toMatchObject({ flow_direction: 12, lanes: [{ supply_rate: 12, lane_end: { kind: "infinite" }, sharing: "per_copy", stack_size: 3 }, { sharing: "shared" }] });
        expect(row(config!.belts, "belts", 42)).toMatchObject({ strategy: "export", lanes: [{}, { consumption_per_second: 2, sharing: "shared" }] });
        expect(row(config!.belts, "belts", 51)!.lanes.map(({ ingredient, sharing }) => [ingredient, sharing])).toEqual([[IRON, "shared"], [CABLE, "shared"]]);
        expect(ConfigSchema.safeParse(config).error).toBeUndefined();
    });

    it("answers how an output line ends, and gives no supply length to a lane that each copy has to itself", () => {
        const OUTPUT = [
            at(3, "assembling-machine-3", 3.5, 0.5, { recipe: "iron-gear-wheel" }), arm(5, 5.5, 0.5, { direction: 12 }),
            ...[[6, 6.5, 0.5, 8], [7, 5.5, 1.5, 4], [8, 6.5, 1.5, 4]].map(([n, x, y, direction]) => at(n, "turbo-transport-belt", x, y, { direction })),
            at(9, "turbo-underground-belt", 7.5, 1.5, { direction: 4, type: "input" }),
        ];
        const { build, unused } = readStored(buildOf(OUTPUT, { additions: { entities: { 9: { output_end: "shut" } } } }));
        expect(unused).toEqual([]);
        expect(build.output_lines).toMatchObject({ lines: expect.arrayContaining([expect.objectContaining({ id: "9/2", end: "shut" })]) });

        const text = fs.readFileSync(path.join(__dirname, "../../resources/config-samples/science/automation/automation-240.scaffold"), "utf8").trim();
        const { build: paste, inputs } = settle(text);
        const shared = paste.belts.find(({ lanes }) => lanes.every(lane => lane.supply_tiles !== undefined))!;
        const { first, lane_lines } = paste.layout.lines.find(({ belt }) => belt === shared.id)!;
        const [own, other] = lane_lines!;
        for (const lane of [{ sharing: "per_copy" as const }, { export_rate: 1 }]) {
            const { belts } = readStored({ ...saved(text, inputs, paste), additions: { belts: { [first]: { [`lane_${own}`]: lane } } } }).build;
            const { lanes } = belts.find(({ id }) => id === shared.id)!;
            expect([own, other].map((_, index) => "supply_tiles" in lanes[index])).toEqual([false, true]);
            expect(lanes[0]).not.toHaveProperty("underground_entrances");
        }
    });

    it("changes the machine of the fluid connections too, and is on the rows of a chosen section and of the whole", () => {
        const PIPES = [at(70, "chemical-plant", 31.5, 1.5, { recipe: "sulfur" }), arm(71, 31.5, 3.5), at(72, "steel-chest", 31.5, 4.5)];
        const { build, config } = readStored(buildOf([...GEARS, ...PIPES], {
            setpoint: { item: itemRef("sulfur"), items_per_second: 1, copies: 1 }, section: { entities: [70] }, additions: { entities: { 70: { crafting_speed: 7, productivity: 11 }, 1: { crafting_speed: 5 } } },
        }));
        expect(build.selection?.units).toEqual([70]);
        expect(build.machines).toMatchObject([{ crafting_speed: 7 }]);
        expect(config!.fluid_topology!.machines).toMatchObject([{ crafting_speed: 7, productivity: 11 }]);
        expect(build.whole!.machines).toMatchObject([{ crafting_speed: 5 }, { crafting_speed: 7 }]);
    });

    it("puts a front-end supply only on a pickup at the end of a straight belt", () => {
        const { build } = readStored(buildOf(GEARS));
        const [front, ...others] = build.inserters;
        const view = { ...build, inserters: [{ ...front, source: { ...front.source, pickup_layout: "front-straight-end" } } as typeof front, ...others] };
        const used = new Set<string>();
        const put = withAdditions(view, { 12: { front_end_supply: "kept_fed" }, 13: { front_end_supply: "kept_fed" } }, [], used).inserters.map(({ source }) => "front_end_supply" in source);
        expect([put, [...used]]).toEqual([[true, false], ["12:0:front_end_supply"]]);
    });

    it("is named where it changes nothing", () => {
        const { unused } = readStored(buildOf([...GEARS, at(60, "medium-electric-pole", 5.5, 1.5)], { additions: {
            entities: { 60: { crafting_speed: 5 }, 1: { ore: ORE }, 12: { front_end_supply: "kept_fed" }, 13: { output_end: "shut" } },
            belts: { 1: { lane_1: { stack_size: 2 } }, 43: { lane_1: { item: IRON, export_rate: 2 }, lane_2: { item: GEAR } } },
        } }));
        expect(unused).toEqual([
            { entity_number: 1, field: "ore" }, { entity_number: 1, field: "stack_size", lane: 1 }, { entity_number: 12, field: "front_end_supply" },
            { entity_number: 13, field: "output_end" }, { entity_number: 43, field: "item", lane: 1 }, { entity_number: 43, field: "export_rate", lane: 1 }, { entity_number: 60, field: "crafting_speed" },
        ]);
    });
});

describe("the additions of joined belts", () => {
    const joined = (belts: NonNullable<LayoutBuild["additions"]>["belts"]) => readStored({ ...EVERYTHING, additions: { ...EVERYTHING.additions, belts: { ...EVERYTHING.additions!.belts, ...belts } } });

    it.each<[string, NonNullable<LayoutBuild["additions"]>["belts"], object]>([
        ["an item", { 54: { lane_1: { item: CABLE } } }, { key: "belt-addition:51:1:item", subject: { label: "Belt 3", entity_number: 51, lane: 1 }, field: "item",
            values: [{ value: IRON, tiles: [51] }, { value: CABLE, tiles: [54] }] }],
        ["a stack size", { 31: { lane_1: { stack_size: 4 } }, 34: { lane_1: { stack_size: 3 } } }, { key: "belt-addition:31:1:stack_size", subject: { label: "Belt 1", entity_number: 31, lane: 1 },
            field: "stack_size", values: [{ value: 4, tiles: [31] }, { value: 3, tiles: [33, 34] }] }],
        ["the direction", { 34: { flow_direction: 4 } }, { key: "belt-addition:31:0:flow_direction", subject: { label: "Belt 1", entity_number: 31 }, field: "flow_direction",
            values: [{ value: 12, tiles: [33] }, { value: 4, tiles: [34] }] }],
    ])("ask for %s that they do not agree on, in place of the import's own question", (_, belts, question) => {
        const { questions, config, unused } = joined(belts);
        expect(questions).toEqual([{ kind: "belt-addition", ...question }]);
        expect({ config, unused }).toEqual({ config: null, unused: [] });
    });

    it("ask nothing for the same value twice", () => {
        const { questions, unused } = joined({ 53: { lane_1: { item: IRON } }, 31: { flow_direction: 12 } });
        expect({ questions, unused }).toEqual({ questions: [], unused: [] });
    });
});

describe("a value that is no build", () => {
    const broken = (change: (build: Raw & { blueprint: { entities: RawEntity[] }; setpoint: Raw; additions: { entities: Record<string, Raw>; belts: Record<string, Raw> } }) => void): unknown => {
        const build = JSON.parse(JSON.stringify(EVERYTHING));
        change(build);
        return build;
    };

    it.each<[string, unknown, string | undefined, string]>([
        ["null", null, undefined, "not a build"],
        ["a list", [], undefined, "not a build"],
        ["format 2", { ...EVERYTHING, format: 2 }, "format", "not a build that is saved as a blueprint"],
        ["format 4", { ...EVERYTHING, format: 4 }, "format", "newer version"],
        ["no blueprint", { ...EVERYTHING, blueprint: undefined }, "blueprint", "does not have the field"],
        ["5.5 copies", broken(build => { build.setpoint.copies = 5.5; }), "setpoint.copies", "smaller last copy is pasted whole as one build"],
        ["0 copies", broken(build => { build.setpoint.copies = 0; }), "setpoint.copies", "whole number"],
        ["a wrong value", broken(build => { build.additions.belts[33].flow_direction = 3; }), "additions.belts.33.flow_direction", "wrong value"],
        ["a row number with no whole number after it", broken(build => { build.numbers = { machines: { 1: Number.MAX_SAFE_INTEGER } }; }), "numbers.machines.1", "wrong value"],
        ["an unknown field", broken(build => { build.additions.belts[33].colour = "red"; }), "additions.belts.33.colour", "does not know"],
        ["an unknown field in an enable control", broken(build => { build.additions.entities[12].enable_control = { mode: "ALWAYS", ranges: [] }; }),
            "additions.entities.12.enable_control.ranges", "does not know"],
        ["an unknown field in the research", broken(build => { build.research = { ...RESEARCH, bonuses: { ...RESEARCH.bonuses, lab_speed: 1 } }; }), "research.bonuses.lab_speed", "does not know"],
        ["an addition for no entity", broken(build => { build.additions.entities[99] = { crafting_speed: 1 }; }), "additions.entities.99", "no entity 99"],
        ["a circuit on no entity", broken(build => { build.circuit_set = { 98: ["recipe"] }; }), "circuit_set.98", "no entity 98"],
        ["a section of no entity", broken(build => { build.section = { entities: [1, 97] }; }), "section.entities.1", "no entity 97"],
        ["a recipe that no circuit sets", broken(build => { build.circuit_set = { 57: ["filters"] }; }), "additions.entities.9.recipe", "The blueprint holds the recipe"],
        ["filters that no circuit sets", broken(build => { build.circuit_set = { 9: ["recipe"], 57: ["requests"] }; }), "additions.entities.57.filters", "The blueprint holds the filters"],
        ["an entity with no position", broken(build => { delete build.blueprint.entities[0].position; }), "blueprint", "cannot be read"],
    ])("is refused with its reason: %s", (_, value, where, reason) => {
        const outcome = readLayoutBuild(value, DATA);
        expect(outcome).toEqual({ kind: "refused", reason: expect.stringContaining(reason), ...(where !== undefined && { path: where }) });
    });

    it("gives the import's own problem for an empty blueprint and for a lab", () => {
        expect(readLayoutBuild(buildOf([]), DATA)).toEqual({ kind: "problem", problem: "no-entities" });
        expect(readLayoutBuild(buildOf([at(1, "lab", 1.5, 1.5)]), DATA)).toEqual({ kind: "problem", problem: "labs" });
    });
});

describe("the build of a paste", () => {
    it("keeps all that the game or a mod wrote in the blueprint, but for the circuits", () => {
        const rest = { label: "Kept", description: "text", icons: [{ index: 1, signal: { name: "iron-gear-wheel" } }], tiles: [{ name: "concrete", position: { x: 0, y: 0 } }], mod_field: { deep: [1, null] } };
        const lamp = at(62, "mod-lamp", 6.5, 1.5, { tags: { note: "x" }, unread: true });
        const text = encode(blueprintOf([...GEARS, { ...lamp, control_behavior: { use_colors: true } }, at(63, "constant-combinator", 20.5, 1.5)], { ...rest, wires: [[62, 1, 63, 1], [62, 5, 1, 5]] }));
        const { build, inputs } = settle(text);
        const stored = saved(text, inputs, build);
        expect(JSON.parse(JSON.stringify(stored)).blueprint).toEqual({ ...blueprintOf([...GEARS, lamp], rest), wires: [[62, 5, 1, 5]] });
        expect(readStored(stored).build.ignored).toEqual([{ name: "mod-lamp", count: 1 }]);
    });

    it("takes the typed values and the setpoint, and leaves out an answer that the import did not use", () => {
        const text = encode(blueprintOf(GEARS));
        const inputs = { research: RESEARCH, answers: { "lane-export:31:2": "3", "lane-supply:31:1": "4", "lane-sharing:31": "shared", "drill-ore:1": ORE, "lane-item:41:2": IRON }, setpoint: { item: GEAR, copies: 1 } };
        const stored = saved(text, inputs, importOf(text, inputs), { name: "Mine", counts: "made", machines: { 1: { crafting_speed: 9 }, 12: { crafting_speed: 9 } } });
        expect(stored).toMatchObject({ format: 3, name: "Mine", setpoint: { item: GEAR, items_per_second: 10, copies: 1, counts: "made" } });
        expect(stored.additions).toEqual({ entities: { 1: { crafting_speed: 9 } } });
        expect(readStored(stored).config!.machines[0].crafting_speed).toBe(9);
    });

    /** The mock of circuit-recipe.test.ts: the wire of combinator 40 sets the recipe of foundry 1, which stores none */
    function wiredFoundries(): Raw {
        const { blueprint } = JSON.parse(fs.readFileSync(path.join(__dirname, "../import/fixtures/circuit-recipe/two-foundries.json"), "utf8")) as { blueprint: Raw & { entities: RawEntity[] } };
        return { ...blueprint, entities: blueprint.entities.map(({ recipe, ...entity }) => entity.entity_number === 1 ? entity : { ...entity, recipe }), wires: [[40, 1, 1, 1]] };
    }
    const filtered = (more: Raw = {}) => blueprintOf(GEARS.map(entity => entity.entity_number === 12
        ? { ...entity, control_behavior: { circuit_set_filters: true }, use_filters: true, filters: [{ index: 1, name: "iron-plate" }] } : entity), more);
    const requester = blueprintOf([...GEARS.filter(({ entity_number }) => entity_number < 31 || entity_number > 34), at(63, "constant-combinator", 20.5, 1.5),
        at(30, "requester-chest", 1.5, -1.5, { request_filters: { sections: [{ index: 1, filters: [{ index: 1, name: "iron-plate", count: 50 }] }] }, control_behavior: { set_requests: true } })],
    { wires: [[30, 1, 63, 1]] });

    /** A foundry that a pump supplies with molten iron from another one */
    const pumped = blueprintOf([
        at(10, "foundry", 0.5, 0.5, { recipe: "iron-ore-melting" }), at(20, "pipe", -0.5, -2.5), at(26, "pipe", -0.5, -5.5), at(30, "foundry", 0.5, -8.5, { recipe: "casting-iron" }),
        at(25, "pump", -0.5, -4, { direction: 0, control_behavior: { circuit_enabled: true } }), at(63, "constant-combinator", 20.5, 1.5),
    ], { wires: [[25, 1, 63, 1]] });
    const plates = (index: number) => ({ index, name: "iron-plate", quality: "normal", comparator: "=" });
    /** An editor loader that would put iron plates on both lanes, but for its circuit condition */
    const loader = blueprintOf([...CIRCUITS.map(entity => entity.entity_number === 9 ? { ...entity, recipe: "electronic-circuit" } : entity), at(64, "ee-infinity-loader", 8.5, -1.5, { direction: 4, type: "output", filter_mode: "whitelist", filters: [plates(1), plates(2)], control_behavior: { circuit_enabled: true } })]);

    /** The rows, and what the page shows for the circuits */
    const shownOf = (build: ImportBuild) => ({ ...takenOf(build), recipes: build.circuit_recipe_choices, blockers: build.requester_blockers,
        filters: build.entities.flatMap(({ entity_number, circuit_filters }) => circuit_filters === undefined ? [] : [[entity_number, circuit_filters]]) });

    it.each<[string, Raw, Partial<ImportInputs>, LayoutBuild["circuit_set"]]>([
        ["a recipe that the user chose", wiredFoundries(), { circuit_recipes: { 1: recipeRef("casting-steel") } }, { 1: ["recipe"] }],
        ["a recipe that is not chosen yet", wiredFoundries(), {}, { 1: ["recipe"] }],
        ["filters", filtered(), {}, { 12: ["filters"] }],
        ["filters that the user edited", filtered(), { inserterFilters: { 12: [] } }, { 12: ["filters"] }],
        ["the requests of a chest", requester, {}, { 30: ["requests"] }],
        ["the enable condition of a pump", pumped, {}, { 25: ["enabled"] }],
        ["the enable condition of an editor loader", loader, {}, { 64: ["enabled"] }],
    ])("gives the rows of the paste where a circuit sets %s", (_, blueprint, change, circuit_set) => {
        const text = encode(blueprint);
        const { build, inputs } = settle(text, change);
        const stored = saved(text, inputs, build);
        // without its circuit the build would be another one
        expect(shownOf(readStored({ ...stored, circuit_set: {}, additions: undefined }).build)).not.toEqual(shownOf(build));
        expect(stored.circuit_set).toEqual(circuit_set);
        const read = readStored(stored);
        expect(shownOf(read.build)).toEqual(shownOf(build));
        expect(read.unused).toEqual([]);
    });
});

it("gives what each beacon reaches, and the line and the row of each belt piece", () => {
    const idle = [at(81, "turbo-transport-belt", 30.5, 1.5, { direction: 4 }), at(80, "turbo-transport-belt", 31.5, 1.5, { direction: 4 }), at(82, "turbo-splitter", 32.5, 2, { direction: 4 })];
    const { beacons, belt_tiles, numbers } = readStored(buildOf([...GEARS, ...idle, at(90, "beacon", 6.5, 1.5), at(91, "beacon", 60.5, 1.5)]));
    // a beacon has 3 by 3 tiles and reaches 3 tiles on each side: x 2 to 11, y -3 to 6
    expect(beacons).toEqual([
        { entity_number: 90, position: { x: 6.5, y: 1.5 }, reaches: [1, 34, 44] },
        { entity_number: 91, position: { x: 60.5, y: 1.5 }, reaches: [] },
    ]);
    expect(belt_tiles).toEqual([
        ...[31, 32, 33, 34].map(entity_number => ({ entity_number, line: 31, belt: numbers.belts[31] })),
        ...[41, 42, 43, 44].map(entity_number => ({ entity_number, line: 41, belt: numbers.belts[41] })),
        { entity_number: 80, line: 80, belt: null }, { entity_number: 81, line: 80, belt: null }, { entity_number: 82, line: 82, belt: null },
    ]);
});
