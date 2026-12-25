import { planningPeriodOf } from "../../config/planning-period";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadConfigFromFile } from "../../config/loader";
import { config_paths } from "../../config/config-paths";
import type { Config } from "../../config";
import { fraction } from "../../data-types/fraction";
import { runClockAlternativeTask } from "../alternatives/alternatives-plan";
import * as generation from "./generate-clock";
import { SecondaryPlanningInvariantError, secondaryPlanningCountOf, verificationPlanningConfigOf, verificationTerminalCountOf, withSecondaryPlanningProvenance } from "../candidates/round-robin-polling-primitive-policy";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { OutputCyclePlan, plannedTerminalSwingCount } from "../sequence/cycle/output-cycle";
import { TargetProductionRate } from "./target-production-rate";
import * as trial from "../trial/trial";

const quiet = { log() {}, warn() {}, error() {}, debug() {} };
const options = { logger: quiet, verify_as_built: true, factorio_states: false, fuel_consumption_view: false, modulo_blueprint: false };
const policy = { source: "primitive-primary" as const, terminal_swing_count: 1 };

describe("count-only secondary planning provenance", () => {
    let config: Config;
    let base: BlueprintGenerationResult;

    beforeAll(async () => {
        config = await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT);
        base = generation.generateClockForConfig(config, options);
    });

    afterEach(() => vi.restoreAllMocks());

    it("keeps the count-only policy serializable and ignores stale policy when the caller opted out", () => {
        const context = { secondary_planning: policy };
        const untouched = structuredClone(config);
        expect(JSON.parse(JSON.stringify(context))).toEqual(context);
        expect(structuredClone(context)).toEqual(context);
        expect(secondaryPlanningCountOf(config, context)).toEqual(policy);

        const explicit_count = { ...config, overrides: { ...config.overrides, terminal_swing_count: 2 } };
        const explicit_lcm = { ...config, overrides: { ...config.overrides, lcm: 3 } };
        const destroyed = { ...config, setpoint: { ...config.setpoint, counts: "destroyed" as const } };
        for (const opted_out of [explicit_count, explicit_lcm, destroyed]) {
            expect(secondaryPlanningCountOf(opted_out, context)).toBeUndefined();
        }
        expect(config).toEqual(untouched);
    });

    it("types invalid secondary provenance and malformed derived context as invariants", () => {
        const missing_plan = { ...base, output_cycle_plan: {} as BlueprintGenerationResult["output_cycle_plan"] };
        const bad_lcm = { ...base, used_lcm: Number.NaN };
        const borrowed = { ...base, primitive_round_robin_polling: { strategy: "primitive-grouped" as const,
            trigger: "initial-period-limit" as const, requested_terminal_swing_count: 602, terminal_swing_count: 1,
            grouped_cycles: 1, construction_key: "primary", loop_refinement: false as const,
            options: { share_windows: false as const, feeder_offset: 1, surplus_guard: false } } };
        for (const invalid of [missing_plan, bad_lcm, borrowed]) {
            expect(() => withSecondaryPlanningProvenance(invalid)).toThrow(SecondaryPlanningInvariantError);
        }
        expect(() => secondaryPlanningCountOf(config, { secondary_planning: { source: "primitive-primary", terminal_swing_count: 0 } }))
            .toThrow(SecondaryPlanningInvariantError);
    });

    it("propagates a missing actual plan through the public task boundary instead of reporting an ordinary refusal", () => {
        const context = { secondary_planning: policy, swings: 1, planned_swings: 1, primary_stable: true, window_cycle_ticks: 40 };
        const malformed = { ...base, output_cycle_plan: {} as BlueprintGenerationResult["output_cycle_plan"] };
        vi.spyOn(generation, "generateClockWithSwingBackoff").mockReturnValue(malformed);
        const notMade = vi.fn();

        expect(() => runClockAlternativeTask(config, context, "fractional", { ...options, onNotMade: notMade }))
            .toThrow(SecondaryPlanningInvariantError);
        expect(notMade).not.toHaveBeenCalled();
    });

    it("applies the derived count to default alternatives while preserving the fractional toggle", () => {
        const untouched = structuredClone(config);
        const context = { secondary_planning: policy, swings: 1, planned_swings: 1, primary_stable: true, window_cycle_ticks: 40 };
        const generated = vi.spyOn(generation, "generateClockWithSwingBackoff").mockReturnValue(base);
        vi.spyOn(trial, "disturbanceTrialVerdictOf").mockReturnValue({ disturbance_trial: { survives: true, broken_by: [], recovered_after_window_cycles: 0 } });

        runClockAlternativeTask(config, context, "fractional", options);

        expect(generated).toHaveBeenCalledOnce();
        const [planned, asked] = generated.mock.calls[0];
        expect(planned.overrides?.terminal_swing_count).toBe(1);
        expect(planningPeriodOf(planned)).toBeUndefined();
        expect(asked?.fractional_swings).toBe(true);
        expect(config).toEqual(untouched);
    });

    it("uses each higher family's actual WeakMap plan count and LCM, not the primitive count or aggregate alias", () => {
        const registry = createEntityRegistryFromConfig(config);
        const target = TargetProductionRate.fromConfig(config.setpoint);
        const actualResult = (count: number, legacy_aggregate: number, lcm: number): BlueprintGenerationResult => {
            const plan = OutputCyclePlan.create(target, registry, config, fraction(count), config.overrides ?? {});
            return { ...base, output_cycle_plan: plan, used_terminal_swing_count: legacy_aggregate, used_lcm: lcm,
                primitive_round_robin_polling: undefined, secondary_planning: undefined };
        };
        const two = actualResult(2, 4, 605);
        const four = actualResult(4, 8, 121);
        expect(plannedTerminalSwingCount(two.output_cycle_plan)).toBe(2);

        const untouched = structuredClone(config);
        const context = { secondary_planning: { ...policy, terminal_swing_count: 2 }, swings: 1, planned_swings: 2,
            primary_stable: true, window_cycle_ticks: 40 };
        const generate = vi.spyOn(generation, "generateClockForConfig").mockImplementation(candidate =>
            candidate.overrides?.terminal_swing_count === 4 ? four : two);
        vi.spyOn(trial, "disturbanceTrialVerdictOf").mockReturnValue({ disturbance_trial: { survives: true, broken_by: [], recovered_after_window_cycles: 0 } });

        const two_run = runClockAlternativeTask(config, context, "swings-2", options)!;
        const four_run = runClockAlternativeTask(config, context, "swings-4", options)!;
        expect(generate.mock.calls.map(([candidate]) => candidate.overrides?.terminal_swing_count)).toEqual([2, 4]);

        const secondary_two = two_run.alternatives[0].result;
        const secondary_four = four_run.alternatives[0].result;
        expect(secondary_two.used_terminal_swing_count).toBe(4);
        expect(secondary_two.secondary_planning).toEqual({ source: "primitive-primary", terminal_swing_count: 2, effective_lcm: 605 });
        expect(verificationTerminalCountOf(secondary_two)).toBe(2);
        expect(verificationPlanningConfigOf(config, secondary_two).overrides).toMatchObject({ terminal_swing_count: 2, lcm: 605 });
        expect(secondary_four.secondary_planning).toEqual({ source: "primitive-primary", terminal_swing_count: 4, effective_lcm: 121 });
        expect(secondary_four.primitive_round_robin_polling).toBeUndefined();

        const primitive = { ...two, primitive_round_robin_polling: { strategy: "primitive-grouped" as const, trigger: "initial-period-limit" as const,
            requested_terminal_swing_count: 602, terminal_swing_count: 2, grouped_cycles: 1, construction_key: "primary",
            loop_refinement: false as const, options: { share_windows: false as const, feeder_offset: 1, surplus_guard: false } } };
        expect(verificationTerminalCountOf(primitive)).toBe(2);
        expect(verificationPlanningConfigOf(config, primitive).overrides).toMatchObject({ terminal_swing_count: 2, lcm: 1 });
        expect(verificationPlanningConfigOf(config, secondary_two).overrides?.lcm).not.toBe(1);
        expect(() => withSecondaryPlanningProvenance(primitive)).toThrow(/cannot borrow primitive verification/);
        expect(config).toEqual(untouched);
    });
});
