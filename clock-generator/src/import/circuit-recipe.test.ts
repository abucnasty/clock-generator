/**
 * A machine whose recipe a circuit sets (control_behavior.set_recipe). With no wire, no signal reaches it, so the import
 * uses the recipe the blueprint holds, as the note `circuit:recipe` says. With a circuit wire, the recipe is the circuit's
 * and the import leaves the machine out: noted `circuit:wired-recipe`, with no row, in no unit, and no lane question
 * from it. The paste is a chemical science build whose eight foundries set their recipe by circuit and have no wire.
 */
import fs from "node:fs";
import path from "node:path";
import pako from "pako";
import { describe, expect, it } from "vitest";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const ENGINE = path.resolve(__dirname, "../..");
const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources/data-filtered.json"), "utf8")) as FactorioData;
const textOf = (file: string) => fs.readFileSync(path.join(ENGINE, file), "utf8").trim();
const PASTE = textOf("src/import/fixtures/parts/section4-circuit-recipe.blueprint.txt");
/** Section 4 of the paste cut out (foundries 437 and 439, their arms 443 and 446, the belts they drop on), with constant combinator 475 wired to both foundries */
const WIRED = textOf("src/import/fixtures/parts/section4-wired-recipe.blueprint.txt");
const RESEARCH = JSON.parse(textOf("src/import/fixtures/parts/all-research.json")) as ImportInputs["research"];
const run = (text: string, selection?: number[]): ImportBuild => {
    const build = importBlueprint(text, { research: RESEARCH, answers: {}, selection }, DATA);
    if (build.kind !== "build") throw new Error(build.problem);
    return build;
};
/** The paste with more wires: each `[entity, connector, entity, connector]` as the game writes them */
const withWires = (text: string, wires: number[][]): string => {
    const file = JSON.parse(pako.inflate(Buffer.from(text.slice(1), "base64"), { to: "string" })) as { blueprint: { wires?: number[][] } };
    file.blueprint.wires = [...(file.blueprint.wires ?? []), ...wires];
    return "0" + Buffer.from(pako.deflate(JSON.stringify(file))).toString("base64");
};
/** The paste with more entities, as the game writes them */
const withEntities = (text: string, entities: object[]): string => {
    const file = JSON.parse(pako.inflate(Buffer.from(text.slice(1), "base64"), { to: "string" })) as { blueprint: { entities: object[] } };
    file.blueprint.entities = [...file.blueprint.entities, ...entities];
    return "0" + Buffer.from(pako.deflate(JSON.stringify(file))).toString("base64");
};
const CIRCUIT_SET = [437, 439, 538, 681, 819, 969, 1109, 1259];
const rowOf = (build: ImportBuild, n: number) => build.entities.find(e => e.entity_number === n)?.row;
const notedAs = (build: ImportBuild, code: string) => build.notes.filter(n => n.code === code).map(n => n.entity_number);

describe("a machine whose recipe a circuit sets, with no wire", () => {
    it("is noted as using the blueprint's recipe", () => {
        expect(notedAs(run(PASTE), "circuit:recipe")).toEqual(CIRCUIT_SET);
    });
    it("has a machine row with that recipe, so all 68 machines are in the list", () => {
        const build = run(PASTE);
        expect(build.machines).toHaveLength(68);
        expect(CIRCUIT_SET.map(n => rowOf(build, n)?.list)).toEqual(CIRCUIT_SET.map(() => "machines"));
    });
    it("gives Section 4 (units 437 and 439) its two foundries and their recipes", () => {
        const build = run(PASTE, [437, 439]);
        expect(build.machines.map(m => m.recipe).sort()).toEqual(["casting-iron-gear-wheel", "casting-steel"]);
    });
    it("lets the drop lane of Section 4 (belt line 444) be answered: its question has the foundries' results", () => {
        const asked = run(PASTE).questions.find(q => q.key === "lane-item:444:2");
        expect(asked?.candidates).toEqual(["iron-gear-wheel", "steel-plate"]);
    });
    it("keeps the arms of those machines: 139 inserters", () => {
        expect(run(PASTE).inserters).toHaveLength(139);
    });
});

describe("a machine whose recipe a circuit wire sets", () => {
    it("is left out with its arms, noted with the reason, and not counted as a machine read", () => {
        const build = run(WIRED);
        expect(build.machines).toEqual([]);
        expect(build.inserters).toEqual([]);
        expect(notedAs(build, "circuit:wired-recipe")).toEqual([437, 439]);
        expect(notedAs(build, "circuit:recipe")).toEqual([]);
        expect(build.read.find(r => r.name === "machine")).toBeUndefined();
    });
    it("asks no question about the lanes only it drops onto", () => {
        expect(run(WIRED).questions).toEqual([]);
    });
    it("asks no question about a lane it alone feeds, though its taker takes more than one item", () => {
        // an engine unit assembler (steel, gears and pipes) takes from belt 449 through arm 901
        const text = withEntities(WIRED, [
            { entity_number: 900, name: "assembling-machine-3", position: { x: -580.5, y: -454.5 }, recipe: "engine-unit" },
            { entity_number: 901, name: "stack-inserter", position: { x: -582.5, y: -454.5 }, direction: 12 },
        ]);
        const build = run(text);
        expect(build.machines.map(m => m.recipe)).toEqual(["engine-unit"]);
        expect(build.questions.filter(q => q.kind === "lane-item").map(q => q.key)).toEqual([]);
    });

    describe("beside one with no wire, in the whole paste (foundry 437 wired, 439 not)", () => {
        const text = withWires(PASTE, [[475, 1, 437, 1]]);
        it("leaves out the wired one only", () => {
            const build = run(text);
            expect(build.machines).toHaveLength(67);
            expect(rowOf(build, 437)).toBeUndefined();
            expect(rowOf(build, 439)?.list).toBe("machines");
            expect(notedAs(build, "circuit:wired-recipe")).toEqual([437]);
            expect(notedAs(build, "circuit:recipe")).toEqual(CIRCUIT_SET.filter(n => n !== 437));
            expect(build.read.find(r => r.name === "machine")?.count).toBe(67);
        });
        it("counts it in no section, and its arm in none", () => {
            const build = run(text);
            const counted = build.units.flatMap(u => [...u.machines, ...u.inserters]);
            expect(counted).not.toContain(437);
            expect(counted).not.toContain(443);
            expect(build.units.find(u => u.machines.includes(439))?.machines).toEqual([439]);
        });
        it("gives Section 4 the unwired foundry and its recipe", () => {
            expect(run(text, [439]).machines.map(m => m.recipe)).toEqual(["casting-steel"]);
        });
        it("asks no question about the lane it drops onto: the other foundry's drop gives it", () => {
            expect(run(text).questions.filter(q => q.key.startsWith("lane-item:444:"))).toEqual([]);
        });
    });
});
