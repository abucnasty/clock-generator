import {afterEach, beforeAll, describe, expect, it, vi} from "vitest";
import {config_paths} from "../../../config/config-paths";
import { test_config_paths } from "../../../../tests/configs/paths";
import {loadConfigFromFile} from "../../../config/loader";
import {withEveryLaneEnd} from "../../../entities/traits/lane-ends";
import type {Config} from "../../../config";
import {generateClockForConfig} from "../../generate/generate-clock";
import { generateClockAlternatives } from "../../alternatives/alternatives";
import type { VerificationAssessment } from "../../alternatives/alternatives-definitions";
import { planClockAlternatives, runClockAlternativeTask } from "../../alternatives/alternatives-plan";
import { runAlternativeOf } from "../../alternatives/alternatives-run-one";
import {plannedFractionally, quiet} from "../../generate-blueprint-test-helpers";
import * as trial from "../../trial/trial";

const options = {logger: quiet, verify_as_built: false, fuel_consumption_view: false, factorio_states: false, modulo_blueprint: false};
const signature = trial.clockVerificationSignature;
let config: Config;
let result: ReturnType<typeof generateClockForConfig>;
beforeAll(async () => {
    config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
    result = generateClockForConfig(config, options);
});
afterEach(() => vi.restoreAllMocks());

describe("candidate verification identity", () => {
    it("ignores object insertion order, preserves inputs, and shares clocks reached through fractional planning", () => {
        const before = JSON.stringify({config, result});
        const reordered = {...result, clock_windows: Object.fromEntries(Object.entries(result.clock_windows).reverse())};
        expect(signature(config, reordered)).toBe(signature(config, result));
        expect(signature(config, plannedFractionally(config, reordered))).toBe(signature(config, result));
        expect(JSON.stringify({config, result})).toBe(before);
    });

    it.each(["supply", "speed", "geometry", "seed", "entity order", "start checks"])("keeps %s differences separate", difference => {
        const changed = difference === "supply" ? withEveryLaneEnd(structuredClone(config), "infinite") : structuredClone(config);
        if (difference === "speed") changed.belts[0].type = "express-transport-belt";
        if (difference === "geometry" && changed.inserters[0].source.type === "belt") {
            changed.inserters[0].source.pickup_length = 0.5;
            changed.inserters[0].source.pickup_layout = "side-entrance";
        }
        if (difference === "seed") changed.overrides = {...changed.overrides, kick_start_items: 17};
        if (difference === "entity order") changed.inserters.reverse();
        if (difference === "start checks") changed.overrides = {...changed.overrides, check_start_dependence: true};
        expect(signature(changed, result)).not.toBe(signature(config, result));
    });

    it("keeps timing, expected output, own clocks and failing witnesses separate", () => {
        const original = signature(config, result);
        expect(signature(config, {...result, clock_windows: {...result.clock_windows,
            "inserter:1": [{start: 0, end: 1}]}})).not.toBe(original);
        expect(signature(config, {...result, stability_check: {...result.stability_check,
            expected_output_items: result.stability_check.expected_output_items + 1}})).not.toBe(original);
        expect(signature(config, {...result, unplanned_inserter_clocks: {"inserter:1": {
            kind: "fuel", modulus: 19, own_clock: true, window: {start: 0, end: 1}}}})).not.toBe(original);
        expect(signature(config, {...result, stability_check: {...result.stability_check,
            as_built: {holds: false, actual_output_items: 0, start_phases_checked: 2, failed_start_offset: 17}}})).not.toBe(original);
        const check = {holds: false, actual_output_items: 0, start_phases_checked: 1};
        expect(signature(config, {...result, stability_check: {...result.stability_check,
            as_built: {...check, failed_pickup_phases: {"inserter:1": [0, 4]}}}}))
            .not.toBe(signature(config, {...result, stability_check: {...result.stability_check,
                as_built: {...check, failed_pickup_phases: {"inserter:1": [4, 0]}}}}));
    });

    it("leaves out the output reason, which is read off the same long run as the rest of the check", () => {
        const check = {holds: false, actual_output_items: 288, start_phases_checked: 1, long_run_proven: true, failed_start_offset: 0};
        const without = signature(config, {...result, stability_check: {...result.stability_check, as_built: check}});
        const reason = {code: "oscillation" as const, data: {expected: 288, window_cycles_per_bin: 1, tolerance: 16, bins: 2, made: [432, 144],
            proven: true, repeat_window_cycles: 2}};
        expect(signature(config, {...result, stability_check: {...result.stability_check, as_built: {...check, output_reason: reason}}})).toBe(without);
    });

    it("keeps Prism-only part-hand wait counts off serialized as_built counters and clockVerificationSignature", () => {
        const primary = planClockAlternatives(config, { logger: quiet }).primary!;
        const verified = primary.alternatives[0].result;
        const counters = verified.stability_check.as_built?.counters;
        expect(counters).toBeDefined();
        expect(counters!.inserters.length).toBeGreaterThan(0);
        for (const inserter of counters!.inserters) {
            expect(Object.keys(inserter)).not.toContain("part_hand_wait_ticks_per_minute");
        }
        expect(primary.signature).not.toContain("part_hand_wait_ticks_per_minute");
        expect(signature(config, verified)).not.toContain("part_hand_wait_ticks_per_minute");
    });

    it("does not equate fractional AUTO fuel controls with whole-swing controls", async () => {
        const fuel = await loadConfigFromFile(test_config_paths.BIOCHAMBER_FUEL);
        const built = generateClockForConfig(fuel, options);
        expect(Object.values(built.unplanned_inserter_clocks ?? {}).some(clock => clock.own_clock)).toBe(true);
        const fractional = plannedFractionally(fuel, built);
        // the same cycle, so that only planning it with fractional swings parts the two
        expect(fractional.output_cycle_plan.total_duration.ticks).toBe(built.output_cycle_plan.total_duration.ticks);
        expect(signature(fuel, fractional)).not.toBe(signature(fuel, built));
        const fractional_count = {...plannedFractionally(config, result), used_terminal_swing_count: 1.5};
        expect(signature(config, fractional_count)).not.toBe(signature(config, {...result, used_terminal_swing_count: 1.5}));
    });
});

describe("request-local duplicate verification", () => {
    it("shares requested sampled-start assessments along with recovery", async () => {
        const sample = await loadConfigFromFile(config_paths.PROCESSING_UNIT_15_CHEST_FED);
        const with_starts = {...sample, overrides: {...sample.overrides, check_start_dependence: true}};
        const starts = vi.spyOn(trial, "startDependenceVerdictOf");
        const generated = generateClockAlternatives(with_starts, {logger: quiet});
        const keys = starts.mock.calls.map(([config, result]) => signature(config, result));
        expect(keys.length).toBeGreaterThan(1);
        expect(new Set(keys).size).toBe(keys.length);
        expect(generated.alternatives.every(clock => clock.assessment.start_dependence !== null)).toBe(true);
        // a second evaluation of the same clock with a shared verification cache reuses both recovery and sampled-start results
        starts.mockClear();
        const recovery = vi.spyOn(trial, "disturbanceTrialVerdictOf");
        const cache = new Map<string, VerificationAssessment>();
        const target = generated.alternatives[generated.selected_index];
        const definition = { id: "duplicate-check", label: target.label, description: "", strategy: "time_study_windows" as const, run: () => target.result };
        const first = runAlternativeOf(definition, with_starts, quiet, undefined, undefined, cache)!;
        const second = runAlternativeOf(definition, with_starts, quiet, undefined, undefined, cache)!;
        expect(starts).toHaveBeenCalledTimes(1);
        expect(recovery).toHaveBeenCalledTimes(1);
        expect(second.alternatives[0].assessment.start_dependence).toEqual(first.alternatives[0].assessment.start_dependence);
    });
    it("lets the worker API skip recovery of a matching primary without changing its completed assessment", async () => {
        const sample = await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);
        const plan = planClockAlternatives(sample, {logger: quiet});
        const recovery = vi.spyOn(trial, "disturbanceTrialVerdictOf");
        // the plan leaves the fractional task out here, as one that makes the primary clock again: made anyway, it is that duplicate
        const duplicate = runClockAlternativeTask(sample, {...plan.context, fractional_is_primary: undefined}, "fractional", {logger: quiet}, [plan.primary!.signature]);
        // it lists nothing, says its own check holds, and still carries the clocks it made as parts of the per-branch clock
        expect({...duplicate, parts: undefined}).toEqual({signature: plan.primary!.signature, alternatives: [], merged_away: {holds: true}, parts: undefined});
        // its run tries the clocks it chooses its windows between (generate-clock.ts), the primary's among them on this
        // build; the assessment of the duplicate is what it skips, so it tries fewer than the same task not told of the primary
        const skipping = recovery.mock.calls.length;
        recovery.mockClear();
        runClockAlternativeTask(sample, {...plan.context, fractional_is_primary: undefined}, "fractional", {logger: quiet}, []);
        expect(skipping).toBeLessThan(recovery.mock.calls.length);
        expect(plan.primary!.alternatives[0].assessment.disturbance_trial).not.toBeNull();
    });
});
