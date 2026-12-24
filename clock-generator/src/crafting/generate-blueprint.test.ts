import { createEntityRegistryFromConfig } from "./sequence/config-registry";
import { rateDecimal } from "../config/setpoint-rate";
import { ItemSet, itemRef, sameItem } from "../data/item-ref";
import { describe, it, expect, beforeAll } from "vitest";
import { generateClockForConfig } from "./generate-clock";
import { generateClockAlternatives } from "./alternatives";
import { validateConfig } from "./plan/validate-config";
import { type BlueprintGenerationResult } from "./plan/unclocked-run-types";
import { type ClockAlternative } from "./alternatives-types";
import type { ParsedConfig } from "../config/schema";
import { loadConfigFromFile } from "../config/loader";
import { config_paths } from "../config/config-paths";
import { test_config_paths } from "../../tests/configs/paths";
import { EntityId } from "../entities";
import { FeasibilityError } from "../config";
import { plannedOutputCycleOf } from "./plan/unclocked-run-helpers";
import { entityRouteProblems, entityRouteProblemsOf, withSearches } from "./generate-blueprint-test-helpers";
import { capturePreflightRefusal } from "../../tests/crafting/plan/preflight-test-helpers";

/** The transfers recorded for an inserter, as [start, end] tick ranges in the order they were recorded */
const transferRanges = (result: BlueprintGenerationResult, inserter_id: number): [number, number][] => result.transfer_history
    .getOrThrow(Array.from(result.transfer_history.keys()).find(k => k.id === EntityId.forInserter(inserter_id).id)!)
    .map(t => [t.tick_range.start_inclusive, t.tick_range.end_inclusive]);

/** Items an inserter moved in the recorded run */
const moved = (result: BlueprintGenerationResult, inserter_id: number): number => Array.from(result.transfer_history.entries())
    .find(([id]) => id.id === EntityId.forInserter(inserter_id).id)![1]
    .reduce((sum, t) => sum + t.amount, 0);

// The samples that take longest to generate (iron bacteria, a belt lane consumed outside the config, derived windows
// of production science) are in generate-blueprint.generation.test.ts.
describe("generateClockForConfig", () => {

    // Load samples in hooks or tests so an unrelated configuration cannot break test collection.

    describe("STONE_BRICK_120_DRILL_DIRECT_INSERT config", () => {
        let config: ParsedConfig;
        let result: BlueprintGenerationResult;
        let inserter_id: EntityId;
        let drill_id: EntityId;

        beforeAll(async () => {
            config = await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT);
            result = generateClockForConfig(config);

            // Get the actual EntityId instances from the map keys
            const keys = Array.from(result.output_cycle_plan.entity_transfer_map.keys());
            inserter_id = keys.find(k => k.id === "inserter:1")!;
            drill_id = keys.find(k => k.id === "drill:1")!;
        });

        it("names why every inserter and drill the clock leaves always on is", () => {
            expect(entityRouteProblems(config, result, "planned")).toEqual([]);
        });

        it("generates a blueprint, a crafting cycle plan of 144 ticks for stone bricks and a simulation duration", () => {
            expect(result.blueprint).toBeDefined();
            expect(result.output_cycle_plan.total_duration.ticks).toBe(144);
            expect(result.output_cycle_plan.production_rate.machine_production_rate.item).toEqual({ name: "stone-brick", quality: "normal" });
            expect(result.simulation_duration.ticks).toBeGreaterThan(0);
        });

        it("plans 6 transfers of stone bricks, in hands of 16, for the output inserter (inserter:1)", () => {
            const transfer_counts = result.output_cycle_plan.entity_transfer_map.getOrThrow(inserter_id);
            expect(transfer_counts.total_transfer_count.toDecimal()).toBe(6);
            expect(transfer_counts.item_transfers.length).toBe(1);
            expect(transfer_counts.item_transfers[0].item_name).toEqual({ name: "stone-brick", quality: "normal" });
            expect(transfer_counts.item_transfers[0].transfer_count.toDecimal()).toBe(6);
            expect(transfer_counts.stack_size).toBe(16);
        });

        it("plans transfers of stone for the drill (drill:1)", () => {
            const transfer_counts = result.output_cycle_plan.entity_transfer_map.getOrThrow(drill_id);
            expect(transfer_counts.total_transfer_count.toDecimal()).toBeGreaterThan(0);
            expect(transfer_counts.item_transfers.length).toBe(1);
            expect(transfer_counts.item_transfers[0].item_name).toEqual({ name: "stone", quality: "normal" });
        });

        it("records the transfers of the output inserter and the drill, the inserter's from tick 1 to between 61 and 71", () => {
            expect(result.transfer_history.size).toBeGreaterThan(0);
            expect(result.transfer_history.getOrThrow(drill_id).length).toBeGreaterThan(0);
            // the output inserter swings 6 times, so the end range can be anywhere between 61 and 71
            // if 72 or more, the inserter will cause instability due to swinging a 7th time
            const inserter_transfers = result.transfer_history.getOrThrow(inserter_id);
            expect(inserter_transfers.length).toBe(1);
            expect(inserter_transfers[0].tick_range.start_inclusive).toBe(1);
            expect(inserter_transfers[0].tick_range.end_inclusive).toBeGreaterThanOrEqual(61);
            expect(inserter_transfers[0].tick_range.end_inclusive).toBeLessThanOrEqual(71);
        });
    });

    describe("LOGISTIC_SCIENCE_240 config", () => {
        let config: ParsedConfig;
        beforeAll(async () => {
            config = await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240);
        });

        it("records one transfer of the output inserter (2) from tick 1 to 49, and four of the input inserter (1)", () => {
            const result = generateClockForConfig(config);
            expect(result.transfer_history.size).toBeGreaterThan(0);
            expect(transferRanges(result, 2)).toEqual([[1, 49]]);
            // the third hand starts in the tick after the craft start that made room for it, as the game's does
            expect(transferRanges(result, 1).sort((a, b) => a[0] - b[0])).toEqual([[52, 63], [63, 74], [76, 87], [87, 98]]);
        });

        // These alternatives were confirmed to hold full output in game with their windows from before the belt
        // window trim, which ended 4 ticks later than these; the build has no scaffold, so these were not recorded
        describe("clock alternatives", () => {
            let alternatives: ClockAlternative[];
            const windowsOf = (id: string) => alternatives.find(a => a.maker === id)?.result.clock_windows;

            beforeAll(() => {
                // batched swings is stable, so observed windows are only made when they are asked for, and only listed
                // when a clock that cannot win is checked to its end as well
                ({ alternatives } = generateClockAlternatives(withSearches(config), { check_every_clock: true }));
            }, 180_000);

            it("names why every inserter and drill a clock leaves always on is", () => {
                expect(entityRouteProblemsOf(config, { alternatives })).toEqual([]);
            });

            it.each(["planned-belt-slack", "derived"])("%s is stable", (id) => {
                expect(alternatives.find(a => a.maker === id)?.verdict).toBe("stable");
            });

            // inserter 1's two windows close a rotation before their last return swing, 5 ticks after their last pickup:
            // the 4 ticks of belt pickup slack are inside them, and none are added, which would join them
            it("batched swings for a moving belt keep the belt input inserter's two windows, the slack inside them", () => {
                expect(windowsOf("planned-belt-slack")).toEqual({
                    "inserter:2": [{ start: 1, end: 49 }],
                    "inserter:1": [{ start: 52, end: 71 }, { start: 76, end: 95 }],
                });
            });

            it("observed windows follow the input inserter's activity", () => {
                expect(windowsOf("derived")).toEqual({
                    "inserter:2": [{ start: 1, end: 49 }],
                    "inserter:1": [{ start: 26, end: 77 }],
                });
            });

            it("has no uneven output swings to offer with one output window per period, and no swings to shift with one round of swings", () => {
                expect(alternatives.find(a => a.maker === "uneven-output")).toBeUndefined();
                expect(alternatives.find(a => a.maker === "shifted-swings")).toBeUndefined();
            });
        });
    });

    describe("LOGISTIC_SCIENCE_240_DIRECT_INSERT config (two machines making the output)", () => {
        let config: ParsedConfig;
        let result: BlueprintGenerationResult;

        beforeAll(async () => {
            config = await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240_DIRECT_INSERT);
            result = generateClockForConfig(config);
        });

        it("plans logistic science packs in a cycle of 192 ticks (48 ticks per swing × 4 swings), with 4 transfers for each output inserter", () => {
            expect(result.output_cycle_plan.production_rate.machine_production_rate.item).toEqual({ name: "logistic-science-pack", quality: "normal" });
            // With 2 output machines and a target rate of 240 items/sec over 6 copies,
            // each machine produces at 1/3 items/tick (240/6/60/2).
            // A stack of 16 items takes 48 ticks per machine.
            // With 4 swings per cycle, total duration = 192 ticks.
            expect(result.output_cycle_plan.total_duration.ticks).toBe(192);
            const keys = Array.from(result.output_cycle_plan.entity_transfer_map.keys());
            for (const inserter of [1, 7]) {
                const transfer_counts = result.output_cycle_plan.entity_transfer_map.getOrThrow(keys.find(k => k.id === EntityId.forInserter(inserter).id)!);
                expect(transfer_counts.total_transfer_count.toDecimal()).toBe(4);
            }
        });

        it("plans the same cycle duration for a doubled target rate over doubled copies", () => {
            // - Original: 240 items/sec, 6 copies → per-machine rate = 240/6/60/2 = 1/3 items/tick
            // - Modified: 480 items/sec, 12 copies → per-machine rate = 480/12/60/2 = 1/3 items/tick
            const modified_result = generateClockForConfig({
                ...config,
                setpoint: { ...config.setpoint, items_per_second: rateDecimal(config.setpoint.items_per_second) * 2, copies: config.setpoint.copies * 2 },
            });
            expect(modified_result.output_cycle_plan.total_duration.ticks).toBe(result.output_cycle_plan.total_duration.ticks);
        });
    });

    describe("PROCESSING_UNIT_15_CHEST_FED config (multi-ingredient chest input)", () => {
        it("records the input inserter transferring both required ingredient types", async () => {
            const config = await loadConfigFromFile(config_paths.PROCESSING_UNIT_15_CHEST_FED);
            const result = generateClockForConfig(config);
            expect(entityRouteProblems(config, result, "planned")).toEqual([]);
            const keys = Array.from(result.output_cycle_plan.entity_transfer_map.keys());
            const inserter_transfers = result.transfer_history.getOrThrow(keys.find(k => k.id === EntityId.forInserter(1).id)!);
            expect(inserter_transfers.length).toBeGreaterThan(0);
            const transferred_items = new ItemSet(inserter_transfers.map(t => t.item_name));
            expect(transferred_items.has({ name: "electronic-circuit", quality: "normal" })).toBe(true);
            expect(transferred_items.has({ name: "advanced-circuit", quality: "normal" })).toBe(true);
        });
    });

    describe("belt used as a buffer between machines", () => {
        it("is stable, and clocks the inserters filling the belt for what is taken off it", async () => {
            const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER);
            const result = generateClockForConfig(config);
            expect(entityRouteProblems(config, result, "planned")).toEqual([]);
            expect(result.stability_check.holds).toBe(true);
            expect(moved(result, 1) + moved(result, 2)).toBe(moved(result, 3));
        });
    });

    // Three furnaces fed by mining drills that drop straight into them, 40 bricks a second each. A furnace makes 43 a
    // second, so the window of its output inserter is all that holds it to 40. Recorded in Factorio: the clocks
    // with 1, 3 and 6 output swings each moved exactly their hands every window cycle for 10 window cycles, from every furnace.
    describe("stone bricks from mining drills that drop into the furnaces", () => {
        let config: ParsedConfig;
        let alternatives: ClockAlternative[];
        const alternative = (id: string) => alternatives.find(a => a.maker === id)!;
        const outputWindows = (id: string) => alternative(id).result.clock_windows["inserter:1"].map(w => [w.start, w.end]);

        beforeAll(async () => {
            config = await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT);
            ({ alternatives } = generateClockAlternatives(config));
        });

        it("names why every inserter and drill a clock leaves always on is", () => {
            expect(entityRouteProblemsOf(config, { alternatives })).toEqual([]);
        });

        it.each([
            ["swings-1", 72, 48, [[1, 10], [25, 34], [49, 58]]],
            ["fractional", 72, 48, [[1, 34]]],
            ["planned-belt-slack", 144, 96, [[1, 70]]],
        ] as const)("%s is stable as built with the windows that ran in game", (id, window_cycle_ticks, bricks, windows) => {
            const result = alternative(id).result;
            expect(result.simulation_duration.ticks).toBe(window_cycle_ticks);
            expect(outputWindows(id)).toEqual(windows);
            expect(alternative(id).verdict).toBe("stable");
            expect(result.stability_check.as_built).toMatchObject({ holds: true, actual_output_items: bricks });
        });

        // a hand takes the inserter 12 ticks: a window for 3 hands is on for at least 2 of them, and off before a
        // fourth can start, whether the furnace has bricks to spare or not
        it("keeps a window for 3 hands shorter than 3 hands take", () => {
            const [[start, end]] = outputWindows("fractional");
            expect(end - start).toBeGreaterThanOrEqual(2 * 12);
            expect(end - start).toBeLessThan(3 * 12);
        });

        it("fills the furnace in two ticks when the furnace crafts before the drill refills it", () => {
            expect(alternative("fractional").result.clock_windows["drill:1"].map(w => [w.start, w.end])).toEqual([[1, 2]]);
        });
    });

    describe("validateConfig", () => {
        it("returns the transfer plan a generation uses, without generating", async () => {
            const config = await loadConfigFromFile(config_paths.FLYING_ROBOT_FRAME_80);
            const validation = validateConfig(config);
            const generated = generateClockForConfig(config);

            expect(entityRouteProblems(config, generated, "planned")).toEqual([]);
            expect(validation.transfer_plan).toEqual(generated.serializable_transfer_plan);
            expect(validation).toMatchObject({ used_lcm: 2, output_swings_per_cycle: 1, cycle_ticks: 144, window_cycle_ticks: 288 });
        });

        it("does not plan the inserter taking away a by-product nothing in the config uses", async () => {
            // jellynut-processing makes jellynut-seed at 2%; its inserter just clears it onto an export belt
            const config = await loadConfigFromFile(config_paths.ROCKET_FUEL_60);
            const validation = validateConfig(config);
            const seed_inserters = validation.transfer_plan.entities
                .filter(entity => entity.item_transfers.some(transfer => sameItem(transfer.item_name, itemRef("jellynut-seed"))));
            expect(seed_inserters).toEqual([]);
            // the nutrients its biochambers burn are not part of the plan, so they leave the LCM alone
            const fuel_inserters = validation.transfer_plan.entities
                .filter(entity => entity.item_transfers.some(transfer => sameItem(transfer.item_name, itemRef("nutrients"))));
            expect(fuel_inserters).toEqual([]);
            expect(validation.used_lcm).toBe(4);
        });

        it("uses the forced output swings and LCM of the config", async () => {
            const config = await loadConfigFromFile(config_paths.FLYING_ROBOT_FRAME_80);
            const validation = validateConfig({ ...config, overrides: { ...config.overrides, terminal_swing_count: 2 } });
            expect(validation).toMatchObject({ output_swings_per_cycle: 2, cycle_ticks: 288 });
        });

        it("throws for a machine without inserters", async () => {
            const config = await loadConfigFromFile(test_config_paths.BAD_ACCUMULATOR_CONFIG);
            expect(() => validateConfig(config)).toThrow("Missing inserter coverage");
        });

        it("throws when the machines cannot reach the target rate: the feasibility pass first, the planner's assert behind it", async () => {
            const config = await loadConfigFromFile(config_paths.FLYING_ROBOT_FRAME_80);
            const over = { ...config, setpoint: { ...config.setpoint, items_per_second: 800 } };
            expect(() => validateConfig(over)).toThrow(FeasibilityError);
            // the figures are for one of the 12 copies, and the message says so: 800 / 12 = 66.67 frames a second a copy
            expect(() => validateConfig(over)).toThrow("No clock can hold this build's setpoint of 800 a second over 12 copies (every figure here is "
                + "for one copy): Machine 1 (flying robot frame) crafts at most 3.44 a second. The target needs 33.33 crafts a second of it (66.67 a "
                + "second of flying robot frame at 2 a craft).");
            const quiet = { log: () => { }, warn: () => { }, error: () => { }, debug: () => { } };
            expect(() => plannedOutputCycleOf(over, createEntityRegistryFromConfig(over), new Map(), quiet)).toThrow("cannot meet the setpoint");
        });
    });

    describe("config validation", () => {
        it("throw error if the current configuration cannot meet the setpoint", async () => {
            const config = await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT);
            expect(config.setpoint.items_per_second).toBe(120)
            expect(() => generateClockForConfig(config)).not.toThrowError();
            config.setpoint.items_per_second = 240;
            expect(() => generateClockForConfig(config)).toThrowError();
        })

        it("reports the same error before simulation", async () => {
            const config = await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT);
            const over = { ...config, setpoint: { ...config.setpoint, items_per_second: 240 } };
            const ordinary_refusal = (() => { try { generateClockForConfig(over); } catch (error) { return error; } })();
            expect(ordinary_refusal).toBeInstanceOf(FeasibilityError);
            const { error, asked } = capturePreflightRefusal(() => generateClockForConfig(over));
            expect(error).toEqual(ordinary_refusal);
            expect(asked).toEqual([]);
        })

        it("rechecks the setpoint of a config changed in place before simulation", async () => {
            // the feasibility pass checks a config object once; the planner's own check of the setpoint is what refuses it
            const config = await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT);
            validateConfig(config);
            config.setpoint.items_per_second = 240;
            const ordinary_refusal = (() => { try { generateClockForConfig(config); } catch (error) { return error; } })();
            expect(String(ordinary_refusal)).toContain("cannot meet the setpoint");
            const { error, asked } = capturePreflightRefusal(() => generateClockForConfig(config));
            expect(error).toEqual(ordinary_refusal);
            expect(asked).toEqual([]);
        })
    })

    // Regression test:
    // A multi-filter belt→machine inserter (copper-plate + iron-gear-wheel) with terminal_swing_count=1
    // causes per-item fractional swing counts (copper=0.5, gear=0.5, total=1.0).
    // The total is an integer so fractional_swings_enabled stays false, but the clocked timing
    // constraint locks the inserter to 1 swing/cycle. Since stack_size(16) < automated_insertion_limit(18),
    // one item is always picked first and never blocked, starving the other item indefinitely.
    // That the sample's selected clock is stable at the target rate is checked with its alternatives in
    // disturbance-trial.test.ts.
    describe("AUTOMATION_SCIENCE_240: issue #47 regression (multi-filter fractional per-item transfers)", () => {
        it("generates a blueprint whose input inserter (1) transfers both copper-plate and iron-gear-wheel (not just one), and whose output inserter (2) transfers", async () => {
            // The sample is fully automatic; the regression needs the forced single swing, so it is set on this copy
            const config = structuredClone(await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240));
            config.overrides = { ...config.overrides, terminal_swing_count: 1 };
            const result = generateClockForConfig(config);
            expect(result.blueprint).toBeDefined();
            const keys = Array.from(result.output_cycle_plan.entity_transfer_map.keys());
            // inserter:1 = belt→machine (copper-plate + iron-gear-wheel), no explicit id in config → index+1
            const input_transfers = result.transfer_history.getOrThrow(keys.find(k => k.id === EntityId.forInserter(1).id)!);
            // inserter:2 = machine→belt (automation-science-pack)
            expect(result.transfer_history.getOrThrow(keys.find(k => k.id === EntityId.forInserter(2).id)!).length).toBeGreaterThan(0);
            expect(input_transfers.length).toBeGreaterThan(0);
            const transferred_items = new ItemSet(input_transfers.map(t => t.item_name));
            expect(transferred_items.has({ name: "copper-plate", quality: "normal" })).toBe(true);
            expect(transferred_items.has({ name: "iron-gear-wheel", quality: "normal" })).toBe(true);
        });
    });
});
