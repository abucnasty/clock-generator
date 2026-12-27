import { compactCapture } from "../search/verification/record";
import type { Config } from "../../config";
import type { SerializableClockWindows } from "../clock/clock";
import { sharedItemDeadlockRisks } from "../explain/deadlock-risk";
import { completedClockCheck } from "../plan/unclocked-run";
import type { UnclockedRun } from "../plan/unclocked-run-build";
import type { GenerateClockOptions } from "../plan/unclocked-run-types";
import { disturbanceTrialVerdictOf } from "../trial/trial";
import type { DisturbanceTrialVerdict } from "../trial/disturbance-trial";
import { noteMakerCopiesVerdict, verdictWithCopies, type VerdictWithCopies } from "../shared-lanes/copies-verdict";
import { copiesFailureCause } from "../assessment";
import { reasonOf, type MakerReason } from "../run-log/maker-log";
import { withLaneCheckScope } from "../shared-lanes/lane-check-observer";
import { windowMap } from "../installation";
import { finishedClock, marginFailureOf, type MarginFailure } from "./round-robin-polling";
import { partKey, sourceObservations, type CoordinatedSourcesPart } from "./coordinated-sources-parts";
import { quiet, tiledWindows, type Trial } from "./coordinated-sources-groups";

/**
 * The checks of the compositions of Coordinated Sources on one plan (`sharedPlan`), each made once a composition: the count, the whole
 * check, the margin, the losses on one copy and the verdict with the copies. The search asks them, and so does the step that tries the
 * neighbours of the settings the search ended on (sources-end.ts), so that both hold a composition to the same.
 */
export function compositionTrials(config: Config, made: UnclockedRun, recommended: CoordinatedSourcesPart) {
    const shared_ticks = recommended.window_cycle_ticks;
    const lean: GenerateClockOptions = { logger: quiet, verify_as_built: true, loop_windows: false, modulo_blueprint: false, fuel_consumption_view: false };
    const trials = sourceObservations(shared_ticks, (windows, left_open): Trial => {
        const map = windowMap(windows);
        let check_to_long_run: Trial["check_to_long_run"];
        const result = finishedClock(made, map, [], lean, left_open, undefined, { through: "long-run", onAsBuilt: run => { check_to_long_run = compactCapture(run); } });
        const as_built = result.stability_check.as_built;
        const holds_to_long_run = as_built?.holds === true;
        const trial: Trial = { windows, map, result, holds_to_long_run, check_to_long_run: holds_to_long_run ? check_to_long_run : undefined,
            wake_ups: as_built?.wake_ups?.wake_ups_per_minute ?? null };
        return trial;
    });
    // the whole check of a composed clock, made once: the check run through gives the same (completedClockCheck)
    const holdsOf = (trial: Trial): boolean => {
        if (trial.holds === undefined) {
            if (!trial.holds_to_long_run || trial.check_to_long_run === undefined) trial.holds = trial.holds_to_long_run;
            else {
                const check = completedClockCheck(made, trial.map, trial.check_to_long_run).check;
                trial.result = { ...trial.result, stability_check: { ...trial.result.stability_check, holds: check.holds, as_built: check } };
                trial.holds = check.holds;
                trial.check_to_long_run = undefined;
            }
        }
        return trial.holds;
    };
    const deadlock_risk = sharedItemDeadlockRisks(made.run.entity_registry).length > 0;
    // the disturbance trials of a composition on one copy, asked on the build's config as the listing asks for the clock it lists: one key
    // from both sides (disturbanceTrialKey), so that the listing's trials of the clock made are the maker's. The plan's config would carry
    // the recommended clock's cycles (`overrides.lcm`), which the key keeps on a build with inserters outside the plan.
    const lossOf = (trial: Trial): DisturbanceTrialVerdict | null => {
        if (trial.loss === undefined) trial.loss = disturbanceTrialVerdictOf(config, trial.result, quiet).disturbance_trial;
        return trial.loss;
    };
    const marginOf = (trial: Trial): MarginFailure | null => {
        if (trial.margin === undefined) {
            trial.margin = marginFailureOf(made, windowMap(trial.windows), shared_ticks);
        }
        return trial.margin;
    };

    // the verdict with the copies of a composition that holds as a whole, made once a composition, as the listing judges the clock it
    // lists (copies-verdict.ts): on the build's config with the clock's output swings, the clock's own windows and its expected items,
    // so that the run memo's keys are the listing's and the listing's judgement of the clock made is no second run
    // The keys keep the order of the windows' members. The recommended clock composed is the recommended clock, which the listing judges
    // on its own windows: its members are put in the recommended clock's order, so that its judgement is a hit too.
    const recommended_windows = tiledWindows(recommended.windows, recommended.window_cycle_ticks, shared_ticks);
    const recommended_key = partKey({ window_cycle_ticks: shared_ticks, windows: recommended_windows });
    const judgedWindowsOf = (trial: Trial): SerializableClockWindows => {
        const windows = trial.result.clock_windows;
        if (partKey({ window_cycle_ticks: shared_ticks, windows: trial.windows }) !== recommended_key) return windows;
        const order = Object.keys(recommended_windows).filter(id => id in windows);
        return Object.fromEntries([...order, ...Object.keys(windows).filter(id => !(id in recommended_windows))].map(id => [id, windows[id]]));
    };
    const copiesVerdictOf = (trial: Trial): VerdictWithCopies | null => {
        if (trial.with_copies === undefined) {
            const clock = { config: { ...config, overrides: { ...config.overrides, terminal_swing_count: trial.result.used_terminal_swing_count } },
                windows: judgedWindowsOf(trial), window_cycle_ticks: shared_ticks, expected_output_items: trial.result.stability_check.expected_output_items };
            // the maker's own judgement, in the scope of its own for the observer of the lane checks (lane-check-observer.ts)
            trial.with_copies = withLaneCheckScope("internal", () => {
                const made = !holdsOf(trial) ? null : verdictWithCopies(clock, () => lossOf(trial)?.survives === true,
                    config.overrides?.disturbance_trials_on_copies !== false, "Coordinated Sources", quiet);
                noteMakerCopiesVerdict("Coordinated Sources", clock, made, quiet);
                return made;
            });
        }
        return trial.with_copies;
    };
    const holdsWithCopies = (trial: Trial): boolean => copiesVerdictOf(trial)?.holds === true;
    const copiesReasonOf = (trial: Trial): MakerReason => reasonOf("does_not_hold_with_copies",
        { check: copiesFailureCause(copiesVerdictOf(trial)) === "shared_lane_loss" ? "shared_lanes" : "loss_trials" });
    return { trialOf: trials.trialOf, get size() { return trials.size; }, holdsOf, lossOf, marginOf, copiesVerdictOf, holdsWithCopies, copiesReasonOf, deadlock_risk, recommended_key,
        /** The wakeups a minute of a composition counted before, null where it did not hold the long run; undefined for one not counted */
        knownCountOf: (windows: SerializableClockWindows): number | null | undefined => countOf(trials.known(windows)) };
}

/** What the search ranks a composition by: its wakeups a minute where it holds the long run that counts them, else null */
export function countOf(trial: Trial): number | null;
export function countOf(trial: Trial | undefined): number | null | undefined;
export function countOf(trial: Trial | undefined): number | null | undefined {
    return trial === undefined ? undefined : trial.holds_to_long_run ? trial.wake_ups : null;
}
