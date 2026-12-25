import { describe, expect, it } from "vitest";
import type { DisturbanceTrialVerdict } from "../trial/disturbance-trial";
import type { CopiesTrialVerdict } from "../shared-lanes/shared-lane-trial";
import { copiesRecoveryCoverage, aggregateRecoveryCoverage, recoveryTrialPasses } from "./verdict";

const survived: DisturbanceTrialVerdict = { survives: true, broken_by: [], recovered_after_window_cycles: 0 };
const copies_survived: CopiesTrialVerdict = { survives: true, lanes: ["1/1"], expected_output_items: 10, recovered_after_window_cycles: 0 };

describe("aggregate recovery coverage", () => {
    it("keeps untried and incomplete evidence distinct from failure", () => {
        expect(aggregateRecoveryCoverage({ disturbance_trial: null })).toBe("not_tried");
        expect(aggregateRecoveryCoverage({ disturbance_trial: null, disturbance_trial_not_tried: "unsupported" })).toBe("not_tried");
        expect(aggregateRecoveryCoverage({ disturbance_trial: { ...survived, not_tried: ["iron stops arriving"] } })).toBe("partial");
        expect(aggregateRecoveryCoverage({ disturbance_trial: survived, disturbance_trial_not_tried: "partial" })).toBe("partial");
        expect(aggregateRecoveryCoverage({ disturbance_trial: { ...survived, survives: false, not_tried: ["iron stops arriving"] } })).toBe("failed");
        expect(aggregateRecoveryCoverage({ disturbance_trial: survived })).toBe("complete");
    });
});

describe("copies recovery coverage", () => {
    it("keeps untried and unjudged copies distinct from failure", () => {
        expect(copiesRecoveryCoverage(null)).toBe("not_tried");
        expect(copiesRecoveryCoverage(undefined)).toBe("not_tried");
        expect(copiesRecoveryCoverage({ ...copies_survived, not_tried: "" })).toBe("not_tried");
        expect(copiesRecoveryCoverage({ ...copies_survived, survives: false, not_tried: "stopped" })).toBe("not_tried");
        expect(copiesRecoveryCoverage({ ...copies_survived, copies_not_judged: [2] })).toBe("partial");
        expect(copiesRecoveryCoverage({ ...copies_survived, survives: false })).toBe("failed");
        expect(copiesRecoveryCoverage(copies_survived)).toBe("complete");
    });
});

describe("recovery trial pass judgment", () => {
    const proven_ok = { recovers: true, ends_in: [8, 12], ends_in_on_the_clock: [10, 10], proven: true };
    const proven_uneven = { recovers: true, ends_in: [8, 12], proven: true };

    it("rejects unjudged copies and enforces exact witness bins only when requested", () => {
        expect(recoveryTrialPasses(proven_uneven, undefined, undefined, 10, false)).toBe(true);
        expect(recoveryTrialPasses(proven_uneven, undefined, undefined, 10, true)).toBe(false);
        expect(recoveryTrialPasses(proven_ok, undefined, undefined, 10, true)).toBe(true);
        expect(recoveryTrialPasses(proven_ok, undefined, [2], 10, false)).toBe(false);
        expect(recoveryTrialPasses({ ...proven_ok, recovers: false }, undefined, undefined, 10, false)).toBe(false);
    });
});
