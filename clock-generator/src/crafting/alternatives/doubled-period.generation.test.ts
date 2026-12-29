import { expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { wagonOfTwoItems } from "../../test-data/wagon-of-two-items";
import { generateQuietClockAlternatives } from "./alternatives";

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

// before any shortening this clock ties with the one on the plan's own period, which is selected and then has 3.701 wakeups a minute
it("selects the clock on twice the period where it ties before the shortening and has fewer wakeups after it", () => {
    const { alternatives, selected_index } = generateQuietClockAlternatives(wagonOfTwoItems());
    const selected = alternatives[selected_index];
    expect(selected).toMatchObject({ id: "takt_batches_observed_swings_1_lcm_2", maker: "doubled-period", verdict: "stable" });
    expect(selected.assessment.wake_ups_per_minute).toBeCloseTo(1.924, 3);
    expect(selected.assessment.items_per_second).toBeCloseTo(1, 9);
    // the checks after this one plan the build on the period it was made for
    expect(selected.result).toMatchObject({ simulation_duration: { ticks: 1920 }, secondary_planning: { source: "doubled-period", effective_lcm: 2 } });
    expect(selected.label).toContain("twice the period");
    expect(selected.description).toContain("on twice the period that the hands need");
    expect(selected.description).toContain("shortened the enable windows of two clocks with equal wakeups");
    expect(alternatives.map(it => [it.id, it.assessment.wake_ups_per_minute?.toFixed(3)])).toEqual([
        ["takt_batches_observed", "3.701"], ["time_division_windows", "11.102"],
        ["takt_batches_observed_swings_2", undefined], ["takt_batches_observed_swings_1_lcm_2", "1.924"]]);
});
