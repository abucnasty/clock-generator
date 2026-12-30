import { describe, expect, it } from "vitest";
import { parseConfig } from "../../config/loader";
import { configFormatProblem } from "../../config/format";
import type { Recipe } from "../../data";
import { itemRef } from "../../data/item-ref";
import { Machine } from "../../entities/machine/machine";
import { recipeWithItemQuality } from "../../entities/machine/recipe/recipe-metadata";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { corePrepare } from "./core-check";
import { maxSwingsOfPreparedBuild } from "./unclocked-run";
import { targetItemOf } from "../sequence/cycle/target-ends";

const quiet = { log() { }, info() { }, warn() { }, error() { }, debug() { } };

/**
 * One biochamber on jellynut-processing with an inserter for each of its two ingredients (the jellynut and the nutrients
 * that fuel it), one that puts the jelly on a belt and one that puts the seed it also makes on another
 */
function jellynutBuild(item_name: string, counts?: "made" | "destroyed"): string {
    const supply = (id: number, name: string) => {
        const lane = { ingredient: itemRef(name), stack_size: 1, lane_end: { kind: "unknown" } };
        return { id, type: "transport-belt", flow_direction: 0, lanes: [lane, lane] };
    };
    return JSON.stringify({
        format: 2,
        setpoint: { item: itemRef(item_name), items_per_second: 1, copies: 1, ...(counts === undefined ? {} : { counts }) },
        machines: [{ id: 1, recipe: { name: "jellynut-processing", quality: 'normal' as const }, productivity: 0, crafting_speed: 2, prototype: "biochamber" }],
        inserters: [
            { id: 1, source: { type: "belt", id: 3, pickup_length: 1 }, sink: { type: "machine", id: 1 }, stack_size: 1 },
            { id: 2, source: { type: "belt", id: 4, pickup_length: 1 }, sink: { type: "machine", id: 1 }, stack_size: 1 },
            { id: 3, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 }, stack_size: 1, filters: [{ name: "jelly", quality: "normal" }] },
            { id: 4, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 2 }, stack_size: 1, filters: [{ name: "jellynut-seed", quality: "normal" }] },
        ],
        belts: [
            { id: 1, type: "transport-belt", lanes: [{ ingredient: { name: "jelly", quality: "normal" }, stack_size: 1 }, { ingredient: { name: "jelly", quality: "normal" }, stack_size: 1 }] },
            { id: 2, type: "transport-belt", lanes: [{ ingredient: { name: "jellynut-seed", quality: "normal" }, stack_size: 1 }, { ingredient: { name: "jellynut-seed", quality: "normal" }, stack_size: 1 }] },
            supply(3, "jellynut"),
            supply(4, "nutrients"),
        ],
        chests: [],
    });
}

describe("a setpoint names the item made by a recipe", () => {
    it("refuses the recipe-only prototype name", async () => {
        await expect(parseConfig(jellynutBuild("jellynut-processing"))).rejects.toThrow(/jellynut-processing/);
    });

    it("finds the machines that make the requested item", async () => {
        const config = await parseConfig(jellynutBuild("jelly"));
        expect(() => maxSwingsOfPreparedBuild(config, quiet, false)).not.toThrow();
        expect(targetItemOf(config.setpoint).item).toEqual({ name: "jelly", quality: "normal" });
    });
});

function gearBuild(qualified: boolean) {
    const quality = qualified ? "uncommon" : "normal";
    const plate = itemRef("iron-plate", quality);
    const gear = itemRef("iron-gear-wheel", quality);
    return {
        format: 2,
        setpoint: { item: gear, items_per_second: 1, copies: 1 },
        machines: [{
            id: 1, recipe: { name: "iron-gear-wheel", quality }, prototype: "assembling-machine-3",
            crafting_speed: 1, productivity: 0,
        }],
        belts: [],
        chests: [
            { type: "infinity-chest", id: 1, item_filter: [
                ...(qualified ? [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 50 }] : []),
                { item_name: plate, request_count: 50 },
            ] },
            { type: "buffer-chest", id: 2, storage_size: 10, item_filter: gear },
        ],
        inserters: [
            { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 },
                prototype: "fast-inserter", stack_size: 2, filters: [plate] },
            { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 },
                prototype: "fast-inserter", stack_size: 1 },
        ],
    };
}

describe("item quality in a direct config", () => {
    it("plans the exact uncommon ingredient and product of an opted-in assembler", async () => {
        const config = await parseConfig(JSON.stringify(gearBuild(true)));
        const recipe = Machine.fromConfig(config.machines[0], config.setpoint.item).metadata.recipe;
        expect([...recipe.inputs_per_craft.keys()]).toEqual([itemRef("iron-plate", "uncommon")]);
        expect(recipe.output.name).toEqual({ name: "iron-gear-wheel", quality: "uncommon" });
        expect(targetItemOf(config.setpoint).item).toEqual({ name: "iron-gear-wheel", quality: "uncommon" });
        expect(maxSwingsOfPreparedBuild(config, quiet, false).toDecimal()).toBeGreaterThan(0);
    });

    it("prepares an opted-in assembler and a legacy assembler in the same config", async () => {
        const mixed = gearBuild(true);
        const legacy = gearBuild(false);
        mixed.machines.push({ ...legacy.machines[0], id: 2 });
        mixed.chests.push({ ...legacy.chests[1], id: 3 });
        const [feed, take] = legacy.inserters;
        mixed.inserters.push(
            { ...feed, id: 3, sink: { type: "machine", id: 2 } },
            { ...take, id: 4, source: { type: "machine", id: 2 }, sink: { type: "chest", id: 3 } },
        );
        const config = await parseConfig(JSON.stringify(mixed));
        const recipes = config.machines.map(machine => Machine.fromConfig(machine).metadata.recipe);
        expect(recipes.map(recipe => [...recipe.inputs_per_craft.keys()])).toEqual([[itemRef("iron-plate", "uncommon")], [itemRef("iron-plate")]]);
        expect(recipes.map(recipe => recipe.output.name)).toEqual([itemRef("iron-gear-wheel", "uncommon"), itemRef("iron-gear-wheel")]);
        const { crafts } = corePrepare(config, false);
        expect(crafts.map(([id]) => id)).toEqual(["machine:1", "machine:2"]);
        expect(crafts[0][1]).toBeGreaterThan(0);
        expect(crafts[1][1]).toBe(crafts[0][1]);
    });

    it("loads explicit normal quality on the setpoint and filters", async () => {
        const config = await parseConfig(JSON.stringify(gearBuild(false)));
        expect(config.setpoint.item).toEqual({ name: "iron-gear-wheel", quality: "normal" });
        expect(config.inserters[0].filters).toEqual([itemRef("iron-plate")]);
        expect(config.chests?.[1]).toMatchObject({ item_filter: itemRef("iron-gear-wheel") });
    });

    it("refuses an unknown item quality", async () => {
        const config = {
            format: 2,
            setpoint: { item: { name: "iron-gear-wheel", quality: "unknown" }, items_per_second: 1, copies: 1 },
            machines: [], inserters: [], belts: [],
        };
        await expect(parseConfig(JSON.stringify(config))).rejects.toThrow("Configuration check failed at 'setpoint.item.quality': Invalid option");
    });

    it("keeps the normal recipe and selected clock", async () => {
        const fixture = gearBuild(false);
        expect(configFormatProblem(fixture)).toBeNull();
        const config = await parseConfig(JSON.stringify(fixture));
        const round_trip = { format: 2, ...config };
        expect(configFormatProblem(round_trip)).toBeNull();
        expect(await parseConfig(JSON.stringify(round_trip))).toEqual(config);
        expect(config.machines[0].recipe.quality).toBe("normal");
        const recipe = Machine.fromConfig(config.machines[0], config.setpoint.item).metadata.recipe;
        expect([...recipe.inputs_per_craft.keys()]).toEqual([itemRef("iron-plate")]);
        expect(recipe.output.name).toEqual({ name: "iron-gear-wheel", quality: "normal" });
        const clocks = generateClockAlternatives(config, { logger: quiet });
        const selected = clocks.alternatives[clocks.selected_index];
        // the steel chest only fills: its clock is the one the same build has with a chest that is emptied
        const emptied = { ...fixture, chests: [fixture.chests[0], { type: "infinity-chest", id: 2, item_filter: [], remove_unfiltered_items: true }] };
        const emptied_clocks = generateClockAlternatives(await parseConfig(JSON.stringify(emptied)), { logger: quiet });
        const expected = emptied_clocks.alternatives[emptied_clocks.selected_index];
        expect(selected.verdict).toBe("stable");
        expect(selected.assessment.items_per_second).toBe(1);
        expect(selected.result.simulation_duration.ticks).toBe(360);
        expect(selected.result.stability_check.actual_output_items).toBe(6);
        expect(selected.id).toBe(expected.id);
        expect(selected.result.clock_windows).toEqual(expected.result.clock_windows);
    });
});

describe("item quality refusals", () => {
    const recipe: Recipe = {
        type: "recipe", name: "iron-gear-wheel", enabled: true, energy_required: 0.5,
        allow_productivity: false, categories: ["crafting"],
        ingredients: [{ type: "item", name: "iron-plate", amount: 2 }],
        results: [{ type: "item", name: "iron-gear-wheel", amount: 1 }],
    };

    it("refuses an invalid item reference", () => {
        expect(() => itemRef("/uncommon")).toThrow("expected an item with a name and quality");
    });

    it("refuses an invalid item prototype name", () => {
        const invalid = { ...recipe, ingredients: [{ ...recipe.ingredients[0], name: "iron/plate" }] };
        expect(() => recipeWithItemQuality(invalid, "uncommon")).toThrow("expected an item with a name and quality");
    });

    it("refuses a non-normal quality when the recipe disables quality", () => {
        expect(() => recipeWithItemQuality({ ...recipe, allow_quality: false }, "uncommon"))
            .toThrow("Recipe iron-gear-wheel: quality is disabled");
    });

    it("refuses an unsupported recipe part quality override", () => {
        const ingredient = { ...recipe.ingredients[0], quality_min: "uncommon" };
        expect(() => recipeWithItemQuality({ ...recipe, ingredients: [ingredient] }, "uncommon"))
            .toThrow("Recipe iron-gear-wheel: unsupported quality override on iron-plate");
    });
});
