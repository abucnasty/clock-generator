import { describe, expect, it } from "vitest";
import { sharedLaneLossesOf } from "./shared-lanes/copies-verdict";
import { SecondaryPlanningInvariantError } from "./candidates/round-robin-polling-primitive-policy";
import type { SharedLaneJudgement } from "./shared-lanes/shared-lane-verdict-types";
import { ClockAssessment, clockVerdictOf } from "./assessment";

describe("the shared-lane losses of a clock whose check cannot run", () => {
    const logger = { log() { }, warn() { }, error() { }, debug() { } };
    const passes: SharedLaneJudgement = { losses: [], fast_check_passes: true, simulated: true, longer_run: false, lanes: ["1/1"] };

    it("are one loss that says the lanes could not be checked and why, so the clock is not stable", () => {
        const losses = sharedLaneLossesOf(() => { throw new Error("Lane 1 of belt 9 is not in the config"); }, "Takt Batches", logger);
        expect(losses).toEqual([{ kind: "not_checked", reason: "Lane 1 of belt 9 is not in the config",
            text: "The lanes its copies share could not be checked: Lane 1 of belt 9 is not in the config." }]);
        const assessment: ClockAssessment = { holds: true, disturbance_trial: null, items_per_second: 80, wake_ups_per_minute: 200,
            start_dependence: null, shared_lane_losses: [...losses] };
        expect(clockVerdictOf(assessment)).toBe("unstable");
    });

    it("carry the code of a missing feature where the simulator does not run the check yet, with the same verdict", () => {
        const reason = "a run of the copies with a made-up entity (not ported)";
        const losses = sharedLaneLossesOf(() => { throw new Error(reason); }, "Takt Batches", logger);
        expect(losses).toEqual([{ kind: "not_checked", reason, code: "missing_feature",
            text: `The generator cannot do a check of the lanes its copies share at this time: ${reason}.` }]);
        const assessment: ClockAssessment = { holds: true, disturbance_trial: null, items_per_second: 80, wake_ups_per_minute: 200,
            start_dependence: null, shared_lane_losses: [...losses] };
        expect(clockVerdictOf(assessment)).toBe("unstable");
        // any other error has no code
        expect(sharedLaneLossesOf(() => { throw new Error("Lane 1 of belt 9 is not in the config"); }, "Takt Batches", logger)[0]).not.toHaveProperty("code");
    });

    it("are the check's own where it runs", () => {
        expect(sharedLaneLossesOf(() => passes, "Takt Batches", logger)).toEqual([]);
    });

    it("throw an internal error of the generator on", () => {
        expect(() => sharedLaneLossesOf(() => { throw new SecondaryPlanningInvariantError("broken"); }, "Takt Batches", logger))
            .toThrow(SecondaryPlanningInvariantError);
    });
});
