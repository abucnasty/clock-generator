/**
 * Crafting machines of a paste that get no machine row: each is listed in the layout with its place and one note that
 * gives the reason, and none is counted in what was read. The mocks are hand-written blueprints, encoded as the game
 * writes one.
 */
import fs from "node:fs";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { FactorioBlueprint } from "../blueprints/blueprint";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const ENGINE = path.resolve(__dirname, "../..");
const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources/data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];

/** The game data with a made-up machine that the numbering rule leaves out: the spawner's row with no fixed recipe. The game has none */
const { fixed_recipe: _fixed, ...BREEDER } = DATA.crafting_machine["captive-biter-spawner"];
const BREEDER_DATA = {
    ...DATA,
    crafting_machine: { ...DATA.crafting_machine, breeder: { ...BREEDER, name: "breeder" } },
    entity_footprint: { ...DATA.entity_footprint, breeder: DATA.entity_footprint["captive-biter-spawner"] },
} as FactorioData;

/** The codes of the reasons a machine gets no row, as plain strings */
const NOT_CLOCKED = [
    "ids-problem:no-machine-data", "circuit:wired-recipe", "recycler:no-target", "recycler:two-targets", "recycler:no-data", "furnace:no-product",
    "machine:no-recipe", "ids:crusher", "machine:no-clock",
];

const paste = (entities: object[], wires: number[][] = [], inputs: Partial<ImportInputs> = {}, data: FactorioData = BREEDER_DATA): ImportBuild => {
    const text = encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562949954076673, entities, wires } as unknown as FactorioBlueprint });
    return readPaste(text, inputs, data);
};

function readPaste(text: string, inputs: Partial<ImportInputs> = {}, data: FactorioData = DATA): ImportBuild {
    const build = importBlueprint(text, { research: RESEARCH, answers: {}, ...inputs }, data);
    if (build.kind !== "build") throw new Error(build.problem);
    return build;
}

/**
 * Machine 1 has a recipe and is clocked. Machine 2 has no recipe. 3 is a made-up machine that the numbering rule
 * leaves out. A wired constant combinator (5) sets the recipe of machine 4.
 */
const MIXED = [
    { entity_number: 1, name: "assembling-machine-2", position: { x: 1.5, y: 1.5 }, recipe: "iron-gear-wheel" },
    { entity_number: 2, name: "assembling-machine-2", position: { x: 5.5, y: 1.5 } },
    { entity_number: 3, name: "breeder", position: { x: 10.5, y: 2.5 }, recipe: "biter-egg" },
    { entity_number: 4, name: "assembling-machine-2", position: { x: 16.5, y: 1.5 }, recipe: "copper-cable", control_behavior: { set_recipe: true } },
    { entity_number: 5, name: "constant-combinator", position: { x: 16.5, y: 4.5 } },
];
const MIXED_WIRES = [[4, 1, 5, 1]];

const THREE_ROWS = [
    { entity_number: 2, name: "assembling-machine-2", position: { x: 5.5, y: 1.5 }, direction: 0, code: "machine:no-recipe" },
    { entity_number: 3, name: "breeder", position: { x: 10.5, y: 2.5 }, direction: 0, code: "machine:no-clock" },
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
            id: 1, recipe: { name: "iron-gear-wheel", quality: "normal" }, productivity: 0, crafting_speed: 0.75, prototype: "assembling-machine-2",
            quality: "normal",  position: { x: 1.5, y: 1.5 },
        }]);
        expect(build.inserters).toEqual([]);
        expect(build.belts).toEqual([]);
        expect(build.chests).toEqual([]);
        expect(build.drills).toEqual([]);
        expect(build.questions).toEqual([]);
        expect(build.entities.filter(e => e.row !== undefined)).toEqual([{ entity_number: 1, name: "assembling-machine-2", row: { list: "machines", id: 1 } }]);
    });

    it("keeps all of them in the whole paste's layout where a selection takes only the clocked machine", () => {
        const other = { entity_number: 6, name: "assembling-machine-2", position: { x: 22.5, y: 1.5 }, recipe: "copper-cable" };
        const cut = paste([...MIXED, other], MIXED_WIRES, { selection: [1] });
        expect(cut.whole).toMatchObject({ layout: { not_clocked: THREE_ROWS } });
        expect(cut.selection?.units).toEqual([1]);
    });
});

describe("a machine that two rules leave out", () => {
    // the game data with no crafting machine row for the machine: the world still knows its type and size
    const { "assembling-machine-2": _dropped, ...machines } = DATA.crafting_machine;
    const no_row = { ...DATA, crafting_machine: machines } as FactorioData;
    const build = paste([
        { entity_number: 1, name: "assembling-machine-2", position: { x: 1.5, y: 1.5 }, recipe: "iron-gear-wheel", control_behavior: { set_recipe: true } },
        { entity_number: 2, name: "constant-combinator", position: { x: 1.5, y: 4.5 } },
    ], [[1, 1, 2, 1]], {}, no_row);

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
    const assembler = { ...MIXED[0], quality: "uncommon", recipe_quality: "rare" };
    const later_assembler = {
        entity_number: 1, name: "assembling-machine-3", position: { x: 24.5, y: 20.5 },
        recipe: "copper-cable", items: [{ id: { name: "speed-module-3" }, items: { in_inventory: [{ inventory: 4, stack: 0 }] } }],
    };

    it.each([chest, later_assembler])("gets its row from the kept assembler when a $name is dropped", dropped => {
        const build = paste([assembler, dropped]);
        expect(build.machines).toMatchObject([{
            prototype: "assembling-machine-2", recipe: { name: "iron-gear-wheel", quality: "rare" }, position: { x: 1.5, y: 1.5 },
            quality: "uncommon",
        }]);
        expect(build.machines).toEqual(paste([assembler]).machines);
        expect(build.speeds).toEqual(paste([assembler]).speeds);
        expect(build.entities).toEqual([{ entity_number: 1, name: "assembling-machine-2", row: { list: "machines", id: 1 } }]);
        expect(build.read).toEqual([{ name: "machine", count: 1 }]);
    });

    it.each([chest, { ...chest, name: "unknown-prototype" }])("lets a kept $name claim the number before an assembler", kept => {
        const build = paste([kept, assembler]);
        expect(build.machines).toEqual([]);
        expect(build.entities).toEqual(paste([kept]).entities);
    });

    it("leaves the kept machine without a recipe or a row even when the dropped machine has one", () => {
        const no_recipe = { entity_number: 1, name: "assembling-machine-2", position: { x: 1.5, y: 1.5 } };
        const build = paste([no_recipe, later_assembler]);
        expect(build.machines).toEqual([]);
        expect(build.entities).toEqual([{ entity_number: 1, name: "assembling-machine-2" }]);
        expect(notClockedNotes(build, 1)).toEqual([expect.objectContaining({ code: "machine:no-recipe" })]);
    });

    it("uses the kept entry's circuit setting at a keyed wire endpoint", () => {
        const combinator = { entity_number: 2, name: "constant-combinator", position: { x: 1.5, y: 4.5 } };
        const dropped = { ...later_assembler, control_behavior: { set_recipe: true } };
        const build = paste([assembler, dropped, combinator], [[1, 1, 2, 1]]);
        expect(build.machines).toEqual(paste([assembler, combinator], [[1, 1, 2, 1]]).machines);
        expect(notClockedNotes(build, 1)).toEqual([]);
    });

    it("draws the machine the world keeps, at its own place and direction", () => {
        const build = paste([{ entity_number: 1, name: "assembling-machine-2", position: { x: 1.5, y: 1.5 } }, chest]);
        expect(build).toMatchObject({ layout: { not_clocked: [
            { entity_number: 1, name: "assembling-machine-2", position: { x: 1.5, y: 1.5 }, direction: 0, code: "machine:no-recipe" },
        ] } });
    });

    it("takes the reason from the machine the world keeps, not from the second entity", () => {
        const build = paste([{ entity_number: 1, name: "breeder", position: { x: 2.5, y: 2.5 }, recipe: "biter-egg" }, chest]);
        expect(notClockedNotes(build, 1)).toEqual([expect.objectContaining({ code: "machine:no-clock" })]);
        expect(build).toMatchObject({ layout: { not_clocked: [
            { entity_number: 1, name: "breeder", position: { x: 2.5, y: 2.5 }, direction: 0, code: "machine:no-clock" },
        ] } });
    });
});

describe("duplicate identities through a cut", () => {
    const kept = { entity_number: 1, name: "assembling-machine-2", position: { x: 1.5, y: 1.5 }, recipe: "iron-gear-wheel" };
    const other = { ...kept, entity_number: 2, position: { x: 11.5, y: 1.5 }, recipe: "copper-cable" };
    const dropped = [
        { ...kept, name: "wooden-chest", position: { x: 20.5, y: 20.5 } },
        { ...kept, name: "iron-chest", position: { x: 22.5, y: 20.5 } },
    ];
    const first = { ...kept, name: "steel-chest", position: { x: "non-finite", y: 0.5 } };
    const raw = JSON.stringify({ blueprint: { entities: [first, kept, ...dropped, other] } }).replace('"non-finite"', "1e400");
    const text = "0" + deflateSync(raw).toString("base64");
    const expected_entity = { entity_number: 1, name: kept.name, row: { list: "machines", id: 1 } };

    it("keeps only the first valid entry in the whole paste and in the section that contains it", () => {
        const whole = readPaste(text);
        const cut = readPaste(text, { selection: [1] });
        const other_cut = readPaste(text, { selection: [2] });
        expect(whole.parts.map(part => part.key)).toEqual([1, 2]);
        expect(cut.selection?.units).toEqual([1]);
        expect(other_cut.selection?.units).toEqual([2]);
        for (const selected of [cut, other_cut]) {
            expect(selected.whole?.machines.map(machine => machine.recipe.name)).toEqual(["iron-gear-wheel", "copper-cable"]);
        }
        for (const build of [whole, cut]) {
            expect(build.entities.filter(entity => entity.entity_number === 1)).toEqual([expected_entity]);
        }
        expect(other_cut.entities.filter(entity => entity.entity_number === 1)).toEqual([]);
        expect(other_cut.machines.map(machine => machine.recipe.name)).toEqual(["copper-cable"]);
    });

    it("groups the kept entry and two drops in paste order, separately from the invalid entry", () => {
        const identity = (entry: { name: string; position: { x: number; y: number } }, order: number) =>
            ({ name: entry.name, position: entry.position, order });
        for (const build of [readPaste(text), readPaste(text, { selection: [1] })]) {
            expect(build.notes.filter(note => note.code === "world:duplicate-number")).toEqual([expect.objectContaining({
                entity_number: 1, duplicate: { kept: identity(kept, 2), dropped: [identity(dropped[0], 3), identity(dropped[1], 4)] },
            })]);
            expect(build.notes.filter(note => note.code === "world:bad-entity")).toEqual([expect.objectContaining({ entity_number: 1, subject_name: "steel-chest" })]);
        }
        expect(readPaste(text, { selection: [2] }).notes.filter(note => note.entity_number === 1)).toEqual([]);
    });
});
