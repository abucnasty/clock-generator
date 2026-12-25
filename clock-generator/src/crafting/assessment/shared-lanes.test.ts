import { describe, expect, it } from "vitest";
import type { CopiesTrialVerdict } from "../shared-lanes/shared-lane-trial";
import type { SharedLaneJudgement, SharedLaneLoss } from "../shared-lanes/shared-lane-verdict-types";
import { copiesFailureCause, holdsWithCopies, sharedLaneCheckRead, sharedLanesNotChecked, type SharedLaneCheck } from "./shared-lanes";

const judgement: SharedLaneJudgement = { losses: [], fast_check_passes: true, simulated: true, longer_run: false, lanes: ["1/1"] };
const stopped = sharedLanesNotChecked("Lane 1 of belt 9 is not in the config");
const taker_loss = { text: "A taker of copy 2 loses swings." } as SharedLaneLoss;
const trial = (survives: boolean): CopiesTrialVerdict => ({ survives, lanes: ["1/1"], expected_output_items: 4, recovered_after_window_cycles: null });
const check = (losses: SharedLaneCheck["losses"], judged: SharedLaneJudgement | null = judgement): SharedLaneCheck => ({ losses, judgement: judged });

describe("what the rows of the checked lanes read of a check of the shared lanes", () => {
    it("reads the loss that says the check stopped before any judgement", () => {
        expect(sharedLaneCheckRead(check([stopped], null))).toEqual({ stopped });
        expect(sharedLaneCheckRead(check([taker_loss, stopped]))).toEqual({ stopped });
    });

    it("reads the judgement of a check that ran, and nothing where no check was made", () => {
        expect(sharedLaneCheckRead(check([taker_loss]))).toBe(judgement);
        expect(sharedLaneCheckRead(check([], null))).toBeNull();
        expect(sharedLaneCheckRead(null)).toBeNull();
    });
});

describe("whether a clock holds with the copies", () => {
    it("holds with no loss on a shared lane and no failed trial on the copies", () => {
        expect(holdsWithCopies(check([]), null)).toBe(true);
        expect(holdsWithCopies(check([]), trial(true))).toBe(true);
    });

    it("does not hold where a taker loses swings, the lanes were not checked, or a copy is not back after a trial", () => {
        expect(holdsWithCopies(check([taker_loss]), null)).toBe(false);
        expect(holdsWithCopies(check([stopped], null), null)).toBe(false);
        expect(holdsWithCopies(check([]), trial(false))).toBe(false);
    });
});

describe("why a clock does not hold with the copies", () => {
    it("names the shared lanes before the trials on the copies", () => {
        expect(copiesFailureCause({ holds: false, lane_check: check([taker_loss]) })).toBe("shared_lane_loss");
        expect(copiesFailureCause({ holds: false, lane_check: check([stopped], null) })).toBe("shared_lane_loss");
        expect(copiesFailureCause({ holds: false, lane_check: check([]) })).toBe("copies_trial_failed");
    });

    it("gives no cause where the clock holds or no verdict was made", () => {
        expect(copiesFailureCause({ holds: true, lane_check: check([]) })).toBeUndefined();
        expect(copiesFailureCause(null)).toBeUndefined();
        expect(copiesFailureCause(undefined)).toBeUndefined();
    });
});
