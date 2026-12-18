import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import "./factorio-data-file";
import type { Ingredient } from "./factorio-data-types";
import { FactorioDataService } from "./factorio-data-service";
import { itemRef, type ItemRef } from "./item-ref";
import { expectedAmount, RecipeMetadata } from "../entities/machine/recipe/recipe-metadata";
import { setpointOutputOf } from "./setpoint-output";

type RawResult = { type: string; name: string; amount: number; main_product?: string } & Record<string, unknown>;
type RawRecipe = { name: string; main_product?: unknown; ingredients?: RawResult[]; results?: RawResult[] };
const raw: Record<string, RawRecipe> = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../resources/data-filtered.json"), "utf-8")).recipe;
const names = Object.keys(raw);
const fixed_fluids = new Map([
    ["iron-ore-melting", "molten-iron"], ["copper-ore-melting", "molten-copper"],
    ["ice-melting", "water"], ["biolubricant", "lubricant"],
]);
const itemResultsOf = (recipe: RawRecipe) => (Array.isArray(recipe.results) ? recipe.results : []).filter(result => result.type === "item");
/** Whether `main_product` names one of the recipe's item results (an empty string, and a fluid, do not) */
const hasMainProduct = (recipe: RawRecipe) => typeof recipe.main_product === "string" && itemResultsOf(recipe).some(result => result.name === recipe.main_product);

describe("the fields of a result that the data holds", () => {
    // red until `Ingredient` types them
    it("are typed on Ingredient", () => {
        const result = { type: "item", name: "jellynut-seed", amount: 1, independent_probability: 0.02, shared_probability: { min: 0, max: 0.4 }, ignored_by_stats: 1 } satisfies Ingredient;
        expect(result.ignored_by_stats).toBe(1);
    });

    it("are what the rule reads: the seed's own roll, the shared roll of uranium, a chunk left out of the stats, the main product", () => {
        expect(raw["jellynut-processing"].results?.find(result => result.name === "jellynut-seed")?.independent_probability).toBe(0.02);
        const uranium = raw["uranium-processing"].results!;
        const shared = (name: string) => uranium.find(result => result.name === name)!.shared_probability as { min: number; max: number };
        expect(shared("uranium-235").min).toBe(0);
        expect(shared("uranium-235").max).toBeCloseTo(0.007, 12);
        expect(shared("uranium-238").min).toBeCloseTo(0.007, 12);
        expect(shared("uranium-238").max).toBe(1);
        expect(raw["metallic-asteroid-reprocessing"].results?.find(result => result.name === "metallic-asteroid-chunk")?.ignored_by_stats).toBe(1);
        expect(raw["kovarex-enrichment-process"].main_product).toBe("");
        expect(raw["iron-bacteria"].main_product).toBe("iron-bacteria");
        expect(raw["copper-bacteria"].main_product).toBe("copper-bacteria");
    });
});

describe("the output a setpoint counts for a recipe", () => {
    const outputOf = (recipe: string) => setpointOutputOf(recipe);

    it("is chosen among the item results of a recipe with several, the largest expected amount preselected", () => {
        expect(outputOf("jellynut-processing")).toEqual({ kind: "output", item: { name: "jelly", quality: "normal" }, choices: [{ name: "jellynut-seed", quality: "normal" }, { name: "jelly", quality: "normal" }] });
        expect(outputOf("advanced-metallic-asteroid-crushing")).toEqual({ kind: "output", item: { name: "iron-ore", quality: "normal" }, choices: [{ name: "iron-ore", quality: "normal" }, { name: "copper-ore", quality: "normal" }] });
        expect(outputOf("uranium-processing")).toMatchObject({ kind: "output", item: { name: "uranium-238", quality: "normal" } });
        expect(outputOf("yumako-processing")).toMatchObject({ kind: "output", item: { name: "yumako-mash", quality: "normal" } });
    });

    it("is the one result of a recipe with one, a recipe that returns its own ingredient included", () => {
        expect(outputOf("iron-gear-wheel")).toEqual({ kind: "output", item: { name: "iron-gear-wheel", quality: "normal" }, choices: [{ name: "iron-gear-wheel", quality: "normal" }] });
        expect(outputOf("iron-bacteria-cultivation")).toEqual({ kind: "output", item: { name: "iron-bacteria", quality: "normal" }, choices: [{ name: "iron-bacteria", quality: "normal" }] });
    });

    it("is the one choosable result where the others are a chunk returned or the recipe's own ingredient", () => {
        expect(outputOf("metallic-asteroid-crushing")).toEqual({ kind: "output", item: { name: "iron-ore", quality: "normal" }, choices: [{ name: "iron-ore", quality: "normal" }] });
        expect(outputOf("carbonic-asteroid-crushing")).toEqual({ kind: "output", item: { name: "carbon", quality: "normal" }, choices: [{ name: "carbon", quality: "normal" }] });
        expect(outputOf("oxide-asteroid-crushing")).toEqual({ kind: "output", item: { name: "ice", quality: "normal" }, choices: [{ name: "ice", quality: "normal" }] });
    });

    it("is chosen between the bacterium and spoilage for the two bacteria recipes, spoilage preselected (the engine counts it)", () => {
        expect(outputOf("iron-bacteria")).toEqual({ kind: "output", item: { name: "spoilage", quality: "normal" }, choices: [{ name: "iron-bacteria", quality: "normal" }, { name: "spoilage", quality: "normal" }] });
        expect(outputOf("copper-bacteria")).toEqual({ kind: "output", item: { name: "spoilage", quality: "normal" }, choices: [{ name: "copper-bacteria", quality: "normal" }, { name: "spoilage", quality: "normal" }] });
    });

    it("is what the engine counts, with nothing to choose, for the three asteroid reprocessings and the kovarex process", () => {
        for (const [recipe, item] of [["metallic-asteroid-reprocessing", "metallic-asteroid-chunk"], ["carbonic-asteroid-reprocessing", "carbonic-asteroid-chunk"],
            ["oxide-asteroid-reprocessing", "oxide-asteroid-chunk"], ["kovarex-enrichment-process", "uranium-235"]] as const) {
            expect(outputOf(recipe)).toEqual({ kind: "output", item: itemRef(item), choices: [] });
            expect(RecipeMetadata.fromRecipeName(recipe).output.name).toEqual(itemRef(item));
        }
    });

    it("refuses fluid recipes that take a fluid ingredient and gives null for an unknown name", () => {
        expect(outputOf("sulfuric-acid")).toEqual({ kind: "none" });
        expect(outputOf("acid-neutralisation")).toEqual({ kind: "none" });
        expect(outputOf("no-such-recipe")).toBeNull();
    });

    it("holds the counts of the recipes in the game data", () => {
        const with_item = names.filter(name => itemResultsOf(raw[name]).length > 0);
        const without = names.filter(name => itemResultsOf(raw[name]).length === 0);
        expect(with_item).toHaveLength(629);
        expect(without).toHaveLength(33);
        for (const name of without) {
            const fluid = fixed_fluids.get(name);
            expect(outputOf(name), name).toEqual(fluid === undefined ? { kind: "none" }
                : { kind: "output", item: itemRef(fluid), choices: [itemRef(fluid)], product_kind: "fluid" });
        }
        // 22 make a fluid only, 11 have no results at all
        expect(without.filter(name => Array.isArray(raw[name].results) && raw[name].results!.length > 0)).toHaveLength(22);

        const several = with_item.filter(name => itemResultsOf(raw[name]).length > 1 && !hasMainProduct(raw[name]));
        expect(several).toHaveLength(212);
        const choices = (name: string) => { const output = outputOf(name); return output?.kind === "output" ? output.choices.length : -1; };
        const choice = several.filter(name => choices(name) > 1);
        const one = several.filter(name => choices(name) === 1);
        const nothing = several.filter(name => choices(name) === 0);
        expect([choice.length, one.length, nothing.length]).toEqual([205, 3, 4]);
        expect(one.sort()).toEqual(["carbonic-asteroid-crushing", "metallic-asteroid-crushing", "oxide-asteroid-crushing"]);
        expect(nothing.sort()).toEqual(["carbonic-asteroid-reprocessing", "kovarex-enrichment-process", "metallic-asteroid-reprocessing", "oxide-asteroid-reprocessing"]);
        // The two bacteria recipes and the two lava recipes also offer a choice.
        expect(with_item.filter(name => choices(name) > 1)).toHaveLength(209);
        expect(with_item.filter(name => hasMainProduct(raw[name]) && itemResultsOf(raw[name]).length > 1).sort()).toEqual(["copper-bacteria", "iron-bacteria"]);
    });

    it("is the item the engine counts, for every recipe with an item result", () => {
        // for the bacteria recipes the engine counts spoilage there, and the rule preselects it
        let usable = 0;
        for (const name of names.filter(name => itemResultsOf(raw[name]).length > 0)) {
            const output = setpointOutputOf(name);
            let counted: ItemRef | null = null;
            try { counted = RecipeMetadata.fromRecipeName(name).output.name; } catch { /* a recipe with an item that the game data lacks: no machine can make it */ }
            if (counted === null) {
                // the engine cannot read it; the rule still gives the item with the largest expected amount of the data's own results
                const largest = itemResultsOf(raw[name]).reduce((best, result) => expectedAmount(result as unknown as Ingredient) > expectedAmount(best as unknown as Ingredient) ? result : best);
                expect(output, name).toMatchObject({ kind: "output", item: itemRef(largest.name) });
                continue;
            }
            usable += 1;
            expect(output, name).toMatchObject({ kind: "output", item: counted });
        }
        // 57 of the 629 name an item that the game data lacks, which no machine can be set to make
        expect(usable).toBe(572);
    });

    it("lists item results that count and offers fluid among mixed results only for the two lava recipes", () => {
        const lava_fluids = new Map([["molten-iron-from-lava", "molten-iron"], ["molten-copper-from-lava", "molten-copper"]]);
        for (const name of names) {
            const output = setpointOutputOf(name);
            if (output?.kind !== "output" || output.product_kind === "fluid") continue;
            const recipe = FactorioDataService.findRecipe(name)!;
            const results = recipe.results.filter(result => result.type === "item");
            const fluid = lava_fluids.get(name);
            expect(output.fluid_choice, name).toEqual(fluid === undefined ? undefined : itemRef(fluid));
            if (fluid !== undefined) expect(output.choices).toEqual([itemRef(fluid), itemRef("stone")]);
            for (const item of output.choices) expect(item.name === fluid || results.some(result => result.name === item.name), `${name} ${item.name}`).toBe(true);
            if (output.choices.length > 0) expect(output.choices).toContainEqual(output.item);
            if (results.length > 1 && output.choices.length > 0) {
                for (const item of output.choices) expect(results.find(result => result.name === item.name)?.ignored_by_stats ?? 0, `${name} ${item.name}`).toBe(0);
            }
        }
    });
});
