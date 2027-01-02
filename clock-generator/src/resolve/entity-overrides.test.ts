// Stated inserter controls, front-end supply, vehicle/silo contents, and rocket silo speed, productivity and cargo removal
// count before they are used, stay saved when unused, and restore the base when cleared.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { arm, at, belts, blueprintOf, encode, importOf } from "../../tests/import/layout-builds";
import { GEAR, GEARS, IRON, ORE, ROCKET, STICKS } from "../../tests/import/made-builds";
import { setBeltAdditions, setEntityAdditions } from "../build/edits/additions";
import type { StoredBuild } from "../build/build";
import { chestAsModelled } from "../config/modelled-chest";
import { outsideSupplyOf } from "../config/outside-supply";
import { ConfigSchema } from "../config/schema";
import { fuelReachesMachine, machineFuelOf } from "../config/supplied-fuel";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { RocketSiloChest } from "../entities/chest/rocket-silo-chest";
import { FactorioDataService } from "../data/factorio-data-service";
import type { ImportInputs } from "../import/outcome";
import type { LayoutBuildRead } from "../layout-build/read";
import { editDataOf } from "../stored-build/edit-data";
import { storedBuildOfPaste } from "../stored-build/of-paste";
import { readStoredBuild } from "../stored-build/read";
const unusedOf = (read: { stated: readonly { entity_number: number; field: string; state: string; lane?: 1 | 2 }[] }) => read.stated.filter(e => e.state === "unused" && e.field !== "override_stack_size").map(e => ({ entity_number: e.entity_number, field: e.field, ...("lane" in e && e.lane !== undefined && { lane: e.lane }) }));

const ENGINE = path.resolve(__dirname, "../..");
const json = <T>(rel: string): T => JSON.parse(fs.readFileSync(path.join(ENGINE, rel), "utf8")) as T;
const textOf = (rel: string) => fs.readFileSync(path.join(ENGINE, rel), "utf8").trim();
const DATA = json<FactorioData>("resources/data-filtered.json");
const EDIT_DATA = editDataOf(DATA);
const ALL_RESEARCH = json<ImportInputs["research"]>("src/import/fixtures/parts/all-research.json");

const COAL = itemRef("coal");
const WOOD = itemRef("wood");
const ROCKET_FUEL = itemRef("rocket-fuel");
const PLATE = itemRef("iron-plate");

function readOf(build: StoredBuild): LayoutBuildRead {
    const outcome = readStoredBuild(structuredClone(build), DATA);
    if (outcome.kind !== "read") throw new Error("reason" in outcome ? outcome.reason : outcome.problem);
    return outcome;
}

const configOf = (read: LayoutBuildRead) => {
    if (read.status !== "ready") throw new Error(`expected ready build, got partial: ${read.missing.map(m => m.kind).join(", ")}`);
    return read.config;
};

/** Config assembled from a partial read whose only blocker is an unsourced container. */
const unsourcedConfigOf = (read: LayoutBuildRead, entity_number: number, reason?: "empty-silo") => {
    const expected = { entity_number, kind: "sourced" as const, ...(reason !== undefined && { reason }) };
    expect(read.status).toBe("partial");
    expect(read.build.unsourced_chests).toEqual([expected]);
    if (read.status === "partial") {
        expect(read.missing).toEqual([{ kind: "unsourced-chest", chest: expected }]);
    }
    return ConfigSchema.parse({
        setpoint: { item: PLATE, items_per_second: 1, copies: 1 },
        machines: read.build.machines,
        belts: read.build.belts,
        chests: read.build.chests,
        inserters: read.build.inserters,
        ...(read.build.drills.length > 0 && { drills: { configs: read.build.drills } }),
    });
};

const outcomeOf = (read: LayoutBuildRead) => ({
    build: read.build,
    questions: read.questions,
    status: read.status,
    config: read.status === "ready" ? read.config : null,
});

function savedBlueprinted(entities: Parameters<typeof blueprintOf>[0], extra: { setpoint?: Partial<StoredBuild["setpoint"]>; research?: ImportInputs["research"]; answers?: ImportInputs["answers"] } = {}): StoredBuild {
    const text = encode(blueprintOf(entities));
    const research = extra.research ?? ALL_RESEARCH;
    const answers = extra.answers ?? {};
    const inputs: ImportInputs = { research, answers, setpoint: { item: extra.setpoint?.item ?? null, copies: extra.setpoint?.copies ?? 1 } };
    const stored = storedBuildOfPaste(text, inputs, importOf(text, inputs), DATA, { items_per_second: extra.setpoint?.items_per_second ?? 1 });
    if ("kind" in stored) throw new Error(stored.problem);
    return stored;
}

function savedSample(rel: string, answers_rel: string): StoredBuild {
    const text = textOf(`resources/config-samples/${rel}`);
    const saved_answers = json<ImportInputs & { setpoint: { item: ReturnType<typeof itemRef> | null; copies: number; items_per_second: number } }>(`resources/config-samples/${answers_rel}`);
    const stored = storedBuildOfPaste(text, saved_answers, importOf(text, saved_answers), DATA, { items_per_second: saved_answers.setpoint.items_per_second });
    if ("kind" in stored) throw new Error(stored.problem);
    return stored;
}

function edit(stored: StoredBuild, entity_number: number, patch: Parameters<typeof setEntityAdditions>[1]): StoredBuild {
    const outcome = setEntityAdditions([entity_number], patch)(stored, EDIT_DATA);
    if (outcome.kind !== "edited") throw new Error(outcome.reason);
    return outcome.build;
}

function editBelt(stored: StoredBuild, entity_number: number, patch: Parameters<typeof setBeltAdditions>[1]): StoredBuild {
    const outcome = setBeltAdditions(entity_number, patch)(stored, EDIT_DATA);
    if (outcome.kind !== "edited") throw new Error(outcome.reason);
    return outcome.build;
}

const siloOf = (read: LayoutBuildRead) => read.build.chests.find((chest): chest is Extract<typeof chest, { type: "rocket-silo" }> => chest.type === "rocket-silo")!;

const chestByNumber = (read: LayoutBuildRead, entity_number: number) => {
    const row = read.build.entities.find(entity => entity.entity_number === entity_number)?.row;
    return row?.list === "chests" ? read.build.chests.find(chest => chest.id === row.id) : undefined;
};

const inserterByNumber = (read: LayoutBuildRead, entity_number: number) => {
    const row = read.build.entities.find(entity => entity.entity_number === entity_number)?.row;
    return row?.list === "inserters" ? read.build.inserters.find(inserter => inserter.id === row.id) : undefined;
};

const machineByNumber = (read: LayoutBuildRead, entity_number: number) => {
    const row = read.build.entities.find(entity => entity.entity_number === entity_number)?.row;
    return row?.list === "machines" ? read.build.machines.find(machine => machine.id === row.id) : undefined;
};

const stock = (entity_number: number, x: number, y: number, item: string) => at(entity_number, "infinity-chest", x, y, {
    infinity_settings: { filters: [{ index: 1, name: item, quality: "normal", count: 100, mode: "at-least" }] },
});

const whitelist = (name: string) => ({
    use_filters: true, filter_mode: "whitelist",
    filters: [{ index: 1, name, quality: "normal", comparator: "=" }],
});

describe("inserter enable_control and front_end_supply count before they are used", () => {
    it("removes a CLOCKED feeder from outside supply, keeps ALWAYS as outside supply, and restores on clear", () => {
        // Infinity chest -> inserter 10 -> belt -> inserter 11 -> assembler 1 (iron-gear-wheel) -> inserter 12 -> steel-chest
        const entities = [
            stock(20, -1.5, -1.5, "iron-plate"),
            at(10, "stack-inserter", -0.5, -1.5, { direction: 12, quality: "legendary" }),
            ...belts(31, 4, 0.5, -1.5),
            at(1, "assembling-machine-3", 2.5, 1.5, { recipe: "iron-gear-wheel" }),
            arm(11, 2.5, -0.5),
            arm(12, 2.5, 3.5),
            at(21, "steel-chest", 2.5, 4.5),
        ];
        const stored = savedBlueprinted(entities, { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const base = readOf(stored);
        const arm_id = inserterByNumber(base, 10)!.id!;
        const armIndex = (read: LayoutBuildRead) => configOf(read).inserters.findIndex(inserter => inserter.id === arm_id);
        expect(outsideSupplyOf(configOf(base)).inserters.has(armIndex(base))).toBe(true);

        const clocked = edit(stored, 10, { enable_control: { mode: "CLOCKED", ranges: [{ start: 0, end: 10 }] } });
        const clocked_read = readOf(clocked);
        expect(unusedOf(clocked_read)).toEqual([]);
        expect(inserterByNumber(clocked_read, 10)?.overrides?.enable_control).toEqual({ mode: "CLOCKED", ranges: [{ start: 0, end: 10 }] });
        expect(outsideSupplyOf(configOf(clocked_read)).inserters.has(armIndex(clocked_read))).toBe(false);

        const always_read = readOf(edit(stored, 10, { enable_control: { mode: "ALWAYS" } }));
        expect(unusedOf(always_read)).toEqual([]);
        expect(inserterByNumber(always_read, 10)?.overrides?.enable_control).toEqual({ mode: "ALWAYS" });
        expect(outsideSupplyOf(configOf(always_read)).inserters.has(armIndex(always_read))).toBe(true);

        const cleared_read = readOf(edit(clocked, 10, { enable_control: undefined }));
        expect(cleared_read.build.inserters).toEqual(base.build.inserters);
        expect(outsideSupplyOf(configOf(cleared_read)).inserters.has(armIndex(cleared_read))).toBe(true);
    });

    it("keeps enable_control as unused on a rowless inserter and refuses invalid mode in edits", () => {
        const stored = savedBlueprinted([...GEARS, arm(99, 40.5, 40.5)], { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const read = readOf(edit(stored, 99, { enable_control: { mode: "ALWAYS" } }));
        expect(unusedOf(read)).toEqual([{ entity_number: 99, field: "enable_control" }]);
        expect(read.status).toBe("ready");
        expect(setEntityAdditions([12], { enable_control: { mode: "NEVER" } as never })(stored, EDIT_DATA).kind).toBe("refused");
    });

    it("applies front_end_supply before notes and suggestion parsing, leaves side pickups unused, and restores on clear", () => {
        const stored = savedBlueprinted(STICKS, { setpoint: { item: itemRef("iron-stick"), items_per_second: 1, copies: 1 } });
        const base = readOf(stored);
        const assumedOf = (read: LayoutBuildRead) => read.build.notes.filter(({ code }) => code === "default:front-end-supply").map(({ entity_number }) => entity_number);
        expect(inserterByNumber(base, 125)?.source).toMatchObject({ pickup_layout: "front-straight-end", front_end_supply: "kept_fed" });
        expect(assumedOf(base)).toEqual([125]);

        const moving = edit(stored, 125, { front_end_supply: "moving" });
        const moving_read = readOf(moving);
        expect(unusedOf(moving_read)).toEqual([]);
        expect(inserterByNumber(moving_read, 125)?.source).toMatchObject({ front_end_supply: "moving" });
        expect(assumedOf(moving_read)).toEqual([]);

        const kept_read = readOf(edit(stored, 125, { front_end_supply: "kept_fed" }));
        expect(unusedOf(kept_read)).toEqual([]);
        expect(inserterByNumber(kept_read, 125)?.source).toMatchObject({ front_end_supply: "kept_fed" });
        expect(assumedOf(kept_read)).toEqual([]);

        const side_read = readOf(edit(stored, 126, { front_end_supply: "drained" }));
        expect(unusedOf(side_read)).toEqual([{ entity_number: 126, field: "front_end_supply" }]);
        expect(inserterByNumber(side_read, 126)?.source).not.toHaveProperty("front_end_supply");

        const cleared_read = readOf(edit(moving, 125, { front_end_supply: undefined }));
        expect(inserterByNumber(cleared_read, 125)?.source).toMatchObject({ front_end_supply: "kept_fed" });
        expect(assumedOf(cleared_read)).toEqual([125]);
    });
});

describe("vehicle and silo contents find starting fuels without acting as a steady supply", () => {
    it("finds coal that only starts in a car, feeds a stone furnace through a belt, keeps suggested rate, and clears back", () => {
        const entities = [
            at(50, "car", -0.5, -1.5, { orientation: 0 }),
            at(10, "stack-inserter", 0.5, -1.5, { direction: 12, quality: "legendary" }),
            ...belts(31, 4, 1.5, -1.5),
            at(1, "stone-furnace", 3.5, 1.5, { recipe: "iron-plate" }),
            arm(11, 3.5, -0.5),
            at(51, "infinity-chest", 3.5, 4.5, { infinity_settings: { filters: [{ index: 1, name: "iron-ore", quality: "normal", count: 100, mode: "at-least" }] } }),
            arm(12, 3.5, 3.5),
            at(52, "steel-chest", 5.5, 1.5),
            at(13, "stack-inserter", 4.5, 1.5, { direction: 12, quality: "legendary" }),
        ];
        const stored = editBelt(savedBlueprinted(entities, { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } }), 31, { lane_1: { item: null } });
        const base = readOf(stored);
        const furnace_id = machineByNumber(base, 1)!.id;
        // Without contents lane 2 has no known item yet, and the car supplies no coal.
        expect(base.questions.map(question => question.key)).toEqual(["lane-item:31:2"]);

        const stocked = edit(stored, 50, { contents: [{ slot: 1, item: COAL, count: 5 }] });
        const stocked_read = readOf(stocked);
        expect(unusedOf(stocked_read)).toEqual([]);
        expect(stocked_read.questions).toEqual([]);
        expect(chestByNumber(stocked_read, 50)).toMatchObject({ type: "car", contents: [{ slot: 1, item: COAL, count: 5 }] });
        const stocked_config = unsourcedConfigOf(stocked_read, 50);
        expect(fuelReachesMachine(stocked_config, furnace_id, COAL)).toBe(true);
        expect(machineFuelOf(machineByNumber(stocked_read, 1)!, stocked_config)).toEqual(COAL);
        // Contents do not raise the suggested rate above the stone furnace's own output rate.
        expect(stocked_read.build.suggested_target?.target.items_per_second).toEqual(base.build.suggested_target?.target.items_per_second);

        // Stated empty contents stays saved, is not unused, and supplies no coal.
        const empty_read = readOf(edit(stocked, 50, { contents: [] }));
        expect(unusedOf(empty_read)).toEqual([]);
        expect(chestByNumber(empty_read, 50)).toMatchObject({ type: "car", contents: [] });
        expect(empty_read.questions.map(question => question.key)).toEqual(["lane-item:31:2"]);

        const cleared_read = readOf(edit(stocked, 50, { contents: undefined }));
        expect(chestByNumber(cleared_read, 50)).not.toHaveProperty("contents");
        expect(cleared_read.questions).toEqual(base.questions);
    });

    it("replaces vehicle slot_filters as a source with stated contents and keeps inserter filters authoritative", () => {
        const entities = [
            at(50, "cargo-wagon", 0.5, -1.5, { orientation: 0.25, inventory: { filters: [{ index: 1, name: "iron-plate", quality: "normal", comparator: "=" }] } }),
            at(10, "stack-inserter", 2.5, -1.5, { direction: 12, quality: "legendary", ...whitelist("coal") }),
            ...belts(31, 4, 3.5, -1.5),
            at(1, "stone-furnace", 5.5, 1.5, { recipe: "iron-plate" }),
            arm(11, 5.5, -0.5),
            stock(51, 5.5, 4.5, "iron-ore"),
            arm(12, 5.5, 3.5),
            at(52, "steel-chest", 7.5, 1.5),
            at(13, "stack-inserter", 6.5, 1.5, { direction: 12, quality: "legendary" }),
        ];
        const stored = editBelt(savedBlueprinted(entities, { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } }), 31, { lane_1: { item: null } });
        const stocked = edit(stored, 50, { contents: [{ slot: 2, item: COAL, count: 5 }] });
        const read = readOf(stocked);
        expect(unusedOf(read)).toEqual([]);
        expect(read.questions).toEqual([]);
        const config = unsourcedConfigOf(read, 50);
        expect(fuelReachesMachine(config, machineByNumber(read, 1)!.id, COAL)).toBe(true);
        expect(machineFuelOf(machineByNumber(read, 1)!, config)).toEqual(COAL);

        // An unrelated car holding coal with no inserter taking from it answers no open question on the belt.
        const with_extra = editBelt(savedBlueprinted([
            ...entities,
            stock(59, 0.5, -4.5, "iron-plate"),
            at(14, "stack-inserter", 0.5, -3.5, { direction: 0, quality: "legendary" }),
            at(60, "car", 30.5, 30.5, { orientation: 0 }),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } }), 31, { lane_1: { item: null } });
        const extra_read = readOf(edit(with_extra, 60, { contents: [{ slot: 1, item: COAL, count: 5 }] }));
        expect(extra_read.questions.map(question => question.key)).toEqual(["lane-item:31:2"]);
        expect(extra_read.build.belts.flatMap(belt => belt.lanes.map(lane => lane.ingredient))).not.toContainEqual(COAL);
    });

    it("does not let stated vehicle contents beat a contradicting inserter filter", () => {
        const direct = [
            at(50, "car", -0.5, 1.5, { orientation: 0 }),
            at(10, "stack-inserter", 0.5, 1.5, { direction: 12, quality: "legendary", ...whitelist("iron-plate") }),
            at(1, "stone-furnace", 2.5, 1.5, { recipe: "iron-plate" }),
        ];
        const direct_stored = savedBlueprinted(direct, { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const direct_read = readOf(edit(direct_stored, 50, { contents: [{ slot: 1, item: COAL, count: 5 }] }));
        expect(unusedOf(direct_read)).toEqual([]);
        const direct_config = unsourcedConfigOf(direct_read, 50);
        expect(fuelReachesMachine(direct_config, machineByNumber(direct_read, 1)!.id, COAL)).toBe(false);
        expect(machineFuelOf(machineByNumber(direct_read, 1)!, direct_config)).toEqual(WOOD);

        const belted = [
            at(50, "car", -0.5, -1.5, { orientation: 0 }),
            at(10, "stack-inserter", 0.5, -1.5, { direction: 12, quality: "legendary", ...whitelist("iron-plate") }),
            ...belts(31, 4, 1.5, -1.5),
            at(1, "stone-furnace", 3.5, 1.5, { recipe: "iron-plate" }),
            arm(11, 3.5, -0.5),
        ];
        const belted_stored = editBelt(savedBlueprinted(belted, { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } }), 31, { lane_1: { item: null } });
        const belted_read = readOf(edit(belted_stored, 50, { contents: [{ slot: 1, item: COAL, count: 5 }] }));
        expect(unusedOf(belted_read)).toEqual([]);
        expect(belted_read.questions.map(question => question.key)).toEqual(["lane-item:31:2"]);
        expect(belted_read.build.belts.flatMap(belt => belt.lanes.map(lane => lane.ingredient))).not.toContainEqual(COAL);
    });

    it("finds non-ingredient fuel from a rocket silo's contents, excludes rocket-part ingredients, and updates silo blockers/end-silo removal", () => {
        const entities = [
            at(26, "rocket-silo", 0.5, -1.5, { recipe: "rocket-part" }),
            at(10, "stack-inserter", 5.5, -1.5, { direction: 12, quality: "legendary" }),
            ...belts(31, 4, 6.5, -1.5),
            at(1, "stone-furnace", 8.5, 1.5, { recipe: "iron-plate" }),
            arm(11, 8.5, -0.5),
            stock(51, 8.5, 4.5, "iron-ore"),
            arm(12, 8.5, 3.5),
            at(52, "steel-chest", 10.5, 1.5),
            at(13, "stack-inserter", 9.5, 1.5, { direction: 12, quality: "legendary" }),
        ];
        const stored = editBelt(savedBlueprinted(entities, { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } }), 31, { lane_1: { item: null } });
        const coal_read = readOf(edit(stored, 26, { contents: [{ item: COAL, count: 5 }] }));
        expect(unusedOf(coal_read)).toEqual([]);
        expect(coal_read.questions).toEqual([]);
        const coal_config = unsourcedConfigOf(coal_read, 26, "empty-silo");
        expect(fuelReachesMachine(coal_config, machineByNumber(coal_read, 1)!.id, COAL)).toBe(true);
        expect(machineFuelOf(machineByNumber(coal_read, 1)!, coal_config)).toEqual(COAL);

        // Rocket fuel is an ingredient of rocket-part so it stays in the silo's input slots.
        const ingredient_read = readOf(edit(stored, 26, { contents: [{ item: ROCKET_FUEL, count: 5 }] }));
        expect(unusedOf(ingredient_read)).toEqual([]);
        expect(ingredient_read.questions.map(question => question.key)).toEqual(["lane-item:31:2"]);
        expect(ingredient_read.build.belts.flatMap(belt => belt.lanes.map(lane => lane.ingredient))).not.toContainEqual(ROCKET_FUEL);

        // A wagon holding cargo triggers silo_blockers on an automatic-request silo, and holding an ingredient stops automatic remove_cargo.
        const auto_silo = savedBlueprinted([
            at(1, "rocket-silo", 0.5, 0.5, { recipe: "rocket-part", use_transitional_requests: true }),
            arm(11, 0.5, -4.5),
            at(10, "car", 0.5, -5.5, { orientation: 0 }),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        expect(readOf(auto_silo).build.silo_blockers).toBeUndefined();
        expect(readOf(edit(auto_silo, 10, { contents: [{ slot: 1, item: PLATE, count: 5 }] })).build.silo_blockers)
            .toMatchObject([{ entity_number: 1, inserters: [1], drills: [] }]);

        const end_silo = savedBlueprinted([
            at(1, "rocket-silo", 0.5, 0.5, { recipe: "rocket-part" }),
            arm(11, 0.5, -4.5),
            at(10, "car", 0.5, -5.5, { orientation: 0 }),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        expect(siloOf(readOf(end_silo)).remove_cargo).toBe(true);
        expect(siloOf(readOf(edit(end_silo, 10, { contents: [{ slot: 1, item: ROCKET_FUEL, count: 5 }] })))).not.toHaveProperty("remove_cargo");
    });
});

describe("rocket silo speed, productivity and remove_cargo count before they are used", () => {
    it("applies crafting_speed and total productivity while keeping research.base.silos and build.speeds calculated", () => {
        const stored = savedBlueprinted(ROCKET, { answers: { "drill-ore:20": ORE }, setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const base = readOf(stored);
        const base_silo = siloOf(base);
        const base_research_silos = base.build.research.base.silos;
        const base_speeds = base.build.speeds;

        const edited = edit(stored, 26, { crafting_speed: 5, productivity: 20 });
        const read = readOf(edited);
        const silo = siloOf(read);
        expect(unusedOf(read)).toEqual([]);
        expect(silo.crafting_speed).toBe(5);
        expect(silo.productivity).toBe(20);
        expect(read.build.research.base.silos).toEqual(base_research_silos);
        expect(read.build.speeds).toEqual(base_speeds);
        // RocketSiloChest uses crafting_speed for overload_multiplier.
        const built = RocketSiloChest.fromConfig(silo);
        expect(built.crafting_speed).toBe(5);
        expect(built.overload_multiplier.overload_multiplier).toBeGreaterThan(RocketSiloChest.fromConfig(base_silo).overload_multiplier.overload_multiplier);

        // Productivity 0 overrides research productivity without changing research.base.silos.
        const zero_read = readOf(edit(stored, 26, { productivity: 0 }));
        expect(siloOf(zero_read).productivity).toBe(0);
        expect(zero_read.build.research.base.silos).toEqual(base_research_silos);

        const cleared_read = readOf(edit(edited, 26, { crafting_speed: undefined, productivity: undefined }));
        expect(siloOf(cleared_read)).toEqual(base_silo);
    });

    it("lets remove_cargo: false win over automatic end-silo removal, and remove_cargo: true win on a drilled silo", () => {
        const end_stored = savedBlueprinted(ROCKET, { answers: { "drill-ore:20": ORE }, setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const end_base = readOf(end_stored);
        expect(siloOf(end_base).remove_cargo).toBe(true);
        expect(chestAsModelled(configOf(end_base), siloOf(end_base), DATA).type).toBe("infinity-chest");

        const kept = edit(end_stored, 26, { remove_cargo: false });
        const kept_read = readOf(kept);
        expect(unusedOf(kept_read)).toEqual([]);
        expect(siloOf(kept_read)).not.toHaveProperty("remove_cargo");
        expect(chestAsModelled(configOf(kept_read), siloOf(kept_read), DATA).type).toBe("rocket-silo");

        const end_cleared = readOf(edit(kept, 26, { remove_cargo: undefined }));
        expect(siloOf(end_cleared).remove_cargo).toBe(true);

        const drilled_stored = savedBlueprinted([...ROCKET, at(28, "electric-mining-drill", 27.5, 0.5, { direction: 8 })], {
            answers: { "drill-ore:20": ORE, "drill-ore:28": ORE },
            setpoint: { item: PLATE, items_per_second: 1, copies: 1 },
        });
        expect(siloOf(readOf(drilled_stored))).not.toHaveProperty("remove_cargo");
        const forced_read = readOf(edit(drilled_stored, 26, { remove_cargo: true }));
        expect(unusedOf(forced_read)).toEqual([]);
        expect(siloOf(forced_read).remove_cargo).toBe(true);
        expect(chestAsModelled(configOf(forced_read), siloOf(forced_read), DATA).type).toBe("infinity-chest");
        expect(siloOf(readOf(edit(edit(drilled_stored, 26, { remove_cargo: true }), 26, { remove_cargo: undefined })))).not.toHaveProperty("remove_cargo");

        // On a standalone silo (which still gets a chest row in `chests`), statements are applied on its row and block nothing.
        const standalone = savedBlueprinted([...GEARS, at(90, "rocket-silo", 40.5, 40.5, { recipe: "rocket-part" })], { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const standalone_read = readOf(edit(standalone, 90, { crafting_speed: 5, productivity: 10, contents: [{ item: IRON, count: 5 }], remove_cargo: false }));
        expect(standalone_read.status).toBe("ready");
        expect(unusedOf(standalone_read)).toEqual([]);
        expect(chestByNumber(standalone_read, 90)).toMatchObject({ type: "rocket-silo", crafting_speed: 5, productivity: 10, contents: [{ item: IRON, count: 5 }] });
        expect(chestByNumber(standalone_read, 90)).not.toHaveProperty("remove_cargo");
    });

    it("keeps lithium-plate-80-silo-chest-build.blueprint consistent when remove_cargo is toggled off and cleared", () => {
        const stored = savedSample("smelting/lithium-plate/lithium-plate-80-silo-chest-build.blueprint", "smelting/lithium-plate/lithium-plate-80-silo-chest-build.answers");
        const base = readOf(stored);
        const silo_number = base.build.entities.find(entity => entity.name === "rocket-silo")!.entity_number;
        const base_silo = siloOf(base);
        const toggled = edit(stored, silo_number, { remove_cargo: false });
        const toggled_read = readOf(toggled);
        expect(unusedOf(toggled_read)).toEqual([]);
        expect(siloOf(toggled_read)).not.toHaveProperty("remove_cargo");
        expect(ConfigSchema.safeParse(configOf(toggled_read)).success).toBe(true);
        expect(siloOf(readOf(edit(toggled, silo_number, { remove_cargo: undefined })))).toEqual(base_silo);
        expect(chestAsModelled(configOf(toggled_read), siloOf(toggled_read), DATA).type).toBe("rocket-silo");
        expect(RocketSiloChest.fromConfig(siloOf(toggled_read)).entity_id.id).toBe(`chest:${base_silo.id}`);
        expect(FactorioDataService.isAvailable()).toBe(true);

        // Starting iron-plate in the silo joins the fed holmium-plate instead of hiding it: the unfiltered furnaces become ambiguous (not steel-plate),
        // while empty contents [] keeps lithium-plate and clearing restores the exact base.
        const mixed_read = readOf(edit(stored, silo_number, { contents: [{ item: PLATE, count: 5 }] }));
        expect(unusedOf(mixed_read)).toEqual([]);
        expect(mixed_read.build.machines.map(machine => machine.recipe.name)).not.toContain("steel-plate");
        expect(mixed_read.build.layout.not_clocked.some(machine => machine.code === "furnace:no-product")).toBe(true);
        const empty_silo_read = readOf(edit(stored, silo_number, { contents: [] }));
        expect(unusedOf(empty_silo_read)).toEqual([]);
        expect(siloOf(empty_silo_read).contents).toEqual([]);
        expect(empty_silo_read.build.machines.map(machine => machine.recipe.name)).toEqual(base.build.machines.map(machine => machine.recipe.name));
        expect(readOf(edit(edit(stored, silo_number, { contents: [{ item: PLATE, count: 5 }] }), silo_number, { contents: undefined })).build.machines).toEqual(base.build.machines);
    });
});

describe("review 1 regressions for stated contents", () => {
    it("keeps incoming items visible alongside starting contents regardless of inserter numbering or slot filters", () => {
        const buildCar = (feeder_number: number, extra_car: object = {}, extra_arm: object = {}) => savedBlueprinted([
            stock(51, -3.5, 1.5, "iron-ore"),
            at(feeder_number, "stack-inserter", -2.5, 1.5, { direction: 12, quality: "legendary" }),
            at(50, "car", -0.5, 1.5, { orientation: 0, ...extra_car }),
            at(10, "stack-inserter", 0.5, 1.5, { direction: 12, quality: "legendary", ...extra_arm }),
            at(1, "stone-furnace", 2.5, 1.5),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });

        for (const feeder_number of [52, 9]) {
            const stored = buildCar(feeder_number);
            const stocked = readOf(edit(stored, 50, { contents: [{ slot: 1, item: PLATE, count: 5 }] }));
            expect(stocked.build.machines.map(machine => machine.recipe.name)).not.toContain("steel-plate");
            expect(stocked.build.layout.not_clocked.some(machine => machine.code === "furnace:no-product")).toBe(true);
            const cleared = readOf(edit(edit(stored, 50, { contents: [{ slot: 1, item: PLATE, count: 5 }] }), 50, { contents: undefined }));
            expect(cleared.build.machines.map(machine => machine.recipe.name)).toEqual(["iron-plate"]);
        }

        // Filtered slot 1 (copper-plate), starting iron-plate in slot 2, blacklisted copper-plate on taker 10, incoming iron-ore on feeder 9.
        const filtered_car = buildCar(9, { trunk_inventory: { filters: [{ index: 1, name: "copper-plate", quality: "normal", comparator: "=" }] } },
            { use_filters: true, filter_mode: "blacklist", filters: [{ index: 1, name: "copper-plate", quality: "normal", comparator: "=" }] });
        const filtered_read = readOf(edit(filtered_car, 50, { contents: [{ slot: 2, item: PLATE, count: 5 }] }));
        expect(filtered_read.build.machines.map(machine => machine.recipe.name)).not.toContain("steel-plate");
        expect(filtered_read.build.layout.not_clocked.some(machine => machine.code === "furnace:no-product")).toBe(true);

        // Same order-independence check with a rocket silo (9x9 at x=0.5 spans -4 to 5).
        for (const feeder_number of [52, 9]) {
            const silo_stored = savedBlueprinted([
                stock(51, -5.5, 1.5, "iron-ore"),
                at(feeder_number, "stack-inserter", -4.5, 1.5, { direction: 12, quality: "legendary" }),
                at(26, "rocket-silo", 0.5, 1.5, { recipe: "rocket-part" }),
                at(10, "stack-inserter", 5.5, 1.5, { direction: 12, quality: "legendary" }),
                at(1, "stone-furnace", 7.5, 1.5),
            ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
            const silo_stocked = readOf(edit(silo_stored, 26, { contents: [{ item: PLATE, count: 5 }] }));
            expect(silo_stocked.build.machines.map(machine => machine.recipe.name)).not.toContain("steel-plate");
            expect(silo_stocked.build.layout.not_clocked.some(machine => machine.code === "furnace:no-product")).toBe(true);
            const silo_cleared = readOf(edit(edit(silo_stored, 26, { contents: [{ item: PLATE, count: 5 }] }), 26, { contents: undefined }));
            expect(silo_cleared.build.machines.map(machine => machine.recipe.name)).toEqual(["iron-plate"]);
        }
    });

    it("does not let a whitelist supply nonexistent fuel or trigger a spurious silo blocker on empty or ingredient-only stated contents", () => {
        // Silo with only rocket-fuel (an input ingredient) and arm 10 whitelisting rocket-fuel.
        const silo_fuel = editBelt(savedBlueprinted([
            at(26, "rocket-silo", 0.5, -1.5, { recipe: "rocket-part" }),
            at(10, "stack-inserter", 5.5, -1.5, { direction: 12, quality: "legendary", ...whitelist("rocket-fuel") }),
            ...belts(31, 4, 6.5, -1.5),
            at(1, "stone-furnace", 8.5, 1.5, { recipe: "iron-plate" }),
            arm(11, 8.5, -0.5),
            stock(51, 8.5, 4.5, "iron-ore"),
            arm(12, 8.5, 3.5),
            at(52, "steel-chest", 10.5, 1.5),
            at(13, "stack-inserter", 9.5, 1.5, { direction: 12, quality: "legendary" }),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } }), 31, { lane_1: { item: null } });
        const silo_fuel_read = readOf(edit(silo_fuel, 26, { contents: [{ item: ROCKET_FUEL, count: 5 }] }));
        expect(silo_fuel_read.questions.map(question => question.key)).toEqual(["lane-item:31:2"]);
        expect(silo_fuel_read.build.belts.flatMap(belt => belt.lanes.map(lane => lane.ingredient))).not.toContainEqual(ROCKET_FUEL);

        // Car with contents: [] and arm 10 whitelisting coal.
        const empty_car = editBelt(savedBlueprinted([
            at(50, "car", -0.5, -1.5, { orientation: 0 }),
            at(10, "stack-inserter", 0.5, -1.5, { direction: 12, quality: "legendary", ...whitelist("coal") }),
            ...belts(31, 4, 1.5, -1.5),
            at(1, "stone-furnace", 3.5, 1.5, { recipe: "iron-plate" }),
            arm(11, 3.5, -0.5),
            stock(51, 3.5, 4.5, "iron-ore"),
            arm(12, 3.5, 3.5),
            at(52, "steel-chest", 5.5, 1.5),
            at(13, "stack-inserter", 4.5, 1.5, { direction: 12, quality: "legendary" }),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } }), 31, { lane_1: { item: null } });
        const empty_car_read = readOf(edit(empty_car, 50, { contents: [] }));
        expect(empty_car_read.questions.map(question => question.key)).toEqual(["lane-item:31:2"]);
        expect(empty_car_read.build.belts.flatMap(belt => belt.lanes.map(lane => lane.ingredient))).not.toContainEqual(COAL);

        // Automatic-request silo fed by an empty stated car through an iron-plate whitelist must not report a blocker.
        const auto_silo = savedBlueprinted([
            at(1, "rocket-silo", 0.5, 0.5, { recipe: "rocket-part", use_transitional_requests: true }),
            arm(11, 0.5, -4.5, whitelist("iron-plate")),
            at(10, "car", 0.5, -5.5, { orientation: 0 }),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        expect(readOf(edit(auto_silo, 10, { contents: [] })).build.silo_blockers).toBeUndefined();
    });
});

describe("furnace settling and stated contents replacing slot filters", () => {
    it("waits for stated chests before committing any furnace recipe from a second arm", () => {
        const two_known_offers = readOf(savedBlueprinted([
            stock(51, -0.5, 1.5, "iron-ore"),
            at(10, "stack-inserter", 0.5, 1.5, { direction: 12, quality: "legendary" }),
            stock(60, 2.5, -1.5, "iron-plate"),
            arm(61, 2.5, -0.5),
            at(1, "stone-furnace", 2.5, 1.5),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } }));
        expect(two_known_offers.build.machines).toEqual([]);
        expect(two_known_offers.build.layout.not_clocked.some(machine => machine.code === "furnace:no-product")).toBe(true);

        // Direct second arm with a car.
        const car_direct = savedBlueprinted([
            stock(51, -3.5, 1.5, "iron-ore"),
            at(9, "stack-inserter", -2.5, 1.5, { direction: 12, quality: "legendary" }),
            at(50, "car", -0.5, 1.5, { orientation: 0 }),
            at(10, "stack-inserter", 0.5, 1.5, { direction: 12, quality: "legendary" }),
            stock(60, 2.5, -1.5, "iron-plate"),
            arm(61, 2.5, -0.5),
            at(1, "stone-furnace", 2.5, 1.5),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const car_stocked = readOf(edit(car_direct, 50, { contents: [{ slot: 1, item: ORE, count: 5 }] }));
        expect(car_stocked.build.machines.map(machine => machine.recipe.name)).not.toContain("steel-plate");
        expect(car_stocked.build.layout.not_clocked.some(machine => machine.code === "furnace:no-product")).toBe(true);
        expect(car_stocked.questions).toEqual(two_known_offers.questions);
        expect(readOf(edit(edit(car_direct, 50, { contents: [{ slot: 1, item: ORE, count: 5 }] }), 50, { contents: undefined })).build.machines)
            .toEqual(readOf(car_direct).build.machines);

        // Direct second arm with a rocket silo.
        const silo_direct = savedBlueprinted([
            stock(51, -5.5, 1.5, "iron-ore"),
            at(9, "stack-inserter", -4.5, 1.5, { direction: 12, quality: "legendary" }),
            at(26, "rocket-silo", 0.5, 1.5, { recipe: "rocket-part" }),
            at(10, "stack-inserter", 5.5, 1.5, { direction: 12, quality: "legendary" }),
            stock(60, 7.5, -1.5, "iron-plate"),
            arm(61, 7.5, -0.5),
            at(1, "stone-furnace", 7.5, 1.5),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const silo_stocked = readOf(edit(silo_direct, 26, { contents: [{ item: ORE, count: 5 }] }));
        expect(silo_stocked.build.machines.map(machine => machine.recipe.name)).not.toContain("steel-plate");
        expect(silo_stocked.build.layout.not_clocked.some(machine => machine.code === "furnace:no-product")).toBe(true);
        expect(silo_stocked.questions).toEqual(two_known_offers.questions);

        // Belt between car and furnace with a second arm.
        const two_known_offers_belted = readOf(savedBlueprinted([
            stock(51, -0.5, -1.5, "iron-ore"),
            at(10, "stack-inserter", 0.5, -1.5, { direction: 12, quality: "legendary" }),
            ...belts(31, 4, 1.5, -1.5),
            arm(11, 3.5, -0.5),
            stock(60, 5.5, 1.5, "iron-plate"),
            at(61, "stack-inserter", 4.5, 1.5, { direction: 4, quality: "legendary" }),
            at(1, "stone-furnace", 3.5, 1.5),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } }));
        const car_belted = savedBlueprinted([
            stock(51, -3.5, -1.5, "iron-ore"),
            at(9, "stack-inserter", -2.5, -1.5, { direction: 12, quality: "legendary" }),
            at(50, "car", -0.5, -1.5, { orientation: 0 }),
            at(10, "stack-inserter", 0.5, -1.5, { direction: 12, quality: "legendary" }),
            ...belts(31, 4, 1.5, -1.5),
            arm(11, 3.5, -0.5),
            stock(60, 5.5, 1.5, "iron-plate"),
            at(61, "stack-inserter", 4.5, 1.5, { direction: 4, quality: "legendary" }),
            at(1, "stone-furnace", 3.5, 1.5),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const belted_stocked = readOf(edit(car_belted, 50, { contents: [{ slot: 1, item: ORE, count: 5 }] }));
        expect(belted_stocked.build.machines.map(machine => machine.recipe.name)).not.toContain("steel-plate");
        expect(belted_stocked.build.layout.not_clocked.some(machine => machine.code === "furnace:no-product")).toBe(true);
        expect(belted_stocked.questions).toEqual(two_known_offers_belted.questions);
    });

    it("terminates on a furnace to stated chest loop and keeps the unrelated furnace recipe unchanged", () => {
        // Furnace 1 (iron-ore -> iron-plate) -> arm 12 -> car 50 (contents: []) -> arm 10 -> belts 40..44 -> arm 11 -> furnace 1
        // and arm 13 -> belt 31 -> arm 14 -> steel-chest.
        const loop_stored = savedBlueprinted([
            stock(51, 2.5, -1.5, "iron-ore"),
            arm(52, 2.5, -0.5),
            at(1, "stone-furnace", 2, 1),
            at(12, "stack-inserter", 3.5, 1.5, { direction: 12, quality: "legendary" }),
            at(50, "car", 5.5, 1.5, { orientation: 0 }),
            at(10, "stack-inserter", 5.5, 3.5, { direction: 0, quality: "legendary" }),
            at(40, "turbo-transport-belt", 5.5, 4.5, { direction: 12 }),
            at(41, "turbo-transport-belt", 4.5, 4.5, { direction: 12 }),
            at(42, "turbo-transport-belt", 3.5, 4.5, { direction: 12 }),
            at(43, "turbo-transport-belt", 2.5, 4.5, { direction: 0 }),
            at(44, "turbo-transport-belt", 2.5, 3.5, { direction: 0 }),
            at(11, "stack-inserter", 2.5, 2.5, { direction: 8, quality: "legendary" }),
            at(13, "stack-inserter", 6.5, 1.5, { direction: 12, quality: "legendary" }),
            ...belts(31, 3, 7.5, 1.5),
            at(14, "stack-inserter", 10.5, 1.5, { direction: 12, quality: "legendary" }),
            at(53, "steel-chest", 11.5, 1.5),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const loop_read = readOf(edit(loop_stored, 50, { contents: [] }));
        expect(loop_read.build.notes).toEqual([]);
        expect(loop_read.build.machines.map(machine => machine.recipe.name)).toEqual(["iron-plate"]);
        expect(loop_read.build.belts.flatMap(belt => belt.lanes.map(lane => lane.ingredient))).toContainEqual(PLATE);

        // Unrelated stated chest with an incoming feed leaves another furnace's recipe unchanged.
        const unrelated = savedBlueprinted([
            stock(51, 2.5, -1.5, "iron-ore"),
            arm(52, 2.5, -0.5),
            at(1, "stone-furnace", 2.5, 1.5),
            stock(60, 20.5, 20.5, "iron-plate"),
            at(61, "stack-inserter", 21.5, 20.5, { direction: 12, quality: "legendary" }),
            at(50, "car", 23.5, 20.5, { orientation: 0 }),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        expect(readOf(edit(unrelated, 50, { contents: [{ slot: 1, item: PLATE, count: 5 }] })).build.machines.map(machine => machine.recipe.name))
            .toEqual(readOf(unrelated).build.machines.map(machine => machine.recipe.name));
    });

    it("lets stated contents replace slot filters as a source for fuel and clears back to the filter", () => {
        const carBeltBuild = (car_extra: object = {}, feeder: Parameters<typeof blueprintOf>[0] = []) => editBelt(savedBlueprinted([
            ...feeder,
            at(50, "car", -0.5, -1.5, { orientation: 0, ...car_extra }),
            at(10, "stack-inserter", 0.5, -1.5, { direction: 12, quality: "legendary" }),
            ...belts(31, 4, 1.5, -1.5),
            at(1, "stone-furnace", 3.5, 1.5, { recipe: "iron-plate" }),
            arm(11, 3.5, -0.5),
            stock(51, 3.5, 4.5, "iron-ore"),
            arm(12, 3.5, 3.5),
            at(52, "steel-chest", 5.5, 1.5),
            at(13, "stack-inserter", 4.5, 1.5, { direction: 12, quality: "legendary" }),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } }), 31, { lane_1: { item: null } });

        // Slot 1 filtered to wood, slot 2 holds coal, contents state coal -> fuel is coal, no open question for wood.
        const bare_read = readOf(carBeltBuild());
        const wood_filtered = carBeltBuild({ trunk_inventory: { filters: [{ index: 1, name: "wood", quality: "normal", comparator: "=" }] } });
        const coal_stated = readOf(edit(wood_filtered, 50, { contents: [{ slot: 2, item: COAL, count: 5 }] }));
        expect(coal_stated.questions).toEqual([]);
        expect(machineFuelOf(machineByNumber(coal_stated, 1)!, unsourcedConfigOf(coal_stated, 50))).toEqual(COAL);
        // Clearing contents leaves the unfilled car with no supply: its slot filter does not act as a source.
        const wood_cleared = readOf(edit(edit(wood_filtered, 50, { contents: [{ slot: 2, item: COAL, count: 5 }] }), 50, { contents: undefined }));
        expect(wood_cleared.questions).toEqual(bare_read.questions);
        expect(wood_cleared.build.belts.flatMap(belt => belt.lanes.map(lane => lane.ingredient))).not.toContainEqual(WOOD);

        // Slot 1 filtered to coal, contents: [] or absent, no incoming feed -> matches unfiltered empty car (no coal).
        const coal_filtered = carBeltBuild({ trunk_inventory: { filters: [{ index: 1, name: "coal", quality: "normal", comparator: "=" }] } });
        const coal_filtered_read = readOf(coal_filtered);
        expect(coal_filtered_read.questions).toEqual(bare_read.questions);
        expect(coal_filtered_read.build.belts.flatMap(belt => belt.lanes.map(lane => lane.ingredient))).not.toContainEqual(COAL);
        const empty_filtered = readOf(edit(coal_filtered, 50, { contents: [] }));
        expect(empty_filtered.questions).toEqual(bare_read.questions);
        expect(empty_filtered.status).toBe(bare_read.status);
        expect(empty_filtered.build.belts.flatMap(belt => belt.lanes.map(lane => lane.ingredient))).not.toContainEqual(COAL);
        const restored_coal = readOf(edit(edit(coal_filtered, 50, { contents: [] }), 50, { contents: undefined }));
        expect(restored_coal.questions).toEqual(bare_read.questions);
        expect(restored_coal.build.belts.flatMap(belt => belt.lanes.map(lane => lane.ingredient))).not.toContainEqual(COAL);

        // Slot 1 filtered to coal, contents: [], inserter puts coal in -> coal comes from the inserter.
        const fed_filtered = carBeltBuild(
            { trunk_inventory: { filters: [{ index: 1, name: "coal", quality: "normal", comparator: "=" }] } },
            [stock(60, -3.5, -1.5, "coal"), at(61, "stack-inserter", -2.5, -1.5, { direction: 12, quality: "legendary" })],
        );
        const fed_empty = readOf(edit(fed_filtered, 50, { contents: [] }));
        expect(fed_empty.questions).toEqual([]);
        expect(machineFuelOf(machineByNumber(fed_empty, 1)!, configOf(fed_empty))).toEqual(COAL);

        // Automatic-request silo fed by a car filtered to iron-plate (and arm whitelisting iron-plate) with contents: [] must not report a blocker.
        const auto_silo = savedBlueprinted([
            at(1, "rocket-silo", 0.5, 0.5, { recipe: "rocket-part", use_transitional_requests: true }),
            arm(11, 0.5, -4.5, whitelist("iron-plate")),
            at(10, "car", 0.5, -5.5, { orientation: 0, trunk_inventory: { filters: [{ index: 1, name: "iron-plate", quality: "normal", comparator: "=" }] } }),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        expect(readOf(auto_silo).build.silo_blockers).toMatchObject([{ entity_number: 1, inserters: [1], drills: [] }]);
        expect(readOf(edit(auto_silo, 10, { contents: [] })).build.silo_blockers).toBeUndefined();
    });
});

describe("stated chest reachability settles chains from start to end", () => {
    const chain_cases = [
        { label: "car", kind: "car" as const, belt: false, reversed: false },
        { label: "silo", kind: "rocket-silo" as const, belt: false, reversed: false },
        { label: "car with belt", kind: "car" as const, belt: true, reversed: false },
        { label: "silo with belt", kind: "rocket-silo" as const, belt: true, reversed: false },
        { label: "car with reversed inserter numbers", kind: "car" as const, belt: false, reversed: true },
    ];

    const buildChain = (shape: (typeof chain_cases)[number], mode: "input" | "output" | "stated") => {
        const [arm_in, arm_mid, arm_out] = shape.reversed ? [30, 20, 3] : [8, 9, 10];
        const is_silo = shape.kind === "rocket-silo";
        const box_x = is_silo ? 0.5 : -0.5;
        const left_arm_x = is_silo ? -4.5 : -2.5;
        const right_arm_x = is_silo ? 5.5 : 0.5;
        const f2_x = is_silo ? -6 : -4;
        const f1_x = shape.belt ? (is_silo ? 10 : 5) : (is_silo ? 7 : 2);
        const container = is_silo
            ? at(50, "rocket-silo", box_x, 1.5, { recipe: "rocket-part" })
            : at(50, "car", box_x, 1.5, {
                orientation: 0,
                ...(mode === "output" && { trunk_inventory: { filters: [{ index: 1, name: "iron-plate", quality: "normal", comparator: "=" }] } }),
            });
        // A rocket silo has no slot filters, so for its output-inferred test feed an iron-plate-filtered car into the silo.
        const output_bridge = mode === "output" && is_silo
            ? [
                at(2, "stone-furnace", -9, 1),
                at(arm_mid, "stack-inserter", -7.5, 1.5, { direction: 12, quality: "legendary" }),
                at(49, "car", -5.5, 1.5, { orientation: 0, trunk_inventory: { filters: [{ index: 1, name: "iron-plate", quality: "normal", comparator: "=" }] } }),
                at(15, "stack-inserter", -4.5, 1.5, { direction: 12, quality: "legendary" }),
            ]
            : [
                ...(mode === "input" || mode === "stated"
                    ? [stock(51, f2_x - 2.5, 1.5, "iron-ore"), at(arm_in, "stack-inserter", f2_x - 1.5, 1.5, { direction: 12, quality: "legendary" })]
                    : []),
                at(2, "stone-furnace", f2_x, 1, mode === "stated" ? { recipe: "iron-plate" } : {}),
                at(arm_mid, "stack-inserter", left_arm_x, 1.5, { direction: 12, quality: "legendary" }),
            ];
        const downstream = shape.belt
            ? [
                ...belts(31, 3, right_arm_x + 1, 1.5),
                at(11, "stack-inserter", right_arm_x + 4, 1.5, { direction: 12, quality: "legendary" }),
            ]
            : [];
        const stored = savedBlueprinted([
            ...output_bridge,
            container,
            at(arm_out, "stack-inserter", right_arm_x, 1.5, { direction: 12, quality: "legendary" }),
            ...downstream,
            at(1, "stone-furnace", f1_x, 1),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const contents = is_silo ? [{ item: ORE, count: 5 }] : [{ slot: 1, item: ORE, count: 5 }];
        return { stored, contents };
    };

    it.each(chain_cases)("gives furnace 1 the same ambiguous outcome for input, output and stated furnace 2 ($label)", shape => {
        const outcomes = (["input", "output", "stated"] as const).map(mode => {
            const { stored, contents } = buildChain(shape, mode);
            const read = readOf(edit(stored, 50, { contents }));
            const recipes = read.build.machines.map(machine => machine.recipe.name);
            const unclocked = read.build.layout.not_clocked.filter(machine => machine.entity_number === 1).map(machine => machine.code);
            return { recipes, unclocked };
        });
        for (const outcome of outcomes) {
            expect(outcome.recipes).toEqual(["iron-plate"]);
            expect(outcome.unclocked).toEqual(["furnace:no-product"]);
        }
        // Clearing or emptying restores steel-plate downstream (except the output-inferred car case, which reverts to its iron-plate filter).
        const input_case = buildChain(shape, "input");
        const cleared_recipes = readOf(edit(edit(input_case.stored, 50, { contents: input_case.contents }), 50, { contents: undefined }))
            .build.machines.map(machine => machine.recipe.name).sort();
        expect(cleared_recipes).toEqual(["iron-plate", "steel-plate"]);
        expect(readOf(edit(input_case.stored, 50, { contents: [] })).build.machines.map(machine => machine.recipe.name).sort())
            .toEqual(["iron-plate", "steel-plate"]);
    });

    it.each([
        { label: "cars", kind: "car" as const, belt: false },
        { label: "silos", kind: "rocket-silo" as const, belt: false },
        { label: "cars with belt", kind: "car" as const, belt: true },
    ])("settles a chain of two stated containers with a furnace between them ($label)", ({ kind, belt }) => {
        const is_silo = kind === "rocket-silo";
        const c1 = is_silo
            ? at(50, "rocket-silo", -10.5, 1.5, { recipe: "rocket-part" })
            : at(50, "car", -6.5, 1.5, { orientation: 0 });
        const c2 = is_silo
            ? at(55, "rocket-silo", 2.5, 1.5, { recipe: "rocket-part" })
            : at(55, "car", -0.5, 1.5, { orientation: 0 });
        const stored = savedBlueprinted([
            stock(51, is_silo ? -16.5 : -9.5, 1.5, "iron-ore"),
            at(8, "stack-inserter", is_silo ? -15.5 : -8.5, 1.5, { direction: 12, quality: "legendary" }),
            c1,
            at(9, "stack-inserter", is_silo ? -5.5 : -5.5, 1.5, { direction: 12, quality: "legendary" }),
            at(2, "stone-furnace", -4, 1),
            at(12, "stack-inserter", -2.5, 1.5, { direction: 12, quality: "legendary" }),
            c2,
            at(10, "stack-inserter", is_silo ? 7.5 : 0.5, 1.5, { direction: 12, quality: "legendary" }),
            ...(belt
                ? [...belts(31, 3, is_silo ? 8.5 : 1.5, 1.5), at(11, "stack-inserter", is_silo ? 11.5 : 4.5, 1.5, { direction: 12, quality: "legendary" })]
                : []),
            at(1, "stone-furnace", belt ? (is_silo ? 12 : 5) : (is_silo ? 9 : 2), 1),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const ore_contents = is_silo ? [{ item: ORE, count: 5 }] : [{ slot: 1, item: ORE, count: 5 }];
        const both = edit(edit(stored, 50, { contents: [] }), 55, { contents: ore_contents });
        const read = readOf(both);
        expect(read.build.machines.map(machine => machine.recipe.name)).toEqual(["iron-plate"]);
        expect(read.build.layout.not_clocked.some(machine => machine.entity_number === 1 && machine.code === "furnace:no-product")).toBe(true);
    });

    it("settles a two-chest loop from its starting contents and does not reverse decided recipes", () => {
        // car 50 (iron-ore) -> furnace 2 -> car 55 (iron-plate) -> furnace 1 -> belt back into car 50.
        const loop = savedBlueprinted([
            at(50, "car", -0.5, 1.5, { orientation: 0 }),
            at(9, "stack-inserter", 0.5, 1.5, { direction: 12, quality: "legendary" }),
            at(2, "stone-furnace", 2, 1),
            at(12, "stack-inserter", 3.5, 1.5, { direction: 12, quality: "legendary" }),
            at(55, "car", 5.5, 1.5, { orientation: 0 }),
            at(10, "stack-inserter", 6.5, 1.5, { direction: 12, quality: "legendary" }),
            at(1, "stone-furnace", 8, 1),
            at(13, "stack-inserter", 8.5, 2.5, { direction: 0, quality: "legendary" }),
            at(40, "turbo-transport-belt", 8.5, 3.5, { direction: 12 }),
            at(41, "turbo-transport-belt", 7.5, 3.5, { direction: 12 }),
            at(42, "turbo-transport-belt", 6.5, 3.5, { direction: 12 }),
            at(43, "turbo-transport-belt", 5.5, 3.5, { direction: 12 }),
            at(44, "turbo-transport-belt", 4.5, 3.5, { direction: 12 }),
            at(45, "turbo-transport-belt", 3.5, 3.5, { direction: 12 }),
            at(46, "turbo-transport-belt", 2.5, 3.5, { direction: 12 }),
            at(47, "turbo-transport-belt", 1.5, 3.5, { direction: 12 }),
            at(48, "turbo-transport-belt", 0.5, 3.5, { direction: 12 }),
            at(49, "turbo-transport-belt", -0.5, 3.5, { direction: 0 }),
            at(14, "stack-inserter", -0.5, 2.5, { direction: 8, quality: "legendary" }),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const stocked = edit(edit(loop, 50, { contents: [{ slot: 1, item: ORE, count: 5 }] }), 55, { contents: [{ slot: 1, item: PLATE, count: 5 }] });
        const read = readOf(stocked);
        expect(read.build.notes.filter(note => note.code.startsWith("inserter-left-out"))).toEqual([]);
        expect(unusedOf(read)).toEqual([]);
        expect(read.build.machines.map(machine => machine.recipe.name).sort()).toEqual(["iron-plate", "steel-plate"]);
    });

    it.each([
        { label: "cars", silo_end: false, belt: false },
        { label: "silo downstream", silo_end: true, belt: false },
        { label: "car with belt downstream", silo_end: false, belt: true },
    ])("does not let a loop fallback settle a stated container downstream of the loop ($label)", ({ silo_end, belt }) => {
        // cars 51 <-> 50 form an upstream loop (both start with iron-ore), feeding furnace 2 -> container 55 (starts with iron-ore) -> [belt ->] furnace 1.
        const c55 = silo_end
            ? at(55, "rocket-silo", 2.5, 1.5, { recipe: "rocket-part" })
            : at(55, "car", -0.5, 1.5, { orientation: 0 });
        const right_arm_x = silo_end ? 7.5 : 0.5;
        const stored = savedBlueprinted([
            at(51, "car", -9.5, 1.5, { orientation: 0 }),
            at(8, "stack-inserter", -8.5, 1.5, { direction: 12, quality: "legendary" }),
            at(7, "stack-inserter", -8.5, 0.5, { direction: 4, quality: "legendary" }),
            at(50, "car", -6.5, 1.5, { orientation: 0 }),
            at(9, "stack-inserter", -5.5, 1.5, { direction: 12, quality: "legendary" }),
            at(2, "stone-furnace", -4, 1),
            at(12, "stack-inserter", -2.5, 1.5, { direction: 12, quality: "legendary" }),
            c55,
            at(10, "stack-inserter", right_arm_x, 1.5, { direction: 12, quality: "legendary" }),
            ...(belt
                ? [...belts(31, 3, right_arm_x + 1, 1.5), at(11, "stack-inserter", right_arm_x + 4, 1.5, { direction: 12, quality: "legendary" })]
                : []),
            at(1, "stone-furnace", belt ? (silo_end ? 12 : 5) : (silo_end ? 9 : 2), 1),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const ore_car = [{ slot: 1, item: ORE, count: 5 }];
        const ore_end = silo_end ? [{ item: ORE, count: 5 }] : ore_car;
        const looped = edit(edit(edit(stored, 51, { contents: ore_car }), 50, { contents: ore_car }), 55, { contents: ore_end });
        const read = readOf(looped);
        expect(read.build.machines.map(machine => machine.recipe.name)).toEqual(["iron-plate"]);
        expect(read.build.layout.not_clocked.some(machine => machine.entity_number === 1 && machine.code === "furnace:no-product")).toBe(true);
        // Emptying or clearing container 55 lets furnace 1 infer steel-plate from furnace 2's plates.
        expect(readOf(edit(looped, 55, { contents: [] })).build.machines.map(machine => machine.recipe.name).sort())
            .toEqual(["iron-plate", "steel-plate"]);
        expect(readOf(edit(looped, 55, { contents: undefined })).build.machines.map(machine => machine.recipe.name).sort())
            .toEqual(["iron-plate", "steel-plate"]);
    });
});

describe("second-read repairs for suggestion limits, loop infinity chests, unknown feeds and auto remove_cargo", () => {
    it("does not let stated starting contents raise suggested_target or bypass build limits", () => {
        const fast_modules = { items: [{ id: { name: "speed-module-3", quality: "legendary" }, items: { in_inventory: [{ inventory: 4, stack: 0 }, { inventory: 4, stack: 1 }, { inventory: 4, stack: 2 }, { inventory: 4, stack: 3 }] } }] };
        const stored = savedBlueprinted([
            stock(51, -0.5, 1.5, "iron-plate"),
            at(10, "inserter", 0.5, 1.5, { direction: 12 }),
            at(1, "assembling-machine-3", 2.5, 1.5, { recipe: "iron-gear-wheel", quality: "legendary", ...fast_modules }),
            at(11, "stack-inserter", 2.5, -0.5, { direction: 0, quality: "legendary" }),
            at(50, "cargo-wagon", 2.5, -2.5, { orientation: 0.25 }),
            at(12, "stack-inserter", 4.5, 1.5, { direction: 12, quality: "legendary" }),
            ...belts(31, 3, 5.5, 1.5),
        ], { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const base = readOf(stored);
        expect(base.build.suggested_target?.build_limit).toBeDefined();

        const stocked = readOf(edit(stored, 50, { contents: [{ slot: 1, item: PLATE, count: 5 }] }));
        expect(stocked.build.suggested_target).toEqual(base.build.suggested_target);
    });

    it("does not let stated contents that do not fit remove the build limit of suggested_target", () => {
        const fast_modules = { items: [{ id: { name: "speed-module-3", quality: "legendary" }, items: { in_inventory: [{ inventory: 4, stack: 0 }, { inventory: 4, stack: 1 }, { inventory: 4, stack: 2 }, { inventory: 4, stack: 3 }] } }] };
        const stored = savedBlueprinted([
            stock(51, -0.5, 1.5, "iron-plate"),
            at(10, "inserter", 0.5, 1.5, { direction: 12 }),
            at(1, "assembling-machine-3", 2.5, 1.5, { recipe: "iron-gear-wheel", quality: "legendary", ...fast_modules }),
            at(11, "stack-inserter", 2.5, -0.5, { direction: 0, quality: "legendary" }),
            at(50, "cargo-wagon", 2.5, -2.5, { orientation: 0.25, inventory: { filters: [{ index: 1, name: "wood", quality: "normal", comparator: "=" }] } }),
            at(12, "stack-inserter", 4.5, 1.5, { direction: 12, quality: "legendary" }),
            ...belts(31, 3, 5.5, 1.5),
        ], { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const base = readOf(stored);
        expect(base.build.suggested_target?.build_limit).toBeDefined();

        const withRawContents = (contents: { slot: number; item: ReturnType<typeof itemRef>; count: number }[]): StoredBuild => ({
            ...stored,
            entities: stored.entities.map(entity => entity.entity_number === 50 ? { ...entity, contents } as typeof entity : entity),
        });
        for (const bad of [
            [{ slot: 1, item: COAL, count: 5000 }],
            [{ slot: 1, item: PLATE, count: 1 }, { slot: 1, item: PLATE, count: 1 }],
            [{ slot: 1, item: COAL, count: 5 }],
        ]) {
            expect(readOf(withRawContents(bad)).build.suggested_target).toEqual(base.build.suggested_target);
        }
    });

    it("settles a stated-chest loop before marking a belt-fed infinity chest itemless", () => {
        // wagon 50 (iron-ore stated) -> arm 10 -> belt 31 -> arm 11 -> infinity-chest 52 -> direct arm 12 -> wagon 50
        // and arm 13 from infinity-chest 52 -> stone-furnace 1 (no recipe).
        const stored = savedBlueprinted([
            at(50, "cargo-wagon", 0.5, 0.5, { orientation: 0 }),
            at(10, "stack-inserter", 1.5, -1.5, { direction: 12, quality: "legendary" }),
            ...belts(31, 2, 2.5, -1.5),
            at(11, "stack-inserter", 2.5, -0.5, { direction: 0, quality: "legendary" }),
            at(52, "infinity-chest", 2.5, 0.5),
            at(12, "stack-inserter", 1.5, 0.5, { direction: 4, quality: "legendary" }),
            at(13, "stack-inserter", 3.5, 0.5, { direction: 12, quality: "legendary" }),
            at(1, "stone-furnace", 5, 0),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const read = readOf(edit(stored, 50, { contents: [{ slot: 1, item: ORE, count: 5 }] }));
        expect(read.build.notes.filter(note => note.code.startsWith("inserter-left-out"))).toEqual([]);
        expect(read.build.machines.map(machine => machine.recipe.name)).toEqual(["iron-plate"]);
    });

    it("keeps taker whitelists active while a stated container has an unknown incoming feed", () => {
        // steel-chest (unknown) -> arm 61 -> wagon (contents: []) -> arm 10 (whitelist iron-plate) -> belt 31 -> assembler.
        const belt_build = editBelt(savedBlueprinted([
            at(60, "steel-chest", -3.5, -1.5),
            at(61, "stack-inserter", -2.5, -1.5, { direction: 12, quality: "legendary" }),
            at(50, "cargo-wagon", 0.5, -1.5, { orientation: 0.25 }),
            at(10, "stack-inserter", 3.5, -1.5, { direction: 12, quality: "legendary", ...whitelist("iron-plate") }),
            ...belts(31, 3, 4.5, -1.5),
            at(1, "assembling-machine-3", 6.5, 1.5, { recipe: "iron-gear-wheel" }),
            arm(11, 6.5, -0.5),
            arm(12, 6.5, 3.5),
            at(52, "steel-chest", 6.5, 4.5),
        ], { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } }), 31, { lane_1: { item: null } });
        const base_belt = readOf(belt_build);
        const empty_belt = readOf(edit(belt_build, 50, { contents: [] }));
        expect(empty_belt.questions).toEqual(base_belt.questions);
        expect(empty_belt.build.belts.flatMap(belt => belt.lanes.map(lane => lane.ingredient))).toContainEqual(PLATE);

        // Same unknown feed into a wagon with contents: [] feeding an automatic-request silo keeps the blocker.
        const silo_build = savedBlueprinted([
            at(60, "steel-chest", 0.5, -8.5),
            arm(61, 0.5, -7.5),
            at(50, "cargo-wagon", 0.5, -6.5, { orientation: 0.25 }),
            arm(11, 0.5, -4.5, whitelist("iron-plate")),
            at(1, "rocket-silo", 0.5, 0.5, { recipe: "rocket-part", use_transitional_requests: true }),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        expect(readOf(silo_build).build.silo_blockers).toMatchObject([{ entity_number: 1, inserters: [1], drills: [] }]);
        expect(readOf(edit(silo_build, 50, { contents: [] })).build.silo_blockers).toMatchObject([{ entity_number: 1, inserters: [1], drills: [] }]);
        expect(readOf(edit(silo_build, 50, { contents: [{ slot: 1, item: COAL, count: 5 }] })).build.silo_blockers).toMatchObject([{ entity_number: 1, inserters: [1], drills: [] }]);
    });

    it("keeps unstated end-silo suggested_target free of automatic remove_cargo while letting stated remove_cargo count", () => {
        const lithium = savedSample("smelting/lithium-plate/lithium-plate-80-silo-chest-build.blueprint", "smelting/lithium-plate/lithium-plate-80-silo-chest-build.answers");
        expect(readOf(lithium).build.suggested_target?.target.items_per_second).toBe(92.8125);

        // A legendary speed-moduled gear assembler fed by a belt outruns one normal inserter into an end rocket silo.
        const fast_modules = { items: [{ id: { name: "speed-module-3", quality: "legendary" }, items: { in_inventory: [{ inventory: 4, stack: 0 }, { inventory: 4, stack: 1 }, { inventory: 4, stack: 2 }, { inventory: 4, stack: 3 }] } }] };
        const stored = savedBlueprinted([
            stock(51, -2.5, -1.5, "iron-plate"),
            at(9, "stack-inserter", -1.5, -1.5, { direction: 12, quality: "legendary" }),
            ...belts(31, 4, -0.5, -1.5),
            at(10, "stack-inserter", 2.5, -0.5, { quality: "legendary" }),
            at(1, "assembling-machine-3", 2.5, 1.5, { recipe: "iron-gear-wheel", quality: "legendary", ...fast_modules }),
            at(11, "inserter", 4.5, 1.5, { direction: 12 }),
            at(26, "rocket-silo", 9.5, 1.5, { recipe: "rocket-part" }),
        ], { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const unstated = readOf(stored);
        expect(siloOf(unstated).remove_cargo).toBe(true);
        const kept = readOf(edit(stored, 26, { remove_cargo: false }));
        const removed = readOf(edit(stored, 26, { remove_cargo: true }));
        expect(removed.build.suggested_target?.build_limit).toBeDefined();
        expect(unstated.build.suggested_target).toEqual(kept.build.suggested_target);
        expect(unstated.build.suggested_target?.target.items_per_second).toBeGreaterThan(removed.build.suggested_target!.target.items_per_second);
    });

    it("does not turn a waiting stated container into permanent whitelist stock, and handles partial unknown-feed matches and end silos", () => {
        // Blocker 1: stock(iron-ore) -> arm 6 -> car 50 ([]) -> arm 8 -> car 55 ([]) -> arm 10 (whitelist iron-plate) -> furnace 1.
        const wait_direct = savedBlueprinted([
            stock(60, -6.5, 1.5, "iron-ore"),
            at(6, "stack-inserter", -5.5, 1.5, { direction: 12, quality: "legendary" }),
            at(50, "car", -3.5, 1.5, { orientation: 0 }),
            at(8, "stack-inserter", -2.5, 1.5, { direction: 12, quality: "legendary" }),
            at(55, "car", -0.5, 1.5, { orientation: 0 }),
            at(10, "stack-inserter", 0.5, 1.5, { direction: 12, quality: "legendary", ...whitelist("iron-plate") }),
            at(1, "stone-furnace", 2, 1),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const wait_direct_read = readOf(edit(edit(wait_direct, 50, { contents: [] }), 55, { contents: [] }));
        expect(wait_direct_read.build.machines).toEqual([]);
        expect(wait_direct_read.build.layout.not_clocked.some(machine => machine.entity_number === 1 && machine.code === "furnace:no-product")).toBe(true);

        // Same through a belt between car 50 and car 55.
        const wait_belt = savedBlueprinted([
            stock(60, -9.5, 1.5, "iron-ore"),
            at(6, "stack-inserter", -8.5, 1.5, { direction: 12, quality: "legendary" }),
            at(50, "car", -6.5, 1.5, { orientation: 0 }),
            at(8, "stack-inserter", -5.5, 1.5, { direction: 12, quality: "legendary" }),
            ...belts(31, 3, -4.5, 1.5),
            at(9, "stack-inserter", -1.5, 1.5, { direction: 12, quality: "legendary" }),
            at(55, "car", -0.5, 1.5, { orientation: 0 }),
            at(10, "stack-inserter", 0.5, 1.5, { direction: 12, quality: "legendary", ...whitelist("iron-plate") }),
            at(1, "stone-furnace", 2, 1),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const wait_belt_read = readOf(edit(edit(wait_belt, 50, { contents: [] }), 55, { contents: [] }));
        expect(wait_belt_read.build.machines).toEqual([]);
        expect(wait_belt_read.build.layout.not_clocked.some(machine => machine.entity_number === 1 && machine.code === "furnace:no-product")).toBe(true);

        // Blocker 2a: partial match (rocket-fuel starting) behind unknown feed must not hide iron-plate blocker on auto-request silo.
        const multiWhitelist = (names: string[]) => ({
            use_filters: true, filter_mode: "whitelist",
            filters: names.map((name, index) => ({ index: index + 1, name, quality: "normal", comparator: "=" })),
        });
        const partial_silo = savedBlueprinted([
            at(60, "steel-chest", 0.5, -8.5),
            arm(61, 0.5, -7.5),
            at(50, "cargo-wagon", 0.5, -6.5, { orientation: 0.25 }),
            arm(11, 0.5, -4.5, multiWhitelist(["iron-plate", "rocket-fuel"])),
            at(1, "rocket-silo", 0.5, 0.5, { recipe: "rocket-part", use_transitional_requests: true }),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        expect(readOf(edit(partial_silo, 50, { contents: [{ slot: 1, item: ROCKET_FUEL, count: 5 }] })).build.silo_blockers)
            .toMatchObject([{ entity_number: 1, inserters: [1], drills: [] }]);

        // Blocker 2b: partial match (iron-ore starting) behind unknown feed must leave stone furnace ambiguous.
        const partial_furnace = savedBlueprinted([
            at(60, "steel-chest", 0.5, -8.5),
            arm(61, 0.5, -7.5),
            at(50, "cargo-wagon", 0.5, -6.5, { orientation: 0.25 }),
            arm(11, 0.5, -4.5, multiWhitelist(["iron-ore", "iron-plate"])),
            at(1, "stone-furnace", 0, -3),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const partial_furnace_read = readOf(edit(partial_furnace, 50, { contents: [{ slot: 1, item: ORE, count: 5 }] }));
        expect(partial_furnace_read.build.machines).toEqual([]);
        expect(partial_furnace_read.build.layout.not_clocked.some(machine => machine.entity_number === 1 && machine.code === "furnace:no-product")).toBe(true);

        // Blocker 3: end silo (automatic requests off) behind unknown feed + wagon contents: [] + rocket-fuel whitelist must not turn on remove_cargo.
        const end_unknown = savedBlueprinted([
            at(60, "steel-chest", 0.5, -8.5),
            arm(61, 0.5, -7.5),
            at(50, "cargo-wagon", 0.5, -6.5, { orientation: 0.25 }),
            arm(11, 0.5, -4.5, whitelist("rocket-fuel")),
            at(1, "rocket-silo", 0.5, 0.5, { recipe: "rocket-part" }),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        expect(siloOf(readOf(end_unknown))).not.toHaveProperty("remove_cargo");
        expect(siloOf(readOf(edit(end_unknown, 50, { contents: [] })))).not.toHaveProperty("remove_cargo");
        // Confirm the read still names the upstream steel chest as unknown so the user has something to answer.
        expect(readOf(edit(end_unknown, 50, { contents: [] })).build.notes).toContainEqual(expect.objectContaining({ code: "chest:item-unknown", entity_number: 60 }));
    });

    it("closes an unknown feed at a whitelisted arm without leaking uncertainty downstream", () => {
        const buildClosed = (end_entity: Parameters<typeof blueprintOf>[0][number]) => savedBlueprinted([
            at(60, "steel-chest", -9.5, 1.5),
            at(6, "stack-inserter", -8.5, 1.5, { direction: 12, quality: "legendary" }),
            at(50, "car", -6.5, 1.5, { orientation: 0 }),
            at(10, "stack-inserter", -5.5, 1.5, { direction: 12, quality: "legendary", ...whitelist("iron-ore") }),
            at(55, "car", -3.5, 1.5, { orientation: 0 }),
            at(11, "stack-inserter", -2.5, 1.5, { direction: 12, quality: "legendary", ...whitelist("iron-plate") }),
            end_entity,
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });

        const furnace_read = readOf(edit(edit(buildClosed(at(1, "stone-furnace", -1, 1)), 50, { contents: [] }), 55, { contents: [] }));
        expect(furnace_read.build.machines).toEqual([]);
        expect(furnace_read.build.layout.not_clocked.some(machine => machine.entity_number === 1 && machine.code === "furnace:no-product")).toBe(true);

        const silo_read = readOf(edit(edit(buildClosed(at(1, "rocket-silo", 2.5, 1.5, { recipe: "rocket-part", use_transitional_requests: true })), 50, { contents: [] }), 55, { contents: [] }));
        expect(silo_read.build.silo_blockers).toBeUndefined();
    });
});

describe("shared unknown-feed rule table", () => {
    const feeds = ["unknown", "filter", "contents", "none"] as const;
    const takers = ["none", "one", "two"] as const;
    const targets = ["furnace", "belt", "unstated-car", "auto-silo"] as const;
    const multiWhitelist = (names: string[]) => ({
        use_filters: true, filter_mode: "whitelist",
        filters: names.map((name, index) => ({ index: index + 1, name, quality: "normal", comparator: "=" })),
    });

    const table_cases = feeds.flatMap(feed => takers.flatMap(taker => targets.map(target => ({ feed, taker, target }))));
    it.each(table_cases)("feed=$feed taker=$taker target=$target", ({ feed, taker, target }) => {
        const feeder_entities = feed === "none" ? [] : [
            at(60, feed === "contents" ? "car" : "steel-chest", -3.5, -1.5, feed === "contents" ? { orientation: 0 } : {}),
            at(61, "stack-inserter", -2.5, -1.5, { direction: 12, quality: "legendary", ...(feed === "filter" ? whitelist("iron-plate") : {}) }),
        ];
        const taker_filter = taker === "none" ? {} : taker === "one" ? whitelist("iron-plate") : multiWhitelist(["iron-ore", "iron-plate"]);
        const target_entities = target === "furnace"
            ? [at(1, "stone-furnace", 5, -2)]
            : target === "belt"
                ? [...belts(31, 3, 4.5, -1.5), at(11, "stack-inserter", 7.5, -1.5, { direction: 12, quality: "legendary" }), at(1, "stone-furnace", 9, -2)]
                : target === "unstated-car"
                    ? [at(55, "car", 5.5, -1.5, { orientation: 0 }), at(11, "stack-inserter", 6.5, -1.5, { direction: 12, quality: "legendary" }), at(1, "stone-furnace", 8, -2)]
                    : [at(1, "rocket-silo", 8.5, -1.5, { recipe: "rocket-part", use_transitional_requests: true })];
        const base_stored = savedBlueprinted([
            ...feeder_entities,
            at(50, "cargo-wagon", 0.5, -1.5, { orientation: 0.25 }),
            at(10, "stack-inserter", 3.5, -1.5, { direction: 12, quality: "legendary", ...taker_filter }),
            ...target_entities,
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const fed_stored = feed === "contents" ? edit(base_stored, 60, { contents: [{ slot: 1, item: PLATE, count: 5 }] }) : base_stored;
        const stated_stored = edit(fed_stored, 50, { contents: [{ slot: 1, item: ORE, count: 5 }] });
        const stated_read = readOf(stated_stored);

        if (feed === "unknown") {
            const unstated_read = readOf(fed_stored);
            expect(outcomeOf(stated_read)).toEqual(outcomeOf(unstated_read));
            expect(unusedOf(stated_read)).toEqual([...unusedOf(unstated_read), { entity_number: 50, field: "contents" }]);
            const empty_read = readOf(edit(fed_stored, 50, { contents: [] }));
            expect(outcomeOf(empty_read)).toEqual(outcomeOf(unstated_read));
            expect(unusedOf(empty_read)).toEqual([...unusedOf(unstated_read), { entity_number: 50, field: "contents" }]);
            return;
        }
        expect(unusedOf(stated_read)).not.toContainEqual({ entity_number: 50, field: "contents" });
        expect(unusedOf(readOf(edit(fed_stored, 50, { contents: [] })))).not.toContainEqual({ entity_number: 50, field: "contents" });
        // Known feeds: stated iron-ore plus feed (iron-plate for filter/contents, nothing for none).
        const has_plate = feed === "filter" || feed === "contents";
        const expects_ore = taker !== "one";
        const expects_plate = has_plate && taker !== "none" || has_plate;
        if (target === "auto-silo") {
            // An unfilled steel chest is unlisted now that takers no longer supply it, so the silo check's own walk does not see arm 61.
            const carries_cargo = expects_ore || (expects_plate && feed !== "filter");
            expect(Boolean(stated_read.build.silo_blockers?.length)).toBe(carries_cargo);
            return;
        }
        const recipes = stated_read.build.machines.map(machine => machine.recipe.name);
        if (expects_ore && expects_plate) expect(recipes).toEqual([]);
        else if (expects_ore) expect(recipes).toEqual(["iron-plate"]);
        else if (expects_plate) expect(recipes).toEqual(["steel-plate"]);
        else expect(recipes).toEqual([]);
    });

    it.each(["cargo-wagon", "car", "rocket-silo"] as const)("drops unused stated coal from effective %s rows so furnace fuel matches the unstated build", kind => {
        const is_silo = kind === "rocket-silo";
        const chest = is_silo
            ? at(50, "rocket-silo", 0.5, -4.5, { recipe: "rocket-part" })
            : at(50, kind, 0.5, -1.5, kind === "cargo-wagon" ? { orientation: 0.25 } : { orientation: 0 });
        const stored = savedBlueprinted([
            at(60, "steel-chest", 0.5, is_silo ? -10.5 : -3.5),
            arm(61, 0.5, is_silo ? -9.5 : -2.5),
            chest,
            arm(10, 0.5, 0.5),
            at(1, "stone-furnace", 0, 2, { recipe: "iron-plate" }),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const coal = is_silo ? [{ item: COAL, count: 5 }] : [{ slot: 1, item: COAL, count: 5 }];
        const unstated = readOf(stored);
        const stated = readOf(edit(stored, 50, { contents: coal }));
        expect(outcomeOf(stated)).toEqual(outcomeOf(unstated));
        expect(unusedOf(stated)).toEqual([...unusedOf(unstated), { entity_number: 50, field: "contents" }]);
        const stated_config = unsourcedConfigOf(stated, 60);
        expect(fuelReachesMachine(stated_config, machineByNumber(stated, 1)!.id, COAL)).toBe(false);
        expect(machineFuelOf(machineByNumber(stated, 1)!, stated_config)).toEqual(WOOD);
    });

    it("preserves a separate known incoming feed when unused contents are ignored behind an unknown feed", () => {
        const withSeparateFeed = (item: string, end_entities: Parameters<typeof blueprintOf>[0]) => savedBlueprinted([
            at(60, "steel-chest", -3.5, -1.5),
            at(61, "stack-inserter", -2.5, -1.5, { direction: 12, quality: "legendary" }),
            stock(62, 0.5, -4.5, item),
            arm(63, 0.5, -3.5),
            at(50, "cargo-wagon", 0.5, -1.5, { orientation: 0.25 }),
            at(10, "stack-inserter", 3.5, -1.5, { direction: 12, quality: "legendary" }),
            ...end_entities,
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });

        // Auto-request silo keeps blocker from known iron-ore feed.
        const auto_silo = withSeparateFeed("iron-ore", [at(1, "rocket-silo", 8.5, -1.5, { recipe: "rocket-part", use_transitional_requests: true })]);
        expect(outcomeOf(readOf(edit(auto_silo, 50, { contents: [] })))).toEqual(outcomeOf(readOf(auto_silo)));
        expect(readOf(edit(auto_silo, 50, { contents: [] })).build.silo_blockers).toBeDefined();

        // End silo with known rocket-fuel feed keeps remove_cargo off.
        const end_silo = withSeparateFeed("rocket-fuel", [at(1, "rocket-silo", 8.5, -1.5, { recipe: "rocket-part" })]);
        expect(outcomeOf(readOf(edit(end_silo, 50, { contents: [] })))).toEqual(outcomeOf(readOf(end_silo)));
        expect(siloOf(readOf(edit(end_silo, 50, { contents: [] })))).not.toHaveProperty("remove_cargo");

        // Furnace keeps iron-plate recipe directly, through a belt, and through an unstated car.
        for (const end_entities of [
            [at(1, "stone-furnace", 5, -2)],
            [...belts(31, 3, 4.5, -1.5), at(11, "stack-inserter", 7.5, -1.5, { direction: 12, quality: "legendary" }), at(1, "stone-furnace", 9, -2)],
            [at(55, "car", 5.5, -1.5, { orientation: 0 }), at(11, "stack-inserter", 6.5, -1.5, { direction: 12, quality: "legendary" }), at(1, "stone-furnace", 8, -2)],
        ]) {
            const stored = withSeparateFeed("iron-ore", end_entities);
            const stated = readOf(edit(stored, 50, { contents: [] }));
            expect(outcomeOf(stated)).toEqual(outcomeOf(readOf(stored)));
            expect(stated.build.machines.map(machine => machine.recipe.name)).toEqual(["iron-plate"]);
        }
    });

    it.each([
        ["direct", [at(1, "stone-furnace", 5, -2)]],
        ["belt", [...belts(31, 3, 4.5, -1.5), at(11, "stack-inserter", 7.5, -1.5, { direction: 12, quality: "legendary" }), at(1, "stone-furnace", 9, -2)]],
        ["unstated-car", [at(55, "car", 5.5, -1.5, { orientation: 0 }), at(11, "stack-inserter", 6.5, -1.5, { direction: 12, quality: "legendary" }), at(1, "stone-furnace", 8, -2)]],
    ] as const)("matches the cleared build for both inserter orders when unused contents sit beside two separate feeds (%s)", (_kind, end_entities) => {
        const arm_x = _kind === "direct" ? 5.5 : _kind === "belt" ? 9.5 : 8.5;
        for (const [ore_arm, first_item, second_item, expected_recipes] of [
            [63, "iron-ore", "iron-plate", ["steel-plate"]],
            [63, "iron-plate", "iron-ore", ["iron-plate"]],
            [3, "iron-ore", "iron-plate", _kind === "belt" ? ["steel-plate"] : []],
        ] as const) {
            const stored = savedBlueprinted([
                at(60, "steel-chest", -3.5, -1.5),
                at(61, "stack-inserter", -2.5, -1.5, { direction: 12, quality: "legendary" }),
                stock(62, 0.5, -4.5, first_item),
                arm(ore_arm, 0.5, -3.5),
                at(50, "cargo-wagon", 0.5, -1.5, { orientation: 0.25 }),
                at(10, "stack-inserter", 3.5, -1.5, { direction: 12, quality: "legendary" }),
                stock(70, arm_x, -4.5, second_item),
                arm(71, arm_x, -3.5),
                ...end_entities,
            ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
            const unstated = readOf(stored);
            const stated = readOf(edit(stored, 50, { contents: [] }));
            expect(unstated.build.machines.map(machine => machine.recipe.name)).toEqual(expected_recipes);
            expect(outcomeOf(stated)).toEqual(outcomeOf(unstated));
            expect(unusedOf(stated)).toEqual([...unusedOf(unstated), { entity_number: 50, field: "contents" }]);
        }
    });

    it("handles barred belt-fed infinity chests and ignored stated contents in the same read", () => {
        const base_entities = [
            // Stated wagon with unknown feed plus two separate feeds (needs ignored_stated re-run).
            at(60, "steel-chest", -3.5, -1.5),
            at(61, "stack-inserter", -2.5, -1.5, { direction: 12, quality: "legendary" }),
            stock(62, 0.5, -4.5, "iron-ore"),
            arm(63, 0.5, -3.5),
            at(50, "cargo-wagon", 0.5, -1.5, { orientation: 0.25 }),
            at(10, "stack-inserter", 3.5, -1.5, { direction: 12, quality: "legendary" }),
            stock(70, 5.5, -4.5, "iron-plate"),
            arm(71, 5.5, -3.5),
            at(1, "stone-furnace", 5, -2),
            // Separate belt-fed infinity chest fed on both lanes by known ore (latches iron-ore without arm 84).
            stock(79, 0.5, 4.5, "iron-ore"),
            arm(80, 0.5, 5.5),
            stock(78, 0.5, 8.5, "iron-ore"),
            arm(77, 0.5, 7.5, { direction: 8 }),
            ...belts(90, 3, 0.5, 6.5),
            arm(81, 2.5, 7.5),
            at(82, "infinity-chest", 2.5, 8.5, { infinity_settings: { remove_unfiltered_items: false } }),
            arm(85, 3.5, 8.5, { direction: 12 }),
            at(86, "stone-furnace", 5, 8),
        ];
        // Without the unknown drop onto belt 91, chest 82 latches iron-ore and furnace 86 picks iron-plate.
        const latched = readOf(savedBlueprinted(base_entities, { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } }));
        expect(latched.build.machines.find(m => m.id === latched.numbers.machines[86])?.recipe.name).toBe("iron-plate");

        // Adding the unknown drop triggers `open` -> `barred` for chest 82 alongside `ignored_stated` for wagon 50.
        const stored = savedBlueprinted([
            ...base_entities,
            at(83, "steel-chest", 1.5, 4.5),
            arm(84, 1.5, 5.5),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const unstated = readOf(stored);
        const stated = readOf(edit(stored, 50, { contents: [] }));
        expect(outcomeOf(stated)).toEqual(outcomeOf(unstated));
        expect(unusedOf(stated)).toEqual([...unusedOf(unstated), { entity_number: 50, field: "contents" }]);
        expect(stated.stated.find(s => s.entity_number === 50 && s.field === "contents")?.state).toBe("unused");
        expect(stated.build.machines.find(m => m.id === stated.numbers.machines[86])).toBeUndefined();
        expect(stated.questions).toEqual([]);
    });

    it("keeps a downstream stated car active when only an upstream stated wagon has an unknown feed", () => {
        const base = editBelt(savedBlueprinted([
            at(60, "steel-chest", -3.5, -1.5),
            at(61, "stack-inserter", -2.5, -1.5, { direction: 12, quality: "legendary" }),
            stock(62, 0.5, -4.5, "iron-ore"),
            arm(63, 0.5, -3.5),
            at(50, "cargo-wagon", 0.5, -1.5, { orientation: 0.25 }),
            at(10, "stack-inserter", 3.5, -1.5, { direction: 12, quality: "legendary" }),
            ...belts(31, 3, 4.5, -1.5),
            at(11, "stack-inserter", 7.5, -1.5, { direction: 12, quality: "legendary" }),
            at(55, "car", 9.5, -1.5, { orientation: 0 }),
            at(12, "stack-inserter", 10.5, -1.5, { direction: 12, quality: "legendary" }),
            at(1, "stone-furnace", 12, -2),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } }), 31, { lane_1: { item: null } });
        const car_stated = edit(base, 55, { contents: [{ slot: 1, item: PLATE, count: 5 }] });
        const unstated = readOf(car_stated);
        const stated = readOf(edit(car_stated, 50, { contents: [{ slot: 1, item: PLATE, count: 5 }] }));
        expect(outcomeOf(stated)).toEqual(outcomeOf(unstated));
        expect(stated.stated.find(s => s.entity_number === 50 && s.field === "contents")?.state).toBe("unused");
        expect(stated.stated.find(s => s.entity_number === 55 && s.field === "contents")?.state).toBe("used");
        expect(unusedOf(stated)).toEqual([...unusedOf(unstated), { entity_number: 50, field: "contents" }]);
        expect(stated.build.machines).toEqual([]);
    });

    it("does not keep a belt-fed infinity chest barred after dropping the upstream stated wagon that opened it", () => {
        const stored = savedBlueprinted([
            // Wagon 50 with unknown feed + known iron-ore feed, translated (+4, +5), dropping onto belt 94 via arm 84.
            at(60, "steel-chest", 0.5, 3.5),
            at(61, "stack-inserter", 1.5, 3.5, { direction: 12, quality: "legendary" }),
            stock(62, 4.5, 0.5, "iron-ore"),
            arm(63, 4.5, 1.5),
            at(50, "cargo-wagon", 4.5, 3.5, { orientation: 0.25 }),
            arm(84, 4.5, 5.5),
            // Belt-fed infinity chest fed on both lanes by known ore (extended belt 90..96).
            stock(79, 0.5, 4.5, "iron-ore"),
            arm(80, 0.5, 5.5),
            stock(78, 0.5, 8.5, "iron-ore"),
            arm(77, 0.5, 7.5, { direction: 8 }),
            ...belts(90, 7, 0.5, 6.5),
            arm(81, 6.5, 7.5),
            at(82, "infinity-chest", 6.5, 8.5, { infinity_settings: { remove_unfiltered_items: false } }),
            arm(85, 7.5, 8.5, { direction: 12 }),
            at(86, "stone-furnace", 9, 8),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const unstated = readOf(stored);
        const stated = readOf(edit(stored, 50, { contents: [{ slot: 1, item: PLATE, count: 5 }] }));
        expect(outcomeOf(stated)).toEqual(outcomeOf(unstated));
        expect(stated.stated.find(s => s.entity_number === 50 && s.field === "contents")?.state).toBe("unused");
        expect(unusedOf(stated)).toEqual([...unusedOf(unstated), { entity_number: 50, field: "contents" }]);
        expect(stated.build.machines.find(m => m.id === stated.numbers.machines[86])?.recipe.name).toBe("iron-plate");
    });

    it("keeps the second and third stated wagons active in a three-wagon chain when only the first has an unknown feed", () => {
        const base = editBelt(editBelt(savedBlueprinted([
            at(60, "steel-chest", -3.5, -1.5),
            at(61, "stack-inserter", -2.5, -1.5, { direction: 12, quality: "legendary" }),
            stock(62, 0.5, -4.5, "iron-ore"),
            arm(63, 0.5, -3.5),
            at(50, "cargo-wagon", 0.5, -1.5, { orientation: 0.25 }),
            at(10, "stack-inserter", 3.5, -1.5, { direction: 12, quality: "legendary" }),
            ...belts(31, 3, 4.5, -1.5),
            at(11, "stack-inserter", 7.5, -1.5, { direction: 12, quality: "legendary" }),
            at(51, "cargo-wagon", 10.5, -1.5, { orientation: 0.25 }),
            at(12, "stack-inserter", 13.5, -1.5, { direction: 12, quality: "legendary" }),
            ...belts(36, 3, 14.5, -1.5),
            at(13, "stack-inserter", 17.5, -1.5, { direction: 12, quality: "legendary" }),
            at(52, "cargo-wagon", 20.5, -1.5, { orientation: 0.25 }),
            at(14, "stack-inserter", 23.5, -1.5, { direction: 12, quality: "legendary" }),
            at(1, "stone-furnace", 25, -2),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } }), 31, { lane_1: { item: null } }), 36, { lane_1: { item: null } });
        const tail_stated = edit(edit(base, 51, { contents: [{ slot: 1, item: ORE, count: 5 }] }), 52, { contents: [{ slot: 1, item: PLATE, count: 5 }] });
        const unstated = readOf(tail_stated);
        const stated = readOf(edit(tail_stated, 50, { contents: [{ slot: 1, item: PLATE, count: 5 }] }));
        expect(outcomeOf(stated)).toEqual(outcomeOf(unstated));
        expect(stated.stated.find(s => s.entity_number === 50 && s.field === "contents")?.state).toBe("unused");
        expect(stated.stated.find(s => s.entity_number === 51 && s.field === "contents")?.state).toBe("used");
        expect(stated.stated.find(s => s.entity_number === 52 && s.field === "contents")?.state).toBe("used");
        expect(unusedOf(stated)).toEqual([...unusedOf(unstated), { entity_number: 50, field: "contents" }]);
        expect(stated.build.machines).toEqual([]);
    });

    it("drops two independent stated wagons with unknown feeds together", () => {
        const stored = savedBlueprinted([
            at(60, "steel-chest", -3.5, -1.5),
            at(61, "stack-inserter", -2.5, -1.5, { direction: 12, quality: "legendary" }),
            at(50, "cargo-wagon", 0.5, -1.5, { orientation: 0.25 }),
            at(10, "stack-inserter", 3.5, -1.5, { direction: 12, quality: "legendary" }),
            at(1, "stone-furnace", 5, -2),
            at(70, "steel-chest", -3.5, 4.5),
            at(71, "stack-inserter", -2.5, 4.5, { direction: 12, quality: "legendary" }),
            at(55, "cargo-wagon", 0.5, 4.5, { orientation: 0.25 }),
            at(11, "stack-inserter", 3.5, 4.5, { direction: 12, quality: "legendary" }),
            at(2, "stone-furnace", 5, 4),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const unstated = readOf(stored);
        const stated = readOf(edit(edit(stored, 50, { contents: [{ slot: 1, item: ORE, count: 5 }] }), 55, { contents: [{ slot: 1, item: ORE, count: 5 }] }));
        expect(outcomeOf(stated)).toEqual(outcomeOf(unstated));
        expect(stated.stated.filter(s => s.field === "contents" && s.state === "unused").map(s => s.entity_number)).toEqual([50, 55]);
        expect(unusedOf(stated)).toEqual([
            ...unusedOf(unstated),
            { entity_number: 50, field: "contents" },
            { entity_number: 55, field: "contents" },
        ]);
    });
});
