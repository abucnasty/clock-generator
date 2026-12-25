import { describe, expect, it } from "vitest";
import { generateClockForConfig } from "../crafting/generate/generate-clock";
import { computeMachineTargetRates } from "../crafting/generate/machine-target-rates";
import { validateConfig } from "../crafting/plan/validate-config";
import { config_paths } from "./config-paths";
import { validateInserterCoverage } from "./inserter-coverage-validator";
import { loadConfigFromFile } from "./loader";
import { ConfigSchema, type Config } from "./schema";

const withRecipes = (config: Config, recipes: Record<number, Config["machines"][number]["recipe"]>): Config =>
    ({ ...config, machines: config.machines.map(machine => ({ ...machine, recipe: recipes[machine.id] ?? machine.recipe })) });
const foobar = { name: "foobar-mod", quality: "normal" } as const;

describe("a build with machines whose recipe the game data does not have", async () => {
    const sample = await loadConfigFromFile(config_paths.METALLURGIC_SCIENCE_45);
    const { id: first } = sample.machines[0], { id: last } = sample.machines.at(-1)!;

    it.each<[string, (config: Config) => unknown]>([
        ["generation", config => generateClockForConfig(config)],
        ["validateConfig", config => validateConfig(config)],
        ["computeMachineTargetRates", config => computeMachineTargetRates(config)],
    ])("%s refuses it and names each machine", (_site, run) => {
        expect(first).not.toBe(last);
        expect(() => run(withRecipes(sample, { [first]: foobar, [last]: { ...foobar, quality: "rare" } }))).toThrow(
            `Machine ${first} recipe: foobar-mod is not in the game data. Choose another recipe.\n`
            + `Machine ${last} recipe: foobar-mod is not in the game data. Choose another recipe.`);
    });

    it.each(["METALLURGIC_SCIENCE_45", "ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED"] as const)("reports no missing inserter in %s, whichever machine it is", async name => {
        const config = await loadConfigFromFile(config_paths[name]);
        for (const { id } of config.machines) expect(validateInserterCoverage(withRecipes(config, { [id]: foobar })), `machine ${id}`).toEqual([]);
    });

    it("reports an item its inserter does not bring to the next machine", () => {
        const gears = { name: "iron-gear-wheel", quality: "normal" } as const, plates = { name: "iron-plate", quality: "normal" } as const;
        const missing = (filters?: { name: string; quality: "normal" }[]) => validateInserterCoverage(ConfigSchema.parse({
            setpoint: { item: { name: "transport-belt" }, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: foobar, productivity: 0, crafting_speed: 1 }, { id: 2, recipe: { name: "transport-belt" }, productivity: 0, crafting_speed: 1 }],
            // machine 1 feeds machine 2 through a chest
            inserters: [
                { source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, ...(filters && { filters }) },
                { source: { type: "chest", id: 1 }, sink: { type: "machine", id: 2 } },
                { source: { type: "machine", id: 2 }, sink: { type: "chest", id: 2 } },
            ],
            belts: [],
            chests: [{ id: 1, type: "buffer-chest", storage_size: 1, item_filter: gears }, { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }],
        })).map(issue => issue.item_name);
        expect(missing()).toEqual([]);
        expect(missing([gears])).toEqual([plates]);
    });
});
