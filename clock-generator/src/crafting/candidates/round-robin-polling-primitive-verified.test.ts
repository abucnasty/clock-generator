import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadConfigFromFile } from "../../config/loader";
import { config_paths } from "../../config/config-paths";
import type { Config } from "../../config";
import { Duration } from "../../data-types";
import { fraction } from "../../data-types/fraction";
import type { ClockAssessment } from "../assessment";
import * as planning from "../plan/unclocked-run";
import * as trial from "../trial/trial";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { OutputCyclePlan } from "../sequence/cycle/output-cycle";
import { TargetProductionRate } from "../generate/target-production-rate";
import { CLOCK_STARTS } from "../trial/start-dependence";
import { canonicalVerificationJson } from "../search/verification/verification-signature";
import { verificationPlanningConfigOf, verificationTerminalCountOf } from "./round-robin-polling-primitive-policy";
import * as grouped from "./round-robin-polling";
import { verifiedPrimitiveRoundRobinPollingClock } from "./round-robin-polling-primitive-verified";
import * as unclockedRunBuild from "../plan/unclocked-run-build";
import * as unclockedRunTypes from "../plan/unclocked-run-types";
import * as roundRobinPollingPlan from "./round-robin-polling-plan";

const quiet = { log() {}, warn() {}, error() {}, debug() {} };
const recovered = { survives: true, broken_by: [], recovered_after_window_cycles: 0 };

describe("verified primitive adapter orchestration (verification outcomes are explicit test doubles)", () => {
    let config: Config;
    let made: unclockedRunBuild.UnclockedRun;
    beforeAll(async () => {
        const control = await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED);
        config = { ...control, overrides: undefined, inserters: control.inserters.map(inserter => ({ ...inserter, overrides: undefined })) };
    });
    afterEach(() => vi.restoreAllMocks());

    function arrange(input = config) {
        const registry = createEntityRegistryFromConfig(input);
        const cycle = OutputCyclePlan.create(TargetProductionRate.fromConfig(input.setpoint), registry, input, fraction(1), input.overrides);
        made = { logger: quiet, config: input, run: { output_cycle_plan: cycle, swing_counts: cycle.entity_transfer_map,
            duration: Duration.ofTicks(40), recipe_lcm: 1, entity_registry: registry } } as unknown as unclockedRunBuild.UnclockedRun;
        const plan = vi.spyOn(unclockedRunBuild, "unclockedRun").mockImplementation(derived => { made.config = derived; return made; });
        const margins = vi.spyOn(grouped, "holdsWithMargin").mockReturnValue(null);
        vi.spyOn(planning, "withRoomForRandomAmounts").mockImplementation((_made, windows) => ({ windows }));
        const finish = vi.spyOn(grouped, "finishedClock").mockImplementation((_made, windows, _turns, _options, left_open, room) => {
            const clocks = Object.fromEntries([...windows].map(([id, ranges]) => [id, ranges.map(range => ({ start: range.start_inclusive, end: range.end_inclusive }))]));
            clocks["inserter:9"] = [{ start: 0, end: 4 }];
            return { used_terminal_swing_count: 2, used_lcm: 1, simulation_duration: Duration.ofTicks(40),
                output_cycle_plan: cycle, serializable_transfer_plan: {}, clock_windows: clocks,
                unplanned_inserter_clocks: { "inserter:9": { kind: "by-product", modulus: 40, own_clock: false, window: { start: 0, end: 4 } } },
                stability_check: { holds: true, actual_output_items: 32, expected_output_items: 32,
                    as_built: { holds: true, start_phases_checked: 12, long_run_proven: false, wake_ups: { wake_ups_per_minute: 10 } } },
                always_on_reasons: Object.fromEntries(left_open), random_margins: room?.random_margins,
            } as unknown as unclockedRunTypes.BlueprintGenerationResult;
        });
        const recovery = vi.spyOn(trial, "disturbanceTrialVerdictOf").mockReturnValue({ disturbance_trial: recovered });
        const starts = vi.spyOn(trial, "startDependenceVerdictOf").mockReturnValue({ verdict: "stable", expected_output_items: 32,
            starts: CLOCK_STARTS.map(start => ({ id: start.id, reaches_target: true })) } as ClockAssessment["start_dependence"]);
        const signature = vi.spyOn(trial, "clockVerificationSignature").mockImplementation((on, result) => canonicalVerificationJson({
            on: verificationPlanningConfigOf(on, result), windows: result.clock_windows }));
        return { plan, margins, finish, recovery, starts, signature };
    }

    it("keeps AUTO input immutable, derives one real planning context and retains every actual control", () => {
        const spies = arrange();
        const before = JSON.stringify(config);
        const result = verifiedPrimitiveRoundRobinPollingClock(config, { verify_as_built: true, logger: quiet }, 602);
        expect(result.clock?.primitive_round_robin_polling).toMatchObject({ strategy: "primitive-grouped", terminal_swing_count: 1,
            requested_terminal_swing_count: 602, grouped_cycles: 1, options: { share_windows: false } });
        expect(result.clock?.used_terminal_swing_count).toBe(2);
        expect(result.report.outcome).toBe("accepted");
        expect(spies.plan).toHaveBeenCalledOnce();
        expect(spies.plan.mock.calls[0][0].overrides).toEqual({ terminal_swing_count: 1, lcm: 1 });
        expect(JSON.stringify(config)).toBe(before);
        for (const call of spies.margins.mock.calls) {
            expect(call[1].has("inserter:9")).toBe(false); // computed overlay is composed by runClockOnBuild
            expect(call[1].has("inserter:11")).toBe(true); // mixed ingredients share one real arm
            expect(call[1].get("inserter:11")!.reduce((n, range) => n + range.end_inclusive - range.start_inclusive + 1, 0)).toBe(28);
        }
        expect(result.clock?.clock_windows["inserter:9"]).toEqual([{ start: 0, end: 4 }]);
        expect(Object.keys(result.clock!.clock_windows)).toHaveLength(12);
        expect(spies.recovery.mock.calls.every(call => call[4] === "throw")).toBe(true);
        expect(spies.starts).not.toHaveBeenCalled();
    });

    const hand_limit = { inserter: "inserter:2", machine: "machine:3", hands_required: 5, hands_fit: 3 };
    it.each([
        ["the same hand limit", new roundRobinPollingPlan.RoundRobinPollingHandLimitError({ ...hand_limit }), hand_limit],
        ["a different hand limit", new roundRobinPollingPlan.RoundRobinPollingHandLimitError({ ...hand_limit, hands_fit: 4 }), undefined],
        ["another construction refusal", new roundRobinPollingPlan.RoundRobinPollingNotApplicable("no control disposition"), undefined],
    ] as const)("checks attribution when some separate ways have %s", (_name, other, expected) => {
        const refusal = new roundRobinPollingPlan.RoundRobinPollingHandLimitError(hand_limit);
        vi.spyOn(roundRobinPollingPlan, "roundRobinPollingPlan").mockImplementation((_registry, _transfers, _lcm, _ticks, options) => {
            if (options?.share_windows) throw new roundRobinPollingPlan.RoundRobinPollingNotApplicable("no shared windows");
            throw options?.feeder_offset === 1 ? other : refusal;
        });

        const result = verifiedPrimitiveRoundRobinPollingClock(config, { verify_as_built: true, logger: quiet }, 602);
        expect(result.clock).toBeNull();
        expect(result.hand_limit).toEqual(expected);
        expect(result.report.reason).toContain(refusal.message);
        expect(result.report.reason).toContain(other.message);
        expect(result.report.reason).not.toContain("no shared windows");
    });

    it.each([false, null, "incomplete"] as const)("declines unsuccessful/unknown recovery %s rather than calling it stable", outcome => {
        const spies = arrange();
        spies.recovery.mockReturnValue({ disturbance_trial: outcome === null ? null : { ...recovered,
            survives: outcome !== false, ...(outcome === "incomplete" ? { not_tried: ["input"] } : {}) } });
        const result = verifiedPrimitiveRoundRobinPollingClock(config, { verify_as_built: true, logger: quiet }, 602);
        expect(result.clock).toBeNull();
        expect(result.hand_limit).toBeUndefined();
        expect(result.report.attempts.every(attempt => attempt.stage === "recovery")).toBe(true);
    });

    it.each([null, "failed", "missing"] as const)("requires all explicitly requested starts: %s", outcome => {
        const input = { ...config, overrides: { check_start_dependence: true } };
        const spies = arrange(input);
        spies.starts.mockReturnValue(outcome === null ? null : { verdict: outcome === "failed" ? "start-dependent" : "stable", expected_output_items: 32,
            starts: CLOCK_STARTS.slice(outcome === "missing" ? 1 : 0).map(start => ({ id: start.id, reaches_target: outcome !== "failed" })) } as ClockAssessment["start_dependence"]);
        expect(verifiedPrimitiveRoundRobinPollingClock(input, { verify_as_built: true, logger: quiet }, 602).clock).toBeNull();
        expect(spies.starts.mock.calls.every(call => call[5] === "throw")).toBe(true);
    });

    it("does not convert unexpected verification errors into a declined candidate", () => {
        const spies = arrange();
        const cancelled = new Error("cancelled by caller");
        spies.recovery.mockImplementation(() => { throw cancelled; });
        expect(() => verifiedPrimitiveRoundRobinPollingClock(config, { verify_as_built: true, logger: quiet }, 602)).toThrow(cancelled);
    });

    it("rejects changed blueprint controls instead of blessing planning-history windows", () => {
        const spies = arrange();
        const normal = spies.finish.getMockImplementation()!;
        spies.finish.mockImplementation((...args) => { const result = normal(...args); delete result.clock_windows["inserter:9"]; return result; });
        expect(() => verifiedPrimitiveRoundRobinPollingClock(config, { verify_as_built: true, logger: quiet }, 602)).toThrow("primitive blueprint controls changed");
    });
});

describe("derived verification count is additive", () => {
    it("uses the new planner unit and cycles while preserving the old aggregate and caller config", () => {
        const config = { overrides: { check_start_dependence: true } } as Config;
        const result = { used_terminal_swing_count: 2, primitive_round_robin_polling: { terminal_swing_count: 1, grouped_cycles: 1 } } as unclockedRunTypes.BlueprintGenerationResult;
        expect(verificationTerminalCountOf(result)).toBe(1);
        expect(verificationPlanningConfigOf(config, result).overrides).toEqual({ check_start_dependence: true, terminal_swing_count: 1, lcm: 1 });
        expect(result.used_terminal_swing_count).toBe(2);
        expect(config.overrides).toEqual({ check_start_dependence: true });
        expect(verificationTerminalCountOf({ used_terminal_swing_count: 604 })).toBe(604);
    });
});
