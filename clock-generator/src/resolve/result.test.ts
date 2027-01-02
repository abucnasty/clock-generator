// One resolved build result (ready or partial), one list of stated values with each statement's state and calculated
// override value from the same single read, named repairs, section precedence, retries, and full sample cases.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { arm, at, belts, blueprintOf, encode, importOf, type RawEntity } from "../../tests/import/layout-builds";
import { GEAR, GEARS, IRON, ORE, outputAt, requester, ROCKET, STICKS, wiredFoundries } from "../../tests/import/made-builds";
import type { StoredBuild } from "../build/build";
import { setBeltAdditions, setEntityAdditions } from "../build/edits/additions";
import { moveEntities } from "../build/edits/entities";
import { editInOneStep } from "../build/edits/one-step";
import { setValues } from "../build/edits/values";
import type { BeltConfig } from "../config";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { beltRowOf } from "../import/assemble-belts";
import { withExports } from "../import/export-lanes";
import type { BuildGeometry } from "../import/geometry-paths";
import type { BeltId } from "../import/ids";
import type { ImportBuild, ImportInputs } from "../import/outcome";
import { collectAssemblyMarks } from "../import/stated-marks";
import by_product_fixture from "../import/fixtures/by-product.json";
import type { LayoutBuildRead, ReadyBuildRead } from "../layout-build/read";
import { editDataOf } from "../stored-build/edit-data";
import { storedBuildOfPaste } from "../stored-build/of-paste";
import { readStoredBuild } from "../stored-build/read";
import { isPasteAnswerUsed, statedValuesOf, type StatedValue } from "./result";
const unusedOf = (read: { stated: readonly { entity_number: number; field: string; state: string; lane?: 1 | 2 }[] }) => read.stated.filter(e => e.state === "unused" && e.field !== "override_stack_size").map(e => ({ entity_number: e.entity_number, field: e.field, ...("lane" in e && e.lane !== undefined && { lane: e.lane }) }));

const ENGINE = path.resolve(__dirname, "../..");
const json = <T>(rel: string): T => JSON.parse(fs.readFileSync(path.join(ENGINE, rel), "utf8")) as T;
const textOf = (rel: string) => fs.readFileSync(path.join(ENGINE, rel), "utf8").trim();
const DATA = json<FactorioData>("resources/data-filtered.json");
const EDIT_DATA = editDataOf(DATA);
const ALL_RESEARCH = json<ImportInputs["research"]>("src/import/fixtures/parts/all-research.json");
const NO_RESEARCH: ImportInputs["research"] = {
    profile: "Test",
    template: "no-research",
    bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} },
};

const STONE = itemRef("stone");
const COAL = itemRef("coal");
const PLATE = itemRef("iron-plate");
const COPPER_ORE = itemRef("copper-ore");
const NUTRIENTS = itemRef("nutrients");

function readOf(build: StoredBuild): LayoutBuildRead {
    const outcome = readStoredBuild(structuredClone(build), DATA);
    if (outcome.kind !== "read") throw new Error("reason" in outcome ? outcome.reason : outcome.problem);
    return outcome;
}

function readyOf(build: StoredBuild): ReadyBuildRead {
    const read = readOf(build);
    if (read.status !== "ready") throw new Error(`expected ready build, got partial: ${read.missing.map(m => m.kind).join(", ")}`);
    return read;
}

function savedBlueprinted(
    entities: readonly RawEntity[],
    extra: {
        setpoint?: Partial<StoredBuild["setpoint"]>;
        research?: ImportInputs["research"];
        answers?: ImportInputs["answers"];
        selection?: number[];
        section_product?: ReturnType<typeof itemRef>;
    } = {},
): StoredBuild {
    const text = encode(blueprintOf([...entities]));
    const research = extra.research ?? ALL_RESEARCH;
    const answers = extra.answers ?? {};
    const inputs: ImportInputs = {
        research,
        answers,
        setpoint: { item: extra.setpoint?.item ?? null, copies: extra.setpoint?.copies ?? 1 },
        ...(extra.selection !== undefined && { selection: extra.selection }),
        ...(extra.section_product !== undefined && { sectionProduct: extra.section_product }),
    };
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

function editEntity(stored: StoredBuild, entity_number: number, patch: Parameters<typeof setEntityAdditions>[1]): StoredBuild {
    const outcome = setEntityAdditions([entity_number], patch)(stored, EDIT_DATA);
    if (outcome.kind !== "edited") throw new Error(outcome.reason);
    return outcome.build;
}

function editBelt(stored: StoredBuild, entity_number: number, patch: Parameters<typeof setBeltAdditions>[1]): StoredBuild {
    const outcome = setBeltAdditions(entity_number, patch)(stored, EDIT_DATA);
    if (outcome.kind !== "edited") throw new Error(outcome.reason);
    return outcome.build;
}

function editSteps(stored: StoredBuild, edits: Parameters<typeof editInOneStep>[0]): StoredBuild {
    const outcome = editInOneStep(edits)(stored, EDIT_DATA);
    if (outcome.kind !== "edited") throw new Error(outcome.reason);
    return outcome.build;
}

const findStated = (read: LayoutBuildRead, at: number, field: string, lane?: 1 | 2): StatedValue | undefined =>
    read.stated.find(s => s.entity_number === at && s.field === field && ("lane" in s ? s.lane : undefined) === lane);

const findLineStated = (read: LayoutBuildRead, line: number, field: string, lane?: 1 | 2): StatedValue | undefined =>
    read.stated.find(s => ("line" in s ? s.line : undefined) === line && s.field === field && ("lane" in s ? s.lane : undefined) === lane);

const beltByLine = (read: LayoutBuildRead, first: number): BeltConfig => {
    const id = read.build.layout.lines.find(l => l.first === first)?.belt;
    const row = read.build.belts.find(b => b.id === id);
    if (!row) throw new Error(`no belt row for line ${first}`);
    return row;
};

/** Belt-drill fixture accepted by `drillBeltsOf` with 0 mining prod bonus and belt stack 4. */
function drillOntoBeltLayout(): StoredBuild {
    const text = textOf("resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.scaffold");
    const research: ImportInputs["research"] = {
        ...NO_RESEARCH,
        bonuses: { ...ALL_RESEARCH.bonuses, mining_drill_productivity_bonus: 0, belt_stack_size_bonus: 3 },
    };
    const inputs: ImportInputs = { research, answers: {}, setpoint: { item: itemRef("stone-brick"), copies: 1 } };
    const stored = storedBuildOfPaste(text, inputs, importOf(text, inputs), DATA, { items_per_second: 0.5 });
    if ("kind" in stored) throw new Error(stored.problem);
    return stored;
}

describe("one resolved build: ready vs partial and missing list", () => {
    it("returns status: 'partial' with missing entries and no config for every blocking kind", () => {
        // 1. setpoint-item
        const no_setpoint = readOf(savedBlueprinted(GEARS));
        expect(no_setpoint.status).toBe("partial");
        expect("config" in no_setpoint).toBe(false);
        if (no_setpoint.status === "partial") expect(no_setpoint.missing.map(m => m.kind)).toEqual(["setpoint-item"]);

        // 2. blocking question (lane-item)
        const open_q = readOf(savedBlueprinted([
            at(1, "assembling-machine-3", 2.5, 1.5, { recipe: "electronic-circuit" }),
            ...belts(10, 4, 0.5, -1.5),
            arm(15, 2.5, -0.5),
        ], { setpoint: { item: itemRef("electronic-circuit"), items_per_second: 1, copies: 1 } }));
        expect(open_q.status).toBe("partial");
        if (open_q.status === "partial") expect(open_q.missing.map(m => m.kind)).toEqual(["question", "question"]);

        // 3. belt-conflict
        const base_gears = savedBlueprinted(GEARS, { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const conflict_build: StoredBuild = {
            ...base_gears,
            entities: base_gears.entities.map(e => {
                if (e.entity_number === 31 && e.kind === "belt") return { ...e, flow_direction: 4 as const };
                if (e.entity_number === 32 && e.kind === "belt") return { ...e, flow_direction: 8 as const };
                return e;
            }),
        };
        const conflict_read = readOf(conflict_build);
        expect(conflict_read.status).toBe("partial");
        if (conflict_read.status === "partial") expect(conflict_read.missing.map(m => m.kind)).toEqual(["belt-conflict"]);
        expect(findStated(conflict_read, 31, "flow_direction")).toMatchObject({ state: "waiting", calculated: { kind: "none" } });
        expect(findStated(conflict_read, 32, "flow_direction")).toMatchObject({ state: "waiting", calculated: { kind: "none" } });

        // 4. missing-circuit-recipe (wired foundry with set_recipe and no chosen recipe)
        const circuit_text = encode(wiredFoundries());
        const circuit_inputs: ImportInputs = { research: ALL_RESEARCH, answers: {}, setpoint: { item: GEAR, copies: 1 } };
        const circuit_stored = storedBuildOfPaste(circuit_text, circuit_inputs, importOf(circuit_text, circuit_inputs), DATA, { items_per_second: 1 });
        if ("kind" in circuit_stored) throw new Error(circuit_stored.problem);
        const circuit_recipe = readOf(circuit_stored);
        expect(circuit_recipe.status).toBe("partial");
        if (circuit_recipe.status === "partial") expect(circuit_recipe.missing.map(m => m.kind)).toContain("missing-circuit-recipe");

        // 5. requester-blocker (circuit-set requester chest)
        const req_text = encode(requester);
        const req_inputs: ImportInputs = { research: ALL_RESEARCH, answers: {}, setpoint: { item: GEAR, copies: 1 } };
        const req_stored = storedBuildOfPaste(req_text, req_inputs, importOf(req_text, req_inputs), DATA, { items_per_second: 1 });
        if ("kind" in req_stored) throw new Error(req_stored.problem);
        const requester_block = readOf(req_stored);
        expect(requester_block.status).toBe("partial");
        if (requester_block.status === "partial") expect(requester_block.missing.map(m => m.kind)).toContain("requester-blocker");

        // 6. silo-blocker
        const silo_block = readOf(savedBlueprinted([
            at(1, "rocket-silo", 0.5, 0.5, { recipe: "rocket-part", use_transitional_requests: true }),
            arm(11, 0.5, -4.5),
            at(10, "infinity-chest", 0.5, -5.5, { infinity_settings: { filters: [{ index: 1, name: "iron-plate", quality: "normal", count: 100, mode: "at-least" }] } }),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } }));
        expect(silo_block.status).toBe("partial");
        if (silo_block.status === "partial") expect(silo_block.missing.map(m => m.kind)).toContain("silo-blocker");

        // 7. paste-cause (unknown recipe)
        const paste_cause = readOf(savedBlueprinted([
            at(1, "assembling-machine-3", 2.5, 1.5, { recipe: "not-a-real-recipe" }),
        ], { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } }));
        expect(paste_cause.status).toBe("partial");
        if (paste_cause.status === "partial") expect(paste_cause.missing.map(m => m.kind)).toContain("paste-cause");

        // 8. stated-contradiction
        const contradicted = readOf(editBelt(base_gears, 41, { lane_2: { item: PLATE } }));
        expect(contradicted.status).toBe("partial");
        if (contradicted.status === "partial") expect(contradicted.missing.map(m => m.kind)).toEqual(["stated-contradiction"]);

        // 9. unsourced-chest
        const unsourced = readOf(savedBlueprinted([
            at(50, "cargo-wagon", 0, 1.5, { orientation: 0 }),
            at(10, "stack-inserter", 1.5, 1.5, { direction: 12, quality: "legendary" }),
            at(1, "assembling-machine-3", 3.5, 1.5, { recipe: "iron-gear-wheel" }),
        ], { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } }));
        expect(unsourced.status).toBe("partial");
        if (unsourced.status === "partial") {
            expect(unsourced.missing).toContainEqual({ kind: "unsourced-chest", chest: { entity_number: 50, kind: "sourced" } });
        }
    });

    it("keeps status: 'ready' when only a non-blocking defaultable output-end question is open", () => {
        const stored = savedBlueprinted(outputAt(0, 3), { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const read = readyOf(stored);
        expect(read.questions.map(q => q.kind)).toEqual(["output-end"]);
        expect(read.config.machines.length).toBeGreaterThan(0);
    });
});

describe("calculated value of every override equals reading the build without that one statement", () => {
    it("matches the without-this-statement read for machine overrides (including with another statement on the same entity and neighbour)", () => {
        // Two stone furnaces (1 and 2) fed by belt 10..15 (coal + iron-ore), outputting onto belt 30..35.
        const entities: RawEntity[] = [
            at(1, "stone-furnace", 3, 2),
            arm(21, 2.5, 0.5, { direction: 0 }),
            arm(22, 2.5, 3.5, { direction: 0 }),
            at(2, "stone-furnace", 6, 2, { recipe: "iron-plate" }),
            arm(23, 5.5, 0.5, { direction: 0 }),
            arm(24, 5.5, 3.5, { direction: 0 }),
            ...belts(10, 6, 1.5, -0.5),
            ...belts(30, 6, 1.5, 4.5),
        ];
        const base = editBelt(savedBlueprinted(entities, { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } }), 10, {
            lane_1: { item: COAL },
            lane_2: { item: ORE },
        });
        // State crafting_speed, productivity, energy_consumption_bonus, fuel on machine 1 AND crafting_speed on neighbour machine 2.
        const all_stated = editSteps(base, [
            setEntityAdditions([1], { crafting_speed: 4, productivity: 25, energy_consumption_bonus: -0.5, fuel: COAL }),
            setEntityAdditions([2], { crafting_speed: 3 }),
        ]);
        const read = readyOf(all_stated);
        expect(unusedOf(read)).toEqual([]);

        // Without crafting_speed on machine 1 (keeping productivity, energy_consumption_bonus, fuel, and neighbour 2)
        const without_speed = readyOf(editEntity(all_stated, 1, { crafting_speed: undefined }));
        const m1_no_speed = without_speed.build.machines.find(m => m.id === without_speed.numbers.machines[1])!;
        expect(findStated(read, 1, "crafting_speed")).toMatchObject({ state: "used", calculated: { kind: "calculated", value: m1_no_speed.crafting_speed } });

        // Without productivity on machine 1
        const without_prod = readyOf(editEntity(all_stated, 1, { productivity: undefined }));
        const m1_no_prod = without_prod.build.machines.find(m => m.id === without_prod.numbers.machines[1])!;
        expect(findStated(read, 1, "productivity")).toMatchObject({ state: "used", calculated: { kind: "calculated", value: m1_no_prod.productivity } });

        // Without energy_consumption_bonus on machine 1
        const without_energy = readyOf(editEntity(all_stated, 1, { energy_consumption_bonus: undefined }));
        const m1_no_energy = without_energy.build.machines.find(m => m.id === without_energy.numbers.machines[1])!;
        expect(findStated(read, 1, "energy_consumption_bonus")).toMatchObject({
            state: "used",
            calculated: { kind: "calculated", value: m1_no_energy.energy_consumption_bonus ?? null },
        });

        // Flow field `fuel` has calculated: none
        expect(findStated(read, 1, "fuel")).toMatchObject({ state: "used", calculated: { kind: "none" } });

        // Nutrient burner (biochamber): energy_consumption_bonus calculated matches without-this-statement read
        const bio_base = editBelt(savedBlueprinted([
            at(1, "biochamber", 2.5, 1.5, { recipe: "rocket-fuel-from-jelly" }),
            ...belts(10, 4, 0.5, -1.5),
            arm(15, 2.5, -0.5),
        ], { setpoint: { item: itemRef("rocket-fuel"), items_per_second: 1, copies: 1 } }), 10, {
            lane_1: { item: NUTRIENTS },
            lane_2: { item: itemRef("jelly") },
        });
        const bio_stated = editEntity(bio_base, 1, { energy_consumption_bonus: 0.4, crafting_speed: 3 });
        const bio_read = readyOf(bio_stated);
        const bio_no_energy = readyOf(editEntity(bio_stated, 1, { energy_consumption_bonus: undefined }));
        expect(findStated(bio_read, 1, "energy_consumption_bonus")).toMatchObject({
            state: "used",
            calculated: { kind: "calculated", value: bio_no_energy.build.machines[0].energy_consumption_bonus ?? null },
        });
    });

    it("matches the without-this-statement read for drill, inserter, silo, and underground output_end overrides", () => {
        // ROCKET has drill 20 (mining into silo 26 via furnace/chest) and silo 26.
        const rocket = savedBlueprinted(ROCKET, { answers: { "drill-ore:20": ORE }, setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const rocket_stated = editSteps(rocket, [
            setEntityAdditions([20], { speed_bonus: 2, productivity: 50, enable_control: { mode: "ALWAYS" } }),
            setEntityAdditions([26], { crafting_speed: 5, productivity: 15, remove_cargo: false }),
        ]);
        const rocket_read = readyOf(rocket_stated);
        expect(unusedOf(rocket_read)).toEqual([]);

        const no_drill_speed = readyOf(editEntity(rocket_stated, 20, { speed_bonus: undefined }));
        expect(findStated(rocket_read, 20, "speed_bonus")).toMatchObject({
            state: "used",
            calculated: { kind: "calculated", value: no_drill_speed.build.drills[0].speed_bonus },
        });

        const no_drill_prod = readyOf(editEntity(rocket_stated, 20, { productivity: undefined }));
        expect(findStated(rocket_read, 20, "productivity")).toMatchObject({
            state: "used",
            calculated: { kind: "calculated", value: no_drill_prod.build.drills[0].productivity },
        });

        const no_drill_ctrl = readyOf(editEntity(rocket_stated, 20, { enable_control: undefined }));
        expect(findStated(rocket_read, 20, "enable_control")).toMatchObject({
            state: "used",
            calculated: { kind: "calculated", value: no_drill_ctrl.build.drills[0].overrides?.enable_control ?? null },
        });
        expect(findStated(rocket_read, 20, "ore")).toMatchObject({ state: "used", calculated: { kind: "none" } });

        const siloRow = (r: LayoutBuildRead) => r.build.chests.find((c): c is Extract<typeof c, { type: "rocket-silo" }> => c.type === "rocket-silo")!;
        expect(findStated(rocket_read, 26, "crafting_speed")).toMatchObject({
            state: "used",
            calculated: { kind: "calculated", value: siloRow(readyOf(editEntity(rocket_stated, 26, { crafting_speed: undefined }))).crafting_speed ?? null },
        });
        expect(findStated(rocket_read, 26, "productivity")).toMatchObject({
            state: "used",
            calculated: { kind: "calculated", value: siloRow(readyOf(editEntity(rocket_stated, 26, { productivity: undefined }))).productivity ?? 0 },
        });
        expect(findStated(rocket_read, 26, "remove_cargo")).toMatchObject({
            state: "used",
            calculated: { kind: "calculated", value: Boolean(siloRow(readyOf(editEntity(rocket_stated, 26, { remove_cargo: undefined }))).remove_cargo) },
        });

        // Inserter: enable_control + front_end_supply together on front-straight-end inserter 125 of STICKS
        const sticks = savedBlueprinted(STICKS, { setpoint: { item: itemRef("iron-stick"), items_per_second: 1, copies: 1 } });
        const sticks_stated = editEntity(sticks, 125, { enable_control: { mode: "ALWAYS" }, front_end_supply: "moving" });
        const sticks_read = readyOf(sticks_stated);
        const insRow = (r: LayoutBuildRead, n: number) => r.build.inserters.find(i => i.id === r.numbers.inserters[n])!;
        expect(findStated(sticks_read, 125, "enable_control")).toMatchObject({
            state: "used",
            calculated: { kind: "calculated", value: insRow(readyOf(editEntity(sticks_stated, 125, { enable_control: undefined })), 125).overrides?.enable_control ?? null },
        });
        const no_front = readyOf(editEntity(sticks_stated, 125, { front_end_supply: undefined }));
        const no_front_src = insRow(no_front, 125).source;
        expect(findStated(sticks_read, 125, "front_end_supply")).toMatchObject({
            state: "used",
            calculated: { kind: "calculated", value: no_front_src.type === "belt" ? no_front_src.front_end_supply ?? null : null },
        });

        // Unpaired output underground entrance: output_end calculated value is "drain"
        const ug_stored = savedBlueprinted(outputAt(0, 3), { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const ug_stated = editEntity(ug_stored, 9, { output_end: "shut" });
        const ug_read = readyOf(ug_stated);
        expect(findStated(ug_read, 9, "output_end")).toMatchObject({ state: "used", calculated: { kind: "calculated", value: "drain" } });
    });

    it("matches the without-this-statement read for every belt and lane override field", () => {
        const stored = savedBlueprinted(GEARS, { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        // State multiple belt/lane fields together on line 31 and neighbour line 41
        const all_stated = editSteps(stored, [
            setBeltAdditions(31, {
                flow_direction: 12,
                lane_1: { stack_size: 2, supply_rate: 10, lane_end: "infinite", sharing: "per_copy" },
                lane_2: { stack_size: 3, export_rate: 5 },
            }),
            setBeltAdditions(41, { flow_direction: 8, lane_2: { stack_size: 2 } }),
        ]);
        const read = readyOf(all_stated);
        expect(unusedOf(read)).toEqual([]);

        const without_flow = readyOf(editBelt(all_stated, 31, { flow_direction: undefined }));
        expect(findLineStated(read, 31, "flow_direction")).toMatchObject({
            state: "used",
            calculated: { kind: "calculated", value: beltByLine(without_flow, 31).flow_direction ?? null },
        });

        const without_stack1 = readyOf(editBelt(all_stated, 31, { lane_1: { stack_size: undefined } }));
        expect(findLineStated(read, 31, "stack_size", 1)).toMatchObject({
            state: "used",
            calculated: { kind: "calculated", value: beltByLine(without_stack1, 31).lanes[0].stack_size },
        });

        const without_supply1 = readyOf(editBelt(all_stated, 31, { lane_1: { supply_rate: undefined } }));
        expect(findLineStated(read, 31, "supply_rate", 1)).toMatchObject({
            state: "used",
            calculated: { kind: "calculated", value: beltByLine(without_supply1, 31).lanes[0].supply_rate ?? null },
        });

        const without_end1 = readyOf(editBelt(all_stated, 31, { lane_1: { lane_end: undefined } }));
        expect(findLineStated(read, 31, "lane_end", 1)).toMatchObject({
            state: "used",
            calculated: { kind: "calculated", value: beltByLine(without_end1, 31).lanes[0].lane_end?.kind ?? null },
        });

        const without_sharing1 = readyOf(editBelt(all_stated, 31, { lane_1: { sharing: undefined } }));
        expect(findLineStated(read, 31, "sharing", 1)).toMatchObject({
            state: "used",
            calculated: { kind: "calculated", value: beltByLine(without_sharing1, 31).lanes[0].sharing ?? null },
        });

        const without_export2 = readyOf(editBelt(all_stated, 31, { lane_2: { export_rate: undefined } }));
        const l2_no_export = beltByLine(without_export2, 31).lanes[1];
        expect(findLineStated(read, 31, "export_rate", 2)).toMatchObject({
            state: "used",
            calculated: { kind: "calculated", value: "consumption_per_second" in l2_no_export ? l2_no_export.consumption_per_second ?? null : null },
        });

        // By-product lane: calculated lane_end is "infinite", export_rate calculated is null
        const throttled = [...by_product_fixture.jellynut, ...by_product_fixture.jellynut_throttle] as RawEntity[];
        const bp_stored = savedBlueprinted(throttled, {
            research: NO_RESEARCH,
            setpoint: { item: itemRef("jelly"), items_per_second: 1, copies: 1 },
        });
        const bp_end = readyOf(editBelt(bp_stored, 11, { lane_2: { lane_end: "dead_end" } }));
        expect(findLineStated(bp_end, 11, "lane_end", 2)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: "infinite" } });
    });
});

describe("named repair 1: stated values that take a belt drill out count as used and name the cause", () => {
    it.each<[string, (b: StoredBuild) => StoredBuild, { entity_number: number; field: string; lane?: 1 | 2 }, string, RegExp]>([
        ["drill speed_bonus", b => editEntity(b, 7, { speed_bonus: 1 }), { entity_number: 7, field: "speed_bonus" }, "drill:belt-bonus", /stated speed bonus/i],
        ["drill productivity", b => editEntity(b, 7, { productivity: 10 }), { entity_number: 7, field: "productivity" }, "drill:belt-bonus", /stated productivity/i],
        ["drill enable_control AUTO", b => editEntity(b, 7, { enable_control: { mode: "AUTO" } }), { entity_number: 7, field: "enable_control" }, "drill:onto-belt", /stated enable control/i],
        ["drill enable_control CLOCKED", b => editEntity(b, 7, { enable_control: { mode: "CLOCKED", ranges: [{ start: 0, end: 10 }] } }), { entity_number: 7, field: "enable_control" }, "drill:onto-belt", /stated enable control/i],
        ["drill ore (non-stone when ore is asked)", b => editEntity({ ...b, setpoint: { ...b.setpoint, item: null } }, 7, { ore: COPPER_ORE }), { entity_number: 7, field: "ore" }, "drill:belt-ore", /stated ore/i],
        ["lane 2 stack_size", b => editBelt(b, 1, { lane_2: { stack_size: 3 } }), { entity_number: 1, field: "stack_size", lane: 2 }, "drill:belt-stack", /stated stack size/i],
        ["lane 2 supply_rate", b => editBelt(b, 1, { lane_2: { supply_rate: 10 } }), { entity_number: 1, field: "supply_rate", lane: 2 }, "drill:belt-other-supply", /stated supply rate/i],
        ["belt flow_direction", b => editBelt(b, 1, { flow_direction: 8 }), { entity_number: 1, field: "flow_direction" }, "drill:onto-belt", /stated flow direction/i],
        ["lane 2 lane_end", b => editBelt(b, 1, { lane_2: { lane_end: "infinite" } }), { entity_number: 1, field: "lane_end", lane: 2 }, "drill:onto-belt", /stated lane end/i],
        ["lane 2 export_rate", b => editBelt(b, 1, { lane_2: { export_rate: 5 } }), { entity_number: 1, field: "export_rate", lane: 2 }, "drill:onto-belt", /stated secondary setpoint/i],
    ])("marks %s as used (not unused) and names it in the drill note", (_label, apply, target, expected_code, reason_pattern) => {
        const stored = drillOntoBeltLayout();
        const read = readOf(apply(stored));
        expect(read.build.drills).toEqual([]);
        const entry = findStated(read, target.entity_number, target.field, target.lane);
        expect(entry?.state).toBe("used");
        expect(unusedOf(read)).not.toContainEqual(expect.objectContaining(target));
        const note = read.build.notes.find(n => n.entity_number === 7 && n.code === expected_code);
        expect(note).toBeDefined();
        expect(note?.reason).toMatch(reason_pattern);
    });

    it("marks both causes as used and names both in the note when two stated values take the same drill out", () => {
        const stored = drillOntoBeltLayout();

        // Pair 1: enable_control + speed_bonus -> both used and both named on the first read
        const both_a = editEntity(stored, 7, { enable_control: { mode: "CLOCKED", ranges: [{ start: 0, end: 10 }] }, speed_bonus: 1 });
        const read_a = readOf(both_a);
        expect(findStated(read_a, 7, "enable_control")).toMatchObject({ state: "used", calculated: { kind: "calculated", value: null } });
        expect(findStated(read_a, 7, "speed_bonus")).toMatchObject({ state: "used", calculated: { kind: "calculated", value: 0 } });
        expect(unusedOf(read_a)).not.toContainEqual({ entity_number: 7, field: "enable_control" });
        expect(unusedOf(read_a)).not.toContainEqual({ entity_number: 7, field: "speed_bonus" });
        const reason_a = read_a.build.notes.find(n => n.entity_number === 7)?.reason;
        expect(reason_a).toMatch(/stated enable control/i);
        expect(reason_a).toMatch(/stated speed bonus/i);

        const after_clear_a = readOf(editEntity(both_a, 7, { enable_control: undefined }));
        expect(findStated(after_clear_a, 7, "speed_bonus")).toMatchObject({ state: "used", calculated: { kind: "calculated", value: 0 } });
        expect(after_clear_a.build.notes.find(n => n.entity_number === 7)?.code).toBe("drill:belt-bonus");
        expect(after_clear_a.build.notes.find(n => n.entity_number === 7)?.reason).toMatch(/stated speed bonus/i);
        expect(after_clear_a.build.notes.find(n => n.entity_number === 7)?.reason).not.toMatch(/stated enable control/i);

        // Pair 2: speed_bonus + lane 2 stack_size -> both used and both named on the first read
        const both_b = editSteps(stored, [
            setEntityAdditions([7], { speed_bonus: 1 }),
            setBeltAdditions(1, { lane_2: { stack_size: 3 } }),
        ]);
        const read_b = readOf(both_b);
        expect(findStated(read_b, 7, "speed_bonus")?.state).toBe("used");
        expect(findStated(read_b, 1, "stack_size", 2)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: 4 } });
        const reason_b = read_b.build.notes.find(n => n.entity_number === 7)?.reason;
        expect(reason_b).toMatch(/stated speed bonus/i);
        expect(reason_b).toMatch(/stated stack size/i);

        const after_clear_b = readOf(editEntity(both_b, 7, { speed_bonus: undefined }));
        expect(findStated(after_clear_b, 1, "stack_size", 2)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: 4 } });
        expect(after_clear_b.build.notes.find(n => n.entity_number === 7)?.code).toBe("drill:belt-stack");
        expect(after_clear_b.build.notes.find(n => n.entity_number === 7)?.reason).toMatch(/stated stack size/i);
        expect(after_clear_b.build.notes.find(n => n.entity_number === 7)?.reason).not.toMatch(/stated speed bonus/i);
    });

    it("names stated lane items or stated empty lanes when they leave out a drill, belt or inserter", () => {
        const stored = drillOntoBeltLayout();

        // 1. Belt 1 lane 1 stated stone -> refusedBeltDrills removes drill 7, lane 1 item is used, note names stated lane 1 item
        const lane1_stone = readOf(editBelt(stored, 1, { lane_1: { item: STONE } }));
        expect(lane1_stone.status).toBe("ready");
        expect(lane1_stone.build.drills).toEqual([]);
        expect(findLineStated(lane1_stone, 1, "item", 1)).toMatchObject({ state: "used", calculated: { kind: "none" } });
        expect(unusedOf(lane1_stone)).toEqual([]);
        expect(lane1_stone.build.notes.find(n => n.entity_number === 7 && n.code === "drill:onto-belt")?.reason)
            .toMatch(/stated item on lane 1/i);

        // 2. Belt 1 lane 2 stated iron-ore -> removes drill 7, lane 2 item is used, note names stated lane 2 item
        const lane2_iron = readOf(editBelt(stored, 1, { lane_2: { item: ORE } }));
        expect(lane2_iron.build.drills).toEqual([]);
        expect(findLineStated(lane2_iron, 1, "item", 2)).toMatchObject({ state: "used", calculated: { kind: "none" } });
        expect(unusedOf(lane2_iron)).toEqual([]);
        expect(lane2_iron.build.notes.find(n => n.entity_number === 7 && n.code === "drill:onto-belt")?.reason)
            .toMatch(/stated item on lane 2/i);

        // 3. Belt 1 lane 2 stated empty -> belt 1, drill 7, and its belt inserter notes name stated empty lanes
        const lane2_empty = readOf(editBelt(stored, 1, { lane_2: { item: null } }));
        expect(lane2_empty.build.drills).toEqual([]);
        expect(findLineStated(lane2_empty, 1, "item", 2)).toMatchObject({ state: "used", calculated: { kind: "none" } });
        expect(lane2_empty.build.notes.find(n => n.entity_number === 1 && n.code === "belt-left-out:no-item")?.reason)
            .toMatch(/stated as empty/i);
        expect(lane2_empty.build.notes.find(n => n.entity_number === 7 && n.code === "drill-left-out:target-has-no-id")?.reason)
            .toMatch(/stated as empty/i);

        // 4. GEARS with both lanes of belt 31 stated empty -> belt 31 and inserter 12 notes name stated empty lanes
        const gears = savedBlueprinted(GEARS, { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const gears_empty = readOf(editBelt(gears, 31, { lane_1: { item: null }, lane_2: { item: null } }));
        expect(unusedOf(gears_empty)).toEqual([]);
        expect(gears_empty.build.notes.find(n => n.entity_number === 31 && n.code === "belt-left-out:no-item")?.reason)
            .toMatch(/stated as empty/i);
        expect(gears_empty.build.notes.find(n => n.entity_number === 12 && n.code === "inserter-left-out:pickup")?.reason)
            .toMatch(/stated as empty/i);
    });

    it("matches clearing only that statement across listed, held-back, drill-refusal and listed<->held transitions", () => {
        /** Reads an override field's actual value from whichever list holds the row (listed or held_back). */
        const rowValueOf = (read: LayoutBuildRead, at_n: number, field: string, lane?: 1 | 2): unknown => {
            if (lane !== undefined || field === "flow_direction") {
                const line = read.build.layout.lines.find(l => l.first === at_n)!;
                const belt = line.belt !== null
                    ? read.build.belts.find(b => b.id === line.belt)!
                    : read.build.layout.held_back.belts.find(b => b.id === line.place)!;
                if (field === "flow_direction") return belt.flow_direction ?? null;
                const idx = (line.lane_lines ?? [1, 2]).indexOf(lane!);
                const l = belt.lanes[idx];
                if (field === "stack_size") return l.stack_size;
                if (field === "supply_rate") return l.supply_rate ?? null;
                if (field === "lane_end") return l.lane_end?.kind ?? null;
                if (field === "sharing") return l.sharing ?? null;
                if (field === "export_rate") return "consumption_per_second" in l ? l.consumption_per_second ?? null : null;
            }
            const drill_place = read.build.layout.drills.find(d => d.entity_number === at_n);
            if (drill_place !== undefined) {
                const drill = drill_place.drill !== null
                    ? read.build.drills.find(d => d.id === drill_place.drill)
                    : read.build.layout.held_back.drills.find(d => d.id === drill_place.place);
                if (drill !== undefined) {
                    if (field === "speed_bonus") return drill.speed_bonus;
                    if (field === "productivity") return drill.productivity;
                    if (field === "enable_control") return drill.overrides?.enable_control ?? null;
                }
            }
            const ins_line = read.build.layout.inserter_lines.find(i => i.entity_number === at_n);
            if (ins_line !== undefined) {
                const ins = ins_line.held_back
                    ? read.build.layout.held_back.inserters.find(i => i.id === ins_line.id)!
                    : read.build.inserters.find(i => i.id === ins_line.id)!;
                if (field === "enable_control") return ins.overrides?.enable_control ?? null;
                if (field === "front_end_supply") return ins.source.type === "belt" ? ins.source.front_end_supply ?? null : null;
            }
            throw new Error(`no row for entity ${at_n} field ${field}`);
        };

        const open_drill: StoredBuild = { ...drillOntoBeltLayout(), setpoint: { ...drillOntoBeltLayout().setpoint, item: null } };
        const rocket_open = savedBlueprinted(ROCKET, {
            research: { ...NO_RESEARCH, bonuses: { ...NO_RESEARCH.bonuses, mining_drill_productivity_bonus: 10 } },
            setpoint: { item: PLATE, items_per_second: 1, copies: 1 },
        });
        const drill_r3: StoredBuild = {
            ...drillOntoBeltLayout(),
            research: { ...drillOntoBeltLayout().research, bonuses: { ...drillOntoBeltLayout().research.bonuses, belt_stack_size_bonus: 2 } },
        };
        const drill_prod10: StoredBuild = {
            ...drillOntoBeltLayout(),
            research: { ...drillOntoBeltLayout().research, bonuses: { ...drillOntoBeltLayout().research.bonuses, mining_drill_productivity_bonus: 10 } },
        };
        const sticks_open = savedBlueprinted(
            STICKS.map(e => e.entity_number === 1 ? { ...e, recipe: "electronic-circuit" } : e),
            { setpoint: { item: itemRef("electronic-circuit"), items_per_second: 1, copies: 1 } },
        );

        type Case = {
            label: string;
            build: StoredBuild;
            clear: (b: StoredBuild) => StoredBuild;
            at: number;
            field: string;
            lane?: 1 | 2;
            expected: unknown;
            check_row?: boolean;
        };
        const cases: Case[] = [
            // Held back by an open question (research applies to held_back belts, drills, inserters)
            { label: "held belt lane 1 stack_size (open ore)", build: editBelt(open_drill, 1, { lane_1: { stack_size: 3 } }), clear: b => editBelt(b, 1, { lane_1: { stack_size: undefined } }), at: 1, field: "stack_size", lane: 1, expected: 4, check_row: true },
            { label: "held belt lane 2 stack_size (open ore)", build: editBelt(open_drill, 1, { lane_2: { stack_size: 3 } }), clear: b => editBelt(b, 1, { lane_2: { stack_size: undefined } }), at: 1, field: "stack_size", lane: 2, expected: 4, check_row: true },
            { label: "held belt flow_direction (open ore)", build: editBelt(open_drill, 1, { flow_direction: 8 }), clear: b => editBelt(b, 1, { flow_direction: undefined }), at: 1, field: "flow_direction", expected: 4, check_row: true },
            { label: "held belt lane_end (open ore)", build: editBelt(open_drill, 1, { lane_2: { lane_end: "infinite" } }), clear: b => editBelt(b, 1, { lane_2: { lane_end: undefined } }), at: 1, field: "lane_end", lane: 2, expected: "dead_end", check_row: true },
            { label: "held drill productivity (open ore, bonus 10)", build: editEntity(rocket_open, 20, { productivity: 50 }), clear: b => editEntity(b, 20, { productivity: undefined }), at: 20, field: "productivity", expected: 10, check_row: true },
            { label: "held drill speed_bonus (open ore)", build: editEntity(rocket_open, 20, { speed_bonus: 2 }), clear: b => editEntity(b, 20, { speed_bonus: undefined }), at: 20, field: "speed_bonus", expected: 0, check_row: true },
            { label: "held drill enable_control (open ore)", build: editEntity(rocket_open, 20, { enable_control: { mode: "ALWAYS" } }), clear: b => editEntity(b, 20, { enable_control: undefined }), at: 20, field: "enable_control", expected: null, check_row: true },
            { label: "held inserter enable_control (open lane)", build: editEntity(sticks_open, 125, { enable_control: { mode: "ALWAYS" } }), clear: b => editEntity(b, 125, { enable_control: undefined }), at: 125, field: "enable_control", expected: null, check_row: true },
            { label: "held inserter front_end_supply (open lane)", build: editEntity(sticks_open, 125, { front_end_supply: "moving" }), clear: b => editEntity(b, 125, { front_end_supply: undefined }), at: 125, field: "front_end_supply", expected: "kept_fed", check_row: true },
            // Drill left out by THIS value (clearing moves drill & belt from left-out/held -> listed)
            { label: "drill left out by speed_bonus", build: editEntity(drillOntoBeltLayout(), 7, { speed_bonus: 1 }), clear: b => editEntity(b, 7, { speed_bonus: undefined }), at: 7, field: "speed_bonus", expected: 0, check_row: true },
            { label: "drill left out by productivity", build: editEntity(drillOntoBeltLayout(), 7, { productivity: 10 }), clear: b => editEntity(b, 7, { productivity: undefined }), at: 7, field: "productivity", expected: 0, check_row: true },
            { label: "drill left out by enable_control", build: editEntity(drillOntoBeltLayout(), 7, { enable_control: { mode: "CLOCKED", ranges: [{ start: 0, end: 10 }] } }), clear: b => editEntity(b, 7, { enable_control: undefined }), at: 7, field: "enable_control", expected: null, check_row: true },
            { label: "drill left out by lane 2 stack_size", build: editBelt(drillOntoBeltLayout(), 1, { lane_2: { stack_size: 3 } }), clear: b => editBelt(b, 1, { lane_2: { stack_size: undefined } }), at: 1, field: "stack_size", lane: 2, expected: 4, check_row: true },
            { label: "drill left out by belt flow_direction", build: editBelt(drillOntoBeltLayout(), 1, { flow_direction: 8 }), clear: b => editBelt(b, 1, { flow_direction: undefined }), at: 1, field: "flow_direction", expected: 4, check_row: true },
            { label: "drill left out by lane 2 supply_rate", build: editBelt(drillOntoBeltLayout(), 1, { lane_2: { supply_rate: 10 } }), clear: b => editBelt(b, 1, { lane_2: { supply_rate: undefined } }), at: 1, field: "supply_rate", lane: 2, expected: null, check_row: true },
            { label: "drill left out by lane 2 lane_end", build: editBelt(drillOntoBeltLayout(), 1, { lane_2: { lane_end: "infinite" } }), clear: b => editBelt(b, 1, { lane_2: { lane_end: undefined } }), at: 1, field: "lane_end", lane: 2, expected: "dead_end", check_row: true },
            { label: "drill left out by lane 2 export_rate", build: editBelt(drillOntoBeltLayout(), 1, { lane_2: { export_rate: 5 } }), clear: b => editBelt(b, 1, { lane_2: { export_rate: undefined } }), at: 1, field: "export_rate", lane: 2, expected: null, check_row: true },
            // Drill left out by ANOTHER value (clearing keeps drill left out and belt in held_back with researched stack)
            { label: "belt stack_size while drill refused by speed_bonus", build: editSteps(drillOntoBeltLayout(), [setEntityAdditions([7], { speed_bonus: 1 }), setBeltAdditions(1, { lane_2: { stack_size: 3 } })]), clear: b => editBelt(b, 1, { lane_2: { stack_size: undefined } }), at: 1, field: "stack_size", lane: 2, expected: 4, check_row: true },
            { label: "belt flow_direction while drill refused by speed_bonus", build: editSteps(drillOntoBeltLayout(), [setEntityAdditions([7], { speed_bonus: 1 }), setBeltAdditions(1, { flow_direction: 8 })]), clear: b => editBelt(b, 1, { flow_direction: undefined }), at: 1, field: "flow_direction", expected: 4, check_row: true },
            { label: "belt lane_end while drill refused by speed_bonus", build: editSteps(drillOntoBeltLayout(), [setEntityAdditions([7], { speed_bonus: 1 }), setBeltAdditions(1, { lane_2: { lane_end: "infinite" } })]), clear: b => editBelt(b, 1, { lane_2: { lane_end: undefined } }), at: 1, field: "lane_end", lane: 2, expected: "dead_end", check_row: true },
            // Clear moves row from LISTED -> HELD BACK (research 3 + stated 4 clears to held 3; research prod 10 + stated 0 clears drill out)
            { label: "listed belt (research 3, stated 4) clears to held stack 3", build: editBelt(drill_r3, 1, { lane_2: { stack_size: 4 } }), clear: b => editBelt(b, 1, { lane_2: { stack_size: undefined } }), at: 1, field: "stack_size", lane: 2, expected: 3, check_row: true },
            { label: "listed drill (research prod 10, stated 0) reports calculated 10", build: editEntity(drill_prod10, 7, { productivity: 0 }), clear: b => editEntity(b, 7, { productivity: undefined }), at: 7, field: "productivity", expected: 10, check_row: false },
        ];

        for (const c of cases) {
            const stated_read = readOf(c.build);
            const entry = c.lane !== undefined || c.field === "flow_direction"
                ? findLineStated(stated_read, c.at, c.field, c.lane)
                : findStated(stated_read, c.at, c.field);
            expect(entry?.calculated, c.label).toEqual({ kind: "calculated", value: c.expected });
            if (c.check_row) {
                const cleared = readOf(c.clear(c.build));
                expect(rowValueOf(cleared, c.at, c.field, c.lane), c.label).toEqual(c.expected);
            }
        }
    });

    it("marks agreeing unasked ore, lane item, and burner fuel as used, while disagreeing unasked ore stays unused", () => {
        // Agreeing unasked drill ore (inferred stone from stone-brick setpoint) -> used; disagreeing -> unused
        const drill_base = drillOntoBeltLayout();
        const matching_ore = readyOf(editEntity(drill_base, 7, { ore: STONE }));
        expect(findStated(matching_ore, 7, "ore")).toMatchObject({ state: "used", calculated: { kind: "none" } });
        expect(unusedOf(matching_ore)).toEqual([]);
        const wrong_ore = readyOf(editEntity(drill_base, 7, { ore: COPPER_ORE }));
        expect(findStated(wrong_ore, 7, "ore")).toMatchObject({ state: "unused", calculated: { kind: "none" } });
        expect(unusedOf(wrong_ore)).toContainEqual({ entity_number: 7, field: "ore" });

        // Agreeing unasked lane items (taker-inferred belt 31 lane 1 and proven drop belt 41 lane 2) -> used
        const gears = savedBlueprinted(GEARS, { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const matching_items = readyOf(editSteps(gears, [
            setBeltAdditions(31, { lane_1: { item: PLATE } }),
            setBeltAdditions(41, { lane_2: { item: GEAR } }),
        ]));
        expect(findLineStated(matching_items, 31, "item", 1)).toMatchObject({ state: "used", calculated: { kind: "none" } });
        expect(findLineStated(matching_items, 41, "item", 2)).toMatchObject({ state: "used", calculated: { kind: "none" } });
        expect(unusedOf(matching_items)).toEqual([]);

        // Agreeing unasked burner fuel (coal supplied by infinity chest) -> used
        const coal_furnace = savedBlueprinted([
            at(1, "stone-furnace", 3, 2, { recipe: "iron-plate" }),
            at(2, "infinity-chest", 2.5, -0.5, { infinity_settings: { filters: [{ index: 1, name: "coal", quality: "normal", count: 50, mode: "exactly" }] } }),
            arm(3, 2.5, 0.5, { direction: 0 }),
            at(4, "infinity-chest", 3.5, -0.5, { infinity_settings: { filters: [{ index: 1, name: "iron-ore", quality: "normal", count: 50, mode: "exactly" }] } }),
            arm(5, 3.5, 0.5, { direction: 0 }),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const matching_fuel = readyOf(editEntity(coal_furnace, 1, { fuel: COAL }));
        expect(findStated(matching_fuel, 1, "fuel")).toMatchObject({ state: "used", calculated: { kind: "none" } });
        expect(unusedOf(matching_fuel)).toEqual([]);
    });
});

describe("named repairs 2 & 3 (sharing gaps), section precedence, combinations and retries", () => {
    it("reports calculated sharing: null for a belt row not in arm_lines under 2 copies (Gap 1)", () => {
        const geometry = {
            lines: [{
                first: 31, pieces: [31],
                belt_type: { value: "turbo-transport-belt", basis: "game" },
                flow_direction: { value: 4, basis: "game" },
                pickups: [{ piece: 31, lane_ends: [{ value: "dead_end", basis: "game" }, { value: "dead_end", basis: "game" }] }],
                sharing: [{ value: "shared", basis: "default" }, { value: "shared", basis: "default" }],
            }],
            copy_offset: { value: null, basis: "default" },
        } as unknown as BuildGeometry;
        const belt_id: BeltId = { id: 1, lines: [31], first_line: 31, items: [IRON], lanes: [{ ingredient: IRON }, { ingredient: null }], lane_lines: [1, 2] };
        const lane_values: NonNullable<ImportInputs["lane_values"]> = { "31:1": { sharing: "per_copy" } };
        const makeRow = beltRowOf({
            geometry, paths: new Map(), copies: 2, answers: {}, lane_values, belt_overrides: undefined,
            sharing_answer: new Map(), cut_lanes: [], supplied_lanes: new Set(), asksRate: () => false, rates: new Map(), by_products: new Set(),
        });
        const row = withExports(makeRow(belt_id), belt_id, new Map(), new Set(), lane_values);
        const marks = collectAssemblyMarks({
            ids: { machines: [], drills: [], inserters: [], belts: [belt_id], chests: [], lines: [], differences: [], problems: [], left_out_inserters: [], left_out_drills: [], final: true },
            kept_inserters: [], kept_chests: [], held_inserters: new Set(), waiting_drills: new Set(), held_belt_ids: [],
            listed: { machines: [], drills: [], belts: [row], chests: [] },
            held_back: { belts: [], inserters: [], drills: [] },
            researched: { machines: new Map(), drills: new Map(), silos: new Map(), belt_stacks: new Map() },
            auto_remove_cargo: new Map(), front_end_marks: new Map(), speed_of: new Map(), entity_of: new Map(), ends_of: new Map(),
            drill_belts: new Map(),
            flows: { lanes: [], pieces: [], machines: [], chests: [], drills: [], left_out_drills: [], recyclers: [], circuit_set: [], unread: [], questions: [], no_product: [], drop_hands: [], used_stated_lanes: new Set(), used_drill_ores: new Set(), applied_lanes: new Map(), rejected_lanes: new Set() },
            geometry, paths: new Map(), copies: 2, arm_lines: [], asks_sharing_lines: new Set(), asksRate: () => false,
            by_products: new Set(), singleItemFeeders: () => null, walked_stacks: new Set(), walked_items: new Set(),
            unpaired_entrances: [], cut_lane_lines: new Set(),
            inputs: { research: ALL_RESEARCH, answers: {}, lane_values },
            data: DATA,
        });
        const fake_build = { whole: null, removed_entities: [] } as unknown as ImportBuild;
        const stated = statedValuesOf(
            { build: fake_build, chosen_marks: marks, whole_marks: marks, used_circuit_recipes: new Set() },
            { entities: [], agreed_belts: [{ addition: { on: "lane", at: 31, lane: 1, field: "sharing", value: "per_copy" }, tiles: [31] }], conflicts: [], astray_belts: [], unused_loader_filters: [] },
        );
        expect(stated).toEqual([{
            entity_number: 31, line: 31, lane: 1, field: "sharing", value: "per_copy",
            state: "used", calculated: { kind: "calculated", value: null },
        }]);
    });

    it("asks no lane-sharing question and marks sharing unused on a splitter line (lane_lines === null) with 2 copies (Gap 2)", () => {
        const splitter_build: RawEntity[] = [
            at(1, "assembling-machine-3", 0.5, -1.5, { recipe: "iron-gear-wheel" }),
            at(2, "stack-inserter", 0.5, 0.5, { direction: 0 }),
            at(8, "steel-chest", -0.5, 1.5),
            at(9, "turbo-transport-belt", 0.5, 1.5, { direction: 4 }),
            at(10, "turbo-splitter", 1.5, 2, { direction: 4, input_priority: "left", output_priority: "left" }),
            at(12, "fast-inserter", 1.5, 3.5, { direction: 0 }),
            at(13, "steel-chest", 1.5, 4.5),
        ];
        const stored = savedBlueprinted(splitter_build, { setpoint: { item: GEAR, items_per_second: 1, copies: 2 } });
        const base = readOf(stored);
        const splitter_line = base.build.layout.lines.find(l => l.first === 10)!;
        expect(splitter_line.lane_lines).toBeNull();
        expect(base.questions.some(q => q.key === "lane-sharing:10")).toBe(false);

        const edited = readOf(editBelt(stored, 10, { lane_1: { sharing: "per_copy" }, lane_2: { sharing: "shared" } }));
        expect(edited.questions.some(q => q.key === "lane-sharing:10")).toBe(false);
        expect(beltByLine(edited, 10).lanes.every(l => l.sharing === undefined)).toBe(true);
        expect(findLineStated(edited, 10, "sharing", 1)).toMatchObject({ state: "unused", calculated: { kind: "none" } });
        expect(findLineStated(edited, 10, "sharing", 2)).toMatchObject({ state: "unused", calculated: { kind: "none" } });
        expect(unusedOf(edited)).toEqual(expect.arrayContaining([
            { entity_number: 10, field: "sharing", lane: 1 },
            { entity_number: 10, field: "sharing", lane: 2 },
        ]));
    });

    it("lets the chosen section win when an entity in both whole and chosen has different states", () => {
        // Unit 1 (assembler 1: iron-gear-wheel) and Unit 2 (assembler 60: small-electric-pole) both take from belt 31..39.
        // External supply inserter 53 drops wood from infinity-chest 54 onto belt 31 (needed by Unit 2, unused by Unit 1).
        // Because inserter 53 is an external supply outside both units, it stays in the cut (not in removed_entities):
        // in whole it is kept (enable_control -> used); in chosen (selection: [1]) it is left out as unused-supply -> chosen wins (unused).
        const entities: RawEntity[] = [
            ...GEARS,
            at(35, "turbo-transport-belt", 3.5, -1.5, { direction: 4 }),
            at(36, "turbo-transport-belt", 4.5, -1.5, { direction: 4 }),
            at(37, "turbo-transport-belt", 5.5, -1.5, { direction: 4 }),
            at(38, "turbo-transport-belt", 6.5, -1.5, { direction: 4 }),
            at(54, "infinity-chest", 0.5, -3.5, { infinity_settings: { filters: [{ index: 1, name: "wood", quality: "normal", count: 50, mode: "exactly" }] } }),
            arm(53, 0.5, -2.5),
            at(60, "assembling-machine-3", 6.5, 1.5, { recipe: "small-electric-pole" }),
            arm(61, 6.5, -0.5),
            arm(62, 6.5, 3.5),
            ...belts(65, 3, 5.5, 4.5),
        ];
        const base = editBelt(savedBlueprinted(entities, { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } }), 31, {
            lane_1: { item: PLATE },
        });
        const whole_read = readOf(editEntity(base, 53, { enable_control: { mode: "ALWAYS" } }));
        expect(whole_read.build.entities.find(e => e.entity_number === 53)?.row?.list).toBe("inserters");
        expect(findStated(whole_read, 53, "enable_control")).toMatchObject({ state: "used", calculated: { kind: "calculated", value: null } });

        const cut_read = readOf({ ...editEntity(base, 53, { enable_control: { mode: "ALWAYS" } }), section: { entities: [1] } });
        expect(cut_read.build.whole?.entities.find(e => e.entity_number === 53)?.row?.list).toBe("inserters");
        expect(cut_read.build.entities.find(e => e.entity_number === 53)?.row).toBeUndefined();
        expect(cut_read.build.removed_entities).not.toContain(53);
        expect(cut_read.build.notes).toContainEqual(expect.objectContaining({ code: "inserter-left-out:unused-supply", entity_number: 53 }));
        // Chosen section wins: inserter 53 is left out in chosen, so enable_control is unused!
        expect(findStated(cut_read, 53, "enable_control")).toMatchObject({ state: "unused", calculated: { kind: "none" } });
        expect(unusedOf(cut_read)).toContainEqual({ entity_number: 53, field: "enable_control" });
    });

    it("handles agreeing values, multi-tile agreed values, beaten values, and cut-out entities", () => {
        const base = savedBlueprinted(GEARS, { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const base_read = readyOf(base);
        const calc_speed = base_read.build.machines[0].crafting_speed;

        // Agreeing value still counts as used with its calculated value
        const agreeing = readyOf(editEntity(base, 1, { crafting_speed: calc_speed }));
        expect(findStated(agreeing, 1, "crafting_speed")).toEqual({
            entity_number: 1, field: "crafting_speed", value: calc_speed,
            state: "used", calculated: { kind: "calculated", value: calc_speed },
        });
        expect(unusedOf(agreeing)).toEqual([]);

        // Same non-default field stated on two tiles of one line -> both tiles appear in stated as used and report the line's calculated value (4), matching clearing the line
        const two_tiles: StoredBuild = {
            ...base,
            entities: base.entities.map(e =>
                (e.entity_number === 31 || e.entity_number === 32) && e.kind === "belt"
                    ? { ...e, flow_direction: 12 as const }
                    : e,
            ),
        };
        const two_read = readyOf(two_tiles);
        expect(beltByLine(two_read, 31).flow_direction).toBe(12);
        expect(findStated(two_read, 31, "flow_direction")).toMatchObject({ line: 31, value: 12, state: "used", calculated: { kind: "calculated", value: 4 } });
        expect(findStated(two_read, 32, "flow_direction")).toMatchObject({ line: 31, value: 12, state: "used", calculated: { kind: "calculated", value: 4 } });
        const cleared_line = readyOf(editBelt(two_tiles, 31, { flow_direction: undefined }));
        expect(beltByLine(cleared_line, 31).flow_direction).toBe(4);

        // export_rate beats lane_end on the same lane -> export_rate used, lane_end unused
        const beaten = readyOf(editBelt(base, 31, { lane_1: { export_rate: 5, lane_end: "infinite" } }));
        expect(findLineStated(beaten, 31, "export_rate", 1)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: null } });
        expect(findLineStated(beaten, 31, "lane_end", 1)).toMatchObject({ state: "unused", calculated: { kind: "none" } });

        // Entity cut out of chosen section keeps its state from whole
        const two_units: RawEntity[] = [
            ...GEARS,
            at(30, "assembling-machine-3", 20.5, 1.5, { recipe: "iron-stick" }),
            ...belts(35, 3, 19.5, -1.5),
            arm(38, 20.5, -0.5),
        ];
        const cut_u2 = savedBlueprinted(two_units, { selection: [30], setpoint: { item: itemRef("iron-stick"), items_per_second: 1, copies: 1 } });
        const cut_edited = readyOf(editEntity(cut_u2, 1, { crafting_speed: 10 }));
        expect(cut_edited.build.removed_entities).toContain(1);
        expect(findStated(cut_edited, 1, "crafting_speed")).toMatchObject({ state: "used", calculated: { kind: "calculated", value: calc_speed } });
        expect(unusedOf(cut_edited)).toEqual([]);
    });

    it("discards speculative marks from rejected flow solves and section retries", () => {
        // Rejected flow solve: unknown-feed wagon drops stated contents on retry -> contents ends up unused
        const wagon_build = savedBlueprinted([
            at(60, "steel-chest", -3.5, -1.5),
            at(61, "stack-inserter", -2.5, -1.5, { direction: 12, quality: "legendary" }),
            at(50, "cargo-wagon", 0.5, -1.5, { orientation: 0.25 }),
            at(10, "stack-inserter", 3.5, -1.5, { direction: 12, quality: "legendary" }),
            at(1, "stone-furnace", 5, -2, { recipe: "iron-plate" }),
        ], { setpoint: { item: PLATE, items_per_second: 1, copies: 1 } });
        const wagon_read = readOf(editEntity(wagon_build, 50, { contents: [{ slot: 1, item: COAL, count: 5 }] }));
        expect(wagon_read.status).toBe("partial");
        expect(wagon_read.build.unsourced_chests).toEqual([{ entity_number: 60, kind: "sourced" }]);
        expect(findStated(wagon_read, 50, "contents")).toMatchObject({ state: "unused", calculated: { kind: "none" } });
        expect(unusedOf(wagon_read)).toContainEqual({ entity_number: 50, field: "contents" });

        // Section retry with a single-product sectionProduct (assemble.ts retries without sectionProduct)
        const sec_build = savedBlueprinted([
            ...GEARS,
            at(30, "assembling-machine-3", 20.5, 1.5, { recipe: "iron-stick" }),
            ...belts(35, 3, 19.5, -1.5),
            arm(38, 20.5, -0.5),
        ], { selection: [1], section_product: GEAR, setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const sec_read = readyOf(editEntity(sec_build, 1, { crafting_speed: 6 }));
        expect(findStated(sec_read, 1, "crafting_speed")).toMatchObject({ state: "used" });
        expect(unusedOf(sec_read)).toEqual([]);
    });
});

describe("sample stack-size, speed and productivity overrides on the new result, stated and cleared", () => {
    const SAMPLES = [
        ["rocket-fuel-60", "gleba/rocket-fuel/rocket-fuel-60-build.blueprint", "gleba/rocket-fuel/rocket-fuel-60-build.answers", "rocket-fuel"],
        ["logistic-240", "science/logistic/logistic-240-build.blueprint", "science/logistic/logistic-240-build.answers", "logistic-science-pack"],
        ["accumulator-320", "intermediates/accumulator/accumulator-320-build.blueprint", "intermediates/accumulator/accumulator-320-build.answers", "accumulator"],
    ] as const;

    function outputLanesOf(read: LayoutBuildRead, product_name: string): { line: number; lane: 1 | 2 }[] {
        const out: { line: number; lane: 1 | 2 }[] = [];
        for (const l of read.build.layout.lines) {
            if (l.belt === null || l.lane_lines === null) continue;
            const belt = read.build.belts.find(b => b.id === l.belt);
            if (!belt) continue;
            belt.lanes.forEach((lane, idx) => {
                if (lane.ingredient?.name === product_name) out.push({ line: l.first, lane: l.lane_lines![idx] });
            });
        }
        return out;
    }

    function setOutputLaneStacks(stored: StoredBuild, lanes: readonly { line: number; lane: 1 | 2 }[], value: number | undefined): StoredBuild {
        return editSteps(stored, lanes.map(({ line, lane }) => setBeltAdditions(line, lane === 1 ? { lane_1: { stack_size: value } } : { lane_2: { stack_size: value } })));
    }

    it.each([SAMPLES[0], SAMPLES[2]])("matches research-3 control when %s output lanes state stack_size 3 and restores on clear", (_name, bp, answers, product) => {
        const stored = savedSample(bp, answers);
        const base = readyOf(stored);
        const out_lanes = outputLanesOf(base, product);
        expect(out_lanes.length).toBeGreaterThan(0);

        // Control: same build under belt_stack_size_bonus = 2 (stack size 3)
        const r3_stored: StoredBuild = {
            ...stored,
            research: { ...stored.research, bonuses: { ...stored.research.bonuses, belt_stack_size_bonus: 2 } },
        };
        const r3_control = readyOf(r3_stored);

        const stated_build = setOutputLaneStacks(stored, out_lanes, 3);
        const stated_read = readyOf(stated_build);
        expect(unusedOf(stated_read)).toEqual([]);
        for (const { line, lane } of out_lanes) {
            expect(findLineStated(stated_read, line, "stack_size", lane)).toMatchObject({
                state: "used",
                calculated: { kind: "calculated", value: 4 },
            });
            const b = beltByLine(stated_read, line);
            const idx = stated_read.build.layout.lines.find(l => l.first === line)!.lane_lines!.indexOf(lane);
            expect(b.lanes[idx].stack_size).toBe(3);
        }
        expect(stated_read.build.suggested_target).toEqual(r3_control.build.suggested_target);

        const cleared = readyOf(setOutputLaneStacks(stated_build, out_lanes, undefined));
        expect(cleared.config).toEqual(base.config);
        expect(cleared.build.suggested_target).toEqual(base.build.suggested_target);
    });

    it("matches research-4 control when rocket-fuel-60 under research-3 states output lanes stack_size 4 and restores on clear", () => {
        const [, bp, answers, product] = SAMPLES[0];
        const r4_stored = savedSample(bp, answers);
        const r4_control = readyOf(r4_stored);
        const r3_stored: StoredBuild = {
            ...r4_stored,
            research: { ...r4_stored.research, bonuses: { ...r4_stored.research.bonuses, belt_stack_size_bonus: 2 } },
        };
        const r3_base = readyOf(r3_stored);
        const out_lanes = outputLanesOf(r3_base, product);

        const stated_build = setOutputLaneStacks(r3_stored, out_lanes, 4);
        const stated_read = readyOf(stated_build);
        expect(unusedOf(stated_read)).toEqual([]);
        for (const { line, lane } of out_lanes) {
            expect(findLineStated(stated_read, line, "stack_size", lane)).toMatchObject({
                state: "used",
                calculated: { kind: "calculated", value: 3 },
            });
        }
        expect(stated_read.build.suggested_target).toEqual(r4_control.build.suggested_target);

        const cleared = readyOf(setOutputLaneStacks(stated_build, out_lanes, undefined));
        expect(cleared.config).toEqual(r3_base.config);
    });

    it.each(SAMPLES)("reports used + calculated speed and productivity on %s (tenth speed, prod 0, both) and restores on clear", (_name, bp, answers) => {
        const stored = savedSample(bp, answers);
        const base = readyOf(stored);
        const machines = base.build.entities
            .filter(e => e.row?.list === "machines")
            .map(e => ({ entity_number: e.entity_number, row: base.build.machines.find(m => m.id === e.row!.id)! }));

        const editAll = (b: StoredBuild, patchOf: (m: (typeof machines)[number]["row"]) => Parameters<typeof setEntityAdditions>[1]) =>
            editSteps(b, machines.map(({ entity_number, row }) => setEntityAdditions([entity_number], patchOf(row))));

        // 1. Speed at a tenth
        const speed_build = editAll(stored, m => ({ crafting_speed: m.crafting_speed * 0.1 }));
        const speed_read = readyOf(speed_build);
        expect(unusedOf(speed_read)).toEqual([]);
        for (const { entity_number, row } of machines) {
            expect(findStated(speed_read, entity_number, "crafting_speed")).toMatchObject({
                state: "used",
                calculated: { kind: "calculated", value: row.crafting_speed },
            });
        }
        expect(readyOf(editAll(speed_build, () => ({ crafting_speed: undefined }))).config).toEqual(base.config);

        // 2. Productivity 0 alone
        const prod_build = editAll(stored, () => ({ productivity: 0 }));
        const prod_read = readyOf(prod_build);
        expect(unusedOf(prod_read)).toEqual([]);
        for (const { entity_number, row } of machines) {
            expect(findStated(prod_read, entity_number, "productivity")).toMatchObject({
                state: "used",
                calculated: { kind: "calculated", value: row.productivity },
            });
        }
        expect(readyOf(editAll(prod_build, () => ({ productivity: undefined }))).config).toEqual(base.config);

        // 3. Both speed and productivity
        const both_build = editAll(stored, m => ({ crafting_speed: m.crafting_speed * 0.1, productivity: 0 }));
        const both_read = readyOf(both_build);
        expect(unusedOf(both_read)).toEqual([]);
        for (const { entity_number, row } of machines) {
            expect(findStated(both_read, entity_number, "crafting_speed")).toMatchObject({
                state: "used",
                calculated: { kind: "calculated", value: row.crafting_speed },
            });
            expect(findStated(both_read, entity_number, "productivity")).toMatchObject({
                state: "used",
                calculated: { kind: "calculated", value: row.productivity },
            });
        }
        expect(readyOf(editAll(both_build, () => ({ crafting_speed: undefined, productivity: undefined }))).config).toEqual(base.config);
    });

    it("keeps whole-build paste answers on a sectioned paste (shared unfed belt and differing drill ore) and preserves rows and section clearing", () => {
        const COPPER_PLATE = itemRef("copper-plate");
        // 1. Gear assembler (1) + copper-cable assembler (60) both take from one unfed belt (31..38);
        // answers state lane 1 = iron-plate, lane 2 = copper-plate, and section = [1] (gear only).
        const shared_belt_entities: RawEntity[] = [
            ...GEARS,
            at(35, "turbo-transport-belt", 3.5, -1.5, { direction: 4 }),
            at(36, "turbo-transport-belt", 4.5, -1.5, { direction: 4 }),
            at(37, "turbo-transport-belt", 5.5, -1.5, { direction: 4 }),
            at(38, "turbo-transport-belt", 6.5, -1.5, { direction: 4 }),
            at(60, "assembling-machine-3", 6.5, 1.5, { recipe: "copper-cable" }),
            arm(61, 6.5, -0.5),
            arm(62, 6.5, 3.5),
            ...belts(65, 3, 5.5, 4.5),
        ];
        const shared_text = encode(blueprintOf(shared_belt_entities));
        const shared_inputs: ImportInputs = {
            research: ALL_RESEARCH,
            setpoint: { item: GEAR, copies: 1 },
            answers: { "lane-item:31:1": PLATE, "lane-item:31:2": COPPER_PLATE },
            selection: [1],
        };
        const shared_paste = importOf(shared_text, shared_inputs);
        const saved_cut = storedBuildOfPaste(shared_text, shared_inputs, shared_paste, DATA, { items_per_second: 1 });
        expect("kind" in saved_cut).toBe(false);
        if ("kind" in saved_cut) throw new Error("unexpected problem");

        // Both lane answers used by the whole paste must be saved on belt 31.
        const belt31 = saved_cut.entities.find(e => e.entity_number === 31);
        expect(belt31?.kind === "belt" ? belt31.lanes : undefined).toMatchObject({
            "1": { item: PLATE },
            "2": { item: COPPER_PLATE },
        });

        // Reading the saved cut produces the same belt lanes as a cut with those answers saved,
        // and clearing the section stays ready without re-asking either lane.
        const cut_read = readyOf(saved_cut);
        expect(beltByLine(cut_read, 31).lanes.map(l => l.ingredient)).toEqual([PLATE, COPPER_PLATE]);
        const { section: _drop_section, ...without_section } = saved_cut;
        const cleared_section_read = readyOf(without_section);
        expect(cleared_section_read.questions).toEqual([]);

        // 2. Drill (20) -> electric-furnace (40) + GEARS with no setpoint: whole paste asks drill-ore:20 (answered copper-ore),
        // while product: copper-plate lets the cut infer copper-ore without asking; saved build still keeps ore and clearing section asks nothing.
        const drill_furnace_entities: RawEntity[] = [
            ...GEARS,
            at(20, "electric-mining-drill", 10.5, 4.5, { direction: 0 }),
            at(40, "electric-furnace", 10.5, 1.5),
            at(41, "stack-inserter", 10.5, -0.5, { direction: 0 }),
            ...belts(42, 3, 9.5, -1.5),
        ];
        const ore_text = encode(blueprintOf(drill_furnace_entities));
        const ore_whole = importOf(ore_text, { research: ALL_RESEARCH });
        expect(ore_whole.questions.some(q => q.key === "drill-ore:20")).toBe(true);
        const ore_inputs: ImportInputs = {
            research: ALL_RESEARCH,
            answers: { "drill-ore:20": COPPER_ORE },
            product: COPPER_PLATE,
        };
        const ore_paste = importOf(ore_text, ore_inputs);
        const drillRowOf = (b: Pick<ImportBuild, "entities" | "drills">, n: number) => {
            const id = b.entities.find(e => e.entity_number === n)?.row?.id;
            return id === undefined ? undefined : b.drills.find(d => d.id === id);
        };
        expect(drillRowOf(ore_paste, 20)?.mined_item_name).toEqual(COPPER_ORE);
        expect(drillRowOf(ore_paste.whole!, 20)?.mined_item_name).toEqual(COPPER_ORE);

        const saved_ore_cut = storedBuildOfPaste(ore_text, ore_inputs, ore_paste, DATA, { items_per_second: 1 });
        expect("kind" in saved_ore_cut).toBe(false);
        if ("kind" in saved_ore_cut) throw new Error("unexpected problem");
        const drill20 = saved_ore_cut.entities.find(e => e.entity_number === 20);
        expect(drill20?.kind === "drill" ? drill20.ore : undefined).toEqual(COPPER_ORE);
        const saved_ore_cut_read = readOf(saved_ore_cut);
        expect(drillRowOf(saved_ore_cut_read.build, 20)?.mined_item_name).toEqual(COPPER_ORE);
        const { section: _drop_ore_section, ...ore_without_section } = saved_ore_cut;
        expect(readOf(ore_without_section).questions.some(q => q.key === "drill-ore:20")).toBe(false);

        // 3. Direct contrast: when whole used drill-ore:20 and chosen did not (even when 20 is NOT in removed_entities),
        // isPasteAnswerUsed keeps the paste answer while statedValuesOf still lets chosen win ("unused").
        const empty_marks = {
            entity: new Map(), belt: new Map(), lane: new Map(),
            active_lines: new Set<number>(), paste_lane_answers: new Set<string>(),
        };
        const whole_ore_marks = {
            ...empty_marks,
            entity: new Map([["20:ore", { state: "used" as const, calculated: { kind: "none" as const } }]]),
        };
        const synthetic_ctx = {
            build: { ...ore_paste, removed_entities: [] },
            chosen_marks: empty_marks,
            whole_marks: whole_ore_marks,
            used_circuit_recipes: new Set<number>(),
        };
        expect(isPasteAnswerUsed(synthetic_ctx, { on: "entity", at: 20, field: "ore", value: COPPER_ORE })).toBe(true);
        const synthetic_stated = statedValuesOf(synthetic_ctx, {
            entities: [{ on: "entity", at: 20, field: "ore", value: COPPER_ORE }],
            unused_loader_filters: [], agreed_belts: [], conflicts: [], astray_belts: [],
        });
        expect(synthetic_stated).toEqual([{ entity_number: 20, field: "ore", value: COPPER_ORE, state: "unused", calculated: { kind: "none" } }]);
    });

    it("names every failing cause within a stage across all conditions and all pairs without skipping any, and brings the drill back stage by stage", () => {
        const base = drillOntoBeltLayout();
        type Cond = {
            id: string;
            stage: 1 | 2 | 3;
            apply: (b: StoredBuild) => StoredBuild;
            clear: (b: StoredBuild) => StoredBuild;
            pattern: RegExp;
            stated?: { entity_number: number; field: string; lane?: 1 | 2 };
        };
        const conditions: Cond[] = [
            // Stage 1: before flows (drillBeltsOf)
            {
                id: "enable_control",
                stage: 1,
                apply: b => editEntity(b, 7, { enable_control: { mode: "AUTO" } }),
                clear: b => editEntity(b, 7, { enable_control: undefined }),
                pattern: /stated enable control \(AUTO\)/i,
                stated: { entity_number: 7, field: "enable_control" },
            },
            {
                id: "supply_rate",
                stage: 1,
                apply: b => editBelt(b, 1, { lane_2: { supply_rate: 10 } }),
                clear: b => editBelt(b, 1, { lane_2: { supply_rate: undefined } }),
                pattern: /stated supply rate on lane 2/i,
                stated: { entity_number: 1, field: "supply_rate", lane: 2 },
            },
            {
                id: "flow_direction",
                stage: 1,
                apply: b => editBelt(b, 1, { flow_direction: 8 }),
                clear: b => editBelt(b, 1, { flow_direction: undefined }),
                pattern: /stated flow direction/i,
                stated: { entity_number: 1, field: "flow_direction" },
            },
            {
                id: "lane2_export_rate",
                stage: 1,
                apply: b => editBelt(b, 1, { lane_2: { export_rate: 5 } }),
                clear: b => editBelt(b, 1, { lane_2: { export_rate: undefined } }),
                pattern: /stated secondary setpoint on lane 2/i,
                stated: { entity_number: 1, field: "export_rate", lane: 2 },
            },
            {
                id: "lane2_lane_end",
                stage: 1,
                apply: b => editBelt(b, 1, { lane_2: { lane_end: "infinite" } }),
                clear: b => editBelt(b, 1, { lane_2: { lane_end: undefined } }),
                pattern: /stated lane end on lane 2/i,
                stated: { entity_number: 1, field: "lane_end", lane: 2 },
            },
            {
                id: "lane1_lane_end",
                stage: 1,
                apply: b => editBelt(b, 1, { lane_1: { lane_end: "infinite" } }),
                clear: b => editBelt(b, 1, { lane_1: { lane_end: undefined } }),
                pattern: /stated lane end on lane 1/i,
                stated: { entity_number: 1, field: "lane_end", lane: 1 },
            },
            {
                id: "stated_speed",
                stage: 1,
                apply: b => editEntity(b, 7, { speed_bonus: 1 }),
                clear: b => editEntity(b, 7, { speed_bonus: undefined }),
                pattern: /stated speed bonus/i,
                stated: { entity_number: 7, field: "speed_bonus" },
            },
            {
                id: "module_speed",
                stage: 1,
                apply: b => ({
                    ...b,
                    entities: b.entities.map(e => e.entity_number === 7 && e.kind === "drill"
                        ? { ...e, modules: [{ name: "speed-module", quality: "normal", count: 1 }] }
                        : e),
                }),
                clear: b => ({
                    ...b,
                    entities: b.entities.map(e => e.entity_number === 7 && e.kind === "drill"
                        ? (({ modules: _m, ...rest }) => rest)(e)
                        : e),
                }),
                pattern: /speed bonus from modules or beacons/i,
            },
            {
                id: "stated_prod",
                stage: 1,
                apply: b => editEntity(b, 7, { productivity: 20 }),
                clear: b => editEntity(b, 7, { productivity: undefined }),
                pattern: /stated productivity/i,
                stated: { entity_number: 7, field: "productivity" },
            },
            {
                id: "research_prod",
                stage: 1,
                apply: b => ({ ...b, research: { ...b.research, bonuses: { ...b.research.bonuses, mining_drill_productivity_bonus: 10 } } }),
                clear: b => ({ ...b, research: { ...b.research, bonuses: { ...b.research.bonuses, mining_drill_productivity_bonus: 0 } } }),
                pattern: /productivity bonus from research/i,
            },
            {
                id: "stated_stack",
                stage: 1,
                apply: b => editBelt(b, 1, { lane_2: { stack_size: 2 } }),
                clear: b => editBelt(b, 1, { lane_2: { stack_size: undefined } }),
                pattern: /stated stack size of 2 on lane 2/i,
                stated: { entity_number: 1, field: "stack_size", lane: 2 },
            },
            {
                id: "research_stack",
                stage: 1,
                apply: b => ({ ...b, research: { ...b.research, bonuses: { ...b.research.bonuses, belt_stack_size_bonus: 2 } } }),
                clear: b => ({ ...b, research: { ...b.research, bonuses: { ...b.research.bonuses, belt_stack_size_bonus: 3 } } }),
                pattern: /research belt stacks of 3/i,
            },
            {
                id: "copies",
                stage: 1,
                apply: b => ({ ...b, setpoint: { ...b.setpoint, copies: 2 } }),
                clear: b => ({ ...b, setpoint: { ...b.setpoint, copies: 1 } }),
                pattern: /more than one copy/i,
            },
            // Stage 2: drill ore in flows (flows-solve.ts)
            {
                id: "stated_ore",
                stage: 2,
                apply: b => editEntity({ ...b, setpoint: { ...b.setpoint, item: null } }, 7, { ore: COPPER_ORE }),
                clear: b => ({ ...editEntity(b, 7, { ore: undefined }), setpoint: { ...b.setpoint, item: base.setpoint.item } }),
                pattern: /stated ore/i,
                stated: { entity_number: 7, field: "ore" },
            },
            // Stage 3: lane items after rows are built (refusedBeltDrills)
            {
                id: "lane1_item",
                stage: 3,
                apply: b => editBelt(b, 1, { lane_1: { item: STONE } }),
                clear: b => editBelt(b, 1, { lane_1: { item: undefined } }),
                pattern: /stated item on lane 1/i,
                stated: { entity_number: 1, field: "item", lane: 1 },
            },
            {
                id: "lane2_item",
                stage: 3,
                apply: b => editBelt(b, 1, { lane_2: { item: ORE } }),
                clear: b => editBelt(b, 1, { lane_2: { item: undefined } }),
                pattern: /stated item on lane 2/i,
                stated: { entity_number: 1, field: "item", lane: 2 },
            },
        ];

        const rowValueIfPresent = (read: LayoutBuildRead, at_n: number, field: string, lane?: 1 | 2): { found: true; value: unknown } | { found: false } => {
            if (lane !== undefined || field === "flow_direction") {
                const line = read.build.layout.lines.find(l => l.first === at_n);
                if (!line) return { found: false };
                const belt = line.belt !== null
                    ? read.build.belts.find(b => b.id === line.belt)
                    : read.build.layout.held_back.belts.find(b => b.id === line.place);
                if (!belt) return { found: false };
                if (field === "flow_direction") return { found: true, value: belt.flow_direction ?? null };
                const idx = (line.lane_lines ?? [1, 2]).indexOf(lane!);
                const l = belt.lanes[idx];
                if (!l) return { found: false };
                if (field === "stack_size") return { found: true, value: l.stack_size };
                if (field === "supply_rate") return { found: true, value: l.supply_rate ?? null };
                if (field === "lane_end") return { found: true, value: l.lane_end?.kind ?? null };
                if (field === "sharing") return { found: true, value: l.sharing ?? null };
                if (field === "export_rate") return { found: true, value: "consumption_per_second" in l ? l.consumption_per_second ?? null : null };
            }
            const drill_place = read.build.layout.drills.find(d => d.entity_number === at_n);
            if (drill_place !== undefined) {
                const drill = drill_place.drill !== null
                    ? read.build.drills.find(d => d.id === drill_place.drill)
                    : read.build.layout.held_back.drills.find(d => d.id === drill_place.place);
                if (drill !== undefined) {
                    if (field === "speed_bonus") return { found: true, value: drill.speed_bonus };
                    if (field === "productivity") return { found: true, value: drill.productivity };
                    if (field === "enable_control") return { found: true, value: drill.overrides?.enable_control ?? null };
                }
            }
            return { found: false };
        };

        const checkActive = (active: readonly Cond[], label: string, start: StoredBuild = base, universe: readonly Cond[] = conditions) => {
            let built = start;
            for (const c of active) built = c.apply(built);
            let remaining = [...active];
            while (remaining.length > 0) {
                const read = readOf(built);
                expect(read.build.drills, `${label} stage`).toEqual([]);
                const note = read.build.notes.find(n => n.entity_number === 7 && n.code.startsWith("drill:"));
                expect(note, `${label} note`).toBeDefined();
                const stage = Math.min(...remaining.map(c => c.stage));
                const stage_causes = remaining.filter(c => c.stage === stage);
                const has_stated = stage_causes.some(c => c.stated !== undefined);
                if (!has_stated) {
                    expect(note?.reason, `${label} stage ${stage} non-stated`).toBeUndefined();
                } else {
                    for (const c of universe) {
                        if (stage_causes.includes(c)) expect(note?.reason, `${label} stage ${stage} missing ${c.id}`).toMatch(c.pattern);
                        else expect(note?.reason, `${label} stage ${stage} unexpected ${c.id}`).not.toMatch(c.pattern);
                    }
                    for (const c of stage_causes) {
                        if (!c.stated) continue;
                        const entry = findStated(read, c.stated.entity_number, c.stated.field, c.stated.lane);
                        expect(entry?.state, `${label} stage ${stage} stated ${c.id}`).toBe("used");
                        expect(unusedOf(read), `${label} stage ${stage} unused ${c.id}`).not.toContainEqual(expect.objectContaining(c.stated));
                    }
                }
                // Check calculated values for every stated override in `remaining` against clearing only that one statement
                // (with the one documented exception: `lane_end` beside stated `export_rate` on the same lane is always `{ kind: "none" }`).
                for (const c of remaining) {
                    if (!c.stated || c.stated.field === "item" || c.stated.field === "ore") continue;
                    const entry = findStated(read, c.stated.entity_number, c.stated.field, c.stated.lane);
                    expect(entry, `${label} stage ${stage} stated entry ${c.id}`).toBeDefined();
                    if (c.stated.field === "lane_end") {
                        const has_stated_export = read.stated.some(
                            s => s.entity_number === c.stated!.entity_number && "lane" in s && s.lane === c.stated!.lane && s.field === "export_rate",
                        );
                        if (has_stated_export) {
                            expect(entry?.calculated, `${label} stage ${stage} lane_end beside export_rate`).toEqual({ kind: "none" });
                            continue;
                        }
                    }
                    if (entry?.state === "unused") {
                        expect(entry.calculated, `${label} stage ${stage} unused calc ${c.id}`).toEqual({ kind: "none" });
                        continue;
                    }
                    const single_cleared = readOf(c.clear(built));
                    const after = rowValueIfPresent(single_cleared, c.stated.entity_number, c.stated.field, c.stated.lane);
                    if (after.found) {
                        expect(entry?.calculated, `${label} stage ${stage} single-clear ${c.id}`).toEqual({ kind: "calculated", value: after.value });
                    }
                }
                for (const c of stage_causes) built = c.clear(built);
                remaining = remaining.filter(c => c.stage !== stage);
            }
            expect(readOf(built).build.drills.length, `${label} admitted after clearing all stages`).toBe(1);
        };

        // Every condition alone (all 16)
        for (const c of conditions) checkActive([c], c.id);
        // Every pair of conditions (all 120 pairs, zero skipped — both same-stage and cross-stage)
        for (let i = 0; i < conditions.length; i++) {
            for (let j = i + 1; j < conditions.length; j++) {
                checkActive([conditions[i], conditions[j]], `${conditions[i].id}+${conditions[j].id}`);
            }
        }
        // Carrying & held-back `lane_end` beside stated `export_rate` on lane 1 and lane 2 (drill belt & ordinary belt):
        // always `{ kind: "none" }` until `export_rate` is cleared.
        const lane1_export: Cond = {
            id: "lane1_export_rate",
            stage: 1,
            apply: b => editBelt(b, 1, { lane_1: { export_rate: 5 } }),
            clear: b => editBelt(b, 1, { lane_1: { export_rate: undefined } }),
            pattern: /stated secondary setpoint on lane 1/i,
            stated: { entity_number: 1, field: "export_rate", lane: 1 },
        };
        const lane1_lane_end = conditions.find(c => c.id === "lane1_lane_end")!;
        const lane1_item = conditions.find(c => c.id === "lane1_item")!;
        const lane2_export = conditions.find(c => c.id === "lane2_export_rate")!;
        const lane2_lane_end = conditions.find(c => c.id === "lane2_lane_end")!;
        // Lane 1 carrying (with stated stone) + export_rate + lane_end
        checkActive([lane1_export, lane1_lane_end, lane1_item], "lane1_carrying_export+lane_end", base, [...conditions, lane1_export]);
        // Lane 1 held back (no item) + export_rate + lane_end -> lane_end still `{ kind: "none" }`
        const l1_held_both = readOf(editBelt(base, 1, { lane_1: { export_rate: 5, lane_end: "infinite" } }));
        expect(findLineStated(l1_held_both, 1, "lane_end", 1)).toMatchObject({ state: "used", calculated: { kind: "none" } });
        // Lane 2 carrying (with stated stone) + export_rate + lane_end -> both used, lane_end `{ kind: "none" }`
        const l2_carrying_both = readOf(editBelt(base, 1, { lane_2: { item: STONE, export_rate: 5, lane_end: "infinite" } }));
        expect(findLineStated(l2_carrying_both, 1, "lane_end", 2)).toMatchObject({ state: "used", calculated: { kind: "none" } });
        expect(findLineStated(l2_carrying_both, 1, "export_rate", 2)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: null } });
        // Lane 2 held back (no item) + export_rate + lane_end (already checked by pair lane2_export_rate+lane2_lane_end too)
        checkActive([lane2_export, lane2_lane_end], "lane2_held_export+lane_end");
        // Non-drill belt: held-back open belt (`used`) and carrying listed belt (`unused`) both get `calculated: { kind: "none" }` for `lane_end` beside `export_rate`
        const sticks_open = savedBlueprinted(
            STICKS.map(e => e.entity_number === 120 ? { ...e, recipe: "electronic-circuit" } : e),
            { setpoint: { item: itemRef("electronic-circuit"), items_per_second: 1, copies: 1 } },
        );
        const sticks_held_both = readOf(editBelt(sticks_open, 121, { lane_1: { export_rate: 5, lane_end: "infinite" } }));
        expect(sticks_held_both.build.layout.held_back.belts.length).toBe(1);
        expect(findLineStated(sticks_held_both, 121, "lane_end", 1)).toMatchObject({ state: "used", calculated: { kind: "none" } });
        const gears_listed_both = readOf(editBelt(savedBlueprinted(GEARS, { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } }), 31, { lane_1: { export_rate: 5, lane_end: "infinite" } }));
        expect(findLineStated(gears_listed_both, 31, "lane_end", 1)).toMatchObject({ state: "unused", calculated: { kind: "none" } });

        // Triple: AUTO + stated productivity 20 + research productivity 10 -> names all three
        checkActive([conditions[0], conditions[8], conditions[9]], "AUTO+stated_prod+research_prod");

        // Stated values that repair failing calculated values admit the drill (no cause)
        expect(readOf(editEntity(conditions[9].apply(base), 7, { productivity: 0 })).build.drills.length).toBe(1);
        expect(readOf(editEntity(conditions[7].apply(base), 7, { speed_bonus: 0 })).build.drills.length).toBe(1);
        expect(readOf(editBelt(conditions[11].apply(base), 1, { lane_2: { stack_size: 4 } })).build.drills.length).toBe(1);
    });

    it("keeps single-clear calculated equality for every agreed field B beside every joined-tile conflict A (including conflicting export_rate + lane_end)", () => {
        const applyEdit = (b: StoredBuild, edit: Parameters<typeof editInOneStep>[0][number]): StoredBuild => {
            const out = edit(b, EDIT_DATA);
            if (out.kind !== "edited") throw new Error(out.reason);
            return out.build;
        };

        // 1. Joined drill belt with conflicting export_rate (5 on tile 1, 6 on tile 2) and agreed lane_end: "infinite":
        // no secondary setpoint is in force, so lane_end reports calculated "dead_end" and clearing only lane_end shows "dead_end".
        let joined = drillOntoBeltLayout();
        joined = applyEdit(joined, moveEntities([1], { by: { x: -2, y: 0 } }));
        joined = editBelt(joined, 1, { lane_2: { item: STONE, lane_end: "infinite", export_rate: 5 } });
        joined = editBelt(joined, 2, { lane_2: { export_rate: 6 } });
        joined = applyEdit(joined, moveEntities([1], { by: { x: 2, y: 0 } }));

        const joined_read = readOf(joined);
        expect(joined_read.status).toBe("partial");
        expect(joined_read.questions.some(q => q.kind === "belt-addition" && q.field === "export_rate")).toBe(true);
        expect(findStated(joined_read, 1, "export_rate", 2)).toMatchObject({ state: "waiting", calculated: { kind: "none" } });
        expect(findStated(joined_read, 2, "export_rate", 2)).toMatchObject({ state: "waiting", calculated: { kind: "none" } });
        expect(findStated(joined_read, 1, "lane_end", 2)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: "dead_end" } });

        const cleared_end = readOf({
            ...joined,
            entities: joined.entities.map(e => e.entity_number === 1 && e.kind === "belt"
                ? { ...e, lanes: { ...e.lanes, "2": (({ lane_end: _le, ...rest }) => rest)(e.lanes!["2"]!) } }
                : e),
        });
        expect(beltByLine(cleared_end, 1).lanes[1].lane_end).toEqual({ kind: "dead_end" });

        // 2. Full matrix: joined tiles disagree on field A, and field B of the same lane or belt is stated and agreed,
        // across every ordered pair (A, B) on carrying (1 & 2 copies), held-back open, and drill belts.
        type FieldName = "flow_direction" | "item" | "stack_size" | "supply_rate" | "export_rate" | "lane_end" | "sharing";
        const FIELDS: readonly { name: FieldName; c1: unknown; c2: unknown; agreed: unknown }[] = [
            { name: "flow_direction", c1: 4, c2: 8, agreed: 8 },
            { name: "item", c1: PLATE, c2: itemRef("copper-plate"), agreed: STONE },
            { name: "stack_size", c1: 2, c2: 3, agreed: 3 },
            { name: "supply_rate", c1: 10, c2: 20, agreed: 15 },
            { name: "export_rate", c1: 5, c2: 6, agreed: 7 },
            { name: "lane_end", c1: "infinite", c2: "unknown", agreed: "infinite" },
            { name: "sharing", c1: "shared", c2: "per_copy", agreed: "per_copy" },
        ];
        const patchTile = (build: StoredBuild, tile: number, lane: 1 | 2, field: FieldName, value: unknown): StoredBuild => {
            const rec_field = field === "export_rate" ? "secondary_setpoint" : field;
            return {
                ...build,
                entities: build.entities.map(e => {
                    if (e.entity_number !== tile || e.kind !== "belt") return e;
                    if (rec_field === "flow_direction") {
                        const next = { ...e };
                        if (value === undefined) delete next.flow_direction;
                        else next.flow_direction = value as 0 | 4 | 8 | 12;
                        return next;
                    }
                    const lkey = String(lane) as "1" | "2";
                    const prev_lane = { ...(e.lanes?.[lkey] ?? {}) } as Record<string, unknown>;
                    if (value === undefined) delete prev_lane[rec_field];
                    else prev_lane[rec_field] = value;
                    const lanes = { ...(e.lanes ?? {}) } as Record<string, unknown>;
                    if (Object.keys(prev_lane).length === 0) delete lanes[lkey];
                    else lanes[lkey] = prev_lane;
                    const next = { ...e };
                    if (Object.keys(lanes).length === 0) delete next.lanes;
                    else next.lanes = lanes as typeof e.lanes;
                    return next;
                }),
            };
        };
        const beltRowVal = (read: LayoutBuildRead, line_first: number, lane: 1 | 2, field: FieldName): unknown => {
            const line = read.build.layout.lines.find(l => l.first === line_first)!;
            const belt = line.belt !== null
                ? read.build.belts.find(b => b.id === line.belt)!
                : read.build.layout.held_back.belts.find(b => b.id === line.place)!;
            if (field === "flow_direction") return belt.flow_direction ?? null;
            const idx = (line.lane_lines ?? [1, 2]).indexOf(lane);
            const l = belt.lanes[idx];
            if (field === "stack_size") return l.stack_size;
            if (field === "supply_rate") return l.supply_rate ?? null;
            if (field === "lane_end") return l.lane_end?.kind ?? null;
            if (field === "sharing") return l.sharing ?? null;
            if (field === "export_rate") return "consumption_per_second" in l ? l.consumption_per_second ?? null : null;
            return null;
        };

        const scenarios = [
            { label: "gears-c1", base: savedBlueprinted(GEARS, { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } }), line: 31, t1: 31, t2: 32, lane: 1 as const },
            { label: "gears-c2", base: savedBlueprinted(GEARS, { setpoint: { item: GEAR, items_per_second: 1, copies: 2 } }), line: 31, t1: 31, t2: 32, lane: 1 as const },
            {
                label: "sticks-open",
                base: savedBlueprinted(STICKS.map(e => e.entity_number === 120 ? { ...e, recipe: "electronic-circuit" } : e), { setpoint: { item: itemRef("electronic-circuit"), items_per_second: 1, copies: 1 } }),
                line: 121, t1: 121, t2: 122, lane: 1 as const,
            },
            { label: "drill-l2", base: drillOntoBeltLayout(), line: 1, t1: 1, t2: 2, lane: 2 as const },
            { label: "drill-l2-stone", base: patchTile(drillOntoBeltLayout(), 1, 2, "item", STONE), line: 1, t1: 1, t2: 2, lane: 2 as const },
        ];

        for (const sc of scenarios) {
            for (const A of FIELDS) {
                for (const B of FIELDS) {
                    if (A.name === B.name) continue;
                    if (sc.label === "drill-l2-stone" && (A.name === "item" || B.name === "item")) continue;
                    const label = `${sc.label} conflict=${A.name} agreed=${B.name}`;
                    let built = patchTile(sc.base, sc.t1, sc.lane, A.name, A.c1);
                    built = patchTile(built, sc.t2, sc.lane, A.name, A.c2);
                    built = patchTile(built, sc.t1, sc.lane, B.name, B.agreed);
                    const read = readOf(built);
                    expect(read.status, label).toBe("partial");
                    expect(read.questions.some(q => q.kind === "belt-addition" && q.field === A.name), label).toBe(true);
                    expect(findStated(read, sc.t1, A.name, A.name === "flow_direction" ? undefined : sc.lane), label)
                        .toMatchObject({ state: "waiting", calculated: { kind: "none" } });
                    expect(findStated(read, sc.t2, A.name, A.name === "flow_direction" ? undefined : sc.lane), label)
                        .toMatchObject({ state: "waiting", calculated: { kind: "none" } });

                    const entry_b = findStated(read, sc.t1, B.name, B.name === "flow_direction" ? undefined : sc.lane);
                    expect(entry_b, label).toBeDefined();
                    if (B.name === "item" || entry_b?.state === "unused" || entry_b?.state === "waiting") {
                        expect(entry_b?.calculated, label).toEqual({ kind: "none" });
                        continue;
                    }
                    const cleared = readOf(patchTile(built, sc.t1, sc.lane, B.name, undefined));
                    const asks_sharing = B.name === "sharing" && cleared.questions.some(q => q.kind === "lane-sharing" && q.subject.entity_number === sc.line);
                    const asks_export = B.name === "export_rate" && cleared.questions.some(q => q.kind === "lane-export" && q.subject.entity_number === sc.line && q.subject.lane === sc.lane);
                    if (asks_sharing || asks_export) {
                        expect(entry_b?.calculated, label).toEqual({ kind: "none" });
                        continue;
                    }
                    expect(entry_b?.calculated, label).toEqual({ kind: "calculated", value: beltRowVal(cleared, sc.line, sc.lane, B.name) });
                }
            }
        }
    });

    it("reports inserter override_stack_size in read.stated without adding it to unusedOf(read)", () => {
        const stored = drillOntoBeltLayout();
        const ins_num = stored.entities.find(e => e.kind === "inserter" && e.prototype === "stack-inserter")!.entity_number;

        // Capped override (20 on stack-inserter with researched hand 16)
        const set_out = setValues([ins_num], { override_stack_size: 20 })(stored, EDIT_DATA);
        if (set_out.kind !== "edited") throw new Error(set_out.reason);
        const capped = readOf(set_out.build);
        const entry = findStated(capped, ins_num, "override_stack_size");
        expect(entry).toEqual({
            entity_number: ins_num,
            field: "override_stack_size",
            value: 20,
            state: "used",
            calculated: { kind: "calculated", value: 16 },
        });
        expect(unusedOf(capped)).not.toContainEqual(expect.objectContaining({ field: "override_stack_size" }));
        // Clearing restores 16
        const clear_out = setValues([ins_num], { override_stack_size: undefined })(set_out.build, EDIT_DATA);
        if (clear_out.kind !== "edited") throw new Error(clear_out.reason);
        const cleared = readOf(clear_out.build);
        expect(cleared.build.inserters.find(i => i.id === cleared.numbers.inserters[ins_num])?.stack_size).toBe(16);
    });
});
