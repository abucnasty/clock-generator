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
import { setEntityAdditions } from "../build/edits/additions";
import { storedBuildOfPaste } from "../stored-build/of-paste";
import { editDataOf } from "../stored-build/edit-data";
import { readStoredBuild } from "../stored-build/read";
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

describe("an open circuit-recipe question outside the chosen section", () => {
    const stock = (entity_number: number, x: number, y: number, name: string) => ({
        entity_number,
        name: "infinity-chest",
        position: { x, y },
        infinity_settings: { filters: [{ index: 1, name, quality: "normal", count: 100, mode: "at-least" }] },
    });
    const arm = (entity_number: number, x: number, y: number, direction = 0) => ({
        entity_number,
        name: "bulk-inserter",
        position: { x, y },
        direction,
    });
    const twoSectionsWithWiredMachine = (): Mock => ({
        blueprint: {
            entities: [
                // Section 1: independent copper-cable assembler
                stock(2, 0.5, -2.5, "copper-plate"),
                arm(3, 0.5, -1.5),
                { entity_number: 1, name: "assembling-machine-3", position: { x: 0.5, y: 0.5 }, recipe: "copper-cable" },
                arm(4, 0.5, 2.5),
                { entity_number: 5, name: "steel-chest", position: { x: 0.5, y: 3.5 } },
                // Section 2: iron-gear-wheel assembler sharing a buffer chest with wired machine 20
                stock(11, 20.5, -2.5, "iron-plate"),
                arm(12, 20.5, -1.5),
                { entity_number: 10, name: "assembling-machine-3", position: { x: 20.5, y: 0.5 }, recipe: "iron-gear-wheel" },
                arm(13, 20.5, 2.5),
                { entity_number: 14, name: "steel-chest", position: { x: 20.5, y: 3.5 } },
                arm(22, 20.5, 4.5),
                { entity_number: 20, name: "assembling-machine-3", position: { x: 20.5, y: 6.5 }, recipe: "transport-belt", control_behavior: { set_recipe: true } },
                { entity_number: 21, name: "constant-combinator", position: { x: 24.5, y: 6.5 } },
            ] as Entity[],
            wires: [[20, 1, 21, 1]],
        },
    });

    it("does not block an independent section while whole build and the machine's own section stay blocked", () => {
        const file = twoSectionsWithWiredMachine();
        const whole = run(file);
        expect(whole.missing_circuit_recipes).toEqual([20]);
        expect(whole.parts).toHaveLength(2);

        const section1 = run(file, { selection: [1] });
        expect(section1.selection?.units).toEqual([1]);
        expect(section1.missing_circuit_recipes).toBeUndefined();
        expect(section1.whole?.missing_circuit_recipes).toEqual([20]);
        expect(section1.circuit_recipe_choices?.map(row => row.entity_number)).toEqual([20]);
        expect(notedAs(section1, "circuit:wired-recipe")).toEqual([]);

        const section2 = run(file, { selection: [10] });
        expect(section2.selection?.units).toEqual([10]);
        expect(section2.missing_circuit_recipes).toEqual([20]);
        expect(section2.whole?.missing_circuit_recipes).toEqual([20]);
    });

    it("lets a saved LayoutBuild for the independent section read as ready with a config", () => {
        const file = twoSectionsWithWiredMachine();
        const text = encodeBlueprintFileBrowser(file as unknown as FactorioBlueprintFile);
        const inputs: ImportInputs = { research: RESEARCH, answers: {}, selection: [1], setpoint: { item: itemRef("copper-cable"), copies: 1 } };
        const imported = importBlueprint(text, inputs, DATA);
        if (imported.kind !== "build") throw new Error(imported.problem);
        const stored = storedBuildOfPaste(text, inputs, imported, DATA, { items_per_second: 1 });
        if ("kind" in stored) throw new Error(stored.problem);
        const read = readStoredBuild(stored, DATA);
        expect(read.kind).toBe("read");
        if (read.kind !== "read") throw new Error("expected read");
        expect(read.status).toBe("ready");
        expect(read.build.missing_circuit_recipes).toBeUndefined();
        expect(read.build.whole?.missing_circuit_recipes).toEqual([20]);
    });

    it("blocks every section a wired machine can join or feed via a shared belt or fluid pipe, and leaves an independent section unblocked", () => {
        // Shared belt (two-foundries): wired foundry 2 drops onto belt 10..22, shared with foundry 1 and feeding assembler 31
        const shared_belt = wired(BOTH);
        const steel = recipeRef("casting-steel");
        expect(run(shared_belt, { selection: [1], circuit_recipes: { 1: steel } }).missing_circuit_recipes).toEqual([2]);
        expect(run(shared_belt, { selection: [31], circuit_recipes: { 1: steel } }).missing_circuit_recipes).toEqual([2]);

        // Fluid pipe: foundry 1 (casting-steel) piped on its south molten-iron port to wired foundry 20's north port, beside an independent copper-cable section
        const piped: Mock = {
            blueprint: {
                entities: [
                    // Section 1: foundry 1 at (2.5, 2.5) with input port at (1.5, 4.5) facing south, piped to wired foundry 20 at (2.5, 9.5) with output port at (1.5, 7.5) facing north
                    { entity_number: 1, name: "foundry", position: { x: 2.5, y: 2.5 }, recipe: "casting-steel", direction: 0 },
                    arm(2, 2.5, -0.5, 8),
                    { entity_number: 3, name: "steel-chest", position: { x: 2.5, y: -1.5 } },
                    { entity_number: 4, name: "pipe", position: { x: 1.5, y: 5.5 } },
                    { entity_number: 5, name: "pipe", position: { x: 1.5, y: 6.5 } },
                    { entity_number: 20, name: "foundry", position: { x: 2.5, y: 9.5 }, recipe: "molten-iron", direction: 0, control_behavior: { set_recipe: true } },
                    { entity_number: 21, name: "constant-combinator", position: { x: 6.5, y: 9.5 } },
                    // Section 2: completely independent copper-cable assembler
                    stock(31, 30.5, -2.5, "copper-plate"),
                    arm(32, 30.5, -1.5),
                    { entity_number: 30, name: "assembling-machine-3", position: { x: 30.5, y: 0.5 }, recipe: "copper-cable" },
                    arm(33, 30.5, 2.5),
                    { entity_number: 34, name: "steel-chest", position: { x: 30.5, y: 3.5 } },
                ] as Entity[],
                wires: [[20, 1, 21, 1]],
            },
        };
        const piped_whole = run(piped);
        expect(piped_whole.missing_circuit_recipes).toEqual([20]);
        expect(piped_whole.parts).toHaveLength(2);
        const piped_section1 = run(piped, { selection: [1] });
        expect(piped_section1.selection?.units).toEqual([1]);
        expect(piped_section1.missing_circuit_recipes).toEqual([20]);
        const piped_section2 = run(piped, { selection: [30] });
        expect(piped_section2.selection?.units).toEqual([30]);
        expect(piped_section2.missing_circuit_recipes).toBeUndefined();
    });

    it("keeps a section blocked when an explicitly selected wired machine has its recipe cleared, even after reload or with stored product", () => {
        // Independent chest-fed copper-cable assemblers 1 and 20 (20 wired) plus gear assembler 10
        const file: Mock = {
            blueprint: {
                entities: [
                    stock(2, 0.5, -2.5, "copper-plate"),
                    arm(3, 0.5, -1.5),
                    { entity_number: 1, name: "assembling-machine-3", position: { x: 0.5, y: 0.5 }, recipe: "copper-cable" },
                    arm(4, 0.5, 2.5),
                    { entity_number: 5, name: "steel-chest", position: { x: 0.5, y: 3.5 } },
                    stock(22, 10.5, -2.5, "copper-plate"),
                    arm(23, 10.5, -1.5),
                    { entity_number: 20, name: "assembling-machine-3", position: { x: 10.5, y: 0.5 }, control_behavior: { set_recipe: true } },
                    arm(24, 10.5, 2.5),
                    { entity_number: 25, name: "steel-chest", position: { x: 10.5, y: 3.5 } },
                    { entity_number: 21, name: "constant-combinator", position: { x: 14.5, y: 0.5 } },
                    stock(11, 20.5, -2.5, "iron-plate"),
                    arm(12, 20.5, -1.5),
                    { entity_number: 10, name: "assembling-machine-3", position: { x: 20.5, y: 0.5 }, recipe: "iron-gear-wheel" },
                    arm(13, 20.5, 2.5),
                    { entity_number: 14, name: "steel-chest", position: { x: 20.5, y: 3.5 } },
                ] as Entity[],
                wires: [[20, 1, 21, 1]],
            },
        };
        const text = encodeBlueprintFileBrowser(file as unknown as FactorioBlueprintFile);
        const cable = recipeRef("copper-cable");
        const inputs: ImportInputs = {
            research: RESEARCH,
            answers: {},
            circuit_recipes: { 20: cable },
            selection: [1, 20],
            setpoint: { item: itemRef("copper-cable"), copies: 1 },
        };
        const imported = importBlueprint(text, inputs, DATA);
        if (imported.kind !== "build") throw new Error(imported.problem);
        expect(imported.selection?.units).toEqual([1, 20]);
        const stored = storedBuildOfPaste(text, inputs, imported, DATA, { items_per_second: 1 });
        if ("kind" in stored) throw new Error(stored.problem);

        const edit_data = editDataOf(DATA);
        // Clear machine 20's recipe on the saved two-machine section (with and without stored section product, and after JSON reload)
        const cleared = setEntityAdditions([20], { recipe: undefined })(stored, edit_data);
        if (cleared.kind !== "edited") throw new Error("expected edited");
        const reloaded = JSON.parse(JSON.stringify(cleared.build)) as typeof cleared.build;
        for (const variant of [cleared.build, reloaded, { ...reloaded, section: { ...reloaded.section!, product: itemRef("copper-cable") } }]) {
            const read = readStoredBuild(variant, DATA);
            expect(read.kind).toBe("read");
            if (read.kind !== "read") throw new Error("expected read");
            expect(read.status).toBe("partial");
            expect(read.build.missing_circuit_recipes).toEqual([20]);
        }

        // Restoring the answer brings both machines back ready
        const restored = setEntityAdditions([20], { recipe: cable })(reloaded, edit_data);
        if (restored.kind !== "edited") throw new Error("expected edited");
        const read_restored = readStoredBuild(restored.build, DATA);
        expect(read_restored.kind).toBe("read");
        if (read_restored.kind !== "read") throw new Error("expected read");
        expect(read_restored.status).toBe("ready");
        expect(read_restored.build.selection?.units).toEqual([1, 20]);

        // Selecting only machine 1 remains ready while 20 is open
        const only1 = readStoredBuild({ ...reloaded, section: { entities: [1] } }, DATA);
        expect(only1.kind).toBe("read");
        if (only1.kind !== "read") throw new Error("expected read");
        expect(only1.status).toBe("ready");
        expect(only1.build.missing_circuit_recipes).toBeUndefined();
    });

    it("does not block an independent section when a disconnected wired machine feeds a parked car or tank, while a shared car still blocks", () => {
        for (const vehicle of ["car", "tank"] as const) {
            const disconnected: Mock = {
                blueprint: {
                    entities: [
                        // Section 1: independent copper-cable assembler
                        stock(2, 0.5, -2.5, "copper-plate"),
                        arm(3, 0.5, -1.5),
                        { entity_number: 1, name: "assembling-machine-3", position: { x: 0.5, y: 0.5 }, recipe: "copper-cable" },
                        arm(4, 0.5, 2.5),
                        { entity_number: 5, name: "steel-chest", position: { x: 0.5, y: 3.5 } },
                        // Section 2: gear assembler 10 and disconnected wired machine 20 feeding a parked vehicle
                        stock(11, 10.5, -2.5, "iron-plate"),
                        arm(12, 10.5, -1.5),
                        { entity_number: 10, name: "assembling-machine-3", position: { x: 10.5, y: 0.5 }, recipe: "iron-gear-wheel" },
                        arm(13, 10.5, 2.5),
                        { entity_number: 14, name: "steel-chest", position: { x: 10.5, y: 3.5 } },
                        { entity_number: 20, name: "assembling-machine-3", position: { x: 20.5, y: 0.5 }, recipe: "iron-gear-wheel", control_behavior: { set_recipe: true } },
                        arm(22, 20.5, 2.5, 0),
                        { entity_number: 23, name: vehicle, position: { x: 20.5, y: 4.5 }, orientation: 0 },
                        { entity_number: 21, name: "constant-combinator", position: { x: 24.5, y: 0.5 } },
                    ] as Entity[],
                    wires: [[20, 1, 21, 1]],
                },
            };
            const section1 = run(disconnected, { selection: [1] });
            expect(section1.selection?.units).toEqual([1]);
            expect(section1.missing_circuit_recipes).toBeUndefined();
            expect(section1.whole?.missing_circuit_recipes).toEqual([20]);
        }

        // Shared parked car between Section 1 (machine 1) and wired machine 20 must still block Section 1
        const shared_car: Mock = {
            blueprint: {
                entities: [
                    stock(2, 0.5, -2.5, "copper-plate"),
                    arm(3, 0.5, -1.5),
                    { entity_number: 1, name: "assembling-machine-3", position: { x: 0.5, y: 0.5 }, recipe: "copper-cable" },
                    arm(4, 0.5, 2.5, 0),
                    { entity_number: 5, name: "car", position: { x: 0.5, y: 4.5 }, orientation: 0 },
                    arm(22, 0.5, 6.5, 0),
                    { entity_number: 20, name: "assembling-machine-3", position: { x: 0.5, y: 8.5 }, recipe: "electronic-circuit", control_behavior: { set_recipe: true } },
                    { entity_number: 21, name: "constant-combinator", position: { x: 4.5, y: 8.5 } },
                    // Section 2: unrelated iron-gear-wheel assembler
                    stock(11, 20.5, -2.5, "iron-plate"),
                    arm(12, 20.5, -1.5),
                    { entity_number: 10, name: "assembling-machine-3", position: { x: 20.5, y: 0.5 }, recipe: "iron-gear-wheel" },
                    arm(13, 20.5, 2.5),
                    { entity_number: 14, name: "steel-chest", position: { x: 20.5, y: 3.5 } },
                ] as Entity[],
                wires: [[20, 1, 21, 1]],
            },
        };
        expect(run(shared_car, { selection: [1] }).missing_circuit_recipes).toEqual([20]);
        expect(run(shared_car, { selection: [10] }).missing_circuit_recipes).toBeUndefined();
    });

    it("blocks a section fed by an open machine through a two-tile or one-tile output loader, or an unreadable loader, and lets an input-only loader pass", () => {
        const loaderFeedingSection = (loader: Record<string, unknown>): Mock => ({
            blueprint: {
                entities: [
                    // Section 1: copper-cable assembler taking from belt 5 -> 6 (east)
                    { entity_number: 5, name: "transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
                    { entity_number: 6, name: "transport-belt", position: { x: 1.5, y: 0.5 }, direction: 4 },
                    arm(3, 1.5, 1.5, 0),
                    { entity_number: 1, name: "assembling-machine-3", position: { x: 1.5, y: 3.5 }, recipe: "copper-cable" },
                    arm(4, 1.5, 5.5, 0),
                    { entity_number: 7, name: "steel-chest", position: { x: 1.5, y: 6.5 } },
                    // Open wired machine 20 -> inserter 22 -> steel chest 23 -> output loader 24 -> belt 5
                    { entity_number: 20, name: "assembling-machine-3", position: { x: -5.5, y: 0.5 }, recipe: "copper-plate", control_behavior: { set_recipe: true } },
                    arm(22, -3.5, 0.5, 12),
                    { entity_number: 23, name: "steel-chest", position: { x: -2.5, y: 0.5 } },
                    loader,
                    { entity_number: 21, name: "constant-combinator", position: { x: -5.5, y: 4.5 } },
                    // Section 2: unrelated iron-gear-wheel assembler so Section 1 is a cut
                    stock(11, 20.5, -2.5, "iron-plate"),
                    arm(12, 20.5, -1.5),
                    { entity_number: 10, name: "assembling-machine-3", position: { x: 20.5, y: 0.5 }, recipe: "iron-gear-wheel" },
                    arm(13, 20.5, 2.5),
                    { entity_number: 14, name: "steel-chest", position: { x: 20.5, y: 3.5 } },
                ] as Entity[],
                wires: [[20, 1, 21, 1]],
            },
        });

        // Two-tile output loader at (-1, 0.5) facing east: back (-2, 0) touches chest (-3, 0), front (-1, 0) feeds belt (0, 0)
        const two_tile = loaderFeedingSection({ entity_number: 24, name: "turbo-loader", position: { x: -1, y: 0.5 }, direction: 4, type: "output" });
        expect(run(two_tile, { selection: [1] }).missing_circuit_recipes).toEqual([20]);
        expect(run(two_tile, { selection: [10] }).missing_circuit_recipes).toBeUndefined();

        // One-tile output loader at (-0.5, 0.5) facing east: chest at (-1.5, 0.5), belt at (0.5, 0.5)
        const one_tile: Mock = {
            blueprint: {
                entities: [
                    { entity_number: 5, name: "transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
                    { entity_number: 6, name: "transport-belt", position: { x: 1.5, y: 0.5 }, direction: 4 },
                    arm(3, 1.5, 1.5, 0),
                    { entity_number: 1, name: "assembling-machine-3", position: { x: 1.5, y: 3.5 }, recipe: "copper-cable" },
                    arm(4, 1.5, 5.5, 0),
                    { entity_number: 7, name: "steel-chest", position: { x: 1.5, y: 6.5 } },
                    { entity_number: 20, name: "assembling-machine-3", position: { x: -4.5, y: 0.5 }, recipe: "copper-plate", control_behavior: { set_recipe: true } },
                    arm(22, -2.5, 0.5, 12),
                    { entity_number: 23, name: "steel-chest", position: { x: -1.5, y: 0.5 } },
                    { entity_number: 24, name: "loader-1x1", position: { x: -0.5, y: 0.5 }, direction: 4, type: "output" },
                    { entity_number: 21, name: "constant-combinator", position: { x: -4.5, y: 4.5 } },
                    stock(11, 20.5, -2.5, "iron-plate"),
                    arm(12, 20.5, -1.5),
                    { entity_number: 10, name: "assembling-machine-3", position: { x: 20.5, y: 0.5 }, recipe: "iron-gear-wheel" },
                    arm(13, 20.5, 2.5),
                    { entity_number: 14, name: "steel-chest", position: { x: 20.5, y: 3.5 } },
                ] as Entity[],
                wires: [[20, 1, 21, 1]],
            },
        };
        expect(run(one_tile, { selection: [1] }).missing_circuit_recipes).toEqual([20]);
        expect(run(one_tile, { selection: [10] }).missing_circuit_recipes).toBeUndefined();

        // Unreadable loader (non-cardinal direction): ends cannot be told, so the open machine blocks
        const unreadable_loader = loaderFeedingSection({ entity_number: 24, name: "loader-1x1", position: { x: -0.5, y: 0.5 }, direction: 2, type: "output" });
        expect(run(unreadable_loader, { selection: [1] }).missing_circuit_recipes).toEqual([20]);

        // Reverse: input loader (both two-tile and one-tile) only takes from Section 1's belt into open machine 20's chest
        for (const [loader, chest_x, arm_x, machine_x] of [
            [{ entity_number: 24, name: "turbo-loader", position: { x: 4, y: 0.5 }, direction: 4, type: "input" }, 5.5, 6.5, 8.5],
            [{ entity_number: 24, name: "loader-1x1", position: { x: 3.5, y: 0.5 }, direction: 4, type: "input" }, 4.5, 5.5, 7.5],
        ] as const) {
            const reverse: Mock = {
                blueprint: {
                    entities: [
                        stock(2, -1.5, 0.5, "copper-plate"),
                        arm(8, -0.5, 0.5, 12),
                        { entity_number: 5, name: "transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
                        { entity_number: 6, name: "transport-belt", position: { x: 1.5, y: 0.5 }, direction: 4 },
                        { entity_number: 9, name: "transport-belt", position: { x: 2.5, y: 0.5 }, direction: 4 },
                        arm(3, 1.5, 1.5, 0),
                        { entity_number: 1, name: "assembling-machine-3", position: { x: 1.5, y: 3.5 }, recipe: "copper-cable" },
                        arm(4, 1.5, 5.5, 0),
                        { entity_number: 7, name: "steel-chest", position: { x: 1.5, y: 6.5 } },
                        loader,
                        { entity_number: 23, name: "steel-chest", position: { x: chest_x, y: 0.5 } },
                        arm(22, arm_x, 0.5, 12),
                        { entity_number: 20, name: "assembling-machine-3", position: { x: machine_x, y: 0.5 }, recipe: "copper-cable", control_behavior: { set_recipe: true } },
                        { entity_number: 21, name: "constant-combinator", position: { x: machine_x, y: 4.5 } },
                        stock(11, 20.5, -2.5, "iron-plate"),
                        arm(12, 20.5, -1.5),
                        { entity_number: 10, name: "assembling-machine-3", position: { x: 20.5, y: 0.5 }, recipe: "iron-gear-wheel" },
                        arm(13, 20.5, 2.5),
                        { entity_number: 14, name: "steel-chest", position: { x: 20.5, y: 3.5 } },
                    ] as Entity[],
                    wires: [[20, 1, 21, 1]],
                },
            };
            expect(run(reverse, { selection: [1] }).missing_circuit_recipes).toBeUndefined();
        }

        // A belt merely passing behind an input loader (perpendicular, not feeding it) must not block; an aligned feeder must block
        for (const [loader, belt_x, arm_x, machine_x] of [
            [{ entity_number: 24, name: "turbo-loader", position: { x: -1, y: 3.5 }, direction: 4, type: "input" }, -2.5, -3.5, -5.5],
            [{ entity_number: 24, name: "loader-1x1", position: { x: -0.5, y: 3.5 }, direction: 4, type: "input" }, -1.5, -2.5, -4.5],
        ] as const) {
            const passing_belt: Mock = {
                blueprint: {
                    entities: [
                        stock(2, 0.5, -2.5, "copper-plate"),
                        arm(3, 0.5, -1.5),
                        { entity_number: 1, name: "assembling-machine-3", position: { x: 0.5, y: 0.5 }, recipe: "copper-cable" },
                        arm(4, 0.5, 2.5),
                        { entity_number: 5, name: "steel-chest", position: { x: 0.5, y: 3.5 } },
                        loader,
                        // Northbound belt running past the back of the east-facing input loader
                        { entity_number: 30, name: "transport-belt", position: { x: belt_x, y: 4.5 }, direction: 0 },
                        { entity_number: 31, name: "transport-belt", position: { x: belt_x, y: 3.5 }, direction: 0 },
                        { entity_number: 32, name: "transport-belt", position: { x: belt_x, y: 2.5 }, direction: 0 },
                        arm(22, arm_x, 3.5, 12),
                        { entity_number: 20, name: "assembling-machine-3", position: { x: machine_x, y: 3.5 }, recipe: "iron-gear-wheel", control_behavior: { set_recipe: true } },
                        { entity_number: 21, name: "constant-combinator", position: { x: machine_x, y: 7.5 } },
                        stock(11, 20.5, -2.5, "iron-plate"),
                        arm(12, 20.5, -1.5),
                        { entity_number: 10, name: "assembling-machine-3", position: { x: 20.5, y: 0.5 }, recipe: "iron-gear-wheel" },
                        arm(13, 20.5, 2.5),
                        { entity_number: 14, name: "steel-chest", position: { x: 20.5, y: 3.5 } },
                    ] as Entity[],
                    wires: [[20, 1, 21, 1]],
                },
            };
            expect(run(passing_belt, { selection: [1] }).missing_circuit_recipes).toBeUndefined();

            // Turning the middle belt piece east aligns it into the input loader -> must block Section 1
            const aligned_feeder: Mock = {
                blueprint: {
                    entities: passing_belt.blueprint.entities.map(e =>
                        e.entity_number === 31 ? { ...e, direction: 4 } : e,
                    ) as Entity[],
                    wires: passing_belt.blueprint.wires,
                },
            };
            expect(run(aligned_feeder, { selection: [1] }).missing_circuit_recipes).toEqual([20]);
        }
    });
});
