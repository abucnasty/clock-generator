import { describe, expect, test } from "vitest";
import { combineClockAlternativeRuns } from "./search";
import { clocksOfTasks, quiet } from "./generate-blueprint-test-helpers";
import { loadConfigFromFile } from "../config/loader";
import { disturbanceTrialOf } from "./trial-long-run";
import { test_config_paths } from "../../tests/configs/paths";

// Clocks of the grouped hands rule are also offered with the windows of the takers that open together made one, as an
// alternative of their own that ranking picks or leaves; every clock says how many deciders it has. The productivity chain
// is generated once, as the record job config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN, which has per-job checks on it too (tests/game/builds/job-checks/samples.ts).

/**
 * The crafting speeds the sample had before it took those of the build (66.0253, 57.8125 and 112.244). On the earlier
 * ones the separate windows of its takers lose the rate (no recovery) and the shared ones keep it; on the build's own the separate
 * ones are stable and are selected.
 */
const EARLIER_SPEEDS: Record<number, number> = { 1: 66.031247377396, 2: 62.437498569489, 3: 112.20000267029 };
const onEarlierSpeeds = async () => {
    const config = await loadConfigFromFile(test_config_paths.MILITARY_SCIENCE_120_COAL_LANE_PER_COPY);
    // from the cold start, which this selection was read from (from the backpressure start takt_batches_observed is selected)
    return { ...config, overrides: { ...config.overrides, judged_start: "cold" },
        machines: config.machines.map(machine => ({ ...machine, crafting_speed: EARLIER_SPEEDS[machine.id] })) };
};

describe("military science: the shared windows keep the rate and recover where the separate ones do not", () => {
    test("on the speeds before the build's own the shared clock is offered with 4 deciders and gets back from the coal loss the separate one does not", async () => {
        // the plan's clock, its shared variant and the other stable clocks of the build, which are those of one output swing
        const config = await onEarlierSpeeds();
        const made = clocksOfTasks(config, ["swings-1"]);
        expect(made.map(it => it.maker)).toEqual(["planned-belt-slack", "planned-belt-slack-shared", "swings-1", "swings-1-per-hand"]);
        expect(made.slice(2).map(it => it.verdict)).toEqual(["stable", "stable"]);
        const selected = made[combineClockAlternativeRuns([{ signature: "", alternatives: made }], it => it.ranking).selected_index];
        // the 16 trials of a generation start at each place of the window cycle from a World of its own and miss the coal loss that
        // the separate windows do not get back from, so they wake fewest of the stable clocks
        expect(selected.id).toBe("round_robin_polling");
        const [separate, shared] = made;
        expect([separate.verdict, separate.deciders]).toEqual(["stable", 5]);
        expect([shared.id, shared.verdict, shared.deciders]).toEqual(["round_robin_polling_shared", "stable", 4]);
        // where the trials of all the places follow one another on one World, the separate windows lose the rate and the shared keep it
        const survives = ({ result }: typeof shared) => disturbanceTrialOf(config, result.clock_windows, result.simulation_duration.ticks,
            result.stability_check.expected_output_items, quiet, { places: [0, 0.25, 0.5, 0.75] }).survives;
        expect(survives(separate)).toBe(false);
        expect(survives(shared)).toBe(true);
        // the strategy says which rule made each: the Round-Robin Polling rule's windows, shared or not
        expect(shared.strategy).toMatchObject({ id: "round_robin_polling", tuning_method: "calculated", routing: { router: "direct" },
            settings: { output_count: { kind: "output_swings", count: shared.result.used_terminal_swing_count }, shared_windows: "shared_enable_windows" },
            output_swings: shared.result.used_terminal_swing_count });
        expect(separate.strategy).toMatchObject({ id: "round_robin_polling", tuning_method: "calculated" });
        expect(separate.strategy.settings.shared_windows).toBeUndefined();
        // signals a minute: one for each window of a decider, shared by the inserters on it, counted where the wake-ups are
        expect(shared.assessment.signals_per_minute).toBeGreaterThan(0);
    });

});
