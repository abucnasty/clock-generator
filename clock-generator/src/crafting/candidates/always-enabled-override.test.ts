import { describe, it, expect, beforeAll } from "vitest";
import { generateClockForConfig } from "../generate/generate-clock";
import { timeStudyWindowsClock } from "./time-study-windows";
import { type BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { loadConfigFromFile } from "../../config/loader";
import { config_paths } from "../../config/config-paths";
import { test_config_paths } from "../../../tests/configs/paths";
import type { Config } from "../../config/schema";
import { quiet } from "../generate-blueprint-test-helpers";

const ALWAYS = { enable_control: { mode: "ALWAYS" as const } };

/** Ids of the inserters the config sets to always enabled */
const alwaysEnabled = (config: Config): string[] => config.inserters
    .map((inserter, index) => ({ id: `inserter:${inserter.id ?? index + 1}`, mode: inserter.overrides?.enable_control?.mode }))
    .filter(it => it.mode === "ALWAYS")
    .map(it => it.id);

/** The inserters each combinator of the blueprint switches on, from its schedule */
const inserterCombinators = (result: BlueprintGenerationResult): number[][] =>
    result.schedule.inserter_combinators.map(combinator => combinator.inserter_ids.slice().sort((a, b) => a - b));

// GOALS.md: an inserter that is set to "always" enabled is to get no combinator in the blueprint
describe("an inserter the config sets to always enabled", () => {

    describe("low density structure: inserters 5, 8 and 11", () => {
        let config: Config;
        let result: BlueprintGenerationResult;

        beforeAll(async () => {
            // the sample is automatic; the plastic plant's input and two outputs are set to always enabled on this copy
            const sample = await loadConfigFromFile(config_paths.LDS_240);
            config = { ...sample, inserters: sample.inserters.map((it, index) => [4, 7, 10].includes(index) ? { ...it, overrides: { ...it.overrides, ...ALWAYS } } : it) };
            result = generateClockForConfig(config, { logger: quiet, verify_as_built: true });
        });

        it("has no clock windows", () => {
            expect(alwaysEnabled(config)).toEqual(["inserter:5", "inserter:8", "inserter:11"]);
            const clocked = Object.keys(result.clock_windows).map(id => Number(id.replace("inserter:", ""))).sort((a, b) => a - b);
            expect(clocked).toEqual([1, 2, 3, 4, 6, 7, 9, 10, 12, 13, 14, 15]);
        });

        it("has no combinator in the blueprint", () => {
            expect(inserterCombinators(result)).toEqual([[1, 2, 9, 10], [3, 4, 6, 7, 12, 13, 14, 15]]);
        });
    });

    it("has no windows made from what it was seen doing either (observed windows)", async () => {
        // a cryogenic plant fills a rocket silo that six furnaces empty: its input from an infinity chest (inserter 1) and its output into the silo (4) are set to always enabled
        const sample = await loadConfigFromFile(config_paths.LITHIUM_PLATE_80_SILO_CHEST);
        const config: Config = { ...sample, inserters: sample.inserters.map((it, index) => [0, 3].includes(index) ? { ...it, overrides: { ...it.overrides, ...ALWAYS } } : it) };
        const result = timeStudyWindowsClock(config, { logger: quiet, verify_as_built: true }, "always");
        expect(result.derived_clock_windows).toBeDefined();
        expect(alwaysEnabled(config).length).toBeGreaterThan(0);
        for (const id of alwaysEnabled(config)) {
            expect(Object.keys(result.clock_windows)).not.toContain(id);
        }
    });

    it("has no fuel clock when it only fills a fuel slot, and the build is stable with it always enabled", async () => {
        const sample = await loadConfigFromFile(test_config_paths.BIOCHAMBER_FUEL);
        const clocked = generateClockForConfig(sample, { logger: quiet, verify_as_built: true });
        expect(Object.keys(clocked.unplanned_inserter_clocks ?? {})).toEqual(["inserter:3"]);

        const config: Config = { ...sample, inserters: sample.inserters.map((it, index) => index === 2 ? { ...it, overrides: { ...it.overrides, ...ALWAYS } } : it) };
        const result = generateClockForConfig(config, { logger: quiet, verify_as_built: true });
        expect(Object.keys(result.unplanned_inserter_clocks ?? {})).toEqual([]);
        expect(Object.keys(result.clock_windows)).not.toContain("inserter:3");
        expect(result.blueprint.entities.filter(entity => (entity.player_description ?? "").includes("Fuel clock:"))).toHaveLength(0);
        expect(result.stability_check.as_built?.holds).toBe(true);
    });

    it("holds for a mining drill too", async () => {
        const sample = await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT);
        expect(Object.keys(generateClockForConfig(sample, { logger: quiet }).clock_windows)).toContain("drill:1");

        const config: Config = {
            ...sample,
            drills: { ...sample.drills!, configs: sample.drills!.configs.map(drill => drill.id === 1 ? { ...drill, overrides: { ...drill.overrides, ...ALWAYS } } : drill) },
        };
        const result = generateClockForConfig(config, { logger: quiet, verify_as_built: true });
        expect(Object.keys(result.clock_windows).filter(id => id.startsWith("drill:"))).not.toContain("drill:1");
        expect(result.stability_check.as_built?.holds).toBe(true);
    });

    it("holds for a drill into a chest, which otherwise gets windows from the inserters that empty the chest", async () => {
        const sample = await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST);
        const clocked = generateClockForConfig(sample, { logger: quiet, verify_as_built: true });
        expect(Object.keys(clocked.clock_windows)).toContain("drill:1");

        const config: Config = { ...sample, drills: { ...sample.drills!, configs: sample.drills!.configs.map(drill => ({ ...drill, overrides: ALWAYS })) } };
        const result = generateClockForConfig(config, { logger: quiet, verify_as_built: true });
        expect(Object.keys(result.clock_windows)).not.toContain("drill:1");
        expect(result.blueprint.entities.filter(entity => (entity.player_description ?? "").startsWith("Drill"))).toHaveLength(0);
        expect(result.chest_drills).toEqual([{ drill_id: 1, chest_id: 1, chest_type: "car", item: { name: "iron-ore", quality: "normal" }, planned: false, enabled_ticks: null, window_count: 0,
            always_enabled_because: { kind: "config" } }]);
        expect(result.always_on_reasons).toEqual({ "drill:1": { kind: "override" } });
        // the inserters' windows are the same either way: the drill's are made after them
        const { "drill:1": _drill, ...inserters } = clocked.clock_windows;
        expect(result.clock_windows).toEqual(inserters);
    });
});
