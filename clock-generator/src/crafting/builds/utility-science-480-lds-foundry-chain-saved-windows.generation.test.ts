import { describe, it, expect, beforeAll } from "vitest";
import { loadConfigFromFile } from "../../config/loader";
import { config_paths } from "../../config/config-paths";
import { withPlanningPeriod, type PlanningConfig } from "../../config/planning-period";
import { clockFromWindows } from "../plan/unclocked-run";
import { clockVerdictOf } from "../assessment";
import { type BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { type SerializableClockWindows } from "../clock/clock";
import { disturbanceTrialOf } from "../trial/trial-long-run";
import { verdictOf } from "../trial/disturbance-trial";
import { quiet } from "../generate-blueprint-test-helpers";

// the utility science 480 build has a coal inserter that moves 15/8 hands a cycle, which stretches the window cycle of every clock made from
// the plan to eight cycles (1,344 ticks); no clock for it is stable at 480 a second. With the coal out of the window cycle (a
// setting since retired) it was two cycles (336 ticks), the coal inserter staying clocked. The observed-windows search found a
// clock for that window cycle: these are its windows, saved, and judged here as the generator judges its own,
// on the planner's period of two cycles, which the plan no longer chooses itself.
const COAL_OUT_OF_WINDOW_CYCLE_WINDOWS: Record<string, string> = {
    "inserter:3": "1-35,57-91,113-147,169-203,225-259,281-315",
    "inserter:4": "1-35,57-91,113-147,169-203,225-259,281-315",
    "inserter:9": "1-35,57-91,113-147,169-203,225-259,281-315",
    "inserter:13": "1-35,57-91,113-147,169-203,225-259,281-315",
    "inserter:18": "1-35,57-91,113-147,169-203,225-259,281-315",
    "inserter:21": "1-35,57-91,113-147,169-203,225-259,281-315",
    "inserter:24": "1-35,57-91,113-147,169-203,225-259,281-315",
    "inserter:27": "1-35,57-91,113-147,169-203,225-259,281-315",
    "inserter:1": "111-140,271-289",
    "inserter:10": "0-26,117-127,212-246,317-335",
    "inserter:11": "0-34,213-247,323-335",
    "inserter:12": "0-25,116-126,211-245,316-335",
    "inserter:14": "116-145,276-294",
    "inserter:15": "115-144,275-293",
    "inserter:16": "109-138,269-287",
    "inserter:17": "108-137,268-286",
    "inserter:19": "0-24,115-125,210-244,315-333,335-335",
    "inserter:2": "110-139,270-288",
    "inserter:20": "0-23,114-124,209-243,314-332,335-335",
    "inserter:22": "109-119,209-219,309-319",
    "inserter:23": "108-118,208-218,308-318",
    "inserter:25": "24-27,136-139,248-251",
    "inserter:26": "23-26,135-138,247-250",
    "inserter:28": "114-143,274-292",
    "inserter:29": "113-142,273-291",
    "inserter:5": "111-121,211-221,311-321",
    "inserter:6": "110-120,210-220,310-320",
    "inserter:7": "0-6,116-126,216-231,316-326,335-335",
    "inserter:8": "0-5,115-125,215-230,315-325,335-335",
};

const WINDOW_CYCLE = 336;

/** "1-35,57-91" as windows */
const windowsOf = (text: string) => text.split(",").map(range => {
    const [start, end] = range.split("-").map(Number);
    return { start, end };
});

describe("a saved clock for a shorter period, on the utility science 480 sample", () => {
    let config: PlanningConfig;
    let result: BlueprintGenerationResult;
    const windows: SerializableClockWindows = Object.fromEntries(Object.entries(COAL_OUT_OF_WINDOW_CYCLE_WINDOWS).map(([id, text]) => [id, windowsOf(text)]));

    beforeAll(async () => {
        const sample = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN);
        // the period the clock was planned on, two cycles, set on the planner's copy; the output swings each output cycle are those of the clock
        config = withPlanningPeriod({ ...sample, overrides: { ...sample.overrides, terminal_swing_count: 3 } }, 2);
        result = clockFromWindows(config, windows, WINDOW_CYCLE, quiet);
    });

    it("holds the target, from every start phase and over the long run, in a period of 336 ticks", () => {
        expect(result.simulation_duration.ticks).toBe(WINDOW_CYCLE);
        const as_built = result.stability_check.as_built!;
        expect(as_built.holds).toBe(true);
        expect(as_built.actual_output_items).toBe(result.stability_check.expected_output_items);
        expect(result.stability_check.expected_output_items).toBe(768);
        // 768 items in 336 ticks over all the copies is the target rate, 480 a second
        const per_second = result.stability_check.expected_output_items * 60 / WINDOW_CYCLE * (config.setpoint.copies ?? 1);
        expect(config.setpoint.items_per_second).toBe(480);
        expect(per_second).toBeCloseTo(480, 6);
    });

    it("gets back from the coal loss whose bins read 792 and 744: every window cycle on the clock holds 768", () => {
        const report = disturbanceTrialOf(config, result.clock_windows, WINDOW_CYCLE, result.stability_check.expected_output_items, quiet);
        const coal = report.losses.find(outcome => outcome.loss.kind === "supply" && outcome.loss.item.name === "coal" && outcome.loss.item.quality === "normal")!;
        // The bins start at the tick the coal is back, which is not where the clock counts 1: a hand drops on one side of a
        // bin's edge or the other. The takers of one machine take in the order the game serves them (docs/simulator.md),
        // which sets the cut and the share of each bin: the bins were 764/772, then 784/752 with the cut at 168.
        const counted = coal.trials.filter(trial => trial.ends_in_on_the_clock !== undefined);
        expect(counted).toHaveLength(1);
        expect(counted[0]).toMatchObject({cut_at: 84, restore_at: 130, loss_ticks: 718, proven: true, recovers: true,
            recovered_after_bins: 10, ends_in: [792, 744, 792, 744], ends_in_on_the_clock: [768, 768, 768, 768]});
        expect(coal.recovers).toBe(true);
        const disturbance_trial = verdictOf(report);
        expect(disturbance_trial).toEqual({survives: true, broken_by: [], recovered_after_window_cycles: 12, recovered_after_ticks: 4032});
        const verdict = clockVerdictOf({ holds: true, disturbance_trial, items_per_second: 480, wake_ups_per_minute: null, start_dependence: null });
        expect(verdict).toBe("stable");
    });
});
