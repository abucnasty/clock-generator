import { describe, expect, it, vi } from "vitest";
import { automationRow } from "../../../test-data/automation-row";
import { OpenRange } from "../../../data-types";
import type { ClockAlternative } from "../../alternatives/alternatives-types";
import { quiet } from "../../generate-blueprint-test-helpers";
import { recommendationOf } from "../rank";
import { rankingOf, findQualification, selectableAsStable } from "./eligibility";
import * as checks from "../../trial/trial-as-built";
import type { AsBuiltStabilityCheck, ClockAssessment } from "../../assessment";
import { validateConfig } from "../../plan/validate-config";
import * as transfer from "../../../config/output-transfer-generation";
import * as coverage from "../../../config/inserter-coverage-validator";
import * as copies from "../../../config/copies-validator";
import * as spacing from "../../shared-lanes/shared-lane-lanes";
import * as feasible from "../../plan/feasibility/assert-feasible";
import * as lane from "../../../config/lane-capacity-validator";
import * as core from "../../plan/core-check";

import * as graph from "../../facts/to-planner-facts";
import * as planning from "../../plan/unclocked-run";
import { OutputShareAllocationError } from "../../sequence/cycle/output-shares";
import { reasonOf } from "../../run-log/maker-log";
import { withRunMemo } from "../../plan/run-memo";
import * as trials from "../../trial/trial";
import * as spans from "../../trial/trial-core";
import * as phases from "../../trial/trial-start-phases";
import * as losses from "../../trial/trial-long-run";
import * as pickups from "../../trial/moving-pickup-phase-starts";
import { withConfirmationCut } from "../../trial/confirmation-cut";
import * as unclockedRunHelpers from "../../plan/unclocked-run-helpers";

const base = automationRow({ machines: 3, pitch: 9, copies: 1, items_per_second: 80 });
const config = { ...base, overrides: { ...base.overrides, terminal_swing_count: 6, disturbance_trials_on_copies: false } };

it("keeps Check only preparation between build feasibility and lane capacity", () => {
    const order: string[] = [];
    const record = (id: string) => () => { order.push(id); };
    try {
        vi.spyOn(transfer, "assertOutputTransferGenerationSupported").mockImplementation(record("transfer"));
        vi.spyOn(coverage, "assertInserterCoverage").mockImplementation(record("coverage"));
        vi.spyOn(copies, "validateCopies").mockImplementation(record("copies"));
        vi.spyOn(spacing, "assertFlowAlongCopySpacing").mockImplementation(record("spacing"));
        const limit = vi.spyOn(feasible, "assertFeasible").mockImplementation(() => { throw Error("build limit"); });
        const prepare = vi.spyOn(core, "corePrepare");
        vi.spyOn(lane, "assertLaneCapacity").mockImplementation(() => { throw Error("lane limit"); });
        expect(() => validateConfig(config)).toThrow("build limit");
        expect(prepare).not.toHaveBeenCalled();
        expect(order).toEqual(["transfer", "coverage", "copies", "spacing"]);
        limit.mockImplementation(record("feasible"));
        order.length = 0;
        prepare.mockImplementation(() => { order.push("prepare"); throw Error("prepare stopped"); });
        expect(() => validateConfig(config)).toThrow("prepare stopped");
        expect(order).toEqual(["transfer", "coverage", "copies", "spacing", "feasible", "prepare"]);
    } finally {
        vi.restoreAllMocks();
    }
});

it("passes unknown feasibility to Check only and retries only the refused output share", () => {
    const steps: string[] = [];
    try {
        vi.spyOn(graph, "toPlannerFacts").mockImplementation(() => { steps.push("unknown"); throw Error("no graph"); });
        vi.spyOn(core, "corePrepare").mockImplementation(() => {
            steps.push("prepare");
            return { crafts: [] } as unknown as ReturnType<typeof core.corePrepare>;
        });
        vi.spyOn(unclockedRunHelpers, "plannedOutputCycleOf").mockImplementation((candidate) => {
            const count = candidate.overrides?.terminal_swing_count;
            steps.push("plan:" + count);
            if (count === undefined) throw new OutputShareAllocationError("local", reasonOf("output_share_limit"), 7);
            // Stop at the lane guard after the planner accepts the next pattern.
            return {} as ReturnType<typeof unclockedRunHelpers.plannedOutputCycleOf>;
        });
        vi.spyOn(lane, "assertLaneCapacity").mockImplementation(() => { steps.push("lane"); throw Error("lane limit"); });
        const request = { ...base };
        expect(() => validateConfig(request)).toThrow("lane limit");
        expect(steps).toEqual(["unknown", "prepare", "plan:undefined", "plan:6", "lane"]);
        expect(request.overrides?.terminal_swing_count).toBeUndefined();
        steps.length = 0;
        expect(() => validateConfig({ ...base }, { fractional_swings: true })).toThrow("local");
        expect(steps).toEqual(["unknown", "prepare", "plan:undefined"]);
    } finally {
        vi.restoreAllMocks();
    }
});

const assessment: ClockAssessment = {
    items_per_second: 80, holds: true, start_dependence: null, wake_ups_per_minute: null,
    disturbance_trial: null, disturbance_trial_not_tried: "unavailable",
};
const built: AsBuiltStabilityCheck = { holds: true, actual_output_items: 288, start_phases_checked: 4 };
function candidate(a = assessment, check = built) {
    return { id: "ordinary", assessment: a, verdict: "stable", deadlock_risks: [], ranking_window_count: 2,
        result: { simulation_duration: { ticks: 216 }, stability_check: { as_built: check } } } as unknown as ClockAlternative;
}

describe("verification facts", () => {
    it("keeps untried loss separate from rate, stable selection and Find", async () => {
        const { rateFactsOf, eligibilityOf } = await import("./eligibility");
        const clock = candidate();
        const facts = rateFactsOf(clock, config);
        expect(facts).toMatchObject({ target: 80, rate_off_target: 0, recovery_untried: true });
        const ranking = rankingOf(clock, config, false);
        expect(eligibilityOf(facts)).toMatchObject({ meets_target_rate: true, recovery_untried: true });
        expect(selectableAsStable(ranking)).toBe(false);
        const topology = vi.fn(() => "unknown" as const);
        expect(findQualification({ ...clock, ranking }, topology).failed_clause).toBe("one_copy_recovery");
        expect(topology).not.toHaveBeenCalled();
    });

    it("requires the rounded clock's own trial and machine capacity", async () => {
        const { rateFactsOf, eligibilityOf } = await import("./eligibility");
        const clock = candidate({ ...assessment, items_per_second: 80.04 });
        const rounded = { window_cycle_ticks: 215, runs_fast: 0.0005, within_machines: true, tried_on_its_window_cycle: true };
        const judge = (change: Partial<typeof rounded>) =>
            eligibilityOf(rateFactsOf({ ...clock, rounded: { ...rounded, ...change } }, config));
        expect(judge({}).runs_fast).toBeCloseTo(0.0005);
        expect(judge({ within_machines: false }).meets_target_rate).toBe(false);
        expect(judge({ tried_on_its_window_cycle: false }).meets_target_rate).toBe(false);
    });

    it("keeps omissions, samples and failed offsets visible", async () => {
        const { trialFactsOf } = await import("./facts");
        const missing = trialFactsOf(candidate());
        expect(missing.proof).toBeNull();
        expect(missing.events.wake_ups).toBeNull();
        expect(missing.recovery).toEqual({ status: "not_tried", reason: "unavailable" });
        const ledger = [{ part: "first_span", status: "sampled", window_cycles: 2, reason: "cap" },
            { part: "recovery", status: "not_tried" }] as const;
        const failed = trialFactsOf(candidate({ ...assessment, holds: false, proof_ledger: ledger,
            disturbance_trial_not_tried: undefined }, { ...built, holds: false, failed_start_offset: 162 }));
        expect(failed.starts).toMatchObject({ status: "failed", failed_start_offset: 162 });
        expect(failed.proof?.rows).toEqual(ledger);
        expect(failed.recovery.status).toBe("skipped");
        expect(failed.events.counters).toBeNull();
        expect(missing.starts?.status).toBe("sampled");
    });

    it("keeps a proved phase check separate from proof of recovery and mean wakeups", async () => {
        const { trialFactsOf } = await import("./facts");
        const wake_ups = { ticks: 360, wake_ups_per_minute: 0 } as NonNullable<AsBuiltStabilityCheck["wake_ups"]>;
        const facts = trialFactsOf(candidate({ ...assessment, wake_ups_per_minute: 20 },
            { ...built, first_judged_tick: 42, wake_ups, start_phases_proven: true, long_run_proven: false }));
        expect(facts.starts?.status).toBe("proved");
        expect(facts.proof).toBeNull();
        expect(facts.events.wake_ups).toMatchObject({ trial: "cold_long_run", first_tick: null, ticks: 360,
            unit: "wakeups/minute", value: 0, coverage: "sampled", version: 1 });
        expect(facts.rates.wake_ups_per_minute).toBe(20);
        expect(facts.events.signals).toBeNull();
    });

    it("uses the requested sample and physical counter even for equal phase counts", async () => {
        const { sampledOffsetsOf } = await import("./coverage");
        expect(sampledOffsetsOf(960, null, 12)).toEqual(Array.from({ length: 12 }, (_, i) => 80 * i));
        expect(sampledOffsetsOf(960, null, 112)).toEqual(Array.from({ length: 112 }, (_, i) => 8 * i));
        expect(sampledOffsetsOf(480, null, 12)).toEqual(Array.from({ length: 12 }, (_, i) => 40 * i));
        expect(sampledOffsetsOf(3, null, 12)).toEqual([0, 1, 2]);
        expect(sampledOffsetsOf(4.5, { window_cycle_ticks: 9, scale: 2 }, 4)).toEqual([0, 1, 2.5, 3.5]);
    });

    it("retains the exact ledger and witness bindings without treating a contradiction as proof", async () => {
        const { trialFactsOf } = await import("./facts");
        const clock = candidate();
        const rows = [{ part: "long_run", status: "proved", evidence: {} },
            { part: "recovery", loss: "none", plan_index: 0, status: "proved", evidence: {} }];
        clock.assessment = { ...assessment, proof_ledger: rows as unknown as ClockAssessment["proof_ledger"] };
        clock.return_witnesses = [{ clock: clock.id, ledger_index: 1, part: "recovery" }] as ClockAlternative["return_witnesses"];
        expect(trialFactsOf(clock).proof).toEqual({ rows, witnesses: clock.return_witnesses, summary: { status: "proved" } });
        Object.assign(rows[1], { status: "contradicted", window_cycles: 3 });
        expect(trialFactsOf(clock).proof?.summary).toEqual({ status: "sampled", window_cycles: 3 });
    });

    it("distinguishes planned, executed, recovered and untouched losses", async () => {
        const { lossFactsOf } = await import("./facts");
        const report = {
            undisturbed: { loss: { kind: "none" }, planned_trials: 1, trials: [{ recovers: true }] },
            losses: [{ loss: { kind: "supply" }, planned_trials: 4, trials: [{ recovers: true }, { recovers: false }] }],
            not_tried: [{ kind: "output" }],
        } as unknown as Parameters<typeof lossFactsOf>[0];
        expect(lossFactsOf(report)).toMatchObject([
            { planned: 1, run: 1, recovered: 1 },
            { planned: 4, run: 2, recovered: 1 },
            { planned: null, run: 0, recovered: null },
        ]);
    });

    it("keeps deadlock selection separate from strict Find and tests waits before topology", async () => {
        const { findFailedClause } = await import("./eligibility");
        const clock = candidate({ ...assessment, disturbance_trial_not_tried: undefined,
            disturbance_trial: { survives: false, broken_by: ["iron"], recovered_after_window_cycles: null } });
        clock.verdict = "no recovery";
        clock.deadlock_risks = [{}] as ClockAlternative["deadlock_risks"];
        clock.ranking = rankingOf(clock, config, false);
        expect(selectableAsStable(clock.ranking)).toBe(true);
        expect(findFailedClause(clock, "unknown")).toBe("one_copy_recovery");
        clock.verdict = "stable";
        clock.assessment.disturbance_trial = { survives: true, broken_by: [], recovered_after_window_cycles: 1 };
        clock.judged_output_wait = 5;
        const topology = vi.fn(() => "unknown" as const);
        expect(findFailedClause(clock, topology, { wait: 4 })).toBe("output_wait");
        expect(topology).not.toHaveBeenCalled();
        expect(findFailedClause(clock, topology, { wait: 5 })).toBe("topology_unknown");
        const lane = { belt_id: 2, lane: 1 };
        expect(findFailedClause(clock, { modelled: [lane], shared: [lane], copies_trials_enabled: true })).toBe("checked_lane_missing");
        expect(findFailedClause(clock, { modelled: [lane], shared: [], copies_trials_enabled: true })).toBe("copies_recovery");
    });

    it("does not collapse missing, partial and failed recovery", async () => {
        const { trialFactsOf } = await import("./facts");
        const base = { ...assessment, disturbance_trial_not_tried: undefined };
        const loss = { survives: true, recovered_after_window_cycles: 1, broken_by: [] };
        expect(trialFactsOf(candidate(base)).recovery.status).toBe("missing");
        expect(trialFactsOf(candidate({ ...base, disturbance_trial: { ...loss, not_tried: ["ore"] } })).recovery.status).toBe("partial");
        expect(trialFactsOf(candidate({ ...base, disturbance_trial: { ...loss, survives: false,
            broken_by: ["iron"], not_tried: ["ore"] } })).recovery.status).toBe("failed");
    });

    it("keeps a memo hit distinct from a fresh loss report", () => {
        expect(trials.observedDisturbanceTrial).toBeTypeOf("function");
        const inputs = [1, 73, 145].map(start => ({ start, end: start + 23 }));
        const outputs = [0, 36, 72, 108, 144, 180].map(start => ({ start, end: start + 3 }));
        const clock = planning.clockFromWindows(config, { "inserter:1": inputs, "inserter:3": inputs,
            "inserter:5": inputs, "inserter:2": outputs, "inserter:4": outputs, "inserter:6": outputs }, 216, quiet);
        withRunMemo(() => {
            const first = trials.observedDisturbanceTrial(config, clock, quiet, undefined, "throw");
            const next = trials.observedDisturbanceTrial(config, clock, quiet, undefined, "throw");
            expect(first.reports).toHaveLength(1);
            expect(first.reused).toBe(false);
            expect(next.assessment).toBe(first.assessment);
            expect(next.reused).toBe(true);
            expect(next.reports).toEqual([]);
        });
        const fail = vi.spyOn(losses, "disturbanceTrialOf").mockImplementation(() => { throw Error("loss unavailable"); });
        try {
            withRunMemo(() => {
                const failed = trials.observedDisturbanceTrial(config, clock, quiet);
                expect(failed).toMatchObject({ reused: false, reports: [],
                    assessment: { disturbance_trial: null, disturbance_trial_not_tried: "loss unavailable" } });
                expect(() => trials.observedDisturbanceTrial(config, clock, quiet, undefined, "throw")).toThrow("loss unavailable");
                expect(fail).toHaveBeenCalledTimes(2);
            });
        } finally {
            fail.mockRestore();
        }
    });

    it("keeps an empty observation inside the stock and clips the end", async () => {
        const { rateInterval } = await import("./coverage");
        expect(rateInterval(0, 0, 0)).toEqual({ first_tick: 0, end_tick: 0 });
        expect(rateInterval(8, 10, 5)).toEqual({ first_tick: 5, end_tick: 5 });
        expect(rateInterval(0, 0, 7)).toEqual({ first_tick: 0, end_tick: 0 });
        expect(rateInterval(0, 12, 7)).toEqual({ first_tick: 1, end_tick: 7 });
    });

    it("keeps copy assumptions and reasons even with no recommendation", async () => {
        const { trialFactsOf } = await import("./facts");
        const lane = { belt_id: 2, lane: 1 };
        const topology = { shared: [lane], modelled: [lane], copies_trials_enabled: true };
        const on_copies = { lanes: ["2/1"], expected_output_items: 1, survives: true,
            recovered_after_window_cycles: 1, copy_membership_assumed: true as const };
        const clock = candidate({ ...assessment, disturbance_trial_not_tried: undefined,
            disturbance_trial: { survives: true, broken_by: [], recovered_after_window_cycles: 1, on_copies } });
        clock.checked_lanes = { rows: [{ ...lane, state: { kind: "holds" }, copy_spacing_assumed: { step_tiles: 9 } }] } as unknown as ClockAlternative["checked_lanes"];
        clock.ranking = rankingOf(clock, config, false);
        expect(findQualification(clock, topology)).toEqual({ qualifies: true,
            labels: ["copy spacing assumed", "copy membership assumed"] });
        const reasons = [{ copy: 2, reason: "membership_unknown" as const }];
        Object.assign(on_copies, { not_tried: "membership unavailable", copies_not_judged: [2], copies_not_judged_reasons: reasons });
        expect(trialFactsOf(clock).recovery).toMatchObject({ status: "partial", reason: "membership unavailable",
            copies_not_judged_reasons: reasons, result: { on_copies: { copies_not_judged_reasons: reasons } } });
        clock.qualification = findQualification(clock, topology);
        expect(clock.qualification.failed_clause).toBe("copies_recovery");
        expect(recommendationOf({ alternatives: [clock], order: [0] })).toBeNull();
        on_copies.survives = false;
        expect(trialFactsOf(clock).recovery).toMatchObject({ status: "failed", reason: "membership unavailable" });
    });

    it("records actual sampled shifts without changing the trial or its progress", async () => {
        expect(checks.observedAsBuiltCheck).toBeTypeOf("function");
        expect(checks.observedCompletedAsBuiltCheck).toBeTypeOf("function");
        const { trialFactsOf } = await import("./facts");
        const inputs = [1, 73, 145].map(n => OpenRange.from(n, n + 23));
        const outputs = [0, 36, 72, 108, 144, 180].map(n => OpenRange.from(n, n + 3));
        const windows = new Map(Array.from({ length: 6 }, (_, i) => ["inserter:" + (i + 1), i % 2 ? outputs : inputs] as const));
        const expected = vi.fn(), seen = vi.fn();
        const ordinary = checks.runAsBuiltCheck(config, windows, 216, quiet, 4, expected);
        const { run, trace } = checks.observedAsBuiltCheck(config, windows, 216, quiet, 4, seen);
        expect(run.check).toEqual(ordinary.check);
        expect(seen.mock.calls).toEqual(expected.mock.calls);
        expect(trace.requested_offsets).toEqual([0, 54, 108, 162]);
        expect(trace.judged_offsets).toEqual([0, 54, 108, 162].slice(0, ordinary.check.start_phases_checked));
        expect(trace.judged_offsets.length).toBeGreaterThan(1);
        expect(trace.interval).toBeDefined();
        const facts = trialFactsOf(candidate(assessment, run.check), { run, trace });
        expect(facts.events.wake_ups?.first_tick).toBe(trace.interval!.first_tick);
        expect(facts.events.wake_ups?.ticks).toBe(trace.interval!.end_tick - trace.interval!.first_tick);
        expect(trialFactsOf(candidate(assessment, ordinary.check), { run, trace }).starts?.trace).toBeNull();
        const { withListedCounters } = await import("./provenance");
        const listed = withListedCounters(run.check, { ...run.check.counters! });
        const listed_facts = trialFactsOf(candidate(assessment, listed), { run, trace });
        expect(listed_facts.starts?.trace).toBe(trace);
        expect(listed_facts.events.wake_ups?.first_tick).toBe(trace.interval!.first_tick);
        expect(Reflect.ownKeys(listed)).toEqual(Reflect.ownKeys(run.check));
        const captured = checks.observedAsBuiltCheck(config, windows, 216, quiet, 4, undefined,
            undefined, undefined, false, "loop-windows", {}, "long-run");
        const failedSpan = vi.spyOn(spans, "firstClockSpan").mockReturnValue({
            ...captured.run.result, stability_check: { ...captured.run.result.stability_check, holds: false },
        });
        try {
            const failed = checks.observedAsBuiltCheck(config, windows, 216, quiet, 4, undefined,
                undefined, undefined, false, "loop-windows", {}, "long-run");
            expect(failed.run.check.holds).toBe(false);
            const unchanged = checks.observedCompletedAsBuiltCheck(failed, config, windows, 216, quiet, failed.run, 4);
            expect(unchanged.run).toBe(failed.run);
            expect(unchanged.trace).toBe(failed.trace);
            expect(trialFactsOf(candidate(assessment, failed.run.check), failed).starts?.trace).toBe(failed.trace);
            expect(failedSpan).toHaveBeenCalledTimes(1);
        } finally {
            failedSpan.mockRestore();
        }
        const complete = () => checks.observedCompletedAsBuiltCheck(captured, config, windows, 216, quiet, captured.run, 4);
        expect(() => checks.observedCompletedAsBuiltCheck(captured, config, windows, 216, quiet, captured.run, 4,
            undefined, { exact_window_cycle: { numerator: 433, denominator: 2 } })).toThrow(/counter/);
        const continued = complete();
        expect(continued.trace.reused_long_run).toBe(true);
        expect(continued.trace.pickups).not.toBe(captured.trace.pickups);
        expect(continued.run.check.wake_ups).toBe(captured.run.check.wake_ups);
        const discarded = checks.observedAsBuiltCheck(config, windows, 216, quiet, 4, undefined,
            undefined, undefined, false, "wake-ups", {}, () => true);
        expect(discarded.run).toBeNull();
        expect(discarded.trace).toMatchObject({ mode: "discarded", judged_offsets: [0] });

        const prior = { run: captured.run, long_run_ticks: captured.trace.long_run_ticks };
        const proof = vi.spyOn(phases, "exhaustiveStartPhases").mockReturnValue({
            holds: true, phases_checked: 216, proven: false, unresolved_phases: 1, merged_phases: 0, ticks: 216,
        });
        const moving = vi.spyOn(pickups, "movingPickupPhaseStarts").mockImplementation(function* () {
            yield new Map([["inserter:1", [2, 0] as const]]);
        });
        try {
            const exhaustive = spans.withStartPhaseProof(true, () =>
                checks.observedAsBuiltCheck(config, windows, 216, quiet, 4, undefined, prior.long_run_ticks, prior));
            expect(exhaustive.trace.mode).toBe("exhaustive");
            expect(exhaustive.trace.judged_offsets).toEqual(Array.from({ length: 216 }, (_, i) => i));
            expect(exhaustive.trace.pickups).toEqual([{ phases: { "inserter:1": [2, 0] }, reused: true }]);
            expect(exhaustive.trace.interval).toEqual(captured.trace.interval);
            expect(exhaustive.run.check.start_phases_proven).toBe(false);
        } finally {
            proof.mockRestore();
            moving.mockRestore();
        }
        const planned = checks.observedAsBuiltCheck(config, windows, 216, quiet, 12, undefined, prior.long_run_ticks, prior);
        expect(planned.run.check.holds).toBe(true);
        expect(planned.trace.interval).toEqual(captured.trace.interval);
        expect(planned.trace.interval).not.toBe(captured.trace.interval);
        const retained = withConfirmationCut({ maker: "test", incumbent: { id: "prior", label: "prior",
            wake_ups_per_minute: planned.run.check.wake_ups!.wake_ups_per_minute - 1 } },
            () => checks.observedAsBuiltCheck(config, windows, 216, quiet, 112, undefined, prior.long_run_ticks,
                { run: planned.run, long_run_ticks: prior.long_run_ticks }));
        expect(retained.trace).toMatchObject({ mode: "retained", reused_long_run: true, judged_offsets: [0] });
        expect(retained.trace.interval).toEqual(captured.trace.interval);
        const retained_clock = candidate(assessment, retained.run.check);
        expect(trialFactsOf(retained_clock, retained).events.wake_ups?.first_tick).toBe(captured.trace.interval!.first_tick);
        expect(trialFactsOf(retained_clock, planned).events.wake_ups?.first_tick).toBeNull();
        const next = candidate(assessment, withListedCounters(continued.run.check, { ...continued.run.check.counters! }));
        expect(trialFactsOf(next, continued).starts?.trace).toBe(continued.trace);
        for (const wrong of [captured, { run: continued.run, trace: captured.trace }]) {
            const rejected = trialFactsOf(next, wrong);
            expect(rejected.starts?.trace).toBeNull();
            expect(rejected.events.wake_ups?.first_tick).toBeNull();
        }
    });
});

it("keeps compact continuations stock-free and refuses to transfer a capture across jobs or controls", async () => {
    const { observeVerification, compactCapture, sourceOf } = await import("./record");
    const events: import("./record").VerificationEvent[] = [];
    const inputs = [1, 73, 145].map(n => OpenRange.from(n, n + 23));
    const outputs = [0, 36, 72, 108, 144, 180].map(n => OpenRange.from(n, n + 3));
    const windows = new Map(Array.from({ length: 6 }, (_, i) => ["inserter:" + (i + 1), i % 2 ? outputs : inputs] as const));
    const compact = observeVerification(event => events.push(event), () => {
        const run = checks.verifiedCheck("capture", config, windows, 216, quiet, 4, undefined, undefined,
            undefined, false, "loop-windows", {}, "long-run");
        expect(run.stock).toBeDefined();
        const saved = compactCapture(run);
        expect("stock" in saved).toBe(false);
        expect(saved.result).toBe(run.result);
        expect(sourceOf(saved, true)?.observation.run).toBe(saved);
        expect(sourceOf(run)).toBeUndefined();
        expect(sourceOf({ ...saved }, true)).toBeUndefined();
        const next = checks.completedAsBuiltCheck(config, windows, 216, quiet, saved, 4);
        expect(next.check).not.toBe(saved.check);
        expect(events.at(-1)).toMatchObject({ kind: "starts", diagnostics: { coverage: "sampled" } });
        checks.completedAsBuiltCheck(config, new Map(), 216, quiet, saved, 4);
        expect(events.at(-1)).toMatchObject({ kind: "gap" });
        return saved;
    });
    observeVerification(() => {}, () => expect(sourceOf(compact, true)).toBeUndefined());
    const run = checks.verifiedCheck("capture", config, windows, 216, quiet, 4, undefined, undefined,
        undefined, false, "loop-windows", {}, "long-run");
    const unobserved = compactCapture(run);
    expect("stock" in unobserved).toBe(false);
    expect("result" in unobserved).toBe(false);
    const finished = checks.completedAsBuiltCheck(config, windows, 216, quiet, unobserved, 4);
    expect("result" in finished).toBe(false);
    expect(finished.check.start_phases_checked).toBeGreaterThan(1);
});

it("binds only effective as-built inputs when a confirmed check supplies the long run", async () => {
    const { observeVerification } = await import("./record");
    const { withTrialWiring } = await import("../../plan/unclocked-run-types");
    const { withWitnessDeciderOrder } = await import("../../installation");
    const inputs = [1, 73, 145].map(n => OpenRange.from(n, n + 23));
    const outputs = [0, 36, 72, 108, 144, 180].map(n => OpenRange.from(n, n + 3));
    const windows = new Map(Array.from({ length: 6 }, (_, i) => ["inserter:" + (i + 1), i % 2 ? outputs : inputs] as const));
    const events: import("./record").VerificationEvent[] = [];
    observeVerification(event => events.push(event), () => {
        const search = { ...config, overrides: { ...config.overrides, derive_clock_windows: false } };
        const run = checks.verifiedCheck("confirm", search, windows, 216, quiet, spans.FULL_CHECK_START_PHASES);
        expect(run.check.holds).toBe(true);
        const reuse = (on: typeof base = config, controls = windows, period = 216, pickup = false,
            swings: import("../../plan/unclocked-run-types").FractionalSwings = {}) => {
            checks.verifiedCheck("check", on, controls, period, quiet, 4, undefined, undefined,
                { run, long_run_ticks: losses.FREE_RUNNING_CHECK_TICKS }, pickup, undefined, swings);
            const last = events.at(-1);
            if (last?.kind !== "starts") throw Error("missing observation");
            return last.diagnostics;
        };
        const different = { cross_proposal: true, coverage: "different" };
        expect(reuse({ ...config, inserters: [...config.inserters].reverse() })).toMatchObject(different);
        expect(reuse(withTrialWiring(config, () => new Set()))).toMatchObject(different);
        expect(reuse(config, new Map([...windows].reverse()))).toMatchObject(different);
        expect(reuse(config, new Map(windows).set("inserter:1", outputs))).toMatchObject(different);
        expect(reuse(config, windows, 217)).toMatchObject(different);
        expect(reuse(config, windows, 216, true)).toMatchObject(different);
        expect(reuse(config, windows, 216, false, { fractional_swings: true })).toMatchObject(different);
        expect(withWitnessDeciderOrder(true, () => reuse())).toMatchObject(different);
        expect(reuse()).toMatchObject({ cross_proposal: false, coverage: "sampled" });
        expect(spans.withStartPhaseProof(true, () => reuse()).coverage).toBe("different");
    });
});

it("gives a rounded clock without its own trial no comparison and no trace", async () => {
    const { ordinaryPlan } = await import("./ordinary-plan");
    const { bindJudgment } = await import("./provenance");
    const { observeVerification, recordListing, recordStarts, verificationRequest } = await import("./record");
    const { bindOutputControls } = await import("./worker-controls");
    const events: import("./record").VerificationEvent[] = [];
    const rounded_config = { inserters: [], setpoint: { copies: 2 } } as unknown as typeof base;
    observeVerification(event => events.push(event), () => verificationRequest(rounded_config, {}, () => {
        const request = { prove_selected_clock: false, prove_start_phases: false, confirmation_cut: true };
        const plan = ordinaryPlan(request, "default", { kind: "quick" }, {
            cycle: { numerator: 49, denominator: 2 }, pickup_phase_cycles: false, pickups: () => [],
        });
        const trace: import("./coverage").StartTrace = {
            period: 24.5, counter: plan.counter, requested_offsets: plan.offsets, requested_phases: 12,
            long_run_ticks: 0, pickup_phase_cycles: false, pickups: [], mode: "sampled", exhaustive_requested: false,
            effective_phases: 12, reused_first_span: false, reused_long_run: false, judged_offsets: [0, 2],
        };
        const check = { holds: false, actual_output_items: 0, start_phases_checked: 2, failed_start_offset: 2 };
        bindJudgment(check, trace);
        const run = { check, result: {}, stock: {} } as unknown as import("../../trial/trial-as-built").AsBuiltRun;
        recordStarts(plan, { run, trace }, rounded_config, "controls");
        const clock = {
            maker: "maker",
            rounded: { window_cycle_ticks: 24, tried_on_its_window_cycle: false },
            assessment: { holds: false, disturbance_trial: null },
            result: { stability_check: { as_built: check }, clock_windows: {}, output_cycle_plan: {}, simulation_duration: { ticks: 24.5 } },
        } as unknown as ClockAlternative;
        bindOutputControls(clock, rounded_config, new Map(), new Set());
        recordListing(clock, undefined, { copies_skipped: true, early_stop: false },
            () => [{ loss: "none" }, { loss: "none", copies_run: 1, reading: 0, layout_index: 0 }]);
        expect(events.at(-1)).toMatchObject({ kind: "listing", comparison: undefined, facts: { starts: { trace: null } } });
    }));
});
