/**
 * A pasted furnace holds no recipe (a blueprint never holds one for a furnace). Where no item reaches it, as no ore stands
 * on its input belt, its recipe is read from the machines its output inserters drop into. The mock is the blueprint's
 * JSON, encoded to a blueprint string as the game writes one.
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

/**
 * Two units, each a belt of two pieces running south that nothing feeds, an inserter from it into an electric furnace,
 * and an inserter from the furnace into an assembling machine: furnace 4 feeds iron gear wheels, furnace 14 automation
 * science packs
 */
const TWO_UNITS = {
    item: "blueprint",
    // Factorio 2.1.25.10
    version: 562954250027018,
    entities: [
        { entity_number: 1, name: "turbo-transport-belt", position: { x: 20.5, y: 5.5 }, direction: 8 },
        { entity_number: 2, name: "turbo-transport-belt", position: { x: 20.5, y: 6.5 }, direction: 8 },
        { entity_number: 3, name: "stack-inserter", position: { x: 21.5, y: 5.5 }, direction: 12 },
        { entity_number: 4, name: "electric-furnace", position: { x: 23.5, y: 5.5 } },
        { entity_number: 5, name: "stack-inserter", position: { x: 25.5, y: 5.5 }, direction: 12 },
        { entity_number: 6, name: "assembling-machine-3", position: { x: 27.5, y: 5.5 }, recipe: "iron-gear-wheel" },

        { entity_number: 11, name: "turbo-transport-belt", position: { x: 20.5, y: 15.5 }, direction: 8 },
        { entity_number: 12, name: "turbo-transport-belt", position: { x: 20.5, y: 16.5 }, direction: 8 },
        { entity_number: 13, name: "stack-inserter", position: { x: 21.5, y: 15.5 }, direction: 12 },
        { entity_number: 14, name: "electric-furnace", position: { x: 23.5, y: 15.5 } },
        { entity_number: 15, name: "stack-inserter", position: { x: 25.5, y: 15.5 }, direction: 12 },
        { entity_number: 16, name: "assembling-machine-3", position: { x: 27.5, y: 15.5 }, recipe: "automation-science-pack" },
    ],
};

/** The import of the blueprint, with the recipes of the machines given by entity number changed */
const run = (recipes: Record<number, string> = {}): ImportBuild => {
    const entities = TWO_UNITS.entities.map(e => (recipes[e.entity_number] ? { ...e, recipe: recipes[e.entity_number] } : e));
    const text = encodeBlueprintFileBrowser({ blueprint: { ...TWO_UNITS, entities } as unknown as FactorioBlueprint });
    const build = importBlueprint(text, { research: RESEARCH, answers: {} }, DATA);
    if (build.kind !== "build") throw new Error(build.problem);
    return build;
};
const recipeOf = (build: ImportBuild, n: number): string | null => {
    const row = build.entities.find(e => e.entity_number === n)?.row;
    return row?.list === "machines" ? build.machines.find(m => m.id === row.id)?.recipe.name ?? null : null;
};

describe("a furnace with no recipe and no item reaching it", () => {
    const build = run();

    it("takes its product from the recipe of the machine its output inserter drops into", () => {
        // copper plate is the one smelting result that an automation science pack takes
        expect([recipeOf(build, 4), recipeOf(build, 14)]).toEqual(["iron-plate", "copper-plate"]);
    });
    it("so every machine and inserter reaches the config", () => {
        expect(build.machines).toHaveLength(4);
        expect(build.inserters).toHaveLength(4);
    });
    it("asks no question: each input lane holds its furnace's ore", () => {
        expect(build.questions.map(q => q.key)).toEqual([]);
    });
    it("gives the furnaces no note", () => {
        expect(build.notes.filter(n => n.entity_number === 4 || n.entity_number === 14)).toEqual([]);
    });
});

describe("a furnace whose output does not show what it makes", () => {
    it("is named in a note beside today's lane question, and gets no recipe", () => {
        // an advanced circuit takes nothing a furnace makes
        const build = run({ 6: "advanced-circuit" });
        expect(build.notes.filter(n => n.code === "furnace:no-product").map(n => [n.entity_number, n.please_check])).toEqual([[4, false]]);
        expect([recipeOf(build, 4), recipeOf(build, 14)]).toEqual([null, "copper-plate"]);
        expect(build.questions.map(q => [q.key, q.candidates])).toEqual([
            ["lane-item:1:1", []],
            ["lane-item:1:2", []],
        ]);
    });
});
