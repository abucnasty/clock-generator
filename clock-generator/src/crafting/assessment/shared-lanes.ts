/**
 * The verdict of a clock with the copies that share a lane, as values (docs/stability.md, "Copies that share a lane"): what the
 * check of the lanes found, and whether the clock holds with the copies and why not. The checks themselves run in
 * copies-verdict.ts; every reader of their result decides here.
 */
import type { CopiesTrialVerdict } from "../shared-lanes/shared-lane-trial";
import type { SharedLaneJudgement, SharedLaneLoss } from "../shared-lanes/shared-lane-verdict-types";

/**
 * The lanes the copies share could not be checked: the check stopped with an error (a config it cannot lay out the
 * copies of, for one). A clock is never taken to hold on lanes that were not checked, so this is a loss of its own.
 */
export interface SharedLanesNotChecked {
    kind: "not_checked";
    /** The message of the error the check stopped with */
    reason: string;
    /** The sentence the result shows */
    text: string;
    /**
     * `missing_feature`: the simulator does not run this check yet (its refusal says so, `isMissingFeature`): a feature the
     * generator does not have, not a fault of the build or the clock; absent for any other error
     */
    code?: "missing_feature";
}


/** What keeps a clock from being stable on the lanes its copies share: a taker that loses swings, or lanes that could not be checked */
export type ClockSharedLaneLoss = SharedLaneLoss | SharedLanesNotChecked;


/** The loss of a clock whose shared lanes could not be checked, for the reason given, with its code where it has one */
export function sharedLanesNotChecked(reason: string, code?: SharedLanesNotChecked["code"]): SharedLanesNotChecked {
    const end = /[.!?]$/.test(reason) ? "" : ".";
    if (code === "missing_feature") {
        return { kind: "not_checked", reason, text: `The generator cannot do a check of the lanes its copies share at this time: ${reason}${end}`, code };
    }
    return { kind: "not_checked", reason, text: `The lanes its copies share could not be checked: ${reason}${end}` };
}


/** Whether the loss is that the lanes could not be checked, not a taker that loses swings */
export function isNotChecked(loss: ClockSharedLaneLoss): loss is SharedLanesNotChecked {
    return "kind" in loss && loss.kind === "not_checked";
}


/** The check of a clock's shared lanes: its losses (one that says so where the check stopped), and the judgement where the check ran */
export interface SharedLaneCheck {
    losses: readonly ClockSharedLaneLoss[];
    judgement: SharedLaneJudgement | null;
}


/** What the rows of the checked lanes read of a check of the shared lanes (checked-lanes.ts) */
export type SharedLaneCheckRead = SharedLaneJudgement | { stopped: SharedLanesNotChecked } | null;


/** The loss that says the check stopped, where it stopped; else its judgement; null where no check was made or it kept none */
export function sharedLaneCheckRead(check: SharedLaneCheck | null): SharedLaneCheckRead {
    const stopped = check?.losses.find(isNotChecked);
    return stopped !== undefined ? { stopped } : check?.judgement ?? null;
}


/**
 * Whether a clock holds with the copies: no swing lost on a shared lane (lanes not checked count as a loss), and every copy back
 * after every trial on the copies that was made (`copies_trial` null where none was made)
 */
export function holdsWithCopies(check: SharedLaneCheck, copies_trial: CopiesTrialVerdict | null): boolean {
    return check.losses.length === 0 && (copies_trial === null || copies_trial.survives);
}


/** Why a clock does not hold with the copies: a loss on the lanes they share, else a failed trial on the copies */
export type CopiesFailureCause = "shared_lane_loss" | "copies_trial_failed";


/** Why a verdict with the copies does not hold (`CopiesFailureCause`); undefined where it holds or no verdict was made */
export function copiesFailureCause(verdict: { holds: boolean; lane_check: SharedLaneCheck } | null | undefined): CopiesFailureCause | undefined {
    if (verdict === null || verdict === undefined || verdict.holds) return undefined;
    return verdict.lane_check.losses.length > 0 ? "shared_lane_loss" : "copies_trial_failed";
}
