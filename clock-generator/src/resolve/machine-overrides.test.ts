// Stated machine crafting speed, productivity and energy consumption bonus count before ranking, limits and burn time.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { arm, at, blueprintOf, encode, importOf } from "../../tests/import/layout-builds";
import { GEARS, GEAR } from "../../tests/import/made-builds";
import { setEntityAdditions } from "../build/edits/additions";
import { editInOneStep } from "../build/edits/one-step";
import type { StoredBuild } from "../build/build";
import { configForSimulator } from "../crafting/plan/core-config";
import { createEntityRegistryFromConfig } from "../crafting/sequence/config-registry";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { Entity, EntityId } from "../entities";
import { buildTraits, type MachineTraits } from "../entities/traits/build-traits";
import { computeMachineFacts } from "../entities/traits/machine-facts-of";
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

function readOf(build: StoredBuild): LayoutBuildRead {
    const outcome = readStoredBuild(structuredClone(build), DATA);
    if (outcome.kind !== "read") throw new Error("reason" in outcome ? outcome.reason : outcome.problem);
    return outcome;
}

function readyOf(build: StoredBuild) {
    const read = readOf(build);
    if (read.status !== "ready") throw new Error("expected ready build");
    return read;
}

function savedSample(rel: string, answers_rel: string): StoredBuild {
    const text = textOf(`resources/config-samples/${rel}`);
    const saved_answers = json<ImportInputs & { setpoint: { item: ReturnType<typeof itemRef> | null; copies: number; items_per_second: number } }>(`resources/config-samples/${answers_rel}`);
    const stored = storedBuildOfPaste(text, saved_answers, importOf(text, saved_answers), DATA, { items_per_second: saved_answers.setpoint.items_per_second });
    if ("kind" in stored) throw new Error(stored.problem);
    return stored;
}

function savedBlueprinted(entities: Parameters<typeof blueprintOf>[0], extra: Partial<StoredBuild> = {}): StoredBuild {
    const text = encode(blueprintOf(entities));
    const inputs: ImportInputs = { research: ALL_RESEARCH, answers: {}, setpoint: { item: null, copies: 1 } };
    const stored = storedBuildOfPaste(text, inputs, importOf(text, inputs), DATA, { items_per_second: 1 });
    if ("kind" in stored) throw new Error(stored.problem);
    return { ...stored, ...extra };
}

function editMachines(stored: StoredBuild, read: LayoutBuildRead, patchOf: (machine: LayoutBuildRead["build"]["machines"][number]) => Parameters<typeof setEntityAdditions>[1]): StoredBuild {
    const edits = read.build.entities.filter(({ row }) => row?.list === "machines").map(({ entity_number, row }) => {
        const machine = read.build.machines.find(({ id }) => id === row!.id)!;
        return setEntityAdditions([entity_number], patchOf(machine));
    });
    const outcome = editInOneStep(edits)(stored, EDIT_DATA);
    if (outcome.kind !== "edited") throw new Error(outcome.reason);
    return outcome.build;
}

/** Independent game formula for a recipe's output rate per second of a set of machines. */
function formulaRate(machines: LayoutBuildRead["build"]["machines"], recipe_name: string, product_name: string): number {
    const recipe = DATA.recipe[recipe_name];
    const result = recipe.results!.find(entry => entry.name === product_name)!;
    const per_craft = result.amount ?? 1;
    return machines.filter(m => m.recipe.name === recipe_name)
        .reduce((sum, m) => sum + (m.crafting_speed / recipe.energy_required) * per_craft * (1 + m.productivity / 100), 0);
}

/** The uncapped producer rate reported by a suggestion: `machines_per_second` when limited, else `target.items_per_second`. */
const uncappedOf = (suggestion: NonNullable<LayoutBuildRead["build"]["suggested_target"]>): number =>
    suggestion.build_limit?.machines_per_second ?? suggestion.belt_limit?.machines_per_second ?? suggestion.target.items_per_second;

const SAMPLES = [
    ["rocket-fuel-60", "gleba/rocket-fuel/rocket-fuel-60-build.blueprint", "gleba/rocket-fuel/rocket-fuel-60-build.answers", "rocket-fuel-from-jelly", "rocket-fuel"],
    ["logistic-240", "science/logistic/logistic-240-build.blueprint", "science/logistic/logistic-240-build.answers", "logistic-science-pack", "logistic-science-pack"],
    ["accumulator-320", "intermediates/accumulator/accumulator-320-build.blueprint", "intermediates/accumulator/accumulator-320-build.answers", "accumulator", "accumulator"],
] as const;

describe("stated machine speed and productivity count before ranking and limits", () => {
    it.each(SAMPLES)("updates suggested rate and clears limits on %s for speed, productivity and both, and restores on clear", (_name, bp, answers, recipe, product) => {
        const stored = savedSample(bp, answers);
        const base = readOf(stored);
        const base_target = base.build.suggested_target!;
        const base_research_machines = base.build.research.base.machines;
        const base_speeds = base.build.speeds;

        // 1. crafting_speed at a tenth
        const speed_stored = editMachines(stored, base, m => ({ crafting_speed: m.crafting_speed * 0.1 }));
        const speed_read = readOf(speed_stored);
        expect(unusedOf(speed_read)).toEqual([]);
        expect(speed_read.build.suggested_target!.belt_limit).toBeUndefined();
        expect(speed_read.build.suggested_target!.build_limit).toBeUndefined();
        expect(speed_read.build.suggested_target!.target.items_per_second).toBeCloseTo(formulaRate(speed_read.build.machines, recipe, product), 9);
        expect(speed_read.build.research.base.machines).toEqual(base_research_machines);
        expect(speed_read.build.speeds).toEqual(base_speeds);
        const speed_cleared = readOf(editMachines(speed_stored, speed_read, () => ({ crafting_speed: undefined })));
        expect(speed_cleared.build.suggested_target).toEqual(base_target);
        expect(speed_cleared.build.machines).toEqual(base.build.machines);

        // 2. productivity alone (set to 0, beating modules and research without corrupting research.base)
        const prod_stored = editMachines(stored, base, () => ({ productivity: 0 }));
        const prod_read = readOf(prod_stored);
        expect(unusedOf(prod_read)).toEqual([]);
        expect(prod_read.build.machines.every(m => m.productivity === 0)).toBe(true);
        expect(prod_read.build.research.base.machines).toEqual(base_research_machines);
        expect(prod_read.build.speeds).toEqual(base_speeds);
        const prod_target = prod_read.build.suggested_target!;
        expect(uncappedOf(prod_target)).toBeCloseTo(formulaRate(prod_read.build.machines, recipe, product), 9);
        expect(prod_target.target.items_per_second).toBeLessThan(uncappedOf(prod_target));
        const prod_cleared = readOf(editMachines(prod_stored, prod_read, () => ({ productivity: undefined })));
        expect(prod_cleared.build.suggested_target).toEqual(base_target);
        expect(prod_cleared.build.machines).toEqual(base.build.machines);

        // 3. both speed at a tenth and productivity 0
        const both_stored = editMachines(stored, base, m => ({ crafting_speed: m.crafting_speed * 0.1, productivity: 0 }));
        const both_read = readOf(both_stored);
        expect(unusedOf(both_read)).toEqual([]);
        expect(both_read.build.research.base.machines).toEqual(base_research_machines);
        expect(both_read.build.speeds).toEqual(base_speeds);
        expect(uncappedOf(both_read.build.suggested_target!)).toBeCloseTo(formulaRate(both_read.build.machines, recipe, product), 9);
        const both_cleared = readOf(editMachines(both_stored, both_read, () => ({ crafting_speed: undefined, productivity: undefined })));
        expect(both_cleared.build.suggested_target).toEqual(base_target);
        expect(both_cleared.build.machines).toEqual(base.build.machines);
    });

    it("keeps a rounded stated crafting speed as typed and rounds it once via game-speeds", () => {
        const stored = savedBlueprinted([
            at(1, "assembling-machine-3", 1.5, 1.5, { quality: "legendary", recipe: "iron-gear-wheel" }),
            arm(2, 1.5, 3.5),
            at(3, "steel-chest", 1.5, 4.5),
        ], { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const typed = 63.007813;
        const game = 63.00781250000001;
        const edited = setEntityAdditions([1], { crafting_speed: typed })(stored, EDIT_DATA);
        if (edited.kind !== "edited") throw new Error(edited.reason);
        const read = readyOf(edited.build);
        expect(unusedOf(read)).toEqual([]);
        expect(read.build.machines[0].crafting_speed).toBe(typed);
        expect(read.config.machines[0].crafting_speed).toBe(typed);

        const exact_edit = setEntityAdditions([1], { crafting_speed: game })(stored, EDIT_DATA);
        if (exact_edit.kind !== "edited") throw new Error(exact_edit.reason);
        const exact_read = readOf(exact_edit.build);
        expect(read.build.suggested_target!.target.items_per_second).toBe(exact_read.build.suggested_target!.target.items_per_second);

        const registry = createEntityRegistryFromConfig(read.config);
        const machine = registry.getEntityByIdOrThrow(EntityId.forMachine(1));
        if (!Entity.isMachine(machine)) throw new Error("expected machine");
        expect(machine.metadata.crafting_speed).toBe(game);
        expect((buildTraits(read.config)[EntityId.forMachine(1).id] as MachineTraits).production.speed).toBe(game);
        expect(configForSimulator(read.config).machines[0].crafting_speed).toBe(game);
        expect(computeMachineFacts(read.config.machines[0]).crafting_speed).toBe(game);

        const cleared = setEntityAdditions([1], { crafting_speed: undefined })(edited.build, EDIT_DATA);
        if (cleared.kind !== "edited") throw new Error(cleared.reason);
        expect(readOf(cleared.build).build.machines[0].crafting_speed).toBe(readOf(stored).build.machines[0].crafting_speed);
    });

    it("applies stated energy consumption bonus to burner burn time and fuel limits, and marks electric energy unused", () => {
        // Burner: stone-furnace (90 kW, effectivity 1, defaults to wood at 2 MJ)
        const burner_stored = savedBlueprinted([
            at(1, "stone-furnace", 1.5, 1.5),
            arm(2, 1.5, -0.5),
            at(3, "infinity-chest", 1.5, -1.5, { infinity_settings: { filters: [{ index: 1, name: "iron-ore", quality: "normal", count: 50, mode: "exactly" }] } }),
        ], { setpoint: { item: itemRef("iron-plate"), items_per_second: 0.1, copies: 1 } });
        const base_burner = readOf(burner_stored);
        const raised_edit = setEntityAdditions([1], { energy_consumption_bonus: 5000 })(burner_stored, EDIT_DATA);
        if (raised_edit.kind !== "edited") throw new Error(raised_edit.reason);
        const raised = readyOf(raised_edit.build);
        expect(unusedOf(raised)).toEqual([]);
        expect(raised.build.machines[0].energy_consumption_bonus).toBe(5000);
        // Game formula (FuelConsumption.fromCraftingSpeed / core build/mod.rs): 90 kW * (1 + 5000/100) / 1 / 2000 kJ = 2.295 wood/s
        const expected_rate = (90 * 51) / 2000;
        const expected_limit = Math.max(5, Math.ceil((expected_rate / 60) * (16 / 15) * 180 - 1e-9));
        const raised_machine = createEntityRegistryFromConfig(raised.config).getEntityByIdOrThrow(EntityId.forMachine(1));
        if (!Entity.isMachine(raised_machine)) throw new Error("expected machine");
        expect(raised_machine.fuel_consumption!.rate_per_second).toBeCloseTo(expected_rate, 12);
        expect(raised_machine.fuel_slot!.automated_insertion_limit).toBe(expected_limit);
        const cleared_edit = setEntityAdditions([1], { energy_consumption_bonus: undefined })(raised_edit.build, EDIT_DATA);
        if (cleared_edit.kind !== "edited") throw new Error(cleared_edit.reason);
        expect(readOf(cleared_edit.build).build.machines[0]).toEqual(base_burner.build.machines[0]);

        // Burner build limit on rocket-fuel-60 (biochamber burns nutrients)
        const rf_stored = savedSample("gleba/rocket-fuel/rocket-fuel-60-build.blueprint", "gleba/rocket-fuel/rocket-fuel-60-build.answers");
        const rf_base = readOf(rf_stored);
        const rf_energy_edit = editMachines(rf_stored, rf_base, () => ({ energy_consumption_bonus: 100_000 }));
        const rf_energy = readOf(rf_energy_edit);
        expect(unusedOf(rf_energy)).toEqual([]);
        expect(rf_energy.build.machines.every(m => m.energy_consumption_bonus === 100_000)).toBe(true);
        expect(rf_energy.build.suggested_target!.build_limit).toBeDefined();
        expect(rf_energy.build.suggested_target!.target.items_per_second).toBeLessThan(rf_base.build.suggested_target!.target.items_per_second);
        expect(readOf(editMachines(rf_energy_edit, rf_energy, () => ({ energy_consumption_bonus: undefined }))).build.suggested_target).toEqual(rf_base.build.suggested_target);

        // Electric machine: energy_consumption_bonus stays saved, listed as unused, blocks nothing
        const electric_stored = savedBlueprinted(GEARS, { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const electric_edit = setEntityAdditions([1], { energy_consumption_bonus: 50 })(electric_stored, EDIT_DATA);
        if (electric_edit.kind !== "edited") throw new Error(electric_edit.reason);
        const electric_read = readOf(electric_edit.build);
        expect(electric_read.status).toBe("ready");
        expect(electric_read.build.machines[0]).not.toHaveProperty("energy_consumption_bonus");
        expect(unusedOf(electric_read)).toEqual([{ entity_number: 1, field: "energy_consumption_bonus" }]);
    });

    it("never contradicts the blueprint, lists rowless machine overrides as unused, and preserves edit refusals", () => {
        const stored = savedBlueprinted([
            ...GEARS,
            at(99, "assembling-machine-3", 20.5, 1.5),
        ], { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const edited = editInOneStep([
            setEntityAdditions([1], { crafting_speed: 1000, productivity: 500 }),
            setEntityAdditions([99], { crafting_speed: 5, productivity: 10, energy_consumption_bonus: 20 }),
        ])(stored, EDIT_DATA);
        if (edited.kind !== "edited") throw new Error(edited.reason);
        const read = readOf(edited.build);
        expect(read.build.stated_contradictions).toBeUndefined();
        expect(read.status).toBe("ready");
        expect(unusedOf(read)).toEqual([
            { entity_number: 99, field: "crafting_speed" },
            { entity_number: 99, field: "productivity" },
            { entity_number: 99, field: "energy_consumption_bonus" },
        ]);
        expect(setEntityAdditions([1], { crafting_speed: 0 })(stored, EDIT_DATA).kind).toBe("refused");
        expect(setEntityAdditions([1], { productivity: -1 })(stored, EDIT_DATA).kind).toBe("refused");
        expect(setEntityAdditions([1], { energy_consumption_bonus: -81 })(stored, EDIT_DATA).kind).toBe("refused");
    });

    it("updates cut fluid topology without a late overlay", () => {
        const two_products = savedBlueprinted([
            ...GEARS,
            at(70, "chemical-plant", 31.5, 1.5, { recipe: "sulfur" }),
            arm(71, 31.5, 3.5),
            at(72, "steel-chest", 31.5, 4.5),
        ], { setpoint: { item: itemRef("sulfur"), items_per_second: 1, copies: 1 }, section: { entities: [70] } });
        const edited = setEntityAdditions([70], { crafting_speed: 50, productivity: 25 })(two_products, EDIT_DATA);
        if (edited.kind !== "edited") throw new Error(edited.reason);
        const read = readyOf(edited.build);
        expect(unusedOf(read)).toEqual([]);
        expect(read.build.selection?.units).toEqual([70]);
        expect(read.config.fluid_topology!.machines).toMatchObject([{ crafting_speed: 50, productivity: 25 }]);
        expect(read.build.whole!.fluid_topology!.machines).toMatchObject([{ crafting_speed: 50, productivity: 25 }]);
    });
});
