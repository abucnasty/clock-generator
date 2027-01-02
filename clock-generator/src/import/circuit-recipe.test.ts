/**
 * A machine whose recipe a circuit sets (control_behavior.set_recipe). With no wire, no signal reaches it, so the import
 * uses the recipe the blueprint holds, as the note `circuit:recipe` says. With a circuit wire, the recipe is the circuit's
 * and without an explicit model choice the import leaves the machine out: noted `circuit:wired-recipe`, with no row and in no unit. The import asks what
 * its drop puts on a lane that the build takes from, including a lane it shares with a known drop.
 *
 * The mock blueprint `fixtures/circuit-recipe/two-foundries.json`, read as JSON and encoded here: foundry 1 (casting iron
 * gear wheel) and foundry 2 (casting steel) set their recipe by circuit and have no wire. Their arms 3 and 4 drop on
 * lane 2 of a belt going east (10 to 22); arm 30 takes from the belt into assembler 31 (engine unit: steel, gears and
 * pipes). Constant combinator 40 is the other end of the wires the wired cases add.
 */
import fs from "node:fs";
import path from "node:path";
import { itemRef, recipeRef } from "../data/item-ref";
import { describe, expect, it } from "vitest";
import type { FactorioBlueprintFile } from "../blueprints/blueprint";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const ENGINE = path.resolve(__dirname, "../..");
const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources/data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(fs.readFileSync(path.join(ENGINE, "src/import/fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];

type Entity = { entity_number: number };
type Mock = { blueprint: { entities: Entity[]; wires?: number[][] } };
/** A fresh copy of the mock, so a test can change it */
const mock = (): Mock => JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/circuit-recipe/two-foundries.json"), "utf8")) as Mock;
/** The mock with wires, each `[entity, connector, entity, connector]` as the game writes them */
const wired = (wires: number[][], file = mock()): Mock => ({ blueprint: { ...file.blueprint, wires } });
/** The mock without some entities */
const without = (numbers: number[], file = mock()): Mock => ({ blueprint: { ...file.blueprint, entities: file.blueprint.entities.filter(e => !numbers.includes(e.entity_number)) } });

const run = (file: Mock, inputs: Pick<Partial<ImportInputs>, "selection" | "answers" | "circuit_recipes"> = {}): ImportBuild => {
    const text = encodeBlueprintFileBrowser(file as unknown as FactorioBlueprintFile);
    const build = importBlueprint(text, { research: RESEARCH, answers: {}, ...inputs }, DATA);
    if (build.kind !== "build") throw new Error(build.problem);
    return build;
};
const rowOf = (build: ImportBuild, n: number) => build.entities.find(e => e.entity_number === n)?.row;
const notedAs = (build: ImportBuild, code: string) => build.notes.filter(n => n.code === code).map(n => n.entity_number);
const machinesRead = (build: ImportBuild) => build.read.find(r => r.name === "machine")?.count;
const laneQuestions = (build: ImportBuild) => build.questions.filter(q => q.kind === "lane-item").map(q => q.key);
/** Both foundries wired to the combinator */
const BOTH = [[40, 1, 1, 1], [40, 1, 2, 1]];

describe("a machine whose recipe a circuit sets, with no wire", () => {
    it("is noted as using the blueprint's recipe", () => {
        expect(notedAs(run(mock()), "circuit:recipe")).toEqual([1, 2]);
    });
    it("has a machine row with that recipe, and is counted as a machine read", () => {
        const build = run(mock());
        expect([rowOf(build, 1)?.list, rowOf(build, 2)?.list]).toEqual(["machines", "machines"]);
        expect(build.machines.map(m => m.recipe.name).sort()).toEqual(["casting-iron-gear-wheel", "casting-steel", "engine-unit"]);
        expect(machinesRead(build)).toBe(3);
    });
    it("gives a section of the two foundries their recipes", () => {
        expect(run(mock(), { selection: [1, 2] }).machines.map(m => m.recipe.name).sort()).toEqual(["casting-iron-gear-wheel", "casting-steel"]);
    });
    it("lets the lane both foundries drop on be answered: its question has their results", () => {
        const asked = run(mock()).questions.find(q => q.key === "lane-item:10:2");
        expect(asked?.candidates).toEqual([itemRef("iron-gear-wheel"), itemRef("steel-plate")]);
    });
    it("keeps its arm: with one foundry on the lane, no question is open and the arm has an inserter row", () => {
        const build = run(without([1, 3]));
        expect(rowOf(build, 4)?.list).toBe("inserters");
        expect(build.inserters).toHaveLength(2);
        expect(build.questions).toEqual([]);
    });
});

describe("a machine whose recipe a circuit wire sets", () => {
    it("is left out, noted with the reason, asked as missing, and not counted as a machine read", () => {
        const build = run(wired(BOTH));
        expect(build.machines.map(m => m.recipe.name)).toEqual(["engine-unit"]);
        expect([rowOf(build, 1), rowOf(build, 2)]).toEqual([undefined, undefined]);
        expect(notedAs(build, "circuit:wired-recipe")).toEqual([1, 2]);
        expect(notedAs(build, "circuit:recipe")).toEqual([]);
        expect(build.missing_circuit_recipes).toEqual([1, 2]);
        expect(build.circuit_recipe_choices?.map(row => row.entity_number)).toEqual([1, 2]);
        expect(build.circuit_recipe_choices?.[0].options[0]).toBe("casting-iron-gear-wheel");
        expect(build.circuit_recipe_choices?.[0].blueprint_recipe).toEqual(recipeRef("casting-iron-gear-wheel"));
        expect(build.circuit_recipe_choices?.[1].options[0]).toBe("casting-steel");
        expect(build.circuit_recipe_choices?.[1].blueprint_recipe).toEqual(recipeRef("casting-steel"));
        expect(machinesRead(build)).toBe(1);
    });
    it("uses an explicit compatible recipe for a wired machine that also has a saved blueprint recipe", () => {
        const gears = recipeRef("casting-iron-gear-wheel");
        const steel = recipeRef("casting-steel");
        const answered = run(wired(BOTH), { circuit_recipes: { 1: gears, 2: steel } });
        expect(answered.missing_circuit_recipes).toBeUndefined();
        expect(answered.machines.map(m => m.recipe.name).sort()).toEqual(["casting-iron-gear-wheel", "casting-steel", "engine-unit"]);
        expect(notedAs(answered, "circuit:wired-recipe")).toEqual([]);
        const swapped = run(wired(BOTH), { circuit_recipes: { 1: steel, 2: steel } });
        expect(swapped.missing_circuit_recipes).toBeUndefined();
        expect(swapped.machines.filter(m => m.recipe.name === "casting-steel")).toHaveLength(2);
    });
    it("preserves allowed blueprint recipe quality and omits incompatible blueprint recipes from the offered choice", () => {
        const base = mock();
        const entities = base.blueprint.entities as (Entity & { name: string; recipe?: string; recipe_quality?: string; control_behavior?: { set_recipe?: boolean } })[];
        // foundry 1 is switched to a chemical plant with a no-quality recipe, foundry 2 has an incompatible recipe, assembler 31 is wired with rare engine-unit
        const chem = entities.find(e => e.entity_number === 1)!;
        chem.name = "chemical-plant";
        chem.recipe = "lubricant";
        chem.recipe_quality = "rare";
        entities.find(e => e.entity_number === 2)!.recipe = "iron-gear-wheel";
        const assembler = entities.find(e => e.entity_number === 31)!;
        assembler.recipe_quality = "rare";
        assembler.control_behavior = { set_recipe: true };
        const build = run(wired([...BOTH, [40, 1, 31, 1]], base));
        expect(build.missing_circuit_recipes).toEqual([1, 2, 31]);
        expect(build.circuit_recipe_choices?.find(c => c.entity_number === 1)?.blueprint_recipe).toEqual(recipeRef("lubricant", "normal"));
        expect(build.circuit_recipe_choices?.find(c => c.entity_number === 2)?.blueprint_recipe).toBeUndefined();
        expect(build.circuit_recipe_choices?.find(c => c.entity_number === 31)?.blueprint_recipe).toEqual(recipeRef("engine-unit", "rare"));
    });
    it("asks no question about the lane only it drops on", () => {
        expect(run(wired(BOTH, without([30, 31]))).questions).toEqual([]);
    });
    it("asks what the lane holds where a wired machine feeds it and an inserter takes from it", () => {
        expect(laneQuestions(run(wired(BOTH)))).toContain("lane-item:10:2");
    });

    describe("beside one with no wire (foundry 1 wired, 2 not)", () => {
        const ONE = [[40, 1, 1, 1]];
        it("leaves out the wired one only, and its arm", () => {
            const build = run(wired(ONE), { answers: { "lane-item:10:2": { name: "steel-plate", quality: "normal" } } });
            expect(build.machines.map(m => m.recipe.name).sort()).toEqual(["casting-steel", "engine-unit"]);
            expect(rowOf(build, 1)).toBeUndefined();
            expect(rowOf(build, 2)?.list).toBe("machines");
            expect(rowOf(build, 3)).toBeUndefined();
            expect(rowOf(build, 4)?.list).toBe("inserters");
            expect(notedAs(build, "circuit:wired-recipe")).toEqual([1]);
            expect(notedAs(build, "circuit:recipe")).toEqual([2]);
            expect(machinesRead(build)).toBe(2);
        });
        it("counts it in no section, and its arm in none", () => {
            const build = run(wired(ONE));
            const counted = build.units.flatMap(u => [...u.machines, ...u.inserters]);
            expect(counted).not.toContain(1);
            expect(counted).not.toContain(3);
            expect(build.units.find(u => u.machines.includes(2))?.machines).toEqual([2]);
        });
        it("gives a section of the unwired foundry its recipe", () => {
            expect(run(wired(ONE), { selection: [2] }).machines.map(m => m.recipe.name)).toEqual(["casting-steel"]);
        });
        it("asks the lane both drop on: the other foundry's drop does not settle it beside the wired drop", () => {
            expect(run(wired(ONE)).questions.filter(q => q.key.startsWith("lane-item:10:")).map(q => [q.key, q.candidates])).toEqual([["lane-item:10:2", [itemRef("iron-gear-wheel"), itemRef("pipe"), itemRef("steel-plate")]]]);
        });
        it("asks no lane once that lane is answered", () => {
            expect(laneQuestions(run(wired(ONE), { answers: { "lane-item:10:2": { name: "steel-plate", quality: "normal" } } }))).toEqual([]);
        });
    });
});

describe("an inserter's quality in the import summary (other-inserters P8)", () => {
    it("carries each inserter's decoded quality, normal where the blueprint leaves it out, also for one no list takes", () => {
        const file = mock();
        const arms = file.blueprint.entities as (Entity & { name: string; quality?: string; position: { x: number; y: number } })[];
        arms.find(e => e.entity_number === 3)!.quality = "epic";
        // an inserter far from the build, which no list takes
        arms.push({ entity_number: 50, name: "bulk-inserter", quality: "uncommon", position: { x: 100.5, y: 100.5 } });
        const build = run(file);
        const entity = (n: number) => build.entities.find(e => e.entity_number === n);
        expect([entity(3)?.quality, entity(4)?.quality, entity(50)?.quality]).toEqual(["epic", "normal", "uncommon"]);
        expect(rowOf(build, 50)).toBeUndefined();
        expect(entity(1)).not.toHaveProperty("quality");
    });
});

it("uses only explicit compatible recipes for wired foundries without saved recipes", () => {
    const file = wired(BOTH);
    for (const entity of file.blueprint.entities) {
        if (entity.entity_number <= 2 && "recipe" in entity) delete entity.recipe;
    }
    const steel = recipeRef("casting-steel");
    const partial = run(file, { circuit_recipes: { 1: steel, 2: recipeRef("iron-gear-wheel") } });
    expect(partial.missing_circuit_recipes).toEqual([2]);
    expect(partial.circuit_recipe_choices?.map(row => row.entity_number)).toEqual([1, 2]);
    expect(partial.circuit_recipe_choices?.[0].options).toContain("casting-steel");
    expect(partial.circuit_recipe_choices?.[0].options).not.toContain("iron-gear-wheel");
    expect(partial.machines.find(m => m.id === rowOf(partial, 1)?.id)?.recipe).toEqual(steel);
    const cut = run(file, { selection: [31], circuit_recipes: { 1: steel } });
    expect(cut.missing_circuit_recipes).toEqual([2]);
    expect(cut.circuit_recipe_choices).toEqual(partial.circuit_recipe_choices);
    const complete = run(file, { circuit_recipes: { 1: steel, 2: steel } });
    expect(complete.missing_circuit_recipes).toBeUndefined();
    expect(complete.machines.filter(m => m.recipe.name === steel.name)).toHaveLength(2);
    expect(run(file).missing_circuit_recipes).toEqual([1, 2]);
});

it("asks no circuit-recipe question for a wired machine the import cannot clock (crusher with or without saved recipe)", () => {
    for (const saved_recipe of ["carbonic-asteroid-crushing", undefined] as const) {
        const file = {
            blueprint: {
                item: "blueprint",
                version: 562949958139904,
                entities: [
                    { entity_number: 1, name: "crusher", position: { x: 1, y: 1.5 }, control_behavior: { set_recipe: true }, ...(saved_recipe !== undefined && { recipe: saved_recipe }) },
                    { entity_number: 2, name: "constant-combinator", position: { x: 4.5, y: 1.5 } },
                    { entity_number: 3, name: "assembling-machine-3", position: { x: 10.5, y: 1.5 }, recipe: "copper-cable" },
                ],
                wires: [[1, 1, 2, 1]],
            },
        };
        const build = run(file);
        expect(build.missing_circuit_recipes).toBeUndefined();
        expect(build.circuit_recipe_choices).toBeUndefined();
        expect(notedAs(build, "circuit:wired-recipe")).toEqual([1]);
        expect(build.machines.map(m => m.recipe.name)).toEqual(["copper-cable"]);
    }
});
