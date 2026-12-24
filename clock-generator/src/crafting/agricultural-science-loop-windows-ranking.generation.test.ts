import { describe, it, expect } from "vitest";
import { generateClockForConfig } from "./generate-clock";
import { loadConfigFromFile } from "../config/loader";
import { test_config_paths } from "../../tests/configs/paths";
import { config_paths } from "../config/config-paths";
import { runClockAlternativeTask } from "./alternatives-plan";
import { rankingWindowCount } from "./search";
import { checkTaktPlanningHands } from "./plan/takt-output-hands";
import { unclockedRun } from "./plan/unclocked-run-build";
import type { Config } from "../config/schema";
import { clocksOfTasks, quiet } from "./generate-blueprint-test-helpers";

describe("generateClockForConfig", () => {

    // The windows of the inserters of the egg loop are an optimisation: kept only when the clock passes the as-built
    // check with them as it did without. Variations of the agricultural science sample, 5 output swings. The rest of the
    // describe is in agricultural-science-loop-windows.generation.test.ts.
    describe("agricultural science: windows for the inserters of the egg loop", async () => {
        // the sample's config before it stated its build of five copies: on the five-copy config the 5-swing clock holds without
        // windows on the loop, so the windows of the loop do not show there
        const sample = await loadConfigFromFile(test_config_paths.AGRICULTURAL_SCIENCE_250_BIOFLUX_ON_NEAR_LANE);

        it("counts a clock's windows without those of its feeders; the 5-swing clock does not go back to its rate by itself after a supply stop", () => {
            // With hands of 12 on the sample the 3-swing clock was 354 windows with the feeders', 324 without: it was selected while the
            // fewest windows were, before the windows of the feeders were left out of the count. Since the rules (a hand from a
            // machine waits while the machine it puts into is at its block) the sample with hands of 12 keeps no windows for its
            // feeders, and the case is made with egg biochambers at speed 80 and feeder hands of 8.
            //
            // The batched 5-swing clock (480 ticks) reads 100 windows with and without the feeders'. It holds but does not get back
            // after nutrients stops arriving on the copies that share a lane (docs/stability.md): the five copies of the
            // sample show it, and two do not in the 16 trials of the loss. The 1- and 3-swing plans drop an extra output hand.
            const config: Config = {
                ...sample,
                setpoint: { ...sample.setpoint, copies: 5, items_per_second: 250 },
                machines: sample.machines.map(it => it.id === 3 || it.id === 4 ? { ...it, crafting_speed: 80 } : it),
                inserters: sample.inserters.map(it => it.id === 9 || it.id === 10 ? { ...it, stack_size: 8 } : it),
            };
            const [five_swings] = clocksOfTasks(config);
            expect(five_swings.maker).toBe("planned-belt-slack");
            expect(five_swings.verdict).toBe("no recovery");
            // its windows shaped against ghost wakeups wake fewer and do not get back from the nutrients loss on
            // the shared lanes
            expect(five_swings.assessment.disturbance_trial).toMatchObject({ survives: false, broken_by: ["nutrients stops arriving on the copies that share a lane"] });
            // 108 windows before 8 were dropped against ghost wakeups
            expect(five_swings.inserter_window_count).toBe(100);
            expect(five_swings.ranking_window_count).toBe(100);
            expect(five_swings.result.simulation_duration.ticks).toBe(480);
            // Count the three-swing draft on its own: the listing offers no clock at that count.
            const three_swings = generateClockForConfig({ ...config,
                overrides: { ...config.overrides, derive_clock_windows: false, terminal_swing_count: 3 } },
                { logger: quiet, verify_as_built: true, lane_hand_room: "always" });
            const windows = Object.values(three_swings.clock_windows).reduce((sum, ranges) => sum + ranges.length, 0);
            expect(rankingWindowCount(windows, three_swings.clock_windows, three_swings.loop_windows)).toBe(336);
            // the plan of one output swing drops a hand too many and is refused: no clock is made for it
            const one_swing = unclockedRun({ ...config, overrides: { ...config.overrides, terminal_swing_count: 1 } }, { logger: quiet });
            expect(() => checkTaktPlanningHands(one_swing)).toThrow(expect.objectContaining({
                reason: expect.objectContaining({ code: "takt_output_hands", stage: "planning", allowed_items: 400, dropped: 416 }) }));
        });
    });

    // the sample of five copies, its clock tried from the starts of the start-dependence check too; the Time-Study
    // Windows alone are made, on the plan of the primary clock
    describe("agricultural science, five copies: a clock with windows on all four egg inserters", async () => {
        const sample = await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250);
        const config: Config = { ...sample, overrides: { ...sample.overrides, check_start_dependence: true } };

        // On the clock of one output swing (an output window every 19.2 ticks) the science biochamber is under its block
        // nearly all the time, so 9 and 10 get a window a hand, 20 ticks of every 96, placed where the clock holds with them;
        // 5 and 8 take turns after each output window, 11 ticks of every 19.2, which leaves an egg biochamber 9 ticks
        // without a window of its feeder: it holds a craft's egg to spare and more (loopStockShortOf). The clock holds from
        // every start and gets back from every loss on every copy.
        it("offers Time-Study Windows with windows on 5, 8, 9 and 10, stable from every start and every loss, with a craft to spare", () => {
            const planned = generateClockForConfig(config, { logger: quiet });
            const context = { swings: planned.used_terminal_swing_count, primary_stable: true, window_cycle_ticks: planned.simulation_duration.ticks };
            const windowed = runClockAlternativeTask(config, context, "derived", { logger: quiet })!.alternatives[0];
            expect(windowed.maker).toBe("derived");
            expect(windowed.result.loop_windows?.inserter_ids.slice().sort()).toEqual(["inserter:10", "inserter:5", "inserter:8", "inserter:9"]);
            expect(windowed.result.loop_windows?.in_loop_ids?.slice().sort()).toEqual(["inserter:5", "inserter:8"]);
            expect(windowed.verdict).toBe("stable");
            expect(windowed.assessment.start_dependence?.verdict).toBe("stable");
            expect(windowed.assessment.disturbance_trial).toMatchObject({ survives: true, broken_by: [] });
            expect(windowed.assessment.shared_lane_losses ?? []).toEqual([]);
            expect(windowed.assessment.loop_stock_bound!.sink_stock_margin_crafts).toBeGreaterThanOrEqual(0);
            for (const id of ["inserter:5", "inserter:8", "inserter:9", "inserter:10"]) {
                expect(windowed.result.clock_windows[id]?.length ?? 0).toBeGreaterThan(0);
            }
        }, 1_200_000);
    });
});
