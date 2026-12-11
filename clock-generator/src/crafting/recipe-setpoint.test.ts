import { describe, expect, it } from "vitest";
import { parseConfig } from "../config/loader";
import { configFormatProblem } from "../config/format";
import { Machine } from "../entities/machine/machine";
import { generateClockAlternatives } from "./generate-blueprint";
import { maxSwingsOfPreparedBuild } from "./plan/unclocked-run";
import { targetItemOf } from "./sequence/cycle/target-ends";

const quiet = { log() { }, info() { }, warn() { }, error() { }, debug() { } };

/**
 * One biochamber on jellynut-processing with an inserter for each of its two ingredients (the jellynut and the nutrients
 * that fuel it), one that puts the jelly on a belt and one that puts the seed it also makes on another
 */
function jellynutBuild(setpoint_recipe: string, counts?: "made" | "destroyed"): string {
    const supply = (id: number, ingredient: string) => ({ id, type: "transport-belt", flow_direction: 0,
        lanes: [{ ingredient, stack_size: 1, lane_end: { kind: "unknown" } }, { ingredient, stack_size: 1, lane_end: { kind: "unknown" } }] });
    return JSON.stringify({
        setpoint: { item: setpoint_recipe, items_per_second: 1, copies: 1, ...(counts === undefined ? {} : { counts }) },
        machines: [{ id: 1, recipe: "jellynut-processing", productivity: 0, crafting_speed: 2, prototype: "biochamber" }],
        inserters: [
            { id: 1, source: { type: "belt", id: 3, pickup_length: 1 }, sink: { type: "machine", id: 1 }, stack_size: 1 },
            { id: 2, source: { type: "belt", id: 4, pickup_length: 1 }, sink: { type: "machine", id: 1 }, stack_size: 1 },
            { id: 3, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 }, stack_size: 1, filters: ["jelly"] },
            { id: 4, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 2 }, stack_size: 1, filters: ["jellynut-seed"] },
        ],
        belts: [
            { id: 1, type: "transport-belt", lanes: [{ ingredient: "jelly", stack_size: 1 }, { ingredient: "jelly", stack_size: 1 }] },
            { id: 2, type: "transport-belt", lanes: [{ ingredient: "jellynut-seed", stack_size: 1 }] },
            supply(3, "jellynut"),
            supply(4, "nutrients"),
        ],
        chests: [],
    });
}

describe("a setpoint named by a recipe", () => {
    it("finds the machines that make the recipe's main product", async () => {
        const config = await parseConfig(jellynutBuild("jellynut-processing"));
        expect(() => maxSwingsOfPreparedBuild(config, quiet, false)).not.toThrow();
        expect(targetItemOf(config.setpoint).item).toBe("jelly");
    });

    it("finds the same machines as a setpoint named by the item", async () => {
        const config = await parseConfig(jellynutBuild("jelly"));
        expect(() => maxSwingsOfPreparedBuild(config, quiet, false)).not.toThrow();
        expect(targetItemOf(config.setpoint).item).toBe("jelly");
    });
});

function gearBuild(qualified: boolean, suffix = qualified ? "/uncommon" : "") {
    const plate = `iron-plate${suffix}`;
    const gear = `iron-gear-wheel${suffix}`;
    return {
        format: 1,
        setpoint: { item: gear, items_per_second: 1, copies: 1 },
        machines: [{
            id: 1, recipe: "iron-gear-wheel", prototype: "assembling-machine-3",
            crafting_speed: 1, productivity: 0, recipe_quality: "uncommon",
            ...(qualified ? { use_recipe_quality: true } : {}),
        }],
        belts: [],
        chests: [
            { type: "infinity-chest", id: 1, item_filter: [
                ...(qualified ? [{ item_name: "iron-plate", request_count: 50 }] : []),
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
        expect([...recipe.inputsPerCraft.keys()]).toEqual(["iron-plate/uncommon"]);
        expect(recipe.output.name).toBe("iron-gear-wheel/uncommon");
        expect(targetItemOf(config.setpoint).item).toBe("iron-gear-wheel/uncommon");
        expect(maxSwingsOfPreparedBuild(config, quiet, false).toDecimal()).toBeGreaterThan(0);

        const mixed = gearBuild(true);
        mixed.machines.push({ ...gearBuild(false).machines[0], id: 2 });
        const mixedConfig = await parseConfig(JSON.stringify(mixed));
        expect(mixedConfig.machines.map(machine => Machine.fromConfig(machine).metadata.recipe.output.name))
            .toEqual(["iron-gear-wheel/uncommon", "iron-gear-wheel"]);
    });

    it("loads explicit normal keys as bare keys", async () => {
        const config = await parseConfig(JSON.stringify(gearBuild(false, "/normal")));
        expect(config.setpoint.item).toBe("iron-gear-wheel");
        expect(config.inserters[0].filters).toEqual(["iron-plate"]);
        expect(config.chests?.[1]).toMatchObject({ item_filter: "iron-gear-wheel" });
    });

    it("refuses an unknown item quality", async () => {
        await expect(parseConfig(JSON.stringify(gearBuild(true, "/unknown")))).rejects.toThrow();
    });

    it("keeps the format-1 legacy recipe label and selected clock", async () => {
        const fixture = gearBuild(false);
        expect(configFormatProblem(fixture)).toBeNull();
        const config = await parseConfig(JSON.stringify(fixture));
        const roundTrip = { format: 1, ...config };
        expect(configFormatProblem(roundTrip)).toBeNull();
        expect(await parseConfig(JSON.stringify(roundTrip))).toEqual(config);
        expect(config.machines[0].recipe_quality).toBe("uncommon");
        const recipe = Machine.fromConfig(config.machines[0], config.setpoint.item).metadata.recipe;
        expect([...recipe.inputsPerCraft.keys()]).toEqual(["iron-plate"]);
        expect(recipe.output.name).toBe("iron-gear-wheel");
        const clocks = generateClockAlternatives(config, { logger: quiet });
        const selected = clocks.alternatives[clocks.selected_index];
        expect(selected).toMatchObject({
            id: "takt_batches_observed_swings_1",
            verdict: "stable",
            result: {
                simulation_duration: { ticks: 60 },
                stability_check: { actual_output_items: 1 },
                clock_windows: {
                    "inserter:1": [{ start: 12, end: 17 }],
                    "inserter:2": [{ start: 1, end: 8 }],
                },
            },
        });
    });
});
