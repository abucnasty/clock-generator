import { rateDecimal } from "../../config/setpoint-rate";
import path from "path";
import {beforeEach, describe, expect, test} from "vitest";
import { type ClockAlternative, outputCapacityPerSecond } from "../alternatives/alternatives-types";
import {disturbanceTrialVerdictOf} from "../trial/trial";
import { clocksOfTasks, quiet } from "../generate-blueprint-test-helpers";
import { planClockAlternatives, runClockAlternativeTask } from "../alternatives/alternatives-plan";
import { combineClockAlternativeRuns, eachRun } from "../search";
import { once } from "../../../tests/crafting/once";
import {loadConfigFromFile} from "../../config/loader";
import type {Config} from "../../config/schema";

// the clock the generator selects for the build (record job config-IRON_PLATE_80_CAR_CHEST) is pinned there. swings-2 (144 ticks) was the selected clock before the observed windows were searched past a stable clock; its
// recording stays. The pin of each
// recorded clock (hash, window cycle, verdict, selection), and that the generator still makes it, is checked against the record
// (tests/game/builds/clock-controls.test.ts), with the game's run against the verdict and the holds of the alternative

// the car's Sidecar export as the web app pasted it, at the export's suggested target: the
// furnaces' ceiling, 80.78015625, floored to 80.780/s (U11)
describe("the car paste at 80.78/s", () => {
    let paste_config: Config;
    let paste: ClockAlternative[];
    let paste_plan: ReturnType<typeof planClockAlternatives>;
    // the same build with 5 output swings forced: the generator makes no other clock at that count
    let forced: ClockAlternative[];
    beforeEach(once(async () => {
        paste_config = await loadConfigFromFile(path.join(__dirname, "..", "fixtures", "car-paste-80.78.json"));
        // with the other two stable clocks of the build, of 2 and 1 output swings
        paste_plan = planClockAlternatives(paste_config, {logger: quiet});
        paste = [...eachRun([paste_plan.primary, ...["swings-2", "swings-1"].map(id => runClockAlternativeTask(paste_config, paste_plan.context, id, {logger: quiet}))])]
            .flatMap(run => run.alternatives);
        forced = clocksOfTasks({...paste_config, overrides: {...paste_config.overrides, terminal_swing_count: 5}});
    }));

    // 5 swings is 356.524 ticks: no subtick clock (a scale above 1000), so its blueprint counts 356 ticks and takes 416
    // plates of them
    test("lists the clock of 356.524 ticks as the clock rounded to 356 it is, at its own rate, and offers it only where 5 swings are forced", () => {
        const five = forced.find(alternative => alternative.maker === "planned-belt-slack")!;
        expect(five.result.simulation_duration.ticks).toBeCloseTo(356.524, 3);
        expect(five.result.subtick).toBeUndefined();
        // 0.15% fast: more than the 0.1% a rounded clock may run, so it is not tried on its own window cycle
        expect(five.label).toMatch(/\(rounded to 356 ticks, 0\.15% fast\)$/);
        expect(five.assessment.items_per_second).toBeCloseTo(416 * 60 / 356, 6);
        expect(five.rounded).toMatchObject({window_cycle_ticks: 356, tried_on_its_window_cycle: false});
        expect(five.ranking).toMatchObject({meets_target_rate: false, recovery_untried: false});
        expect(five.ranking.runs_fast).toBeUndefined();
        expect(forced.filter(alternative => alternative.maker.startsWith("planned-belt-slack"))).toHaveLength(1);
        expect(paste_plan.tasks.map(task => task.id)).not.toContain("swings-5");
    });

    // the batched clock's 285.19 ticks have a subtick clock, so it is listed as that alone: rounded down to 285 ticks it
    // would run 0.08% fast, but above the furnaces' 80.78015625/s, which a rounded clock may not
    test("lists the batched clock as its subtick clock alone, whose rounding would run above what the furnaces make", () => {
        expect(paste.find(alternative => alternative.maker === "planned-belt-slack")).toBeUndefined();
        const subtick = paste.find(alternative => alternative.maker === "planned-belt-slack-subtick")!;
        expect(subtick.rounded).toBeUndefined();
        expect(Math.floor(subtick.result.simulation_duration.ticks)).toBe(285);
        const rounded_rate = subtick.result.stability_check.expected_output_items * 60 / 285 * (paste_config.setpoint.copies ?? 1);
        expect(rounded_rate / rateDecimal(paste_config.setpoint.items_per_second) - 1).toBeLessThan(0.001);
        expect(rounded_rate).toBeGreaterThan(outputCapacityPerSecond(paste_config));
    });

    test("says why the recovery of a clock of 356.524 ticks cannot be tried, and the selected clock meets the target rate", () => {
        const five = forced.find(alternative => alternative.maker === "planned-belt-slack")!;
        expect(disturbanceTrialVerdictOf(paste_config, five.result, quiet)).toEqual({
            disturbance_trial: null,
            disturbance_trial_not_tried: "A clock of 356.524 ticks does not repeat in whole ticks, so its output cannot be counted by the window cycle",
        });
        expect(paste.map(alternative => [alternative.maker, alternative.verdict])).toEqual([["planned-belt-slack-subtick", "stable"], ["swings-2-subtick", "stable"], ["swings-1-subtick", "stable"]]);
        const selected = paste[combineClockAlternativeRuns([{signature: "", alternatives: paste}], it => it.ranking).selected_index];
        expect(selected.maker).toBe("planned-belt-slack-subtick");
        expect(selected.assessment.items_per_second).toBeCloseTo(80.78, 6);
        expect(selected.assessment.disturbance_trial).not.toBeNull();
    });
});
