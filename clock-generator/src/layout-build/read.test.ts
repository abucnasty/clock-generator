// A saved build is read: what the user added is on its rows, and what changes nothing is named.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { arm, at, buildOf, readStored, saved, settle, type CaseBuild } from "../../tests/import/layout-builds";
import { CABLE, CIRCUITS, GEAR, GEARS, IRON, ORE, outputAt, ROCKET, STICKS, STORES } from "../../tests/import/made-builds";
import { ConfigSchema } from "../config/schema";
import { createEntityRegistryFromConfig } from "../crafting/sequence/config-registry";
import { itemRef, recipeRef } from "../data/item-ref";
const unusedOf = (read: { stated: readonly { entity_number: number; field: string; state: string; lane?: 1 | 2 }[] }) => read.stated.filter(e => e.state === "unused" && e.field !== "override_stack_size").map(e => ({ entity_number: e.entity_number, field: e.field, ...("lane" in e && e.lane !== undefined && { lane: e.lane }) }));

const BURNER = [at(130, "stone-furnace", 30.5, -9.5), arm(131, 30.5, -11.5), at(132, "infinity-chest", 30.5, -12.5, { infinity_settings: { filters: [{ index: 1, name: "iron-ore", quality: "normal", count: 50, mode: "exactly" }] } })];

const EVERYTHING = buildOf([...GEARS, ...CIRCUITS, ...ROCKET, ...STORES, ...outputAt(50, 103), ...STICKS, ...BURNER], {
    name: "Gears",
    setpoint: { item: GEAR, items_per_second: { numerator: 20, denominator: 3 }, copies: 2, copy_offset: { x: 0, y: 20 }, counts: "made" },
    advanced: { terminal_swing_count: 2, search_for_fewer_wake_ups: true, judged_start: "cold" },
    additions: {
        entities: {
            1: { crafting_speed: 5, productivity: 40 },
            130: { fuel: itemRef("coal"), energy_consumption_bonus: 80 },
            9: { recipe: recipeRef("electronic-circuit") },
            12: { enable_control: { mode: "ALWAYS" as never } },
            125: { front_end_supply: "moving" },
            109: { output_end: "shut" },
            57: { filters: [itemRef("electronic-circuit")] },
            20: { ore: ORE, speed_bonus: 1.5, productivity: 30, enable_control: { mode: "AUTO" as never } },
            24: { contents: [{ slot: 1, item: ORE, count: 10 }] },
            26: { crafting_speed: 2, productivity: 10, contents: [{ item: ORE, count: 10 }], remove_cargo: false },
        },
        belts: {
            33: { flow_direction: 12, lane_1: { supply_rate: 12, lane_end: "infinite", sharing: "per_copy", stack_size: 3 }, lane_2: { sharing: "shared" } },
            42: { lane_1: { sharing: "shared" }, lane_2: { export_rate: 2, sharing: "shared" } },
            106: { lane_1: { sharing: "shared" }, lane_2: { sharing: "shared" } },
            51: { lane_1: { item: IRON, sharing: "shared" }, lane_2: { item: CABLE, sharing: "shared" } },
            121: { lane_1: { sharing: "shared" }, lane_2: { sharing: "shared" } },
        },
    },
    circuit_set: { 9: ["recipe"], 57: ["filters"] },
    section: { entities: [1, 70, 103], product: GEAR },
});

describe("what the user added", () => {
    it("is all in the configuration, which the schema accepts", () => {
        const read = readStored(EVERYTHING);
        expect(read.status).toBe("ready");
        if (read.status !== "ready") throw new Error("expected ready");
        const { build, config, questions, numbers } = read;
        const unused = unusedOf(read);
        expect({ unused, questions }).toEqual({ unused: [], questions: [] });
        // the gears are the chosen section, and the other units are in the whole blueprint only
        const all = build.whole!;
        expect(build.selection).toMatchObject({ units: [1, 70, 103] });
        expect(config.machines).toEqual(all.machines.filter(({ recipe }) => recipe.name === "iron-gear-wheel"));
        const row = <Row extends { id?: number }>(rows: readonly Row[], list: keyof typeof numbers, entity: number) => rows.find(({ id }) => id === numbers[list][entity]);
        expect(config.setpoint).toEqual(EVERYTHING.setpoint);
        expect(config.overrides).toEqual(EVERYTHING.advanced);
        expect(row(all.machines, "machines", 1)).toMatchObject({ crafting_speed: 5, productivity: 40 });
        expect(row(all.machines, "machines", 130)).toMatchObject({ fuel: itemRef("coal"), energy_consumption_bonus: 80 });
        expect(row(all.machines, "machines", 9)).toMatchObject({ recipe: recipeRef("electronic-circuit") });
        expect(row(all.inserters, "inserters", 12)).toMatchObject({ overrides: { enable_control: { mode: "ALWAYS" } } });
        expect(row(all.inserters, "inserters", 125)).toMatchObject({ source: { pickup_layout: "front-straight-end", front_end_supply: "moving" } });
        expect(row(all.inserters, "inserters", 57)).toMatchObject({ filters: [itemRef("electronic-circuit")] });
        expect(row(all.drills, "drills", 20)).toMatchObject({ mined_item_name: ORE, speed_bonus: 1.5, productivity: 30, overrides: { enable_control: { mode: "AUTO" } } });
        expect(row(all.chests, "chests", 24)).toMatchObject({ contents: [{ slot: 1, item: ORE, count: 10 }] });
        expect(row(all.chests, "chests", 26)).toMatchObject({ crafting_speed: 2, productivity: 10, contents: [{ item: ORE, count: 10 }] });
        expect(row(all.chests, "chests", 26)).not.toHaveProperty("remove_cargo");
        expect(row(all.belts, "belts", 33)).toMatchObject({ flow_direction: 12, lanes: [{ supply_rate: 12, lane_end: { kind: "infinite" }, sharing: "per_copy", stack_size: 3 }, { sharing: "shared" }] });
        expect(row(all.belts, "belts", 42)).toMatchObject({ strategy: "export", lanes: [{}, { consumption_per_second: 2, sharing: "shared" }] });
        expect(row(all.belts, "belts", 51)!.lanes.map(({ ingredient, sharing }) => [ingredient, sharing])).toEqual([[IRON, "shared"], [CABLE, "shared"]]);
        expect(build.output_lines).toMatchObject({ lines: expect.arrayContaining([expect.objectContaining({ id: "109/2", end: "shut" })]) });
        // the settings that the blueprint holds
        expect(row(all.machines, "machines", 70)).toMatchObject({ quality: "rare", recipe: recipeRef("iron-gear-wheel") });
        expect(build.speeds).toBeDefined();
        expect(row(all.inserters, "inserters", 72)).toMatchObject({ stack_size: 5 });
        expect(row(all.inserters, "inserters", 74)).toMatchObject({ prototype: "fast-inserter", quality: "epic", filters: [IRON] });
        expect(row(all.chests, "chests", 73)).toMatchObject({ type: "infinity-chest", remove_unfiltered_items: true });
        expect(row(all.chests, "chests", 76)).toMatchObject({ type: "buffer-chest", storage_size: 5 });
        expect(ConfigSchema.safeParse(config).error).toBeUndefined();
    });

    it("gives each lane its own sharing before the entrances of the lane are calculated", () => {
        const under = [...GEARS, at(35, "turbo-underground-belt", 3.5, -1.5, { direction: 4, type: "input" }), at(36, "turbo-underground-belt", 6.5, -1.5, { direction: 4, type: "output" })];
        const lanesOf = (one: "shared" | "per_copy", two: "shared" | "per_copy") => {
            const read = readStored(buildOf(under, { setpoint: { item: GEAR, items_per_second: 10, copies: 2 },
                additions: { belts: { 31: { lane_1: { sharing: one }, lane_2: { sharing: two } }, 41: { lane_1: { sharing: "shared" }, lane_2: { sharing: "shared" } } } } }));
            const { build, questions } = read;
            const unused = unusedOf(read);
            expect({ questions, unused }).toEqual({ questions: [], unused: [] });
            return build.belts[0].lanes.map(({ sharing, underground_entrances }) => [sharing, underground_entrances]);
        };
        expect(lanesOf("shared", "shared")).toEqual([["shared", [2]], ["shared", [2]]]);
        expect(lanesOf("per_copy", "shared")).toEqual([["per_copy", undefined], ["shared", [2]]]);
        expect(lanesOf("shared", "per_copy")).toEqual([["shared", [2]], ["per_copy", undefined]]);

        // one lane says nothing about the other
        const { questions, build } = readStored(buildOf(under, { setpoint: { item: GEAR, items_per_second: 10, copies: 2 }, additions: { belts: { 31: { lane_2: { sharing: "per_copy" } } } } }));
        expect(questions.map(({ key }) => key)).toContain("lane-sharing:31");
        expect(build.belts[0].lanes.map(({ sharing }) => sharing)).toEqual([undefined, "per_copy"]);
    });

    it("reads a section that has one product by the setpoint's item, also where it names the product", () => {
        const section = (product: object) => readStored(buildOf([...GEARS, ...outputAt(50, 103)], {
            setpoint: { item: GEAR, items_per_second: 10, copies: 1 }, section: { entities: [103], ...product }, additions: { entities: { 109: { output_end: "shut" } } } }));
        const with_product = section({ product: GEAR });
        const without_product = section({});
        expect(unusedOf(with_product)).toEqual([]);
        expect(with_product.status).toBe("ready");
        expect(without_product.status).toBe("ready");
        if (with_product.status === "ready" && without_product.status === "ready") expect(with_product.config).toEqual(without_product.config);
        expect(with_product.build.output_lines).toMatchObject({ lines: expect.arrayContaining([expect.objectContaining({ id: "109/2", end: "shut" })]) });
    });

    it("narrows a section that makes two products to the chosen one", () => {
        const circuits = CIRCUITS.map(entity => entity.entity_number === 9 ? { ...entity, recipe: "electronic-circuit" } : entity);
        const read = readStored(buildOf([...GEARS, ...circuits, ...outputAt(50, 103)], { setpoint: { item: GEAR, items_per_second: 10, copies: 1 },
            section: { entities: [1, 9], product: GEAR }, additions: { belts: { 51: { lane_1: { item: IRON }, lane_2: { item: CABLE } } } } }));
        expect(read.build.selection).toMatchObject({ product: GEAR, units: [1] });
        expect(read.status).toBe("ready");
        if (read.status === "ready") expect(read.config.machines.map(({ recipe }) => recipe.name)).toEqual(["iron-gear-wheel"]);
    });

    it("replaces the item that the import finds on a lane, also with nothing", () => {
        const itemsOf = (lane_1: { item: typeof IRON | null; supply_rate?: number }) => {
            const read = readStored(buildOf(GEARS, { additions: { belts: { 31: { lane_1, lane_2: { item: IRON } } } } }));
            return { items: read.build.belts[0].lanes.map(({ ingredient }) => ingredient), unused: unusedOf(read) };
        };
        expect(readStored(buildOf(GEARS)).build.belts[0].lanes.map(({ ingredient }) => ingredient)).toEqual([IRON, IRON]);
        expect(itemsOf({ item: null })).toEqual({ items: [null, IRON], unused: [] });
        expect(itemsOf({ item: ORE })).toEqual({ items: [ORE, IRON], unused: [] });
        expect(itemsOf({ item: null, supply_rate: 3 })).toEqual({ items: [null, IRON], unused: [{ entity_number: 31, field: "supply_rate", lane: 1 }] });
    });

    it("names drills in the configuration only where the build has some, as the form does", () => {
        const gears = readStored(buildOf(GEARS, { setpoint: { item: GEAR, items_per_second: 10, copies: 1 } }));
        const everything = readStored(EVERYTHING);
        expect(gears.status).toBe("ready");
        expect(everything.status).toBe("ready");
        if (gears.status === "ready") expect(gears.config).not.toHaveProperty("drills");
        if (everything.status === "ready") expect(everything.config).toHaveProperty("drills");
    });

    it("gives no configuration while a circuit's recipe is not chosen", () => {
        const read = readStored(buildOf([...GEARS, at(9, "assembling-machine-3", 11.5, 1.5)], { setpoint: { item: GEAR, items_per_second: 10, copies: 1 }, circuit_set: { 9: ["recipe"] } }));
        expect(read.build.missing_circuit_recipes).toEqual([9]);
        expect({ questions: read.questions, status: read.status }).toEqual({ questions: [], status: "partial" });
        if (read.status === "partial") expect(read.missing).toEqual([{ kind: "missing-circuit-recipe", entity_number: 9 }]);
    });

    it("answers how an output line ends, and gives no supply length to a lane that each copy has to itself", () => {
        const read = readStored(buildOf(outputAt(0, 3), { additions: { entities: { 9: { output_end: "shut" } } } }));
        const { build } = read;
        const unused = unusedOf(read);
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
        const read = readStored(buildOf([...GEARS, ...PIPES], {
            setpoint: { item: itemRef("sulfur"), items_per_second: 1, copies: 1 }, section: { entities: [70] }, additions: { entities: { 70: { crafting_speed: 7, productivity: 11 }, 1: { crafting_speed: 5 } } },
        }));
        expect(read.build.selection?.units).toEqual([70]);
        expect(read.build.machines).toMatchObject([{ crafting_speed: 7 }]);
        expect(read.status).toBe("ready");
        if (read.status === "ready") expect(read.config.fluid_topology!.machines).toMatchObject([{ crafting_speed: 7, productivity: 11 }]);
        expect(read.build.whole!.machines).toMatchObject([{ crafting_speed: 5 }, { crafting_speed: 7 }]);
    });

    it("puts a front-end supply only on a pickup at the end of a straight belt", () => {
        const suppliesOf = (entities: NonNullable<CaseBuild["additions"]>["entities"]) => {
            const read = readStored(buildOf(STICKS, { additions: { entities } }));
            const { build } = read;
            const supplies = build.inserters.map(({ source }) => "front_end_supply" in source ? source.front_end_supply : undefined);
            return { supplies, unused: unusedOf(read), assumed: build.notes.filter(({ code }) => code === "default:front-end-supply").map(({ entity_number }) => entity_number) };
        };
        expect(suppliesOf({})).toEqual({ supplies: ["kept_fed", undefined], unused: [], assumed: [125] });
        // what the user states is not assumed, whether or not it is what the import assumes
        expect(suppliesOf({ 125: { front_end_supply: "moving" }, 126: { front_end_supply: "moving" } }))
            .toEqual({ supplies: ["moving", undefined], unused: [{ entity_number: 126, field: "front_end_supply" }], assumed: [] });
        expect(suppliesOf({ 125: { front_end_supply: "kept_fed" } })).toEqual({ supplies: ["kept_fed", undefined], unused: [], assumed: [] });
    });

    it("sets whether the cargo of a rocket silo is taken out, over what the import found", () => {
        const siloOf = (entities: typeof ROCKET, addition?: boolean) => {
            const read = readStored(buildOf(entities, { additions: { entities: { 20: { ore: ORE }, 26: addition === undefined ? {} : { remove_cargo: addition } } } }));
            const { build } = read;
            const unused = unusedOf(read);
            expect(unused).toEqual([]);
            const { remove_cargo } = build.chests.find(({ type }) => type === "rocket-silo") as { remove_cargo?: boolean };
            return remove_cargo;
        };
        // a drill that drops into the silo too: the import then leaves the cargo in it
        const drilled = [...ROCKET, at(28, "electric-mining-drill", 27.5, 0.5, { direction: 8 })];
        const drilledOf = (addition?: boolean) => {
            const { build } = readStored(buildOf(drilled, { additions: { entities: { 20: { ore: ORE }, 28: { ore: ORE }, 26: addition === undefined ? {} : { remove_cargo: addition } } } }));
            const silo = build.chests.find(({ type }) => type === "rocket-silo")!;
            return "remove_cargo" in silo ? silo.remove_cargo : "no field";
        };
        expect([undefined, true, false].map(value => siloOf(ROCKET, value))).toEqual([true, true, undefined]);
        expect([undefined, true, false].map(drilledOf)).toEqual(["no field", true, "no field"]);
    });

    it("is named where it changes nothing", () => {
        const read = readStored(buildOf(GEARS, { setpoint: { item: GEAR, items_per_second: 1, copies: 1 }, additions: { entities: { 1: { fuel: itemRef("coal"), energy_consumption_bonus: 50 }, 12: { front_end_supply: "kept_fed" } }, belts: { 43: { lane_1: { export_rate: 2 }, lane_2: { item: GEAR } } } } }));
        expect(read.status).toBe("ready");
        expect(read.build.machines[0]).not.toHaveProperty("fuel");
        expect(read.build.machines[0]).not.toHaveProperty("energy_consumption_bonus");
        expect(unusedOf(read)).toEqual([{ entity_number: 1, field: "energy_consumption_bonus" }, { entity_number: 1, field: "fuel" }, { entity_number: 12, field: "front_end_supply" }, { entity_number: 43, field: "export_rate", lane: 1 }]);
    });
});

describe("the additions of joined belts", () => {
    const joined = (belts: NonNullable<CaseBuild["additions"]>["belts"]) => readStored({ ...EVERYTHING, additions: { ...EVERYTHING.additions, belts: { ...EVERYTHING.additions!.belts, ...belts } } });

    it.each<[string, NonNullable<CaseBuild["additions"]>["belts"], object]>([
        ["an item", { 54: { lane_1: { item: CABLE } } }, { key: "belt-addition:51:1:item", subject: { label: "Belt 3", entity_number: 51, lane: 1 }, field: "item",
            values: [{ value: IRON, tiles: [51] }, { value: CABLE, tiles: [54] }] }],
        ["a stack size", { 31: { lane_1: { stack_size: 4 } }, 34: { lane_1: { stack_size: 3 } } }, { key: "belt-addition:31:1:stack_size", subject: { label: "Belt 1", entity_number: 31, lane: 1 },
            field: "stack_size", values: [{ value: 4, tiles: [31] }, { value: 3, tiles: [33, 34] }] }],
        ["the direction", { 34: { flow_direction: 4 } }, { key: "belt-addition:31:0:flow_direction", subject: { label: "Belt 1", entity_number: 31 }, field: "flow_direction",
            values: [{ value: 12, tiles: [33] }, { value: 4, tiles: [34] }] }],
    ])("ask for %s that they do not agree on, in place of the import's own question", (_, belts, question) => {
        const read = joined(belts);
        expect(read.questions).toEqual([{ kind: "belt-addition", ...question }]);
        expect({ status: read.status, unused: unusedOf(read) }).toEqual({ status: "partial", unused: [] });
        if (read.status === "partial") expect(read.missing).toContainEqual(expect.objectContaining({ kind: "belt-conflict", key: (question as { key: string }).key }));
    });

    it("are asked by the number of the belt's row, as is the sharing", () => {
        const numbers = { belts: { ...Object.fromEntries([31, 32, 33, 34].map(piece => [piece, 2])), ...Object.fromEntries([41, 42, 43, 44].map(piece => [piece, 1])) } };
        const { questions, build } = readStored(buildOf(GEARS, { numbers, setpoint: { item: GEAR, items_per_second: 10, copies: 2 }, additions: { belts: { 31: { flow_direction: 4 }, 34: { flow_direction: 12 } } } }));
        expect(questions.map(({ key, subject }) => [key, subject.label])).toEqual([["lane-sharing:31", "Belt 2"], ["lane-sharing:41", "Belt 1"], ["belt-addition:31:0:flow_direction", "Belt 2"]]);
        expect(build.belts.map(({ id, lanes }) => [id, lanes[1].ingredient])).toEqual([[2, IRON], [1, GEAR]]);
    });

    it("ask nothing for the same value twice", () => {
        const read = joined({ 53: { lane_1: { item: IRON } }, 31: { flow_direction: 12 } });
        const { questions } = read;
        const unused = unusedOf(read);
        expect({ questions, unused }).toEqual({ questions: [], unused: [] });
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
    expect(belt_tiles.map(({ lanes: _lanes, ...tile }) => tile)).toEqual([
        ...[31, 32, 33, 34].map(entity_number => ({ entity_number, line: 31, belt: numbers.belts[31] })),
        ...[41, 42, 43, 44].map(entity_number => ({ entity_number, line: 41, belt: numbers.belts[41] })),
        { entity_number: 80, line: 80, belt: null }, { entity_number: 81, line: 80, belt: null }, { entity_number: 82, line: 82, belt: null },
    ]);
});

it("leaves empty starting contents off a rocket silo's configuration while keeping the statement on the build, and refuses non-empty silo contents", () => {
    const siloBuild = (contents?: { item: typeof GEAR; count: number }[]) => buildOf([
        at(1, "infinity-chest", 1.5, -2.5, { infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: "iron-plate", quality: "normal", count: 100, mode: "at-least" }] } }),
        at(2, "stack-inserter", 1.5, -1.5, { direction: 0 }),
        at(3, "assembling-machine-3", 1.5, 0.5, { recipe: "iron-gear-wheel" }),
        at(4, "stack-inserter", 1.5, 2.5, { direction: 0 }),
        at(5, "rocket-silo", 1.5, 7.5),
    ], {
        setpoint: { item: GEAR, items_per_second: 1, copies: 1 },
        ...(contents !== undefined && { additions: { entities: { 5: { contents } } } }),
    });

    const empty_read = readStored(siloBuild([]));
    expect(unusedOf(empty_read)).toEqual([]);
    expect(empty_read.status).toBe("ready");
    if (empty_read.status !== "ready") throw new Error("expected ready");
    const import_silo = empty_read.build.chests.find(({ type }) => type === "rocket-silo");
    expect(import_silo).toMatchObject({ type: "rocket-silo", contents: [] });
    const config_silo = empty_read.config.chests?.find(({ type }) => type === "rocket-silo");
    expect(config_silo).toBeDefined();
    expect(config_silo).not.toHaveProperty("contents");
    expect(() => createEntityRegistryFromConfig(ConfigSchema.parse(empty_read.config))).not.toThrow();

    const items_read = readStored(siloBuild([{ item: GEAR, count: 5 }]));
    expect(items_read.status).toBe("ready");
    if (items_read.status !== "ready") throw new Error("expected ready");
    const config_silo_with_items = items_read.config.chests?.find(({ type }) => type === "rocket-silo");
    expect(config_silo_with_items).toMatchObject({ type: "rocket-silo", contents: [{ item: GEAR, count: 5 }] });
    expect(() => createEntityRegistryFromConfig(ConfigSchema.parse(items_read.config))).toThrow(/must start empty/);
});

it("lists chests filled by an input loader in loader_fed_chests and empty taken requester chests in unsupplied_requesters", () => {
    const read = readStored(buildOf([
        at(1, "turbo-transport-belt", -1.5, 0.5, { direction: 4 }),
        at(2, "turbo-loader", 0, 0.5, { direction: 4, type: "input" }),
        at(3, "steel-chest", 1.5, 0.5),
        at(4, "stack-inserter", 1.5, 1.5, { direction: 0 }),
        at(5, "assembling-machine-3", 1.5, 3.5, { recipe: "iron-gear-wheel" }),
        at(10, "requester-chest", 12.5, 0.5),
        at(11, "stack-inserter", 12.5, 1.5, { direction: 0 }),
        at(12, "assembling-machine-3", 12.5, 3.5, { recipe: "iron-gear-wheel" }),
    ]));
    expect(read.loader_fed_chests).toEqual([3]);
    expect(read.unsupplied_requesters).toEqual([10]);
});
