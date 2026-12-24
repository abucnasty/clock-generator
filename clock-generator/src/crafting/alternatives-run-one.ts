import { bindOutputControls } from "./search/verification/worker-controls";
import { openOrdinaryModel, findQualification, rankingOf, rankingWindowCount, ROUNDED_CLOCK_MAX_FAST, RoundedClock, roundedRateAllowed, type PreferenceModel, SMALLER_TIME_STUDY_MAKER } from "./search";
import { recording, recordListing, recordLosses } from "./search/verification/record";
import { ordinaryLossGroups } from "./search/verification/ordinary-plan";
import { excessLossOf } from "./random-margins";
import { activeOutputSwingPass, maximumOutputWait, NoAllowedOutputSwingCount, readsOutputWait, withInternalTerminalSwingCount } from './output-swing-pass';
import { outputLinesOfRun } from './plan/core-result';
import { rateDecimal } from '../config/setpoint-rate';
import { windowCycleTicks } from '../common/subtick-window-cycle';
import type { Config } from '../config';
import { Entity } from '../entities';
import { withListedCounters } from './search/verification/provenance';
import { withNetwork } from './inserter-counters';
import { createEntityRegistryFromConfig } from './sequence/config-registry';
import type { Logger } from '../common/logger';
import { disturbanceTrialsOf, lossLabel, lossLimitOf, reportOf, withEveryTrialCounted, type LossOutcome, type SkippedTrial, copiesRecoveryProofRows, recoveryProofRows, rememberCopiesRecovery } from './disturbance-trial';
import { sharedItemDeadlockRisks } from './deadlock-risk';
import { disturbanceTrialInsight, regionsJoinedInsights, beltPickupNotTestedInsights, chestDrillInsights, clockInsights, deadlockRiskInsight, dropSpacingInsights, lanesExactlyFullInsights, onePerCopyFeedInsights, assumedCopySpacingInsights, droppedOntoSharedLaneInsights, outputLineNotJudgedInsights, outputLinesInsights, sideLoadedDropInsights, startDependenceInsight, withWakeUpsFromStarts } from './insights';
import type { ChestDrillClock } from './chest-drill-windows';
import { chestDrillReasons, entityRoutesOf, planningRunMovedNothing, switchesNothing } from './enable-control-router';
import { clockBeltLabel } from './clock';
import { OpenRange } from '../data-types';
import { primitive_recovery_rows, verificationPlanningConfigOf } from './round-robin-polling-primitive-policy';
import { verifiedCheck } from './trial-as-built';
import { withConfirmationCut } from './confirmation-cut';
import { clockOnlyRunOf, rebuildWindowBlueprints } from './plan/unclocked-run';
import { BlueprintGenerationResult, SimulationStabilityCheck } from './plan/unclocked-run-types';
import { fractionalSwingsOf } from './plan/fractional-swings';
import { clockedByConfig } from './plan/unclocked-run-helpers';
import { CodedError, emitMakerLog, makerLogOn, noteClockCompletion, noteClockLanes, noteClockRun, noteTaktStep, reasonOf, reasonOfError, taktStepOf, timedCheck } from './maker-log';
import { notMadeEvent } from './maker-log-events';
import { loopStockBoundOf } from './candidates/loop-stock-bound';
import {
    clockRunProofOf, clockVerdictOf, isNotChecked, materializeReturnWitnesses, recoveryFailuresOf,
    recoveredOnSampledCounter, recoveryTrialPasses, sharedLaneCheckRead, withSampledCounterRecovery,
    type ClockAssessment, type ClockSharedLaneLoss, type ProofLedgerRow, type RecoveryProof, type SharedLaneCheck,
} from './assessment';
import { assessDisturbanceReport, DisturbanceTrialAssessment, disturbanceTrialVerdictOf, clockVerificationSignature, roundedClockTrial, startDependenceVerdictOf, withSettledOutput } from './trial';
import { AS_BUILT_START_PHASES, FULL_CHECK_START_PHASES, deciderBuildOrderOf, withExportedWiring } from './trial-core';
import { disturbanceTrialOf, FREE_RUNNING_CHECK_TICKS, LOOP_WINDOW_CHECK_TICKS, wakeUpsFromStartsOf } from './trial-long-run';
import type { WakeUpsFromStarts } from './wake-ups-from-starts';
import { alternativeIdOf, ChestDrillFallbackKind, ListingSettings, strategyListedAs, strategyOf } from './clock-strategy';
import { signalsPerMinuteOf } from './clock-signals';
import { StartDependence, startDependenceNote } from './start-dependence';
import type { NotMadeClock } from './why-not-stable';
import { DEFAULT_KICK_START_ITEMS } from './kick-start';
import { judgeSharedLanes, sharedLaneRunsOf } from './shared-lane-verdict';
import { buildFeeders, type ClockOnCopies, isInternalError, verdictWithCopies, VerdictWithCopies, type CopiesChecks } from './copies-verdict';
import { judgedConfigHashOf, type JudgedConfigHash } from './judged-config-hash';
import { emitLaneCheck, laneCheckObserved } from './lane-check-observer';
import { copyMembershipAssumed, lossOutcomeOnSharedLanes } from './shared-lane-model';
import { withTickPurpose } from './tick-ledger';
import { captureStaged, stagedCaptureOn, type StagedCapture } from './staged-capture';
import { currentBuildRegions } from './graph/build-regions';
import { currentRegionScope } from './candidates/region-lift';
import { mergedClockCheck } from './confirmation-cut';
import { checkedLanesOf } from './checked-lanes';
import { CheckedLanes } from './checked-lanes-types';
import { buildToNameOf } from './build-names';
import { copiesJudged, CopiesTrialVerdict } from './shared-lane-trial';
import { beatenBy, keepBeaten } from './incumbent';
import { assess_again, lossMode, startsPending, withLossMode, withStartsSettled, type AssessableClock } from './provisional';
import { offerPart, type CoordinatedSourcesPart } from './candidates/coordinated-sources-parts';
import { carryFindPreview, inFindMaker, noteFindJudgement, withdrawFindCheck, withdrawFindMaker } from './find-production-preview';
import { deciderOrderMatches, mergeCloseWindows, windowMap } from './installation';
import { acceptsWindowMerge, fastPercent, holds, keepsWindowMergeCost, outputCapacityPerSecond, sharedLaneLossNote, windowDeciderCount, windowMergeCostOf, withOutputSwings, withResolvedName, withSmallerTimeStudyMaker } from './alternatives-types';
import type { AlternativeDefinition, ClockAlternative, ClockAlternativeRun } from './alternatives-types';
import { SkippedWindowVariant, asBuiltNotes, beltNote, disturbanceTrialNote, itemsPerSecondOverCopies, movedNamed, plannedChestDrillWindows, wakeUpsFromStartsNote, withCopiesTrial } from './alternatives-definitions';
import type { HandRoomComparison, VerificationAssessment } from './alternatives-definitions';

/** The refusal of a clock that exports no control because its planning run moved no item (`planningRunMovedNothing`) */
function planningRunMovedNothingError(result: BlueprintGenerationResult): CodedError {
    const ticks = result.simulation_duration.ticks;
    return new CodedError(`Its planning run moved no items in ${ticks} ticks. No enable window came from it.`,
        reasonOf("planning_run_moved_nothing", { window_cycle_ticks: ticks, expected_items: result.stability_check.expected_output_items }));
}

/**
 * A witness promises whole hands in every counter bin. A normal recovery can also pass by averaging a repeating
 * branch. Read the outcomes before they are reduced to the listing's verdict, so each loss runs only once.
 */
function exactWitnessRecovery(outcome: LossOutcome, period: number): boolean {
    if (!outcome.recovers || outcome.bin_ticks !== period || outcome.window_cycles_per_bin !== 1
        || outcome.trials.length !== outcome.planned_trials) return false;
    const indexes = new Set(outcome.trials.map(trial => trial.plan_index));
    return outcome.trials.every((trial, i) => indexes.has(i)
        && recoveryTrialPasses(trial, trial.copies, trial.copies_not_judged, outcome.expected_per_bin, true));
}

function witnessDisturbanceVerdict(config: Config, result: BlueprintGenerationResult, logger: Logger,
    progress?: (detail: string) => void): DisturbanceTrialAssessment {
    const built = withExportedWiring(verificationPlanningConfigOf(config, result), result);
    const { ticks, exact_ticks } = result.simulation_duration;
    const expected = result.stability_check.expected_output_items;
    const quiet: Logger = { log: () => {}, warn: () => {}, error: logger.error.bind(logger), debug: () => {} };
    try {
        const report = timedCheck("loss_trials_one_copy", () => withTickPurpose("trial_one_copy", () => disturbanceTrialOf(
            built, result.clock_windows, ticks, expected, quiet, { observe_repeat_proof: true },
            (_loss, i, total) => progress?.(`Trying loss trial ${i + 1}/${total}`), undefined, [],
            fractionalSwingsOf(result.output_cycle_plan, exact_ticks)), { claim: true }));
        recordLosses([report], false, true);
        const losses = report.losses.map(outcome => exactWitnessRecovery(outcome, ticks)
            ? outcome : { ...outcome, recovers: false, recovered_after_bins: null });
        return assessDisturbanceReport(reportOf(ticks, expected, report.undisturbed, losses, report.loss_limit, report.not_tried), report, true);
    } catch (error) {
        if (isInternalError(error)) throw error;
        const reason = error instanceof Error ? error.message : String(error);
        return { disturbance_trial: null, disturbance_trial_not_tried: reason };
    }
}

const WITNESS_COPY_CHECKS: CopiesChecks = {
    sharedLanes: (config, windows, window_cycle, logger, options) => judgeSharedLanes(config, windows, window_cycle, logger,
        { for_log: options?.for_log === true, feeders: buildFeeders() }),
    trials: (config, clock_windows, window_cycle, expected, logger) => {
        const model = sharedLaneRunsOf(config, undefined, buildFeeders());
        const lanes = model.lanes.filter(lane => lane.shared).map(lane => `${lane.belt_id}/${lane.lane}`);
        if (lanes.length === 0) return null;
        const period = windowCycleTicks(window_cycle);
        const windows = windowMap(clock_windows);
        const registry = createEntityRegistryFromConfig(config);
        const losses = disturbanceTrialsOf(registry, config.setpoint.item);
        const limit = lossLimitOf(registry);
        const assumed = model.readings.some(({ under, layouts }) => layouts.some(layout => copyMembershipAssumed(under, layout)));
        const base = { lanes, expected_output_items: expected, ...(assumed && { copy_membership_assumed: true as const }) };
        let recovered = 0;
        let sampled = false;
        let copies_run = 0;
        const rows: RecoveryProof[] = [];
        // the copies not judged and each partial copy judged at its share, published as the trials on the copies publish them
        const judged = copiesJudged();
        for (const [reading, { under, layouts }] of model.readings.entries()) {
            for (const [layout_index, layout] of layouts.entries()) {
                copies_run++;
                const at = { reading, layout_index };
                for (const loss of [{ kind: "none" as const }, ...losses]) {
                    const run = (skipped?: readonly SkippedTrial[]) => lossOutcomeOnSharedLanes(under, windows, window_cycle, layout, 1, logger, {
                        loss, window_cycle_ticks: period, expected_output_items: expected, loss_limit_ticks: limit?.ticks, observe_repeat_proof: true,
                        ...(skipped !== undefined && { skipped_trials: skipped }),
                    });
                    const outcome = withEveryTrialCounted(run(), skipped => run(skipped));
                    rows.push(...recoveryProofRows(outcome, copies_run, true, at));
                    judged.note(outcome, layout, copies_run);
                    if (!outcome.recovers || (loss.kind !== "none" && !exactWitnessRecovery(outcome, period))
                        || outcome.trials.some(trial => Boolean(trial.copies_not_judged?.length))) {
                        return rememberCopiesRecovery({ ...base, survives: false, broken_by: lossLabel(loss), recovered_after_window_cycles: null,
                            ...judged.fields() }, rows);
                    }
                    recovered = Math.max(recovered, (outcome.recovered_after_bins ?? 0) * outcome.window_cycles_per_bin);
                    sampled ||= recoveredOnSampledCounter(outcome);
                }
            }
        }
        return rememberCopiesRecovery(withSampledCounterRecovery({ ...base, survives: true, recovered_after_window_cycles: recovered,
            ...judged.fields() }, sampled), rows);
    },
};

const silent: Logger = { log: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

/**
 * The loss trials of a clock whose copies share a lane, from the copies alone: the build in the game is the copies, and each loss
 * tried on one copy is tried on them too. Without `loss` where they share none or one is not back after a loss (`fails`): the
 * trials of one copy then say what the clock does. So they do where results come by chance with a backlog of them to take up,
 * which is tried on one copy only (`excessLossOf`).
 */
function lossesOnCopies(on: Config, result: BlueprintGenerationResult): { loss?: DisturbanceTrialAssessment; fails: boolean } {
    const { ticks, exact_ticks } = result.simulation_duration;
    if (on.overrides?.disturbance_trials_on_copies === false) return { fails: false };
    if (result.random_margins !== undefined && excessLossOf(result.random_margins.crafting) !== null) return { fails: false };
    const { copies_trial, holds } = verdictWithCopies({
        config: withExportedWiring(withInternalTerminalSwingCount(on, result.used_terminal_swing_count), result),
        windows: result.clock_windows, window_cycle_ticks: exact_ticks ?? ticks, expected_output_items: result.stability_check.expected_output_items,
    }, () => true, true, "", silent, result.output_witness?.feed_gates ? WITNESS_COPY_CHECKS : undefined);
    if (copies_trial === null || !holds || copies_trial.not_tried !== undefined) return { fails: !holds };
    const { recovered_after_window_cycles } = copies_trial;
    return { fails: false, loss: { disturbance_trial: { survives: true, broken_by: [], recovered_after_window_cycles,
        recovered_after_ticks: recovered_after_window_cycles === null ? null : recovered_after_window_cycles * ticks } } };
}

/** Captures a clock for a staged generation's pool (`staged-capture.ts`): never a cut group's own clock inside the region step */
function captureForStaged(capture: Omit<StagedCapture, "slot" | "layer" | "pass">): void {
    if (stagedCaptureOn() && currentRegionScope() === undefined) captureStaged(capture);
}

/** What Coordinated Sources composes from of a clock that was not checked to its end (incumbent.ts) */
function beatenPart(definition: AlternativeDefinition, config: Config, result: BlueprintGenerationResult): CoordinatedSourcesPart {
    const { id, tuning_method } = strategyOf(definition.strategy, result, { destroyed_target: config.setpoint.counts === "destroyed",
        ...(definition.settings !== undefined && { definition_settings: definition.settings }) });
    return {
        name: definition.id, alternative_id: definition.id, verdict: "stable", holds: true, beaten: true, counted: true,
        wake_ups_per_minute: result.stability_check.as_built?.wake_ups?.wake_ups_per_minute ?? null,
        window_cycle_ticks: result.simulation_duration.ticks, windows: result.clock_windows,
        ...(id !== null && tuning_method !== null && { strategy: { id, tuning_method } }),
        ...(result.metered_takers !== undefined && { metered_takers: result.metered_takers }),
        ...(result.always_on_reasons !== undefined && { always_on: result.always_on_reasons }),
    };
}

export function runAlternativeOf(
    definition: AlternativeDefinition,
    config: Config,
    logger: Logger,
    report?: (detail: string) => void,
    /** Signatures of clocks another run assesses: a run that makes one of them again is merged away, so it skips assessing it */
    assessed?: ReadonlySet<string>,
    verification_cache?: Map<string, VerificationAssessment>,
    onNotMade?: (clock: NotMadeClock) => void,
    /**
     * List a clock that fails its first check by the mean of its long run (see `withSettledOutput`). That costs a
     * long run for each, and the rates only rank the selection where no clock holds, so it is done where the primary
     * clock does not hold (the primary's own run: where it does not hold itself).
     */
    settle_unstable?: boolean,
    comparison?: HandRoomComparison,
): ClockAlternativeRun | null {
    return runAlternativeOfWithModel(openOrdinaryModel(), definition, config, logger, report, assessed, verification_cache, onNotMade, settle_unstable, comparison);
}

export function runAlternativeOfWithModel(
    model: PreferenceModel,
    definition: AlternativeDefinition,
    config: Config,
    logger: Logger,
    report?: (detail: string) => void,
    /** Signatures of clocks another run assesses: a run that makes one of them again is merged away, so it skips assessing it */
    assessed?: ReadonlySet<string>,
    verification_cache?: Map<string, VerificationAssessment>,
    onNotMade?: (clock: NotMadeClock) => void,
    /**
     * List a clock that fails its first check by the mean of its long run (see `withSettledOutput`). That costs a
     * long run for each, and the rates only rank the selection where no clock holds, so it is done where the primary
     * clock does not hold (the primary's own run: where it does not hold itself).
     */
    settle_unstable?: boolean,
    comparison?: HandRoomComparison,
): ClockAlternativeRun | null {
    const copies = config.setpoint.copies ?? 1;
    let result: BlueprintGenerationResult;
    try {
        result = withSmallerTimeStudyMaker(definition.id, () => inFindMaker(definition.id, () => definition.run()));
        if (lossMode() !== "run") result = withStartsSettled(result);
    } catch (error) {
        if (error instanceof NoAllowedOutputSwingCount) {
            withdrawFindMaker(definition.id, "skipped");
            return null;
        }
        const refused = error instanceof CodedError
            && (error.reason.code === "keeps_recommended_clock" || error.reason.code === "no_search_pick");
        withdrawFindMaker(definition.id, error instanceof SkippedWindowVariant || refused ? "skipped" : "exception");
        if (isInternalError(error)) throw error;
        const reason = error instanceof Error ? error.message : String(error);
        logger.log(`Clock "${definition.label}" could not be generated: ${reason}`);
        onNotMade?.({ id: definition.id, label: definition.label, reason });
        if (onNotMade !== undefined) emitMakerLog(() => notMadeEvent(definition.id, reasonOfError(error)));
        return null;
    }
    if (planningRunMovedNothing(result)) {
        withdrawFindMaker(definition.id, "dropped");
        // an empty clock is not listed: it goes into the clocks not made, shown only where nothing holds
        const refusal = planningRunMovedNothingError(result);
        logger.log(`Clock "${definition.label}" could not be generated: ${refusal.message}`);
        onNotMade?.({ id: definition.id, label: definition.label, reason: refusal.message, only_where_nothing_holds: true });
        if (onNotMade !== undefined) emitMakerLog(() => notMadeEvent(definition.id, refusal.reason));
        return null;
    }
    const incumbent = holds(result) ? beatenBy(result.stability_check.as_built?.wake_ups?.wake_ups_per_minute) : undefined;
    if (incumbent !== undefined) {
        withdrawFindMaker(definition.id, "dropped");
        logger.log(`Clock "${definition.label}" not tried further: ${incumbent.label} is stable with fewer wake-ups`);
        offerPart(beatenPart(definition, config, result));
        keepBeaten(incumbent, () => runAlternativeOfWithModel(model, definition, config, logger, undefined, undefined, undefined, undefined, settle_unstable));
        return null;
    }
    const first_result = result;
    const { id } = definition;
    const signature = clockVerificationSignature(definition.planned_on ?? config, result);
    const merged = assessed?.has(signature) === true;
    if (merged && result.stability_check.as_built !== undefined) withdrawFindCheck(result.stability_check.as_built, "deduplicated");
    const originally_held = holds(result);
    // A site search still needs recovery evidence for a shortened confirmation, even if it merges away the clock.
    const check_merged = originally_held && result.stability_check.as_built?.confirmation_cut !== undefined;
    const compare_merged = merged && comparison?.assessMerged(result) === true;
    const list = (alternative: ClockAlternative, merged_windows?: ClockAlternative): ClockAlternativeRun => {
        // the pool of a staged generation holds every clock made, before the alias filter below drops it
        if (lossMode() === "assume" && held) {
            const again: Pick<AssessableClock, typeof assess_again> = { [assess_again]: () => runAlternativeOfWithModel(model,
                { ...definition, run: () => first_result }, config, logger, undefined, undefined, undefined, undefined, settle_unstable) };
            alternative = { ...alternative, ...again };
            if (merged_windows !== undefined) merged_windows = { ...merged_windows, ...again };
        }
        captureForStaged(merged ? { kind: "alias", maker: id, signature, clock: alternative, aliases: signature } : { kind: "made", maker: id, signature, clock: alternative });
        if (merged_windows !== undefined) captureForStaged({ kind: "window_merge", maker: id, signature, clock: merged_windows, replaces: alternative });
        if (!merged) {
            noteClockCompletion(alternative);
            if (merged_windows !== undefined) noteClockCompletion(merged_windows);
            return { signature, alternatives: [alternative], ...(merged_windows !== undefined && { merged_windows: { 0: merged_windows } }) };
        }
        if (compare_merged && comparison) comparison.alternative = alternative;
        return { signature, alternatives: [], merged_away: mergedClockCheck(originally_held, check_merged ? alternative : undefined) };
    };
    if (merged && !check_merged && !compare_merged) {
        // an alias returned before it is assessed: in a staged generation's pool as an unassessed record of its raw output
        captureForStaged({ kind: "alias", maker: definition.id, signature, raw: result, aliases: signature });
        return { signature, alternatives: [], merged_away: { holds: originally_held } };
    }
    const entity_registry = createEntityRegistryFromConfig(config);
    // the planning simulation drives inserters from inventory levels and can over- or undershoot
    // where the exported clock does not; in game, recordings matched the clock-only check
    let held = originally_held;
    const completed = result.primitive_round_robin_polling?.verification;
    // the verification of a provisional clock is only taken to pass
    const cached = completed?.signature === signature && completed.disturbance_trial.assumed === undefined ? { disturbance_trial: completed.disturbance_trial,
        disturbance_trial_not_tried: undefined, start_dependence: completed.start_dependence, recovery_proof_rows: completed[primitive_recovery_rows] }
        : verification_cache?.get(signature);
    const on_copies = cached || !held || lossMode() !== "run" ? undefined : lossesOnCopies(definition.planned_on ?? config, result);
    let loss: DisturbanceTrialAssessment = cached
        ? { disturbance_trial: cached.disturbance_trial, disturbance_trial_not_tried: cached.disturbance_trial_not_tried, recovery_proof_rows: cached.recovery_proof_rows }
        : !held ? { disturbance_trial: null } : on_copies?.loss ?? (result.output_witness?.feed_gates
            ? witnessDisturbanceVerdict(definition.planned_on ?? config, result, logger, report)
            : disturbanceTrialVerdictOf(definition.planned_on ?? config, result, logger, report));
    // the start phases last: a clock that does not get back from a loss needs none of them
    if (lossMode() === "run" && startsPending(result)) {
        if (held && loss.disturbance_trial?.survives !== false && on_copies?.fails !== true) {
            result = withStartsSettled(result);
            held = holds(result);
            if (!held) loss = { disturbance_trial: null };
        } else result = withLossMode("skip", () => withStartsSettled(result));
    }
    let used = definition;
    // the inserters of a loop on windows: a clock that does not meet goal 1 with them is made again with the loop's own
    // inserters always enabled, then with those out of the loop always enabled too, as every clock was before they had
    // windows (see trialWithLoopWindows), until one does
    const remakes = [
        { made: definition.withoutInLoopWindows, applies: (it: BlueprintGenerationResult) => (it.loop_windows?.in_loop_ids?.length ?? 0) > 0,
            what: "the enable windows of its loop's own inserters", left: "the loop's own inserters always enabled" },
        { made: definition.withoutLoopWindows, applies: (it: BlueprintGenerationResult) => it.loop_windows !== undefined,
            what: "the enable windows out of its loop", left: "always enabled" },
    ];
    for (const remake of remakes) {
        if (cached !== undefined || !remake.applies(result) || (held && loss.disturbance_trial?.survives !== false)) {
            continue;
        }
        const without = inFindMaker(definition.id, () => remake.made?.());
        try {
            if (without !== undefined) {
                const made = inFindMaker(definition.id, () => without.run());
                // a remake that moved nothing is refused like one that could not be made: the clock before it stays
                if (planningRunMovedNothing(made)) throw planningRunMovedNothingError(made);
                if (result.stability_check.as_built !== undefined) withdrawFindCheck(result.stability_check.as_built, "loop changed");
                result = made;
                used = without;
                held = holds(result);
                loss = held ? disturbanceTrialVerdictOf(without.planned_on ?? config, result, logger, report) : { disturbance_trial: null };
                logger.log(`Clock "${definition.label}": ${remake.what} did not give a stable clock; ${remake.left}: holds=${held} stable=${loss.disturbance_trial?.survives ?? "not tried"}`);
            }
        } catch (error) {
            if (isInternalError(error)) throw error;
            logger.log(`Clock "${definition.label}" with ${remake.left === "always enabled" ? "the inserters out of its loop always enabled" : remake.left} could not be generated: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    // the drills into chests on their fewest windows: a clock that does not meet goal 1 with them is made again with
    // them a tick longer, then always enabled, as it was before they had windows, and the first that does is kept
    const fallbacks = cached === undefined && !(held && loss.disturbance_trial?.survives !== false) && plannedChestDrillWindows(result)
        ? definition.chest_drill_fallbacks ?? [] : [];
    let chest_drill_fallback: ChestDrillFallbackKind | undefined;
    for (const [index, fallbackOf] of fallbacks.entries()) {
        const fallback = inFindMaker(definition.id, fallbackOf);
        let made: BlueprintGenerationResult;
        try {
            if (fallback === undefined) continue;
            made = inFindMaker(definition.id, () => fallback.run());
            // a fallback that moved nothing is refused like one that could not be made: the clock before it stays
            if (planningRunMovedNothing(made)) throw planningRunMovedNothingError(made);
        } catch (error) {
            if (isInternalError(error)) throw error;
            logger.log(`Clock "${definition.label}" with its drill enable windows ${index === 0 ? "a tick longer" : "always enabled"} could not be generated: ${error instanceof Error ? error.message : String(error)}`);
            continue;
        }
        if (result.stability_check.as_built !== undefined) withdrawFindCheck(result.stability_check.as_built, "export changed");
        result = made;
        used = fallback;
        chest_drill_fallback = index === 0 ? "tick-longer" : "always-on";
        held = holds(result);
        loss = held ? disturbanceTrialVerdictOf(fallback.planned_on ?? config, result, logger, report) : { disturbance_trial: null };
        logger.log(`Clock "${definition.label}": the fewest drill enable windows did not give a stable clock; ${index === 0 ? "a tick longer" : "always enabled"}: holds=${held} stable=${loss.disturbance_trial?.survives ?? "not tried"}`);
        if (held && loss.disturbance_trial?.survives !== false) break;
    }
    const check = result.stability_check;
    if (switchesNothing(result) && check.actual_output_items === 0 && check.expected_output_items > 0 && check.as_built !== undefined) {
        // the as-built count this clock was kept on: the listing can replace its as-built check (a long-run mean, a rounded clock)
        result = { ...result, stability_check: { ...check, checked_as_built_items: check.as_built.actual_output_items } };
    }
    if (used !== definition && !plannedChestDrillWindows(result) && result.chest_drills !== undefined) {
        // left always enabled by the fallback: say so, not that the config asks for it
        const chest_drills = result.chest_drills.map((drill): ChestDrillClock => drill.enabled_ticks !== null ? drill
            : { ...drill, planned: true, always_enabled_because: { kind: "fallback" } });
        result = { ...result, chest_drills, always_on_reasons: { ...result.always_on_reasons, ...chestDrillReasons(chest_drills) } };
    }
    const { disturbance_trial } = loss;
    const strategy = definition.tightened_listing?.strategy ?? strategyOf(definition.strategy, result, { chest_drill_fallback, destroyed_target: config.setpoint.counts === "destroyed",
        ...(definition.settings !== undefined && { definition_settings: definition.settings }) });
    // phase 2 of the router: every inserter and drill has exactly one route, its windowed ones named by the strategy; the routes stay
    // inside the engine (enable-control-router.ts), so nothing listed below reads them
    const planned = used.planned_on ?? config;
    const clocked = clockedByConfig(planned);
    const routes = entityRoutesOf(entity_registry, result, clocked, strategy, definition.beside_sources);
    const label = definition.tightened_listing?.label ?? withOutputSwings(definition, strategy, result.used_terminal_swing_count, config.setpoint.counts);
    const inserter_window_count = entity_registry.getAll().filter(Entity.isInserter)
        .reduce((sum, inserter) => sum + (result.clock_windows[inserter.entity_id.id]?.length ?? 0), 0);
    const ranking_window_count = rankingWindowCount(inserter_window_count, result.clock_windows, result.loop_windows);
    const { as_built, actual_output_items, expected_output_items } = result.stability_check;
    const start_dependence = cached ? cached.start_dependence : config.overrides?.check_start_dependence === true
        ? startDependenceVerdictOf(used.planned_on ?? config, result, held, logger, report)
        : null;
    // a fallback's verdicts are of its clock, not of the one the signature names: a run that makes that clock again
    // makes its own fallback
    if (used === definition) {
        verification_cache?.set(signature, {...loss, start_dependence});
    }
    const deadlock_risks = sharedItemDeadlockRisks(entity_registry);
    // the belts, inserters, chests and drills as the texts name them (entity-name.ts)
    const build_names = buildToNameOf(config);
    const planning_note = actual_output_items === expected_output_items ? ""
        : ` The planning simulation moved ${actual_output_items} of ${expected_output_items} items each window cycle; `
        + "stability is judged by the clock-only check, which runs the enable windows of the blueprint.";
    const search = result.search?.picked ? result.search : undefined;
    const moved_note = search?.kind !== "moved output swing" ? ""
        : ` Output swing ${search.picked!.row} starts ${Math.abs(search.picked!.setting)} ticks ${search.picked!.setting < 0 ? "earlier" : "later"} than planned.`;
    const shifted_note = search?.kind !== "shifted cycle" ? ""
        : ` The swings planned in clock ticks ${search.planned_ticks!.start}–${search.planned_ticks!.end} (`
        + movedNamed(search.moved!, build_names)
        + `) start ${Math.abs(search.picked!.setting)} ticks ${search.picked!.setting < 0 ? "earlier" : "later"} than planned.`;
    const { belt } = result;
    const belt_note = beltNote(config, result);
    const window_cycle_ticks = result.simulation_duration.ticks;
    /** What a trial of the clock found, on the exact window cycle or, for a clock rounded down, on its own */
    interface Trial {
        result: BlueprintGenerationResult;
        held: boolean;
        loss: DisturbanceTrialAssessment;
        start_dependence: StartDependence | null;
        /** The ticks of a window cycle it is run at */
        clock_window_cycle: number;
        exact_window_cycle?: BlueprintGenerationResult["simulation_duration"]["exact_ticks"];
    }
    /** The stability check of a trial with its output as the clock is listed by (see `withSettledOutput`), made once per trial */
    const settled_checks = new Map<SimulationStabilityCheck, Map<number, SimulationStabilityCheck>>();
    const settledStability = (trial: Trial): SimulationStabilityCheck => {
        const check = trial.result.stability_check;
        const by_window_cycle = settled_checks.get(check) ?? new Map<number, SimulationStabilityCheck>();
        settled_checks.set(check, by_window_cycle);
        if (!by_window_cycle.has(trial.clock_window_cycle)) {
            by_window_cycle.set(trial.clock_window_cycle, withSettledOutput(used.planned_on ?? config, trial.result, trial.exact_window_cycle ?? trial.clock_window_cycle, logger).stability_check);
        }
        return by_window_cycle.get(trial.clock_window_cycle)!;
    };
    /**
     * The wake-ups of a trial's clock from the starts (see wake-ups-from-starts.ts), made once per trial: of the exact clock as its
     * long run was made (with the windows out of a loop, twice as long), of a clock rounded down on its own window cycle
     */
    const from_starts_of = new Map<Trial, WakeUpsFromStarts | null>();
    const fromStarts = (trial: Trial, exact: boolean): WakeUpsFromStarts | null => {
        // a clock of a search ranks by the wake-ups of its long run; the one selected is counted from the starts
        if (lossMode() !== "run") return null;
        if (!from_starts_of.has(trial)) {
            const remembered = trial === exact_trial ? cached?.wake_ups_from_starts : undefined;
            let made: WakeUpsFromStarts | null;
            try {
                made = remembered !== undefined ? remembered : wakeUpsFromStartsOf(
                    withExportedWiring({ ...(used.planned_on ?? config), overrides: { ...(used.planned_on ?? config).overrides, terminal_swing_count: trial.result.used_terminal_swing_count } }, trial.result, !exact),
                    trial.result.clock_windows, trial.clock_window_cycle, expected_output_items,
                    exact && trial.result.loop_windows !== undefined ? LOOP_WINDOW_CHECK_TICKS : FREE_RUNNING_CHECK_TICKS, logger,
                    fractionalSwingsOf(trial.result.output_cycle_plan, trial.exact_window_cycle));
            } catch (error) {
                logger.log(`Clock "${label}" could not be started from other places: ${error instanceof Error ? error.message : String(error)}`);
                made = null;
            }
            from_starts_of.set(trial, made);
            const entry = trial === exact_trial && used === definition ? verification_cache?.get(signature) : undefined;
            if (entry !== undefined) entry.wake_ups_from_starts = made;
        }
        return from_starts_of.get(trial)!;
    };
    /**
     * The verdict with the copies of the clock a trial runs (copies-verdict.ts), made once per trial, on the config it is verified
     * on: only of a clock that holds its expected output, which alone the lanes can keep from being stable. First the takers of the
     * copies that lose swings on a lane they share (where the check cannot run, the loss that says so: `sharedLaneLossesOf`); then the
     * disturbance trials on the copies, only where no swing is lost there and the clock gets back from every loss on one copy, unless
     * the config switches them off (`overrides.disturbance_trials_on_copies`). A maker that judged the clock before (the same key) made
     * them already.
     */
    const verdicts_with_copies_of = new Map<Trial, VerdictWithCopies>();
    /** The clock a trial runs, as its checks with the copies judge it: on the config it is verified on, with its output swings and its wiring */
    const judgedClockOf = (trial: Trial): ClockOnCopies => {
        const on = used.planned_on ?? config;
        return { config: withExportedWiring(withInternalTerminalSwingCount(on, trial.result.used_terminal_swing_count), trial.result, trial === rounded_trial),
            windows: trial.result.clock_windows, window_cycle_ticks: trial.exact_window_cycle ?? trial.clock_window_cycle, expected_output_items: trial.result.stability_check.expected_output_items };
    };
    const verdictWithCopiesOf = (trial: Trial): VerdictWithCopies | null => {
        if (!trial.held) return null;
        if (!verdicts_with_copies_of.has(trial)) {
            verdicts_with_copies_of.set(trial, verdictWithCopies(judgedClockOf(trial),
            () => trial.loss.disturbance_trial?.survives === true, config.overrides?.disturbance_trials_on_copies !== false, label, logger,
            trial.result.output_witness?.feed_gates ? WITNESS_COPY_CHECKS : undefined));
        }
        return verdicts_with_copies_of.get(trial)!;
    };
    /**
     * The hash of what the check of the shared lanes judged of a trial's clock (judged-config-hash.ts): the verdict's own, from what
     * it gave the check; where no verdict was made (a clock that does not hold on one copy), from what it would have given it
     */
    const judged_configs_of = new Map<Trial, JudgedConfigHash>();
    const judgedConfigOf = (trial: Trial): JudgedConfigHash => {
        const made = verdicts_with_copies_of.get(trial);
        if (made !== undefined) return made.judgedConfig();
        if (!judged_configs_of.has(trial)) {
            const clock = judgedClockOf(trial);
            judged_configs_of.set(trial, judgedConfigHashOf({ config: clock.config, windows: clock.windows, window_cycle: clock.window_cycle_ticks, feeders: buildFeeders() }));
        }
        return judged_configs_of.get(trial)!;
    };
    const sharedLaneCheck = (trial: Trial): SharedLaneCheck | null => verdictWithCopiesOf(trial)?.lane_check ?? null;
    const sharedLaneLosses = (trial: Trial): readonly ClockSharedLaneLoss[] => sharedLaneCheck(trial)?.losses ?? [];
    /** What was checked on the lanes the copies share (checked-lanes.ts), made once per trial from the check of the shared lanes */
    const checked_lanes_of = new Map<Trial, CheckedLanes | null>();
    const checkedLanes = (trial: Trial, copies_trial: CopiesTrialVerdict | null): CheckedLanes | null => {
        if (!checked_lanes_of.has(trial)) {
            const on = used.planned_on ?? config;
            checked_lanes_of.set(trial, checkedLanesOf({ config: on, holds: trial.held,
                judged: sharedLaneCheckRead(sharedLaneCheck(trial)), window_cycle_ticks: trial.clock_window_cycle, copies_trial, judged_config: judgedConfigOf(trial), logger }));
        }
        return checked_lanes_of.get(trial)!;
    };
    /** The disturbance trials on the copies that share a lane of the clock a trial runs (`verdictWithCopiesOf`); null where they are not made */
    const copiesTrial = (trial: Trial): CopiesTrialVerdict | null => verdictWithCopiesOf(trial)?.copies_trial ?? null;
    /** The trial of a clock rounded down to whole ticks on its own window cycle, where one is made (below) */
    let rounded_trial: Trial | null = null;
    /** The alternative for a trial of the clock: its notes, insights, assessment and ranking */
    const alternativeOf = (trial: Trial, row: { id: string; label: string; description_suffix: string; result: BlueprintGenerationResult; rounded?: RoundedClock;
        /** What this listing of the clock adds to the settings of its strategy: a subtick clock, a clock rounded down */
        listing?: ListingSettings }): ClockAlternative => {
        const tried_as = trial;
        const judged_listing = row.rounded?.tried_on_its_window_cycle !== false;
        const output_lines = judged_listing ? sharedLaneCheck(trial)?.judgement?.output_lines
            ?? (trial.result.clock_only_run === undefined ? undefined : outputLinesOfRun(trial.result.clock_only_run)) : undefined;
        const judged_output_wait = judged_listing && readsOutputWait(config) ? maximumOutputWait(output_lines) : undefined;
        const shared_lane_losses = sharedLaneLosses(trial).filter(loss =>
            judged_listing || isNotChecked(loss) || loss.output_line === undefined);
        const copies_trial = copiesTrial(trial);
        // a clock that fails its first check is listed by the mean of its long run, not the one window cycle measured
        const settled_check = (settle_unstable ?? !held) ? settledStability(trial) : trial.result.stability_check;
        // the counters of its inserters learn which decider switches each from the blueprint it is listed with
        const settled = settled_check.as_built?.counters === undefined ? settled_check : { ...settled_check,
            as_built: withListedCounters(settled_check.as_built,
                withNetwork(settled_check.as_built.counters, row.result.blueprint, windowDeciderCount(row.result.blueprint))) };
        if (settled_check.as_built !== undefined && settled.as_built !== undefined) carryFindPreview(settled_check.as_built, settled.as_built);
        trial = { ...trial, result: { ...trial.result, stability_check: settled } };
        row = { ...row, result: { ...row.result, stability_check: settled } };
        const topology = noteFindJudgement(row.result, () => withExportedWiring(withInternalTerminalSwingCount(used.planned_on ?? config,
            tried_as.result.used_terminal_swing_count), tried_as.result, tried_as === rounded_trial), activeOutputSwingPass(config));
        const { as_built } = trial.result.stability_check;
        const { disturbance_trial_not_tried } = trial.loss;
        const disturbance_trial = withCopiesTrial(trial.loss.disturbance_trial, copies_trial);
        const start_dependence_note = trial.start_dependence === null ? null
            : startDependenceNote(trial.start_dependence, items => itemsPerSecondOverCopies(items, trial.clock_window_cycle, copies));
        const loss_note = sharedLaneLossNote(shared_lane_losses);
        const description = definition.tightened_listing?.description ?? (withResolvedName(definition, definition.description, strategy) + moved_note + shifted_note + belt_note + planning_note + asBuiltNotes(as_built, expected_output_items)
            + disturbanceTrialNote(disturbance_trial, disturbance_trial_not_tried) + loss_note
            + (start_dependence_note === null ? "" : ` ${start_dependence_note[0].toUpperCase()}${start_dependence_note.slice(1)}`) + row.description_suffix);
        // whether the run of the copies was made for this clock, and ran its output belt: what the drop note says the simulator counts
        const lanes_run = judged_listing || config.output_lines === undefined ? checkedLanes(tried_as, copies_trial) : null;
        // what a clock that holds says about the build is read from it, whether it gets back from a loss or not
        const insights = [
            ...clockInsights(trial.result, trial.held, config.machines, config.overrides?.kick_start_items ?? DEFAULT_KICK_START_ITEMS, build_names),
            ...(disturbance_trial !== null && !disturbance_trial.survives ? [disturbanceTrialInsight(disturbance_trial, expected_output_items)] : []),
            ...(deadlock_risks.length > 0 ? [deadlockRiskInsight(deadlock_risks, build_names)] : []),
            ...beltPickupNotTestedInsights(config),
            ...sideLoadedDropInsights(config),
            ...lanesExactlyFullInsights(config, output_lines),
            ...outputLinesInsights(config, output_lines, judged_listing),
            ...onePerCopyFeedInsights(config),
            ...assumedCopySpacingInsights(config),
            ...droppedOntoSharedLaneInsights(config),
            ...outputLineNotJudgedInsights(config, output_lines),
            ...regionsJoinedInsights(config, currentBuildRegions()),
            ...dropSpacingInsights(trial.result, config, lanes_run?.line.run_with_copies === true && lanes_run.line.output_belt !== null),
            ...(start_dependence_note !== null && trial.start_dependence !== null ? [startDependenceInsight(start_dependence_note, trial.start_dependence)] : []),
            ...chestDrillInsights(trial.result, build_names),
        ];
        // what the exported clock moved in its clock-only run, not the target, which is the same for every alternative
        const achieved_output_items = as_built?.actual_output_items ?? trial.result.stability_check.actual_output_items;
        const recovery_rows = trial.loss.recovery_proof_rows ?? [];
        const copies_rows = copiesRecoveryProofRows(copies_trial);
        const proof_ledger: ProofLedgerRow[] = [clockRunProofOf(settled), ...recovery_rows, ...copies_rows];
        // the losses the copies answered have no trials on one copy (`lossesOnCopies`)
        const answered_on_copies = trial.loss.disturbance_trial?.survives === true && copies_rows.length > 0;
        if (!judged_listing || (recovery_rows.length === 0 && !answered_on_copies)
            || (copies_trial !== null && (copies_trial.not_tried !== undefined || copies_rows.length === 0))) {
            proof_ledger.push({ part: "recovery", status: "not_tried" });
        }
        const assessment: ClockAssessment = { holds: trial.held, disturbance_trial, proof_ledger, ...(disturbance_trial_not_tried !== undefined && { disturbance_trial_not_tried }),
            ...(row.result.output_cycle_plan.fluid_per_cycle !== undefined && { product_kind: "fluid" }),
            items_per_second: itemsPerSecondOverCopies(achieved_output_items, trial.clock_window_cycle, copies),
            wake_ups_per_minute: row.result.output_witness?.feed_gates?.wake_ups_per_minute
                ?? as_built?.wake_ups?.wake_ups_per_minute ?? null,
            signals_per_minute: as_built?.wake_ups === undefined ? null : signalsPerMinuteOf(as_built.counters, row.result.blueprint, row.result.chest_drills, trial.clock_window_cycle),
            start_dependence: trial.start_dependence, ...(shared_lane_losses.length > 0 && { shared_lane_losses: [...shared_lane_losses] }),
            ...loopStockBoundOf(config, row.result, trial.clock_window_cycle) };
        const listed_strategy = definition.tightened_listing?.strategy ?? strategyListedAs(strategy, row.listing ?? {});
        const checked_lanes = lanes_run;
        const id = definition.tightened_listing?.id ?? alternativeIdOf(listed_strategy, definition);
        const return_witnesses = materializeReturnWitnesses(id, proof_ledger);
        const recovery_failures = recoveryFailuresOf(proof_ledger);
        const clock = { id, maker: definition.id === SMALLER_TIME_STUDY_MAKER ? SMALLER_TIME_STUDY_MAKER : row.id, label: row.label, description, result: row.result, ...(row.rounded && { rounded: row.rounded }),
            ...(checked_lanes !== null && { checked_lanes }), ...(return_witnesses !== undefined && { return_witnesses }), ...(recovery_failures !== undefined && { recovery_failures }), ...(loss_note !== "" && { shared_lane_loss_note: loss_note.trimStart() }),
            inserter_window_count, deciders: windowDeciderCount(row.result.blueprint), ranking_window_count, assessment, verdict: clockVerdictOf(assessment), ...(judged_output_wait !== undefined && { judged_output_wait }), deadlock_risks, belt, insights,
            strategy: listed_strategy, ...(definition.beside_sources !== undefined && { beside_sources: definition.beside_sources }) };
        // for the observer of the lane checks only (lane-check-observer.ts): the rows this listing made, or why it made none
        if (laneCheckObserved()) emitLaneCheck(() => lanes_run !== null
            ? { clock_id: id, maker: row.id, ...judgedConfigOf(tried_as), outcome: "rows", rows: lanes_run.rows,
                ...(lanes_run.output_lines_statuses !== undefined && { output_lines_statuses: lanes_run.output_lines_statuses }) }
            : { clock_id: id, maker: row.id, ...judgedConfigOf(tried_as), outcome: "null", rows: [],
                null_reason: judged_listing || config.output_lines === undefined ? "single_copy_no_shared_lanes" : "unjudged_rounded_output_lines" });
        // for the maker log only: what the check of the shared lanes kept of this clock, by its result
        if (makerLogOn()) {
            noteClockLanes(clock.result, { held: tried_as.held, not_checked: shared_lane_losses.some(isNotChecked),
                for_log: sharedLaneCheck(tried_as)?.judgement?.for_log ?? null });
            // how its run of one copy is made, as the wakeups from the starts make it (`fromStarts`), for the repeat check
            const planned_on = used.planned_on ?? config;
            noteClockRun(clock.result, { config: withExportedWiring(
                { ...planned_on, overrides: { ...planned_on.overrides, terminal_swing_count: tried_as.result.used_terminal_swing_count } }, tried_as.result, row.rounded !== undefined),
                windows: tried_as.result.clock_windows, window_cycle_ticks: tried_as.clock_window_cycle, expected_output_items,
                long_run_ticks: row.rounded === undefined && tried_as.result.loop_windows !== undefined ? LOOP_WINDOW_CHECK_TICKS : FREE_RUNNING_CHECK_TICKS,
                swings: fractionalSwingsOf(tried_as.result.output_cycle_plan, tried_as.exact_window_cycle) });
        }
        // a clock whose controls switch nothing has no enable windows: every inserter and drill stays enabled, as unclocked
        const no_enable_windows = switchesNothing(clock.result);
        const ranking = rankingOf(clock, config, no_enable_windows);
        // where its wake-ups decide the selection, a clock of a build with a loop, whose wake-ups depend on how it starts, is ranked by their mean
        // over the starts; the clock of a trial that is neither the exact one nor the rounded one tried meets no target
        const is_exact = row.rounded === undefined;
        const from_starts = ranking.meets_target_rate && assessment.wake_ups_per_minute !== null && (is_exact || tried_as === rounded_trial)
            ? fromStarts(tried_as, is_exact) : null;
        const final = from_starts === null ? clock : {
            ...clock, description: definition.tightened_listing?.description ?? clock.description + wakeUpsFromStartsNote(from_starts, assessment.wake_ups_per_minute),
            assessment: { ...assessment, wake_ups_per_minute: from_starts.mean, wake_ups_from_starts: from_starts },
            insights: withWakeUpsFromStarts(clock.insights, from_starts),
        };
        // A replacement can change the router inputs. Network annotation and schedule-only
        // substitutions leave the routes alone. Preserve the original validation above.
        const output = final.result;
        const same_routes = (output.clock_windows === result.clock_windows || [...routes.keys()].every(key =>
            (output.clock_windows[key] !== undefined) === (result.clock_windows[key] !== undefined)))
            && output.unplanned_inserter_clocks === result.unplanned_inserter_clocks
            && output.chest_drills === result.chest_drills && output.always_on_reasons === result.always_on_reasons;
        bindOutputControls(final, planned, same_routes ? routes
            : entityRoutesOf(entity_registry, output, clocked, strategy, definition.beside_sources), clocked);
        if (recording()) {
            const source = tried_as.result;
            const copies_skipped = !tried_as.held || config.overrides?.disturbance_trials_on_copies === false
                || !!sharedLaneCheck(tried_as)?.losses.length || tried_as.loss.disturbance_trial?.survives !== true;
            const early_stop = disturbance_trial?.survives === false || copies_trial?.survives === false;
            recordListing(final, judged_listing ? source.stability_check.as_built : undefined, { copies_skipped, early_stop }, function* () {
                const built = judgedClockOf(tried_as).config;
                const losses = disturbanceTrialsOf(createEntityRegistryFromConfig(built), built.setpoint.item);
                const excess = source.output_witness?.feed_gates || !source.random_margins ? null : excessLossOf(source.random_margins.crafting);
                // the losses the copies answered have no trials on one copy (`lossesOnCopies`)
                if (tried_as.loss.recovery_proof_rows?.length || tried_as.loss.disturbance_trial?.survives !== true) {
                    yield* ordinaryLossGroups(excess ? [...losses, excess] : losses);
                }
                const model = sharedLaneRunsOf(built, undefined, buildFeeders());
                if (!model.lanes.some(lane => lane.shared)) return;
                let copies_run = 0;
                for (const [reading, entry] of model.readings.entries()) {
                    for (const layout_index of entry.layouts.keys()) {
                        yield* ordinaryLossGroups(losses, undefined, { copies_run: ++copies_run, reading, layout_index });
                    }
                }
            }, source.stability_check.as_built);
        }
        const listed = { ...final, ranking: final === clock ? ranking : rankingOf(final, config, no_enable_windows) };
        return { ...listed, qualification: findQualification(listed, topology, activeOutputSwingPass(config)) };
    };
    const exact_trial: Trial = { result, held, loss, start_dependence, clock_window_cycle: window_cycle_ticks, exact_window_cycle: result.simulation_duration.exact_ticks };
    const exact = alternativeOf(exact_trial, { id, label, description_suffix: "", result });
    logger.log(`Clock "${label}": windows=${inserter_window_count} verdict=${exact.verdict} stable=${disturbance_trial?.survives ?? "not tried"} as-built=${as_built?.actual_output_items}/${expected_output_items} planned=${actual_output_items} belt=${clockBeltLabel(belt) || "none"}`);
    if (result.simulation_duration.exact_ticks ? result.simulation_duration.exact_ticks.denominator === 1 : Number.isInteger(window_cycle_ticks)) {
        // A separate pass after the maker's own checks. A rejected merge never changes its verification cache or listing.
        if (merged || currentRegionScope() !== undefined || exact.verdict !== "stable"
            || exact.assessment.disturbance_trial?.survives !== true) return list(exact);
        const on = used.planned_on ?? config;
        let kept = exact;
        const baseline_as_built = result.stability_check.as_built!;
        const { ticks, exact_ticks } = result.simulation_duration;
        const planned = verificationPlanningConfigOf(on, result);
        const starts = baseline_as_built.confirmation_cut === undefined
            ? Math.max(AS_BUILT_START_PHASES, baseline_as_built.start_phases_checked) : FULL_CHECK_START_PHASES;
        const long_run_ticks = result.loop_windows === undefined ? FREE_RUNNING_CHECK_TICKS : LOOP_WINDOW_CHECK_TICKS;
        const verifyMerge = (clock_windows: typeof result.clock_windows, windows: Map<string, OpenRange[]>,
            canUseBlueprint: (candidate: BlueprintGenerationResult) => boolean, before_wakes: number) => {
            const rebuilt = rebuildWindowBlueprints(result, windows);
            if (rebuilt === undefined) return null;
            const candidate = { ...result, ...rebuilt, clock_windows };
            if (!canUseBlueprint(candidate)) return null;
            const as_built = withExportedWiring({ ...planned, overrides: { ...planned.overrides, derive_clock_windows: false } }, candidate);
            if (!deciderOrderMatches(candidate, deciderBuildOrderOf(as_built, windows, ticks))) return null;
            const trial = withConfirmationCut(undefined, () => verifiedCheck("merge", as_built, windows, exact_ticks ?? ticks, logger, starts, undefined,
                long_run_ticks, undefined, false, "loop-windows", fractionalSwingsOf(result.output_cycle_plan, exact_ticks), wakes => wakes > before_wakes));
            return { candidate, check: trial?.check, clock_only_run: trial ? clockOnlyRunOf(trial.result) : undefined };
        };
        const optimized = mergeCloseWindows(on, result, logger, verifyMerge, candidate => {
            if (windowDeciderCount(candidate.blueprint) >= kept.deciders) return null;
            const loss = (lossMode() === "run" ? lossesOnCopies(on, candidate).loss : undefined) ?? disturbanceTrialVerdictOf(on, candidate, logger, report);
            if (loss.disturbance_trial?.survives !== true) return null;
            const start_dependence = config.overrides?.check_start_dependence === true
                ? startDependenceVerdictOf(on, candidate, true, logger, report) : null;
            if (config.overrides?.check_start_dependence === true && start_dependence?.verdict !== "stable") return null;
            const trial = { ...exact_trial, result: candidate, loss, start_dependence };
            const listed = alternativeOf(trial, { id, label, description_suffix: "", result: candidate });
            if (!acceptsWindowMerge(kept, listed, model)) return null;
            if (definition.keep_merge_cost && !keepsWindowMergeCost(windowMergeCostOf(kept), windowMergeCostOf(listed))) return null;
            kept = listed;
            const step = taktStepOf(result.clock_windows);
            if (step !== undefined) noteTaktStep(candidate.clock_windows, step);
            return listed;
        });
        return list(exact, optimized ?? undefined);
    }
    // a window cycle that is not a whole number of ticks is exported with its subtick clock where it has one: listed as that
    // clock, it runs the build at exactly the target rate
    if (result.subtick) {
        const { window_cycle_ticks: counted_ticks, scale } = result.subtick.clock;
        return list(alternativeOf(exact_trial, {
            id: `${id}-subtick`,
            label: `${label}, subtick clock`,
            listing: { subtick_clock: true },
            description_suffix: ` The blueprint has a subtick clock: the ${window_cycle_ticks.toFixed(3)}-tick window cycle time is `
                + `${counted_ticks}/${scale} ticks, so a ${counted_ticks}-tick clock is multiplied by ${scale} and taken modulo `
                + `${counted_ticks} by two extra arithmetic combinators, giving the position in the window cycle in 1/${scale} ticks. `
                + "Enable window starts can move by a tick between window cycles but never drift, so the build runs at exactly the setpoint.",
            result: { ...result, blueprint: result.subtick.blueprint, schedule: result.subtick.schedule },
        }));
    }
    // with no subtick clock its blueprint counts the window cycle rounded down (blueprint.ts): listed as that clock, it is
    // judged by its own rate. One whose rate may meet goal 1 (at most 0.1% fast, within the machines) is tried on its
    // own window cycle
    const period = result.simulation_duration.exact_ticks;
    const rounded_ticks = period ? Number(BigInt(period.numerator) / BigInt(period.denominator)) : Math.floor(window_cycle_ticks);
    const rounded_rate = itemsPerSecondOverCopies(expected_output_items, rounded_ticks, copies);
    const target = rateDecimal(config.setpoint.items_per_second);
    const runs_fast = rounded_rate / target - 1;
    const within_machines = rounded_rate <= outputCapacityPerSecond(config) * (1 + 1e-9);
    const may_meet = roundedRateAllowed({ runs_fast, within_machines });
    let not_tried_on_its_window_cycle: string | null = null;
    rounded_trial = may_meet ? (() => {
        try {
            const tried = roundedClockTrial(used.planned_on ?? config, result, rounded_ticks, logger, report);
            return { result: tried.result, held: tried.holds, loss: tried.loss, start_dependence: tried.start_dependence, clock_window_cycle: rounded_ticks };
        } catch (error) {
            if (isInternalError(error)) throw error;
            not_tried_on_its_window_cycle = error instanceof Error ? error.message : String(error);
            logger.log(`Clock "${label}" rounded to ${rounded_ticks} ticks could not be tried on its own window cycle: ${not_tried_on_its_window_cycle}`);
            return null;
        }
    })() : null;
    const rounded: RoundedClock = { window_cycle_ticks: rounded_ticks, runs_fast, within_machines, tried_on_its_window_cycle: rounded_trial !== null };
    const fast = `${fastPercent(runs_fast)} fast`;
    if (rounded_trial !== null) {
        logger.log(`Clock "${label}" rounded to ${rounded_ticks} ticks (runs ${fast}): holds=${rounded_trial.held} stable=${rounded_trial.loss.disturbance_trial?.survives ?? "not tried"}`);
    }
    return list(alternativeOf(rounded_trial ?? { ...exact_trial, clock_window_cycle: rounded_ticks, exact_window_cycle: undefined }, {
        id,
        label: `${label} (rounded to ${rounded_ticks} ticks, ${fast})`,
        listing: { rounded: { window_cycle_ticks: rounded_ticks, runs_fast } },
        description_suffix: ` The window cycle time is not a whole number of ticks (${window_cycle_ticks.toFixed(3)}) and has no subtick clock of a small `
            + `enough scale, so this clock runs it rounded down to ${rounded_ticks} ticks, ${fastPercent(runs_fast)} faster than the target`
            + (rounded_trial !== null
                ? `: within the ${fastPercent(ROUNDED_CLOCK_MAX_FAST)} a rounded clock may run and what the machines make, so it is checked on its own ${rounded_ticks}-tick window cycle.`
                : not_tried_on_its_window_cycle !== null
                    ? `; it could not be tried on its own window cycle (${(not_tried_on_its_window_cycle as string).replace(/\.$/, "")}), so the clock-only check models the exact window cycle.`
                    : `, ${within_machines ? `more than the ${fastPercent(ROUNDED_CLOCK_MAX_FAST)} a rounded clock may run` : "more than the machines make"}; `
                    + "the clock-only check models the exact window cycle."),
        result: rounded_trial?.result ?? result,
        rounded,
    }));
}
