import { describe, expect, it } from "vitest";
import {
    aggregateRecoveryCoverage, clockVerdictOf, copiesRecoveryCoverage, type ClockAssessment, type RecoveryCoverage,
} from "../../assessment";
import type { DisturbanceTrialVerdict } from "../../trial/disturbance-trial";
import type { CopiesTrialVerdict } from "../../shared-lanes/shared-lane-trial";
import { findFailedClause, recoveryUntried, type FindTopology } from "./eligibility";

// eligibility.ts belongs to the light entry, so it reads the trial data by a rule of its own instead of importing the
// coverage of verdict.ts. These tests notice when the two rules drift apart.

type TrialData = Pick<ClockAssessment, "disturbance_trial" | "disturbance_trial_not_tried">;

const lane = { belt_id: 2, lane: 1 };
const one_copy: FindTopology = { modelled: [], shared: [], copies_trials_enabled: true };
const several_copies: FindTopology = { ...one_copy, modelled: [lane] };

const recovers: DisturbanceTrialVerdict = { survives: true, broken_by: [], recovered_after_window_cycles: 1 };
const breaks: DisturbanceTrialVerdict = { survives: false, broken_by: ["coal stops arriving"], recovered_after_window_cycles: null };
const copies_recover: CopiesTrialVerdict = { survives: true, lanes: ["2/1"], expected_output_items: 96, recovered_after_window_cycles: 1 };
const copies_break: CopiesTrialVerdict = { ...copies_recover, survives: false, broken_by: "coal stops arriving", recovered_after_window_cycles: null };

/** A state that the types forbid, as only stored data of another version can hold it */
const forbidden = <T>(state: unknown) => state as T;

/** A clock that qualifies in everything but, perhaps, its recovery */
function assessmentOf(trial: TrialData): ClockAssessment {
    return { holds: true, items_per_second: 2, wake_ups_per_minute: null, start_dependence: null, ...trial };
}

function failedClauseOf(trial: TrialData, topology: FindTopology) {
    const assessment = assessmentOf(trial);
    return findFailedClause({
        id: "takt_batches_observed", verdict: clockVerdictOf(assessment), assessment,
        ranking: { meets_target_rate: true, rate_off_target: 0, holds_expected_output: true, wake_ups_per_minute: null, window_count: 2 },
    }, topology);
}

const onCopies = (on_copies: CopiesTrialVerdict | undefined): TrialData => ({ disturbance_trial: { ...recovers, on_copies } });

describe("the two rules that read a clock's recovery agree", () => {
    it.each<[state: string, trial: TrialData, coverage: RecoveryCoverage]>([
        ["null with the reason", { disturbance_trial: null, disturbance_trial_not_tried: "unsupported" }, "not_tried"],
        ["partial: a loss was not tried", { disturbance_trial: { ...recovers, not_tried: ["coal stops arriving"] } }, "partial"],
        ["partial: a trial beside a reason", { disturbance_trial: recovers, disturbance_trial_not_tried: "stopped" }, "partial"],
        ["partial: an empty list of losses not tried", { disturbance_trial: { ...recovers, not_tried: [] } }, "partial"],
        ["failed", { disturbance_trial: breaks }, "failed"],
        ["failed, with a loss not tried", { disturbance_trial: { ...breaks, not_tried: ["iron plate stops arriving"] } }, "failed"],
        ["complete", { disturbance_trial: recovers }, "complete"],
    ])("on one copy: %s", (_state, trial, coverage) => {
        expect(aggregateRecoveryCoverage(trial)).toBe(coverage);
        expect(failedClauseOf(trial, one_copy)).toBe(coverage === "complete" ? undefined : "one_copy_recovery");
        expect(recoveryUntried(assessmentOf(trial))).toBe(coverage === "not_tried");
    });

    it.each<[state: string, copies: CopiesTrialVerdict | undefined, coverage: RecoveryCoverage]>([
        ["absent", undefined, "not_tried"],
        ["null, which the types forbid", forbidden<undefined>(null), "not_tried"],
        ["not tried", { ...copies_recover, lanes: [], not_tried: "stopped" }, "not_tried"],
        ["not tried, with its lanes", { ...copies_recover, not_tried: "stopped" }, "not_tried"],
        ["not tried, with an empty reason", { ...copies_recover, not_tried: "" }, "not_tried"],
        ["some copies not judged", { ...copies_recover, copies_not_judged: [2] }, "partial"],
        ["an empty list of copies not judged", { ...copies_recover, copies_not_judged: [] }, "complete"],
        ["failed", copies_break, "failed"],
        ["complete", copies_recover, "complete"],
    ])("on several copies: %s", (_state, copies, coverage) => {
        const trial = onCopies(copies);
        // one copy recovers in every row, so that only the trial on the copies decides
        expect(aggregateRecoveryCoverage(trial)).toBe("complete");
        expect(copiesRecoveryCoverage(copies)).toBe(coverage);
        expect(failedClauseOf(trial, several_copies)).toBe(coverage === "complete" ? undefined : "copies_recovery");
    });
});

describe("the two rules that read a clock's recovery differ", () => {
    it.each<[state: string, trial: TrialData]>([
        ["without a reason", forbidden<TrialData>({})],
        ["with a reason", forbidden<TrialData>({ disturbance_trial_not_tried: "unsupported" })],
    ])("on an absent trial %s, which the types forbid: the coverage throws, Find names the recovery", (_state, trial) => {
        expect(() => aggregateRecoveryCoverage(trial)).toThrow(TypeError);
        expect(failedClauseOf(trial, one_copy)).toBe("one_copy_recovery");
        expect(recoveryUntried(assessmentOf(trial))).toBe(false);
    });

    it("on a null trial without the reason: the coverage is not_tried, recoveryUntried says no", () => {
        const trial: TrialData = { disturbance_trial: null };
        expect(aggregateRecoveryCoverage(trial)).toBe("not_tried");
        expect(failedClauseOf(trial, one_copy)).toBe("one_copy_recovery");
        expect(recoveryUntried(assessmentOf(trial))).toBe(false);
    });

    it("on copies that were not tried: the copies' coverage is not_tried, recoveryUntried reads one copy only", () => {
        const copies: CopiesTrialVerdict = { ...copies_recover, lanes: [], not_tried: "stopped" };
        expect(copiesRecoveryCoverage(copies)).toBe("not_tried");
        expect(recoveryUntried(assessmentOf(onCopies(copies)))).toBe(false);
    });

    it("on copies tried without a lane they share: the coverage is complete, Find names the copies", () => {
        const copies: CopiesTrialVerdict = { ...copies_recover, lanes: ["3/1"] };
        expect(copiesRecoveryCoverage(copies)).toBe("complete");
        expect(failedClauseOf(onCopies(copies), several_copies)).toBe("copies_recovery");
    });

    it("on copies without the list of lanes, which the types forbid: the coverage is complete, Find throws", () => {
        const copies = forbidden<CopiesTrialVerdict>({ ...copies_recover, lanes: undefined });
        expect(copiesRecoveryCoverage(copies)).toBe("complete");
        expect(() => failedClauseOf(onCopies(copies), several_copies)).toThrow(TypeError);
    });
});
