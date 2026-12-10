/**
 * Crafting machines of a paste that get no machine row: each is listed in the layout with its place and one note that
 * gives the reason, and none is counted in what was read. The mocks are hand-written blueprints, encoded as the game
 * writes one.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FactorioBlueprint } from "../blueprints/blueprint";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const ENGINE = path.resolve(__dirname, "../..");
const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources/data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];

/** The codes of the reasons a machine gets no row, as plain strings */
const NOT_CLOCKED = [
    "ids-problem:no-machine-data", "circuit:wired-recipe", "recycler:no-target", "recycler:two-targets", "recycler:no-data", "furnace:no-product",
    "machine:no-recipe", "ids:crusher", "machine:no-clock",
];

const paste = (entities: object[], wires: number[][] = [], inputs: Partial<ImportInputs> = {}, data: FactorioData = DATA): ImportBuild => {
    const text = encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562949954076673, entities, wires } as unknown as FactorioBlueprint });
    const build = importBlueprint(text, { research: RESEARCH, answers: {}, ...inputs }, data);
    if (build.kind !== "build") throw new Error(build.problem);
    return build;
};

/**
 * Machine 1 has a recipe and is clocked. Machine 2 has no recipe. 3 is a captive biter spawner, which the numbering rule
 * leaves out. A wired constant combinator (5) sets the recipe of machine 4.
 */
const MIXED = [
    { entity_number: 1, name: "assembling-machine-2", position: { x: 1.5, y: 1.5 }, recipe: "iron-gear-wheel" },
    { entity_number: 2, name: "assembling-machine-2", position: { x: 5.5, y: 1.5 } },
    { entity_number: 3, name: "captive-biter-spawner", position: { x: 10.5, y: 2.5 }, recipe: "biter-egg" },
    { entity_number: 4, name: "assembling-machine-2", position: { x: 16.5, y: 1.5 }, recipe: "copper-cable", control_behavior: { set_recipe: true } },
    { entity_number: 5, name: "constant-combinator", position: { x: 16.5, y: 4.5 } },
];
const MIXED_WIRES = [[4, 1, 5, 1]];

const THREE_ROWS = [
    { entity_number: 2, name: "assembling-machine-2", position: { x: 5.5, y: 1.5 }, direction: 0, code: "machine:no-recipe" },
    { entity_number: 3, name: "captive-biter-spawner", position: { x: 10.5, y: 2.5 }, direction: 0, code: "machine:no-clock" },
    { entity_number: 4, name: "assembling-machine-2", position: { x: 16.5, y: 1.5 }, direction: 0, code: "circuit:wired-recipe" },
];

const notClockedNotes = (build: ImportBuild, entity: number) => build.notes.filter(n => n.entity_number === entity && NOT_CLOCKED.includes(n.code as string));

describe("machines that get no row", () => {
    const build = paste(MIXED, MIXED_WIRES);

    it("lists each one in the layout, with its place and the code of its reason", () => {
        expect(build).toMatchObject({ layout: { not_clocked: THREE_ROWS } });
    });

    it("gives each one exactly one note with its reason, and the clocked machine none", () => {
        expect(build.notes).toContainEqual(expect.objectContaining({ code: "machine:no-recipe", entity_number: 2 }));
        expect(build.notes).toContainEqual(expect.objectContaining({ code: "machine:no-clock", entity_number: 3 }));
        expect(build.notes).toContainEqual(expect.objectContaining({ code: "circuit:wired-recipe", entity_number: 4 }));
        for (const entity of [2, 3, 4]) expect(notClockedNotes(build, entity)).toHaveLength(1);
        expect(notClockedNotes(build, 1)).toEqual([]);
    });

    it("counts only the clocked machine as read", () => {
        expect(build.read).toContainEqual({ name: "machine", count: 1 });
    });

    it("writes the same lists and asks the same questions", () => {
        // the complete machine rows, as the import wrote them before machines with no row were drawn (80dd57ba)
        expect(build.machines).toEqual([{
            id: 1, recipe: "iron-gear-wheel", productivity: 0, crafting_speed: 0.75, prototype: "assembling-machine-2",
            quality: "normal", recipe_quality: "normal", position: { x: 1.5, y: 1.5 },
        }]);
        expect(build.inserters).toEqual([]);
        expect(build.belts).toEqual([]);
        expect(build.chests).toEqual([]);
        expect(build.drills).toEqual([]);
        expect(build.questions).toEqual([]);
        expect(build.entities.filter(e => e.row !== undefined)).toEqual([{ entity_number: 1, name: "assembling-machine-2", row: { list: "machines", id: 1 } }]);
    });

    it("keeps all of them in the whole paste's layout where a selection takes only the clocked machine", () => {
        const cut = paste(MIXED, MIXED_WIRES, { selection: [1] });
        expect(cut.whole).toMatchObject({ layout: { not_clocked: THREE_ROWS } });
        expect(cut.selection?.units).toEqual([1]);
    });
});

describe("a machine that two rules leave out", () => {
    // the game data with no crafting machine row for the machine: the world still knows its type and size
    const { "assembling-machine-2": _dropped, ...machines } = DATA.crafting_machine;
    const noRow = { ...DATA, crafting_machine: machines } as FactorioData;
    const build = paste([
        { entity_number: 1, name: "assembling-machine-2", position: { x: 1.5, y: 1.5 }, recipe: "iron-gear-wheel", control_behavior: { set_recipe: true } },
        { entity_number: 2, name: "constant-combinator", position: { x: 1.5, y: 4.5 } },
    ], [[1, 1, 2, 1]], {}, noRow);

    it("gets one note: the missing data comes before the wired recipe", () => {
        expect(notClockedNotes(build, 1)).toHaveLength(1);
        expect(notClockedNotes(build, 1)).toEqual([expect.objectContaining({ code: "ids-problem:no-machine-data" })]);
        expect(build).toMatchObject({ layout: { not_clocked: [{ entity_number: 1, code: "ids-problem:no-machine-data" }] } });
    });
});

describe("a recycler that the import leaves out", () => {
    // a recycler with no recipe, whose results go into nothing
    const build = paste([{ entity_number: 1, name: "recycler", position: { x: 1, y: 2 } }]);

    it("gets one note, its recycler note, and not that it has no recipe", () => {
        expect(notClockedNotes(build, 1)).toEqual([expect.objectContaining({ code: "recycler:no-target" })]);
        expect(build.notes.filter(n => n.code as string === "machine:no-recipe")).toEqual([]);
        expect(build).toMatchObject({ layout: { not_clocked: [{ entity_number: 1, name: "recycler", code: "recycler:no-target" }] } });
    });
});

describe("an entity number that two entities of the paste share", () => {
    // the world keeps the first entity of a number and notes the second; the chest stands elsewhere and faces east
    const chest = { entity_number: 1, name: "wooden-chest", position: { x: 20.5, y: 20.5 }, direction: 4 };

    it("draws the machine the world keeps, at its own place and direction", () => {
        const build = paste([{ entity_number: 1, name: "assembling-machine-2", position: { x: 1.5, y: 1.5 } }, chest]);
        expect(build).toMatchObject({ layout: { not_clocked: [
            { entity_number: 1, name: "assembling-machine-2", position: { x: 1.5, y: 1.5 }, direction: 0, code: "machine:no-recipe" },
        ] } });
    });

    it("takes the reason from the machine the world keeps, not from the second entity", () => {
        const build = paste([{ entity_number: 1, name: "captive-biter-spawner", position: { x: 2.5, y: 2.5 }, recipe: "biter-egg" }, chest]);
        expect(notClockedNotes(build, 1)).toEqual([expect.objectContaining({ code: "machine:no-clock" })]);
        expect(build).toMatchObject({ layout: { not_clocked: [
            { entity_number: 1, name: "captive-biter-spawner", position: { x: 2.5, y: 2.5 }, direction: 0, code: "machine:no-clock" },
        ] } });
    });
});
