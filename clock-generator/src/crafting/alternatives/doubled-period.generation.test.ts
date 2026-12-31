import { expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { generateQuietClockAlternatives } from "./alternatives";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

// the wakeups a minute of the clocks that the wagon build had while its plan's own period was twice as long
it.each([
    [1, "takt_batches_observed_swings_1_lcm_24_subtick", 145.058],
    [2, "euclidean_swings_lcm_12_subtick", 1047.362],
    [3, "takt_batches_observed_swings_3_lcm_8_subtick", 1010.503],
])("recommends the clock on twice the period where the user asks for %i output swings", async (terminal_swing_count, id, wake_ups) => {
    const config = await loadConfigFromFile(config_paths.STEEL_PLATE_26_WAGON_CHEST);
    const { alternatives, selected_index } = generateQuietClockAlternatives({ ...config, overrides: { ...config.overrides, terminal_swing_count } });
    const selected = alternatives[selected_index!];
    expect(selected).toMatchObject({ id, verdict: "stable" });
    expect(selected.assessment.wake_ups_per_minute).toBeCloseTo(wake_ups, 3);
});
