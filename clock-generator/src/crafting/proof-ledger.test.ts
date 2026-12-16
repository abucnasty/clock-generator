import { afterEach, describe, expect, it, vi } from "vitest";
import { Duration, OpenRange } from "../data-types";
import { automationRow } from "../../tests/configs/automation-row";
import { runAlternativeOf } from "./alternatives";
import * as copies from "./copies-verdict";
import { confirmationCutOf, madeUnderConfirmationCut, type ConfirmationCutEvent } from "./confirmation-cut";
import { needsSampledCounterRecovery, recoveryProofRows, withSampledCounterRecovery, type LossOutcome } from "./disturbance-trial";
import { quiet } from "./generate-blueprint-test-helpers";
import * as planning from "./plan/unclocked-run";
import { rankingOf } from "./rank";
import { primitiveRecoveryRows } from "./round-robin-polling-primitive-policy";
import * as trial from "./trial";

const base = automationRow({ machines: 3, pitch: 9, copies: 1, items_per_second: 80 });
const config = { ...base, overrides: { ...base.overrides, terminal_swing_count: 6, disturbance_trials_on_copies: false } };

const inputs = [1, 73, 145].map(start => ({ start, end: start + 23 }));
const outputs = [0, 36, 72, 108, 144, 180].map(start => ({ start, end: start + 3 }));
const clockWindows = { "inserter:1": inputs, "inserter:3": inputs, "inserter:5": inputs,
    "inserter:2": outputs, "inserter:4": outputs, "inserter:6": outputs };
const asBuiltWindows = new Map(Object.entries(clockWindows).map(([id, windows]) =>
    [id, windows.map(({ start, end }) => OpenRange.from(start, end))]));

const repeatEvidence = {
    first_bin: 0, closing_bin: 3, repeat_ticks: 648, observed_repeats: 1,
    epsilon: 1e-10, margin: null, margin_below: null, margin_above: null, drift_per_repeat: 0,
    ulp_per_repeat: 0, safe_repeats: null, safe_ticks: null, safe_ticks_two_sided: null, safe_ticks_strict: null,
};
const proved = { status: "proved", evidence: repeatEvidence } as const;

function buildClock() {
    const runBuild = planning.runBuild;
    const observation = vi.spyOn(planning, "runBuild").mockImplementation((on, options) => {
        const { observe_repeat_proof, ...rest } = options ?? {};
        const result = runBuild(on, rest);
        if (observe_repeat_proof) result.repeat_proof = proved;
        return result;
    });
    try {
        return trial.clockFromWindows(config, clockWindows, 216, quiet);
    } finally {
        observation.mockRestore();
    }
}

const recovery = {
    part: "recovery", loss: "none", plan_index: 0, status: "sampled", window_cycles: 40,
} as const;

describe("reused_verification_keeps_recovery_rows", () => {
    afterEach(() => vi.restoreAllMocks());

    it.each(["request-local cache", "primitive verification"] as const)("keeps the marked verdict and rows from %s", source => {
        const made = buildClock();
        expect(made.stability_check.as_built?.holds).toBe(true);
        const verdict = withSampledCounterRecovery({ survives: true, broken_by: [], recovered_after_window_cycles: 0 }, true);
        let recoveryTicks = 0;
        const tried = vi.spyOn(trial, "disturbanceTrialVerdictOf").mockImplementation(() => {
            recoveryTicks += 40 * made.simulation_duration.ticks;
            return { disturbance_trial: verdict, recovery_proof_rows: [recovery] };
        });
        const cache: NonNullable<Parameters<typeof runAlternativeOf>[5]> = new Map();
        const list = (result: typeof made, lookup?: typeof cache) => runAlternativeOf({
            id: "proof-test", label: "Test clock", description: "", strategy: "time_study_windows", run: () => result,
        }, config, quiet, undefined, undefined, lookup)!.alternatives[0];
        const fresh = list(made, cache);
        const freshTicks = recoveryTicks;
        const primitive: typeof made = {
            ...made,
            primitive_round_robin_polling: {
                strategy: "primitive-grouped", trigger: "initial-period-limit", requested_terminal_swing_count: 6,
                terminal_swing_count: 6, grouped_cycles: 1, construction_key: "test", loop_refinement: false,
                options: { share_windows: false, feeder_offset: 0, surplus_guard: false },
            },
        };
        const verification = {
            signature: trial.clockVerificationSignature(config, primitive), disturbance_trial: verdict, start_dependence: null,
            [primitiveRecoveryRows]: [recovery],
        };
        primitive.primitive_round_robin_polling!.verification = verification;
        const reused = source === "request-local cache" ? list(made, cache) : list(primitive);
        expect(tried).toHaveBeenCalledOnce();
        expect(recoveryTicks).toBe(freshTicks);
        expect(fresh.assessment.disturbance_trial).toBe(verdict);
        expect(reused.assessment.disturbance_trial).toBe(verdict);
        expect(needsSampledCounterRecovery(reused.assessment.disturbance_trial)).toBe(true);
        expect(fresh.assessment.proof_ledger).toContainEqual({ part: "long_run", ...proved });
        expect(fresh.assessment.proof_ledger).toContainEqual(recovery);
        expect(reused.assessment.proof_ledger).toEqual(fresh.assessment.proof_ledger);
        expect(trial.clockProofOf(reused.assessment).status).toBe("sampled");
        expect(reused.ranking).toEqual(fresh.ranking);
        const provedAssessment = { ...reused.assessment, proof_ledger: [{ part: "long_run", ...proved }, { ...recovery, ...proved }] } as const;
        expect(trial.clockProofOf(provedAssessment)).toEqual({ status: "proved" });
        expect(rankingOf({ ...reused, assessment: provedAssessment }, config, reused.ranking.no_enable_windows === true)).toEqual(reused.ranking);
    });

    it("keeps the same confirmation redo for sampled-counter recovery with a ledger", () => {
        const verdict = withSampledCounterRecovery({ survives: true, broken_by: [], recovered_after_window_cycles: 0 }, true);
        const requestsFor = (withLedger: boolean) => {
            const cuts: ConfirmationCutEvent[] = [];
            const requestedStarts: number[] = [];
            const context = {
                maker: "test-clock", incumbent: { id: "stable", label: "Stable", wake_ups_per_minute: 100 },
                on_cut: (event: ConfirmationCutEvent) => cuts.push(event),
            };
            madeUnderConfirmationCut(context, () => {
                const confirmation_cut = confirmationCutOf(200, 112, 216, "confirm");
                requestedStarts.push(confirmation_cut === undefined ? 112 : 12);
                return { run: { alternatives: [{
                    verdict: "stable",
                    assessment: { disturbance_trial: verdict, ...(withLedger && { proof_ledger: [recovery] }) },
                    result: { stability_check: { as_built: { confirmation_cut } } },
                }] }, keep() {} };
            });
            return { cuts, requestedStarts };
        };
        const before = requestsFor(false);
        expect(before.requestedStarts).toEqual([12, 112]);
        expect(before.cuts).toMatchObject([{ redone: true }]);
        expect(requestsFor(true)).toEqual(before);
    });
});


describe("proof rows for the retained checks", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    it("withholds proof for a rounded listing that did not run on its own cycle", () => {
        const made = buildClock();
        const verdict = { survives: true, broken_by: [], recovered_after_window_cycles: 0 };
        vi.spyOn(trial, "disturbanceTrialVerdictOf").mockReturnValue({
            disturbance_trial: verdict,
            recovery_proof_rows: [{ part: "recovery", loss: "none", plan_index: 0, ...proved }],
        });
        const trialRounded = vi.spyOn(trial, "roundedClockTrial");
        const list = (result: typeof made) => runAlternativeOf({
            id: "proof-test", label: "Test clock", description: "", strategy: "time_study_windows", run: () => result,
        }, config, quiet)!.alternatives[0];

        const checked = list(made);
        expect(trial.clockProofOf(checked.assessment)).toEqual({ status: "proved" });

        const rounded = list({ ...made, simulation_duration: Duration.ofTicks(215.5, { numerator: 431, denominator: 2 }) });
        expect(rounded.rounded).toMatchObject({ window_cycle_ticks: 215, tried_on_its_window_cycle: false });
        expect(trialRounded).not.toHaveBeenCalled();
        expect(rounded.assessment.disturbance_trial).toBe(verdict);
        expect(trial.clockProofOf(rounded.assessment)).toEqual({ status: "none" });
        expect(rounded.assessment.proof_ledger).toContainEqual({ part: "recovery", status: "not_tried" });
    });

    it("withholds proof when a copies verdict has no recovery rows", () => {
        const made = buildClock();
        vi.spyOn(trial, "disturbanceTrialVerdictOf").mockReturnValue({
            disturbance_trial: { survives: true, broken_by: [], recovered_after_window_cycles: 0 },
            recovery_proof_rows: [{ part: "recovery", loss: "none", plan_index: 0, ...proved }],
        });
        vi.spyOn(copies, "verdictWithCopies").mockReturnValue({
            holds: true, lane_check: { losses: [], judgement: null },
            copies_trial: { survives: true, lanes: ["1/1"], expected_output_items: 288, recovered_after_window_cycles: 0 },
        });

        const clock = runAlternativeOf({
            id: "proof-test", label: "Test clock", description: "", strategy: "time_study_windows", run: () => made,
        }, config, quiet)!.alternatives[0];

        expect(clock.assessment.disturbance_trial?.on_copies?.survives).toBe(true);
        expect(trial.clockProofOf(clock.assessment)).toEqual({ status: "none" });
        expect(clock.assessment.proof_ledger).toContainEqual({ part: "recovery", status: "not_tried" });
    });

    it.each([["one window cycle", 36_000, false], ["orbit bin beyond the end", 216, true]] as const)(
        "uses the judged first span when there is no long run: %s", (_name, period, orbit) => {
        const checkInput = planning.runBuild(...trial.clockSeamInputs(config, asBuiltWindows, 216, quiet));
        expect(checkInput.stability_check.holds).toBe(true);
        vi.stubEnv("CLOCK_ORBIT_JUDGING", orbit ? "1" : "0");
        const run = vi.spyOn(planning, "runBuild").mockReturnValue(checkInput);
        const orbitBin = vi.spyOn(planning, "provenRepeatBin").mockReturnValue({ ticks: 600_048, window_cycles: 2_778 });
        const check = trial.runAsBuiltCheck(config, asBuiltWindows, period, quiet, 1, undefined, 36_000, undefined, false, "full", undefined, "long-run").check;

        expect(check.holds).toBe(true);
        expect(run).toHaveBeenCalledOnce();
        expect(orbitBin).toHaveBeenCalledTimes(orbit ? 1 : 0);
        expect(trial.clockRunProofOf({ ...checkInput.stability_check, as_built: check })).toEqual({
            part: "first_span", status: "sampled", window_cycles: checkInput.stability_check.repeat_output_items === undefined
                ? 1 : checkInput.stability_check.repeat_window_cycles,
        });
    });

    it("counts full restore bins, including run-on, and keeps the smallest sample", () => {
        const bySampledCounter = {
            plan_index: 0, output_per_bin: [4, 8, 8, 8], ran_on_bins: 2, proven: false, ends_in_on_the_clock: [8, 8],
        };
        const runOnRepeat = { plan_index: 1, output_per_bin: [4, 8, 8, 8], ran_on_bins: 2, proven: true, repeat_proof: proved };
        const roundedOnly = { plan_index: 2, output_per_bin: [8, 8], proven: true };
        const outcome = { loss: { kind: "none" }, window_cycles_per_bin: 2,
            trials: [bySampledCounter, runOnRepeat, roundedOnly] } as LossOutcome;
        const rows = recoveryProofRows(outcome);
        expect(rows).toMatchObject([{ status: "sampled", window_cycles: 8 }, proved, { status: "sampled", window_cycles: 4 }]);
        const firstSpan = { part: "first_span", status: "sampled", window_cycles: 10 } as const;
        expect(trial.clockProofOf({ proof_ledger: [firstSpan, ...rows] })).toEqual({ status: "sampled", window_cycles: 4 });
        expect(trial.clockProofOf({ proof_ledger: [firstSpan, { ...recovery, window_cycles: 4.5 }] }))
            .toEqual({ status: "sampled", window_cycles: 4 });
        expect(trial.clockProofOf({ proof_ledger: [firstSpan, { part: "recovery", status: "not_tried" }] })).toEqual({ status: "none" });
        expect(trial.clockProofOf({})).toEqual({ status: "none" });
    });
});
