import { describe, it, expect } from "vitest";
import { generateClockForConfig } from "../generate/generate-clock";
import { loadConfigFromFile } from "../../config/loader";
import { test_config_paths } from "../../../tests/configs/paths";
import { config_paths } from "../../config/config-paths";
import { rankingWindowCount } from "../search";
import { CLOCK_STARTS } from "../trial/start-dependence";
import { startDependenceOf } from "../trial/trial-long-run";
import { checkTaktPlanningHands } from "../plan/takt-output-hands";
import { unclockedRun } from "../plan/unclocked-run-build";
import type { Config } from "../../config/schema";
import { clocksOfTasks, quiet } from "../generate-blueprint-test-helpers";
import { EGG_LOOP_WINDOWS } from "../../../tests/crafting/egg-loop-windows";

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
            // after nutrients stops arriving on the copies that share a lane (docs/stability.md): two copies show it as the five of
            // the sample do. The 1- and 3-swing plans drop an extra output hand.
            const config: Config = {
                ...sample,
                setpoint: { ...sample.setpoint, copies: 2, items_per_second: 100 },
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

    // the sample of five copies. Its Time-Study Windows clock, with windows on all four egg inserters, is one of the job of the build in the
    // record, whose checks (tests/game/builds/job-checks/samples.ts) hold its loop windows, its losses and that it has these windows
    describe("agricultural science, five copies: a clock with windows on all four egg inserters", async () => {
        const sample = await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250);

        it("holds from every start", () => {
            const planned_on: Config = { ...sample, overrides: { ...sample.overrides, terminal_swing_count: 1 } };
            // 400 packs a window cycle of 480 ticks: 50 a second for each of the five copies
            const dependence = startDependenceOf(planned_on, EGG_LOOP_WINDOWS, 480, 400, true, quiet);
            expect(dependence.starts.map(start => [start.id, start.output_items_per_window_cycle])).toEqual(CLOCK_STARTS.map(start => [start.id, 400]));
            expect(dependence.verdict).toBe("stable");
        });
    });
});
