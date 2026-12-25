import {
    clockProofOf, clockProofReplayOf, clockRunProofOf, exactWitnessTrial,
    needsSampledCounterRecovery, recordRecoveryProof, recoveryLayoutOf, rememberProofRequest, restoreClockProofReplay,
    withSampledCounterRecovery,
} from "./assessment";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Duration, OpenRange } from "../data-types";
import { automationRow } from "../test-data/automation-row";
import { runAlternativeOf } from "./alternatives/alternatives-run-one";
import { runTightenSelectedTask, tightenSelectedInputOf } from "./alternatives/alternatives-tasks";
import * as copies from "./shared-lanes/copies-verdict";
import { confirmationCutOf, madeUnderConfirmationCut, type ConfirmationCutEvent } from "./trial/confirmation-cut";
import { recoveryProofRows, type LossOutcome } from "./trial/disturbance-trial";
import { quiet } from "./generate-blueprint-test-helpers";
import { withMakerLog } from "./run-log/maker-log";
import * as backend from "./plan/run-backend";
import { withQuietSampledStarts, withoutShortStartMemo } from "./plan/run-memo";
import { currentRunMemo } from "./plan/run-backend";
import { ShortStartMemo } from "./plan/short-start-memo";
import * as planning from "./plan/unclocked-run";
import * as planningBuild from "./plan/unclocked-run-build";
import * as planningHelpers from "./plan/unclocked-run-helpers";
import { priceClockLedger } from "./trial/priced-proof";
import { rankingOf } from "./search";
import { primitive_recovery_rows } from "./candidates/round-robin-polling-primitive-policy";
import { withTickLedger, type TickLedgerCount } from "./run-log/tick-ledger";
import * as tightening from "./generate/tighten-verified-clock";
import * as trial from "./trial/trial";
import * as unclockedRunTypes from "./plan/unclocked-run-types";
import * as trialAsBuilt from "./trial/trial-as-built";
import * as trialCore from "./trial/trial-core";

const base = automationRow({ machines: 3, pitch: 9, copies: 1, items_per_second: 80 });
const config = { ...base, overrides: { ...base.overrides, terminal_swing_count: 6, disturbance_trials_on_copies: false } };

const inputs = [1, 73, 145].map(start => ({ start, end: start + 23 }));
const outputs = [0, 36, 72, 108, 144, 180].map(start => ({ start, end: start + 3 }));
const clock_windows = { "inserter:1": inputs, "inserter:3": inputs, "inserter:5": inputs,
    "inserter:2": outputs, "inserter:4": outputs, "inserter:6": outputs };
const as_built_windows = new Map(Object.entries(clock_windows).map(([id, windows]) =>
    [id, windows.map(({ start, end }) => OpenRange.from(start, end))]));

it("reuses exact short shifted measurements in a second as-built check", () => {
    let ledger: TickLedgerCount | undefined;
    const check = () => trialAsBuilt.runAsBuiltCheck(config, as_built_windows, 216, quiet, 4).check;
    withTickLedger(count => { ledger = count; }, () => withQuietSampledStarts(() => {
        const uncached = withoutShortStartMemo(check);
        const first = check();
        expect(first.start_phases_checked).toBeGreaterThan(1);
        const raw_hits = currentRunMemo()!.hits;
        expect(check()).toEqual(uncached);
        expect(currentRunMemo()!.hits).toBe(raw_hits);
    }), { read_shadows: false });
    expect(ledger?.memo_hits).toContainEqual({ maker: null, purpose: "start_phase", hits: expect.any(Number) });
});

describe("completed short start checks", () => {
    const seam = (build = config, windows = as_built_windows, logger = quiet) => trialCore.clockSeamInputs(
        build, windows, 216, logger, { factorio_states: false, without_output_lines: true, main_clock_shift: 18 });
    const answer = (run: () => unclockedRunTypes.BuildRun) => planningBuild.trialRunOf(run()).stability_check;
    const memo = () => new ShortStartMemo<unclockedRunTypes.SimulationStabilityCheck>();
    const measure = (cache: ReturnType<typeof memo>, request = seam(), check = answer) => backend.withMembersUnread(() =>
        planningBuild.measureShortStart(cache, ...request, 18, check));

    it("misses when a clock window or the configuration changes", () => {
        const cache = memo();
        const changed_windows = new Map(as_built_windows).set("inserter:1", [OpenRange.from(1, 23), ...as_built_windows.get("inserter:1")!.slice(1)]);
        const changed_config = { ...config, setpoint: { ...config.setpoint, items_per_second: 79 } };
        const check = vi.fn(answer);
        for (const request of [seam(), seam(config, changed_windows), seam(changed_config)]) {
            const first = measure(cache, request, check);
            expect(first.holds).toBe(true);
            expect(measure(cache, request, check)).toEqual(first);
        }
        expect(check).toHaveBeenCalledTimes(3);
    });

    it.each(["failed", "compound"] as const)("reruns a %s stability check", kind => {
        const cache = memo();
        const request = seam();
        const check = vi.fn((run: () => unclockedRunTypes.BuildRun) => {
            const result = answer(run);
            return kind === "failed" ? { ...result, holds: false } : {
                ...result, observation_span: { ticks: 216, window_cycles: 1, output_items: result.actual_output_items },
            };
        });
        expect(measure(cache, request, check)).toEqual(measure(cache, request, check));
        expect(check).toHaveBeenCalledTimes(2);
    });

    // the maker log and its ledger read the run and change none of it (logged-start-memos.test.ts)
    it.each(["maker log", "shadow reader"] as const)("hands out a populated cache to a %s, as to a quiet run", reader => {
        const cache = memo();
        const request = seam();
        const check = vi.fn(answer);
        const expected = measure(cache, request, check);
        expect(measure(cache, request, check)).toEqual(expected);
        expect(check).toHaveBeenCalledTimes(1);
        const rerun = () => measure(cache, request, check);
        const observed = reader === "maker log"
            ? withTickLedger(() => {}, () => withMakerLog(() => {}, rerun), { read_shadows: false })
            : withTickLedger(() => {}, rerun, { read_shadows: true });
        expect(observed).toEqual(expected);
        expect(check).toHaveBeenCalledTimes(1);
    });

    it("reruns a check that logged an error", () => {
        const cache = memo();
        const error = vi.fn();
        const request = seam(config, as_built_windows, { ...quiet, error });
        const original = backend.backendRun;
        const failOnce = vi.spyOn(backend, "backendRun").mockImplementationOnce((build, options, ...args) => {
            options.logger!.error("sampled start diagnostic");
            return original(build, options, ...args);
        });
        const check = vi.fn(answer);
        try {
            const logged = measure(cache, request, check);
            expect(error).toHaveBeenCalledWith("sampled start diagnostic");
            expect(measure(cache, request, check)).toEqual(logged);
            expect(check).toHaveBeenCalledTimes(2);
        } finally {
            failOnce.mockRestore();
        }
    });
});

const repeat_evidence = {
    first_bin: 0, closing_bin: 3, repeat_ticks: 648, observed_repeats: 1,
    epsilon: 1e-10, margin: null, margin_below: null, margin_above: null, drift_per_repeat: 0,
    ulp_per_repeat: 0, safe_repeats: null, safe_ticks: null, safe_ticks_two_sided: null, safe_ticks_strict: null,
};
const proved = { status: "proved", evidence: repeat_evidence } as const;

it("accepts a proved witness copy through its counter bins", () => {
    const first = { recovers: true, ends_in: [8, 12], ends_in_on_the_clock: [10, 10] };
    const second = { recovers: true, ends_in: [10, 10], ends_in_on_the_clock: [10, 10] };
    const together = { recovers: true, ends_in: [18, 22], proven: true };
    expect(exactWitnessTrial(together, [first, second], 10)).toBe(true);
    expect(exactWitnessTrial(together, [{ ...first, ends_in_on_the_clock: undefined }, second], 10)).toBe(false);
});

function buildClock() {
    const runBuild = planningBuild.runBuild;
    const observation = vi.spyOn(planningBuild, "runBuild").mockImplementation((on, options) => {
        const { observe_repeat_proof, ...rest } = options ?? {};
        const result = runBuild(on, rest);
        if (observe_repeat_proof) result.repeat_proof = proved;
        return result;
    });
    try {
        return planning.clockFromWindows(config, clock_windows, 216, quiet);
    } finally {
        observation.mockRestore();
    }
}

it("keeps short start cache hits outside the tighten-selected maker", () => {
    const alternative = runAlternativeOf({
        id: "short-start-test", label: "Test clock", description: "", strategy: "time_study_windows", run: buildClock,
    }, config, quiet)!.alternatives[0];
    const selected = tightenSelectedInputOf(alternative)!;
    expect(selected).toBeDefined();
    const check = () => trialAsBuilt.runAsBuiltCheck(config, as_built_windows, 216, quiet, 4).check;
    const passes = vi.spyOn(tightening, "tightenInPasses").mockImplementation(() => {
        expect(check().start_phases_checked).toBeGreaterThan(1);
        return null;
    });
    let ledger: TickLedgerCount | undefined;
    try {
        withTickLedger(count => { ledger = count; }, () => withQuietSampledStarts(() => {
            const initial = check();
            runTightenSelectedTask(config, selected, { logger: quiet });
            expect(check()).toEqual(initial);
        }), { read_shadows: false });
        expect(passes).toHaveBeenCalledOnce();
        expect(ledger?.memo_hits).toContainEqual({ maker: null, purpose: "start_phase", hits: expect.any(Number) });
        expect(ledger?.memo_hits.filter(row => row.maker === "tighten-selected" && row.purpose === "start_phase")).toEqual([]);
    } finally {
        passes.mockRestore();
    }
});

const recovery = {
    part: "recovery", loss: "none", plan_index: 0, status: "sampled", window_cycles: 40,
} as const;

function pricedRecoveryAnswer(copies_not_judged?: number[]) {
    return JSON.stringify({
        ok: true, loops: {}, fields: { disturbance_trial: {
            loss: { kind: "none" }, bin_ticks: 216, window_cycles_per_bin: 1, expected_per_bin: 10, planned_trials: 1,
            recovers: true, recovered_after_bins: 0, stopped_after_ticks: null, ticks: 216,
            trials: [{ plan_index: 0, cut_at: 0, restore_at: 0, until_stopped: false, loss_ticks: 0,
                output_during_loss: 0, stopped_after_ticks: null, output_per_bin: [10], recovers: true,
                recovered_after_bins: 0, proven: true, ends_in: [10], copies_not_judged,
                priced_repeat: { ...proved, bins: 3, ticks_added: 0,
                    judgment: { recovers: true, recovered_after_bins: 0, proven: true, ends_in: [10] }, copies: null },
            }],
        } },
    });
}

it.each([false, true])("explains a certified repeat that leaves a copy unjudged (baseline passed: %s)", baseline => {
    const pilot = { ...recovery };
    const copies = { ...recovery, copies_run: 1 };
    const request = (case_name: string) => JSON.stringify({ caseName: case_name, options: JSON.stringify({ disturbance_trial: {} }) });
    const ledger = [{ part: "long_run", ...proved }, pilot, copies] as const;
    restoreClockProofReplay(ledger, [null, { request: request("pilot"), baseline: true, witness: false },
        { request: request("copies"), baseline, witness: false }]);
    const run = vi.fn((text: string) => pricedRecoveryAnswer(JSON.parse(text).caseName === "copies" ? [2] : undefined));
    const installed = vi.spyOn(backend, "currentRunBackend").mockReturnValue({ core: { run } });
    try {
        const layout = { reading: 1, layout_index: 3 };
        recordRecoveryProof(copies, layout);
        const result = priceClockLedger(ledger);
        expect(recoveryLayoutOf(result!.proof_ledger[2] as typeof copies)).toBe(layout);
        expect(run).toHaveBeenCalledTimes(2);
        expect(result?.proof_ledger[2]).toEqual(baseline
            ? { ...copies, status: "contradicted", evidence: repeat_evidence }
            : { ...copies, reason: "judgment_failed" });
    } finally {
        installed.mockRestore();
    }
});

it("replays the selected proof after transferring its ledger and recipes to another worker", () => {
    const pilot = { ...recovery };
    const trial = {};
    rememberProofRequest(trial, JSON.stringify({ options: JSON.stringify({ disturbance_trial: {} }) }));
    recordRecoveryProof(pilot, undefined, { trial, recipe: () => ({ witness: false, baseline: true }) });
    const ledger = [{ part: "long_run", ...proved }, pilot] as const;
    const wire = structuredClone({ ledger, recipes: clockProofReplayOf(ledger) });
    const run = vi.fn(() => pricedRecoveryAnswer());
    const installed = vi.spyOn(backend, "currentRunBackend").mockReturnValue({ core: { run } });
    try {
        const original = priceClockLedger(ledger);
        expect(original?.priced_proof.pilot).toBe("proved");
        expect(priceClockLedger(wire.ledger)).toBeUndefined();
        restoreClockProofReplay(wire.ledger, wire.recipes);
        expect(priceClockLedger(wire.ledger)).toEqual(original);
        expect(run).toHaveBeenCalledTimes(2);
    } finally {
        installed.mockRestore();
    }
});

it.each([true, false])("explains and skips recovery replays without a stride (pilot also missing: %s)", no_pilot_stride => {
    const pilot = { ...recovery };
    const copies = { ...recovery, copies_run: 2 };
    const request = JSON.stringify({ options: JSON.stringify({ disturbance_trial: {} }) });
    const ledger = [{ part: "long_run", ...proved }, pilot, copies] as const;
    restoreClockProofReplay(ledger, [null, { request, baseline: true, witness: false, no_stride: no_pilot_stride ? true : undefined },
        { request, baseline: true, witness: false, no_stride: true }]);
    const run = vi.fn(() => pricedRecoveryAnswer());
    const installed = vi.spyOn(backend, "currentRunBackend").mockReturnValue({ core: { run } });
    try {
        const layout = { reading: 1, layout_index: 3 };
        recordRecoveryProof(copies, layout);
        const result = priceClockLedger(ledger);
        expect(recoveryLayoutOf(result!.proof_ledger[2] as typeof copies)).toBe(layout);
        expect(run).toHaveBeenCalledTimes(no_pilot_stride ? 0 : 1);
        expect(result?.priced_proof.pilot).toBe(no_pilot_stride ? "no_stride" : "proved");
        expect(result?.proof_ledger).toContainEqual({ ...copies, reason: "no_stride" });
        expect(result?.proof_ledger[1]).toMatchObject(no_pilot_stride ? { status: "sampled", reason: "no_stride" } : proved);
    } finally {
        installed.mockRestore();
    }
});

describe("reused_verification_keeps_recovery_rows", () => {
    afterEach(() => vi.restoreAllMocks());

    it.each(["request-local cache", "primitive verification"] as const)("keeps the marked verdict and rows from %s", source => {
        const made = buildClock();
        expect(made.stability_check.as_built?.holds).toBe(true);
        const verdict = withSampledCounterRecovery({ survives: true, broken_by: [], recovered_after_window_cycles: 0 }, true);
        let recovery_ticks = 0;
        const tried = vi.spyOn(trial, "disturbanceTrialVerdictOf").mockImplementation(() => {
            recovery_ticks += 40 * made.simulation_duration.ticks;
            return { disturbance_trial: verdict, recovery_proof_rows: [recovery] };
        });
        const cache: NonNullable<Parameters<typeof runAlternativeOf>[5]> = new Map();
        const list = (result: typeof made, lookup?: typeof cache) => runAlternativeOf({
            id: "proof-test", label: "Test clock", description: "", strategy: "time_study_windows", run: () => result,
        }, config, quiet, undefined, undefined, lookup)!.alternatives[0];
        const fresh = list(made, cache);
        const fresh_ticks = recovery_ticks;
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
            [primitive_recovery_rows]: [recovery],
        };
        primitive.primitive_round_robin_polling!.verification = verification;
        const reused = source === "request-local cache" ? list(made, cache) : list(primitive);
        expect(tried).toHaveBeenCalledOnce();
        expect(recovery_ticks).toBe(fresh_ticks);
        expect(fresh.assessment.disturbance_trial).toBe(verdict);
        expect(reused.assessment.disturbance_trial).toBe(verdict);
        expect(needsSampledCounterRecovery(reused.assessment.disturbance_trial)).toBe(true);
        expect(fresh.assessment.proof_ledger).toContainEqual({ part: "long_run", ...proved });
        expect(fresh.assessment.proof_ledger).toContainEqual(recovery);
        expect(reused.assessment.proof_ledger).toEqual(fresh.assessment.proof_ledger);
        expect(clockProofOf(reused.assessment).status).toBe("sampled");
        expect(reused.ranking).toEqual(fresh.ranking);
        const proved_assessment = { ...reused.assessment, proof_ledger: [{ part: "long_run", ...proved }, { ...recovery, ...proved }] } as const;
        expect(clockProofOf(proved_assessment)).toEqual({ status: "proved" });
        expect(rankingOf({ ...reused, assessment: proved_assessment }, config, reused.ranking.no_enable_windows === true)).toEqual(reused.ranking);
    });

    it("keeps the same confirmation redo for sampled-counter recovery with a ledger", () => {
        const verdict = withSampledCounterRecovery({ survives: true, broken_by: [], recovered_after_window_cycles: 0 }, true);
        const requestsFor = (with_ledger: boolean) => {
            const cuts: ConfirmationCutEvent[] = [];
            const requested_starts: number[] = [];
            const context = {
                maker: "test-clock", incumbent: { id: "stable", label: "Stable", wake_ups_per_minute: 100 },
                onCut: (event: ConfirmationCutEvent) => cuts.push(event),
            };
            madeUnderConfirmationCut(context, () => {
                const confirmation_cut = confirmationCutOf(200, 112, 216, "confirm");
                requested_starts.push(confirmation_cut === undefined ? 112 : 12);
                return { run: { alternatives: [{
                    verdict: "stable",
                    assessment: { disturbance_trial: verdict, ...(with_ledger && { proof_ledger: [recovery] }) },
                    result: { stability_check: { as_built: { confirmation_cut } } },
                }] }, keep() {} };
            });
            return { cuts, requestedStarts: requested_starts };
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
        expect(clockProofOf(checked.assessment)).toEqual({ status: "proved" });

        const rounded = list({ ...made, simulation_duration: Duration.ofTicks(215.5, { numerator: 431, denominator: 2 }) });
        expect(rounded.rounded).toMatchObject({ window_cycle_ticks: 215, tried_on_its_window_cycle: false });
        expect(trialRounded).not.toHaveBeenCalled();
        expect(rounded.assessment.disturbance_trial).toBe(verdict);
        expect(clockProofOf(rounded.assessment)).toEqual({ status: "none" });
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
            judgedConfig: () => ({ judged_config_sha256: "0".repeat(64) }),
        });

        const clock = runAlternativeOf({
            id: "proof-test", label: "Test clock", description: "", strategy: "time_study_windows", run: () => made,
        }, config, quiet)!.alternatives[0];

        expect(clock.assessment.disturbance_trial?.on_copies?.survives).toBe(true);
        expect(clockProofOf(clock.assessment)).toEqual({ status: "none" });
        expect(clock.assessment.proof_ledger).toContainEqual({ part: "recovery", status: "not_tried" });
    });

    it.each([["one window cycle", 36_000, false], ["orbit bin beyond the end", 216, true]] as const)(
        "uses the judged first span when there is no long run: %s", (_name, period, orbit) => {
        const check_input = planningBuild.runBuild(...trialCore.clockSeamInputs(config, as_built_windows, 216, quiet));
        expect(check_input.stability_check.holds).toBe(true);
        vi.stubEnv("CLOCK_ORBIT_JUDGING", orbit ? "1" : "0");
        const run = vi.spyOn(planningBuild, "runBuild").mockReturnValue(check_input);
        const orbitBin = vi.spyOn(planningHelpers, "provenRepeatBin").mockReturnValue({ ticks: 600_048, window_cycles: 2_778 });
        const check = trialAsBuilt.runAsBuiltCheck(config, as_built_windows, period, quiet, 1, undefined, 36_000, undefined, false, "full", undefined, "long-run").check;

        expect(check.holds).toBe(true);
        expect(run).toHaveBeenCalledOnce();
        expect(orbitBin).toHaveBeenCalledTimes(orbit ? 1 : 0);
        expect(clockRunProofOf({ ...check_input.stability_check, as_built: check })).toEqual({
            part: "first_span", status: "sampled", window_cycles: check_input.stability_check.repeat_output_items === undefined
                ? 1 : check_input.stability_check.repeat_window_cycles,
        });
    });

    it("counts full restore bins, including run-on, and keeps the smallest sample", () => {
        const by_sampled_counter = {
            plan_index: 0, output_per_bin: [4, 8, 8, 8], ran_on_bins: 2, proven: false, ends_in_on_the_clock: [8, 8],
        };
        const run_on_repeat = { plan_index: 1, output_per_bin: [4, 8, 8, 8], ran_on_bins: 2, proven: true, repeat_proof: proved };
        const rounded_only = { plan_index: 2, output_per_bin: [8, 8], proven: true };
        const outcome = { loss: { kind: "none" }, window_cycles_per_bin: 2,
            trials: [by_sampled_counter, run_on_repeat, rounded_only] } as LossOutcome;
        const rows = recoveryProofRows(outcome);
        expect(rows).toMatchObject([{ status: "sampled", window_cycles: 8 }, proved, { status: "sampled", window_cycles: 4 }]);
        const first_span = { part: "first_span", status: "sampled", window_cycles: 10 } as const;
        expect(clockProofOf({ proof_ledger: [first_span, ...rows] })).toEqual({ status: "sampled", window_cycles: 4 });
        expect(clockProofOf({ proof_ledger: [first_span, { ...recovery, window_cycles: 4.5 }] }))
            .toEqual({ status: "sampled", window_cycles: 4 });
        expect(clockProofOf({ proof_ledger: [first_span, { part: "recovery", status: "not_tried" }] })).toEqual({ status: "none" });
        expect(clockProofOf({})).toEqual({ status: "none" });
    });
});

it.each(["fork_failed", "proved"])("keeps layout identity only on its own %s replacement", status => {
    const pilot = { ...recovery };
    const copies = { ...recovery, copies_run: 1 };
    const missing = { ...recovery, copies_run: 2 };
    const unchanged = { ...recovery, copies_run: 3 };
    const layout = { reading: 0, layout_index: 1 };
    recordRecoveryProof(copies, layout);
    recordRecoveryProof(unchanged, layout);
    const priced = [pilot, copies, missing, unchanged, { part: "long_run", ...proved }] as const;
    restoreClockProofReplay(priced, [0, 1, 2].map(i => ({
        request: JSON.stringify({ i, options: JSON.stringify({ disturbance_trial: {} }) }), baseline: true, witness: false })));
    const run = vi.fn((text: string) => JSON.parse(text).i && status === "fork_failed" ? '{"ok":false}' : pricedRecoveryAnswer());
    const installed = vi.spyOn(backend, "currentRunBackend").mockReturnValue({ core: { run } });
    try {
        const ledger = priceClockLedger(priced)!.proof_ledger;
        expect(ledger[1]).toMatchObject(status === "proved" ? { status } : { reason: status });
        expect(ledger[1]).not.toBe(copies);
        expect(recoveryLayoutOf(ledger[1] as typeof copies)).toBe(layout);
        expect(recoveryLayoutOf(ledger[2] as typeof missing)).toBeUndefined();
        expect(ledger[3]).toBe(unchanged);
    } finally {
        installed.mockRestore();
    }
});
