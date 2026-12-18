import { sameItem } from "../data/item-ref";
import { type ItemRef } from "../data/item-ref";
import { activeOutputSwingPass, maximumOutputWait, NoAllowedOutputSwingCount, nextOutputSwingPass, qualifiesAtOutputWait, skippedOutputSwingCounts, swingCountAllowed,
    readsOutputWait, userForcedTerminalSwingCount, withInternalTerminalSwingCount, withOutputSwingPass, withOutputWaitEvidence, type JudgedOutputWait,
    outputSwingListingOf, outputSwingRanking, preferOutputSwingClock, type OutputSwingListing, type OutputSwingPass, type OutputSwingReport } from "./output-swing-pass";
import { outputSwingLimitOf } from "./plan/output-swing-limit";
import { outputSwingLimitInsights } from "./insights";
import { outputLinesOfRun } from "./plan/core-result";
import { composedPeriod, rateDecimal, rateText } from "../config/setpoint-rate";
import assert from "../common/assert";
import { judgedStartOf, type TargetCounts } from "../config/schema";
import { planningPeriodOf, withPlanningPeriod, type PlanningConfig } from "../config/planning-period";
import { fraction } from "../data-types/fraction";
import { windowCycleTicks } from "../common/subtick-window-cycle";
import { Config } from "../config";
import { isPlainJsonConfiguration } from "../config/json-configuration";
import { FeasibilityError, InserterCoverageError, LaneCapacityError } from "../config/errors";
import { withoutOutsideSupply } from "../config/outside-supply";
import { FactorioDataService } from "../data/factorio-data-service";
import { warnUncalibratedBeltPickups } from "../config/pickup-calibration";
import { warnLanesSharedByCopies } from "../config/lane-capacity-validator";
import { warnSideLoadedDrops } from "../config/side-loaded-drop";
import { warnMachinePrototypes } from "../config/machine-prototype";
import { Entity, EntityId } from "../entities";
import { FactorioBlueprint } from "../blueprints/blueprint";
import { decodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import { withNetwork, type InserterCounters } from "./inserter-counters";
import { createEntityRegistryFromConfig } from "./sequence/config-registry";
import { decimalOf } from "../entities/traits/ratio";
import { machinesInOrder, traitsOf } from "../entities/traits/traits-of";
import { Logger, defaultLogger } from "../common/logger";
import {
    disturbanceTrialsOf, DisturbanceTrialVerdict, lossLabel, lossLimitOf, needsSampledCounterRecovery, recoveredOnSampledCounter,
    reportOf, withEveryTrialCounted, withSampledCounterRecovery, type LossOutcome, type SkippedTrial,
    copiesRecoveryProofRows, exactWitnessTrial, recoveryProofRows, rememberCopiesRecovery,
} from "./disturbance-trial";
import { SharedItemDeadlockRisk, sharedItemDeadlockRisks } from "./deadlock-risk";
import { disturbanceTrialInsight, regionsJoinedInsights, beltPickupNotTestedInsights, chestDrillInsights, ClockInsight, clockInsights, deadlockRiskInsight, dropSpacingInsights, lanesExactlyFullInsights, onePerCopyFeedInsights, assumedCopySpacingInsights, droppedOntoSharedLaneInsights, outputLineNotJudgedInsights, outputLinesInsights, sideLoadedDropInsights, startDependenceInsight, withWakeUpsFromStarts } from "./insights";
import { chestDrillFallbackConfig, ChestDrillClock, hasPlannedChestDrill } from "./chest-drill-windows";
import { chestDrillReasons, entityRoutesOf, planningRunMovedNothing, switchesNothing } from "./enable-control-router";
import { ClockBelt, clockBeltLabel, delayedHandRoomTicks, fuelRoomTicks, type SerializableClockWindows } from "./clock";
import { OpenRange } from "../data-types";
import { timeDivisionWindowsClock } from "./candidates/time-division-windows";
import { pitchPickupsClock } from "./candidates/pitch-pickups";
import { canRoundRobinPollingShorten, perHandWindowsClock } from "./candidates/round-robin-polling";
import { timeStudyWindowsClock } from "./candidates/time-study-windows";
import { phaseShiftedBatchClock } from "./candidates/phase-shifted-batch";
import { generateClockForConfig, generateClockForQuietFractionalAlternative, generateClockWithSwingBackoff, terminalCountForAlternativePlanning } from "./generate-clock";
import { primitiveRoundRobinPollingOptionsSupported, verifiedPrimitiveRoundRobinPollingClock } from "./candidates/round-robin-polling-primitive-verified";
import { meteredTakersClock } from "./candidates/metered-takers";
import { primitiveRoundRobinPollingConfigSupported } from "./candidates/round-robin-polling-primitive";
import { MAX_OBSERVED_WINDOWS_WINDOW_CYCLE_TICKS, swingCountsListed } from "./planner/window-cycles";
import { primitiveRecoveryRows, secondaryPlanningCountOf, verificationPlanningConfigOf, withSecondaryPlanningProvenance, type SecondaryPlanningCount } from "./round-robin-polling-primitive-policy";
import { isFluidSetpoint } from "../config/setpoint-check";
import { collectingParts, coordinatedSourcesInputOf, type CheckedGroupedPart, type CoordinatedSourcesInput, type CoordinatedSourcesPart, type WiderCompositionRun } from "./candidates/coordinated-sources-parts";
import { coordinatedSourcesClock, onWindowCycles, withNotAdmitted, type NotAdmittedPart } from "./candidates/coordinated-sources";
import { BlueprintGenerationResult, checkShortPeriodPreflight, clockedByConfig, GenerateClockOptions, SimulationStabilityCheck, fractionalStartOf, fractionalSwingsOf, unclockedRun, withSharedRunPreflight, withShortPeriodPlan } from "./plan/unclocked-run";
import { OutputCyclePlan, plannedTerminalSwingCount, plannedWithFractionalSwings, usesMachineOutputShares } from "./sequence/cycle/output-cycle";
import { ignoredLcmItemsOf } from "./planner/composition";
import { EntityTransferCountMap } from "./sequence/cycle/swing-counts";
import { currentRunMemo, withoutShortStartMemo, withQuietSampledStarts, withRunMemo } from "./plan/run-memo";
import { CodedError, emitMakerLog, heldAsOneMaker, heldMakerLog, makerLogOn, noteClockCompletion, noteClockLanes, noteClockRun, noteTaktStep, reasonOf, reasonOfError, taktStepOf, timedCheck, timedMaker, withMakerLog, type MakerLogEvent } from "./maker-log";
import { ClockWindowCycleLimitError } from "./plan/clock-window-cycle-limit";
import { outputWitnessClock, witnessRefusal } from "./plan/takt-output-witness";
import { canTightenSelected, mergedWindowReplacementOf, replaceAlternativeInRuns, TIGHTEN_SELECTED_MAKER, tightenSelectedTaskOf,
    type TightenSelectedInput, type WindowMergeCost } from "./tighten-selected-task";
import { deciderGroupsOf, inserterSignalsOf, keepsDeciderGroups, tightenInPasses } from "./tighten-verified-clock";
import { TAKT_WITNESS_LABEL, TAKT_WITNESS_MAKER, taktWitnessEligible, taktWitnessTaskOf } from "./takt-witness-task";
import { TaktOutputHandsError } from "./plan/takt-output-hands";
import { madeCompositionEvent, notMadeEvent, resultEvents } from "./maker-log-events";
import { byRank, canRecommendClock, clockCost, ClockRanking, combineClockAlternativeRuns, costKey, hasListedIdCollision, isListedOrdinaryClock, type ListedClockRun, rankingOf, rankingWindowCount, regionSearchIsNeeded, ROUNDED_CLOCK_MAX_FAST, RoundedClock, roundedRateAllowed, searchesToRun, searchesAreNeeded, SHORT_PERIOD_CLOCK_ID, stableClockOnOffer, type StableClockOnOffer } from "./rank";
import { TargetProductionRate } from "./target-production-rate";
import { loopStockBoundOf } from "./candidates/loop-stock-bound";
import { assessDisturbanceReport, clockRunProofOf, AsBuiltStabilityCheck, DisturbanceTrialAssessment, disturbanceTrialOf, disturbanceTrialVerdictOf, ClockAssessment, ClockVerdict, clockVerdictOf, clockVerificationSignature, FREE_RUNNING_CHECK_TICKS, fractionalSwingsChangeChecksOf, isWakeLessLongRunPeriod, LOOP_WINDOW_CHECK_TICKS, roundedClockTrial, startDependenceVerdictOf, wakeUpsFromStartsOf, withExportedWiring, withRepeatCertificate, withSettledOutput, withStartPhaseProof } from "./trial";
import { proofRequested, type ProofLedgerRow, type RecoveryProof } from "./proof-ledger";
import { priceClockLedger } from "./priced-proof";
import { hasStockTheClockDoesNotSet, type WakeUpsFromStarts } from "./wake-ups-from-starts";
import { alternativeIdOf, ChestDrillFallbackKind, ClockStrategy, DefinitionSettings, DefinitionStrategyId, ListingSettings, StrategyId, StrategyRef, strategyListedAs, strategyOf } from "./clock-strategy";
import { catalogRowOf, fixedTuningMethodOf, routerRowOf, settingChipsOf, strategyRowOf } from "./strategy-catalog";
import { type ExploredClocks, exploredClocksOf, isExplored } from "./explore";
import { signalsPerMinuteOf } from "./clock-signals";
import { StartDependence, startDependenceNote, startDependenceNotChecked } from "./start-dependence";
import { NotMadeClock, notTriedSentence, WhyNotStable, whyNotStable, whyNotStableClockOf } from "./why-not-stable";
import { DEFAULT_KICK_START_ITEMS } from "./kick-start";
import { ClockSharedLaneLoss, isNotChecked, judgeSharedLanes, sharedLaneRunsOf } from "./shared-lane-verdict";
import { buildFeeders, type ClockOnCopies, currentLaneFeeders, isInternalError, SharedLaneCheck, verdictWithCopies, VerdictWithCopies,
    withBuildFeeders, type CopiesChecks } from "./copies-verdict";
import { judgedConfigHashOf, type JudgedConfigHash } from "./judged-config-hash";
import { emitLaneCheck, laneCheckObserved, withLaneCheckObserver, withLaneCheckScope } from "./lane-check-observer";
import { copyMembershipAssumed, lossOutcomeOnSharedLanes } from "./shared-lane-model";
import { withTickPurpose } from "./tick-ledger";
import { coreShortPeriodPlan } from "./plan/core-check";
import { buildRegionsOf, currentBuildRegions, withBuildRegions, type BuildRegions } from "./graph/build-regions";
import { currentRegionScope, withRegionScope, type RegionScope } from "./candidates/region-lift";
import { clocksToLift, liftedClockOf, regionCutOf, regionStaggerEvents, type CutClock } from "./region-layer";
import { confirmationCutApplies, confirmationCutNote, madeUnderConfirmationCut, mergedClockCheck, type TaskConfirmationCut } from "./confirmation-cut";
import { REGION_LAYER_LABEL, REGION_LAYER_MAKER, regionLayerInputOf, type RegionLayerInput } from "./region-layer-task";
import { EntityRouteError } from "./enable-control-router";
import { buildLanesOf, BuildLane, CheckedLanes, checkedLanesOf, localFeedsOf, type LocalFeedEntry, withOtherClocks } from "./checked-lanes";
import { buildToNameOf, entityNamesInSentence } from "./build-names";
import { beltBufferChestIdsOf } from "../config/belt-buffer";
import { capitalized, drillNameInText, insertersInSentence, textWords } from "./entity-name";
import { copiesJudged, CopiesTrialVerdict } from "./shared-lane-trial";
import { modelLanesOf } from "./shared-lane-lanes";
import { carryFindPreview, inFindMaker, nextFindPreviewPass, noteFindJudgement, publishFindRun, withFindPreview, withdrawFindCheck, withdrawFindMaker, withoutFindPreview, type FindPreviewObserver } from "./find-production-preview";
import { fillsAreObserved } from "./fill-report";
import { mergeCloseWindows } from "./merge-close-windows";
import { materializeReturnWitnesses, releaseReturnWitnessInterning, type ReturnWitness } from "./return-witness";


export interface ClockAlternative {
    /** Derived from the clock's strategy and settings (`alternativeIdOf`), such as takt_batches_observed or round_robin_polling_per_hand */
    id: string;
    /** The slot that made the clock, as its id was before it was derived: planned-belt-slack, swings-6, planned-belt-slack-subtick */
    maker: string;
    label: string;
    description: string;
    /** Total decider windows across inserters, as exported; fewer means more batched swings */
    inserter_window_count: number;
    /** The decider combinators that switch inserters and drills on and off in the exported blueprint, the clock's own not counted */
    deciders: number;
    /** The windows the selection compares last: `inserter_window_count` without the windows of the output feeders */
    ranking_window_count: number;
    /** What the trial of the clock on its build found: holds, survives backpressure loss, rate, wake-ups */
    assessment: ClockAssessment;
    /** The one word for the clock, read off the assessment: stable, no recovery, or unstable */
    verdict: ClockVerdict;
    judged_output_wait?: JudgedOutputWait;
    /** How the clock ranks against the others (see rank.ts); the selection compares these, in order */
    ranking: ClockRanking;
    /**
     * The deadlock risks of the build, the same for every clock of it (see deadlock-risk.ts): two inserters that bring
     * the same item to a machine, one of which brings another item too. Empty for a build without one.
     */
    deadlock_risks: SharedItemDeadlockRisk[];
    /** The belt the clock is made for; null when no inserter with windows picks up from a belt */
    belt: ClockBelt | null;
    /** What the simulation found that is worth explaining about the build and this clock */
    insights: ClockInsight[];
    /** Which Enable Control Strategy the clock follows, its tuning method and settings, and its router, as ids (see clock-strategy.ts) */
    strategy: ClockStrategy;
    /** Strategy of the windows kept alongside a Coordinated Sources clock. */
    beside_sources?: StrategyRef;
    /** For a clock of a window cycle that is not whole, exported rounded down to whole ticks: how it runs against the target */
    rounded?: RoundedClock;
    /**
     * What was checked on each lane the copies share (checked-lanes.ts): the rows, the line, and for a clock that is not
     * stable on a shared lane the parts of its cause; absent for a build of one copy
     */
    checked_lanes?: CheckedLanes;
    /** Decoded return witnesses for each proved row of `assessment.proof_ledger`, keyed by `clock` and `ledger_index`. */
    return_witnesses?: ReturnWitness[];
    /**
     * The sentences of the description on a loss on the lanes its copies share, word for word as the description has them
     * after a space ("It is not stable on a lane its copies share. ..."), so that a page that shows the parts of the cause
     * can leave them out; absent where the description has none
     */
    shared_lane_loss_note?: string;
    result: BlueprintGenerationResult;
}


export interface ClockAlternativesResult {
    output_swing_skipped?: number[];
    alternatives: ClockAlternative[];
    /**
     * The best alternative by its ranking: the one with the fewest wake-ups among those that meet the target rate,
     * or the one nearest to the target rate when none meets it
     */
    selected_index: number;
    /**
     * Every alternative in the selection's order, as indexes into `alternatives`: `selected_index` first, of equals the
     * first listed first (combineClockAlternativeRuns). A position, not a score.
     */
    order: number[];
    /**
     * The labels of the searches that were not run, because a clock made without one can be selected as stable and
     * they were not among those that can still improve on it (see `searchesToRun`); empty when all ran.
     * `overrides.search_for_fewer_wake_ups` runs them for every build.
     */
    skipped_searches: string[];
    /**
     * At least one clock was returned and all returned clocks have actual sampled-start outcomes.
     * `start_dependence_note` distinguishes not requested, unavailable and actual sample counts.
     */
    start_dependence_checked: boolean;
    /** What the generator says of start dependence for the build: that it was not checked, or how many clocks depend on the start */
    start_dependence_note: string;
    /** The alternatives that could not be made, each with the generator's reason, in the order they were tried */
    not_made: NotMadeClock[];
    /** Why the selected clock does not meet goal 1, in one of three causes (see whyNotStable); null when it is stable */
    why_not_stable: WhyNotStable | null;
    /** The clocks of the explored strategies and whether the best of them beats the selected clock; set only when `explore_strategies` asks for it */
    explored?: ExploredClocks;
    /** Every lane of the build, once: its item, role, end and where the end comes from, sharing and supply (checked-lanes.ts) */
    lanes?: BuildLane[];
    /**
     * The lanes each copy has its own of that the build drops onto and takes from, whose local delivery is not checked
     * (`localFeedsOf`, checked-lanes.ts): beside the rows, never one; absent where there are none
     */
    local_feeds?: LocalFeedEntry[];
}

/** `local_feeds` of a result where the build has any (`localFeedsOf`); none where they cannot be read, the error logged: they change no clock */
function localFeedsField(config: Config, logger: Logger): { local_feeds?: LocalFeedEntry[] } {
    let local_feeds: LocalFeedEntry[];
    try {
        local_feeds = localFeedsOf(config);
    } catch (error) {
        logger.error(`The local feeds of the build could not be read: ${error instanceof Error ? error.message : String(error)}`);
        return {};
    }
    return local_feeds.length === 0 ? {} : { local_feeds };
}

/** The alternatives one generation run exports (a subtick and a rounded clock for a fractional window cycle) */
export interface ClockAlternativeRun<T = ClockAlternative> {
    /** Runs with the same clock, physical assumptions and checked behavior are duplicates; only the first is listed */
    signature: string;
    alternatives: T[];
    /** Verified replacements by alternative index, applied after the other makers and tightening finish. */
    merged_windows?: Readonly<Record<number, T>>;
    /** Runs of the same clock made with shared windows (see `SHARED_WINDOWS_NOTE`), listed after this run when it is */
    also?: ClockAlternativeRun<T>[];
    /**
     * The clocks this run made, listed or not, as parts of the per-branch clock (coordinated-sources-parts.ts): its alternatives and the
     * ways of the constructions it ran. Absent on a run that made none.
     */
    parts?: CoordinatedSourcesPart[];
    /** The full-room clock kept for checking whether a composition lost a better clock. */
    wider_composition?: WiderCompositionRun;
    /**
     * Set on a run that made a clock another run assesses, and so lists nothing (`assessed` of `runAlternativeOf`): whether
     * that clock's own check held. The confirmation cut's redo reads it (`madeUnderConfirmationCut`).
     */
    merged_away?: { holds: boolean };
}

/** What the remaining alternatives need from the first (batched swings) run */
export interface ClockAlternativeContext {
    output_swing_pass?: OutputSwingPass;
    output_swing_skipped?: number[];
    /** Count-only AUTO policy from an accepted primitive primary; other families still choose their own LCM. */
    secondary_planning?: SecondaryPlanningCount;
    swings: number;
    /** The output swings each output cycle the plan started with: more than `swings` when it backed off to a lower count */
    planned_swings?: number;
    primary_stable: boolean;
    /** Clock window cycle of the primary alternative */
    window_cycle_ticks: number;
    /** The actual whole-swing plan of a primary that can seed longer repeats. */
    lcm_repeat?: { terminal_swing_count: number; computed_lcm: number; primary: RepeatWindows; primary_plan?: RepeatWindows };
    /** The primary alternative's results come too rarely for whole hands in a window cycle: it is a clock of result windows */
    exhaust?: boolean;
    /** Round-Robin Polling with a shorter window cycle was tried for the primary alternative (its first plan's window cycle too long): it is not offered again */
    primitive_tried?: boolean;
    /** The "Euclidean Swings" alternative would make the primary clock again (see fractionalMakesThePrimary): it is not made */
    fractional_is_primary?: true;
    /**
     * The repeated groups of machines of the build and whether its copies conversion is available, found once before planning
     * (graph/build-regions.ts): every task reads them from here. Absent on a context made before the detection step.
     */
    regions?: BuildRegions;
}


export interface ClockAlternativeTask {
    id: string;
    label: string;
    /**
     * True for a search the config does not ask for on every build: it waits for the tasks without this, and only
     * runs when `searchesAreNeeded` says so of their runs and the primary one. Also true for a fallback.
     */
    only_when_needed: boolean;
    /**
     * A clock for a belt other than the one the config describes: it waits for the searches too, and only runs when
     * `searchesAreNeeded` says so of every run before it, theirs included. It is not listed among the skipped searches.
     */
    fallback?: boolean;
    /**
     * A swing count whose wake-ups the long run cannot count (`isWakeLessSwingsCandidate`), also a fallback: made after the
     * fallbacks, and only when no stable clock with counted wake-ups is on offer (`wakeLessFallbacksToRun`), which ranks above it.
     */
    wake_less_fallback?: true;
    /**
     * The per-branch clock: made last, from the parts of every run before it and the clock they recommend
     * (`coordinatedSourcesInputOf`), by `runCoordinatedSourcesTask`, not by `runClockAlternativeTask`. It is not a search and not a fallback.
     */
    coordinated_sources?: true;
    /** The strategy it runs is explored, not shipped (`STRATEGY_STATUS`): its clock is reported beside the selection and never selected */
    explored?: true;
    /**
     * The region step: made after the per-branch clock, from the clock every run before it recommends (`regionLayerInputOf`), by
     * `runRegionLayerTask`. Not among the planned tasks: the site worker adds it where the context has repeated groups (`regionLayerTaskOf`).
     */
    region_layer?: true;
}


export interface ClockAlternativesPlan {
    primary: ClockAlternativeRun | null;
    composition_parts?: CheckedGroupedPart[];
    context: ClockAlternativeContext;
    /** Independent of each other, so they can run in parallel; listed in display order */
    tasks: ClockAlternativeTask[];
}

/** Serializable smaller Time Study allowance carried across output-swing passes by the worker coordinator. */
export interface SmallerTimeStudyAllowanceState {
    decided: boolean;
    tried: string[];
}

interface SmallerTimeStudyTaskOptions {
    allowance?: SmallerTimeStudyAllowanceState;
    listed_ids?: readonly string[];
}

interface ClockAlternativeTaskResult {
    run: ClockAlternativeRun | null;
    composition_parts?: CheckedGroupedPart[];
    /** The smaller Time Study trial run after the ordinary Time Study task, placed after ordinary definitions and before composition. */
    smaller_time_study?: { run: ClockAlternativeRun | null; composition_parts?: CheckedGroupedPart[] };
    /** Updated smaller Time Study allowance from the `derived` task, carried to later output-swing passes. */
    smaller_time_study_allowance?: SmallerTimeStudyAllowanceState;
}

/** The options Round-Robin Polling with a shorter window cycle is verified with, as the primary alternative's (see primaryDefinition) */
const SMALL_BATCHES_OPTIONS: GenerateClockOptions = { verify_as_built: true, lane_hand_room: "always" };


export interface AlternativeDefinition {
    id: string;
    label: string;
    description: string;
    /** The strategy it stands for (see clock-strategy.ts); the batched swings' is Takt Batches or Round-Robin Polling by what the run made */
    strategy: DefinitionStrategyId;
    /** What it sets on its clock beyond what the result shows */
    settings?: DefinitionSettings;
    /**
     * Coordinated Sources: the strategy of the windows its clock keeps beside its sources' (the recommended clock's, which the
     * drills keep), for the router to name them
     */
    beside_sources?: StrategyRef;
    /** It offers another output count than the plan's: its clock's id says which (`_swings_N`) */
    offers_output_count?: true;
    /** The effective LCM a longer repeat was planned at. */
    repeat_lcm?: number;
    /** An existing listing being rechecked with tighter windows. */
    tightened_listing?: Pick<TightenSelectedInput, "id" | "label" | "description" | "strategy">;
    /** An edit outside the ordinary tightening proposals must also keep its circuit cost when windows merge. */
    keep_merge_cost?: true;
    run: () => BlueprintGenerationResult;
    run_wider?: () => BlueprintGenerationResult;
    /** The config its clock is planned on, where that is not the one the alternatives are made for */
    planned_on?: Config;
    /** One of the four searches: it makes its clock by trying many, which takes most of the time of a generation */
    search?: boolean;
    /**
     * A clock for a belt other than the one the config describes: it waits for the searches as well, and is only made
     * when no clock made before it, theirs included, can be selected as stable. It is not one of the searches.
     */
    fallback?: boolean;
    /** A swing count whose wake-ups the long run cannot count: see `wake_less_fallback` of ClockAlternativeTask */
    wake_less_fallback?: true;
    /** Internal: the lower output swing count this definition runs, used for shortest-first scheduling on long lists */
    lower_swing_count?: number;
    /**
     * The same alternative with the windows of the drills into chests a tick longer, then with those drills always
     * enabled: made in turn when the clock does not hold, or does not survive backpressure loss, with the fewest (see
     * chestDrillFallbackConfig). Absent where the generator makes no such windows.
     */
    chest_drill_fallbacks?: (() => AlternativeDefinition | undefined)[];
    /**
     * The same alternative with the windows of the takers that open together shared (`shared_windows` of
     * GenerateClockOptions), made when this one is a clock of the grouped hands rule. Throws or gives nothing where
     * it has none.
     */
    shared_windows?: () => AlternativeDefinition | undefined;
    /**
     * Made without the shared-windows variant (`shared_windows`): the other output swing counts and fractional swings,
     * whose shared clocks were never selected on a sample or fixture, where the batched swings' own shared clock covers
     * what shared windows give
     */
    no_shared_windows?: true;
    /**
     * The same alternative with the inserters of a loop and those that take out of it always enabled (`loop_windows` of
     * GenerateClockOptions false): made when its clock has windows for them (`loop_windows` of the result) and does not
     * hold, or does not get back from a loss, with them, or with only those out of the loop.
     */
    without_loop_windows?: () => AlternativeDefinition | undefined;
    /**
     * The same alternative with the loop's own inserters always enabled and windows only for those that take out of it
     * (`loop_windows` "out-of-loop"): made first when its clock has windows for the loop's own inserters
     * (`loop_windows.in_loop_ids` of the result) and does not hold, or does not get back from a loss, with them.
     */
    without_in_loop_windows?: () => AlternativeDefinition | undefined;
}

/** Whether a search, or a fallback, waits until it is known that no clock made without one can be selected as stable */
function onlyWhenNeeded(definition: AlternativeDefinition, config: Config): boolean {
    return definition.fallback === true || (definition.search === true && config.overrides?.search_for_fewer_wake_ups !== true);
}

/** The definitions a generation may run: the explored ones only where `explore_strategies` asks for them */
function runnable(definitions: AlternativeDefinition[], options: GenerateClockOptions): AlternativeDefinition[] {
    return options.explore_strategies === true ? definitions : definitions.filter(definition => !isExplored(definition.strategy));
}


function quietOptions(options: GenerateClockOptions, logger: Logger, report?: (detail: string) => void): GenerateClockOptions {
    return {
        ...options,
        logger: { log: () => { }, warn: () => { }, error: logger.error.bind(logger), debug: () => { } },
        verify_as_built: true,
        on_progress_detail: report,
    };
}

const quiet_fractional_generator = Symbol();
type QuietAlternativeOptions = GenerateClockOptions & {
    [quiet_fractional_generator]?: (config: Config, options: GenerateClockOptions) => BlueprintGenerationResult;
};

/** Read the live engine-owned options without invoking a progress getter. */
function ownedProgressIsUnobserved(options: GenerateClockOptions): boolean {
    const progress = Object.getOwnPropertyDescriptor(options, "on_progress");
    return progress === undefined ? !("on_progress" in options) : "value" in progress && progress.value === undefined;
}

/**
 * Whether the clock-only check reached the expected output from the start the generator gives a clock (the "holds"
 * of a clock's assessment), or the planning run did, where no clock-only check ran
 */
function holds(result: BlueprintGenerationResult): boolean {
    return result.stability_check.as_built?.holds ?? result.stability_check.holds;
}

/** The decider combinators of a clock's blueprint that switch inserters and drills on and off */
export function windowDeciderCount(blueprint: FactorioBlueprint): number {
    return blueprint.entities.filter(entity => entity.name === "decider-combinator"
        && ((entity.tags as { clock_generator?: { inserters?: unknown; drills?: unknown } } | undefined)?.clock_generator?.inserters !== undefined
            || (entity.tags as { clock_generator?: { drills?: unknown } } | undefined)?.clock_generator?.drills !== undefined)).length;
}

/** What a clock with shared windows says about itself, after how its alternative is made */
const SHARED_WINDOWS_NOTE = "Inserters that take into their machines at the same moment share one enable window, as long as the longest of them needs, "
    + "so they share one decider combinator. An inserter that needs fewer hands than that enable window stays enabled longer than it must, "
    + "so it can have more wakeups. It is only listed when it keeps the rate and goes back to it by itself after a supply stop or an output blockage.";

/** What a clock with a window at each swing says about itself, after how its alternative is made */
const PER_HAND_WINDOWS_NOTE = "Inserters whose machines have room for more than the hands they need are enabled for one tick at the start of "
    + "each of their swings instead of one enable window for all of them, so they have fewer wakeups while they wait between swings. "
    + "It is only listed when it keeps the rate and goes back to it by itself after a supply stop or an output blockage.";

/**
 * The name a definition's label starts with, read from the strategy catalog. Takt Batches is Takt Batches until a run says which
 * strategy it made (`withResolvedName`); Coordinated Sources is a router, named by the router's row.
 */
function nameOf(definition: DefinitionStrategyId): string {
    if (definition === "coordinated_sources") return routerRowOf("coordinated_sources").name;
    const id: StrategyId = definition === "batched_swings" ? "takt_batches" : definition;
    return catalogRowOf({ id, tuning_method: fixedTuningMethodOf(id) ?? "calculated" }).name;
}

const TIME_STUDY_WINDOWS_MAKER = { id: "derived", label: nameOf("time_study_windows"), strategy: "time_study_windows" } as const;
const SMALLER_TIME_STUDY_MAKER = "time_study_smaller";
const SMALLER_TIME_STUDY_DESCRIPTION = "Time Study with a smaller swing count and repeat.";

interface SmallerTimeStudyTrial {
    swings: number;
    lcm: number;
    swings_config: Config;
    trial_options: GenerateClockOptions;
}

interface SmallerTimeStudyAllowance {
    forced: boolean;
    active_maker?: string;
    tried: Set<string>;
    decided: boolean;
    pending?: SmallerTimeStudyTrial;
}

let smallerTimeStudyAllowance: SmallerTimeStudyAllowance | undefined;

function withSmallerTimeStudyAllowance<T>(
    config: Config,
    work: () => T,
    initial?: SmallerTimeStudyAllowanceState,
): T {
    if (smallerTimeStudyAllowance !== undefined) return work();
    smallerTimeStudyAllowance = {
        forced: userForcedTerminalSwingCount(config),
        tried: new Set(initial?.tried),
        decided: initial?.decided ?? false,
    };
    try {
        return work();
    } finally {
        smallerTimeStudyAllowance = undefined;
    }
}

function withSmallerTimeStudyMaker<T>(maker: string, work: () => T): T {
    const allowance = smallerTimeStudyAllowance;
    if (allowance === undefined) return work();
    const previous = allowance.active_maker;
    allowance.active_maker = maker;
    try {
        return work();
    } finally {
        allowance.active_maker = previous;
    }
}

function largestProperDivisor(lcm: number): number | undefined {
    if (!Number.isInteger(lcm) || lcm <= 1) return undefined;
    for (let divisor = 2; divisor * divisor <= lcm; divisor++) {
        if (lcm % divisor === 0) return lcm / divisor;
    }
    return undefined;
}

function observeTimeStudyResult(
    swings_config: Config,
    trial_options: GenerateClockOptions,
    result: BlueprintGenerationResult,
    pass: OutputSwingPass | undefined,
    mode: "ordinary" | "wider",
): void {
    const allowance = smallerTimeStudyAllowance;
    if (allowance === undefined || allowance.active_maker !== TIME_STUDY_WINDOWS_MAKER.id || currentRegionScope() !== undefined
        || trial_options.shared_windows === true || trial_options.loop_windows !== undefined) return;
    const { used_terminal_swing_count: incumbent_swings, used_lcm: incumbent_lcm } = result;
    allowance.tried.add(`${incumbent_swings}×${incumbent_lcm}`);
    if (mode !== "ordinary" || allowance.decided || !result.stability_check.holds) return;
    allowance.decided = true;
    if (allowance.forced || incumbent_swings <= 1) return;
    const lcm = largestProperDivisor(incumbent_lcm);
    if (lcm === undefined) return;
    const swings = Math.floor(incumbent_swings / 2);
    if (allowance.tried.has(`${swings}×${lcm}`) || !swingCountAllowed(pass, swings)) return;
    allowance.pending = { swings, lcm, swings_config, trial_options };
}

function smallerTimeStudyRefusalError(swings: number, lcm: number, cause: string, detail: string): CodedError {
    return new CodedError(
        `Time Study at ${swings} swings and a repeat of ${lcm} output cycles could not be made: ${detail}`,
        reasonOf("time_study_smaller_refused", { terminal_swing_count: swings, lcm, cause }),
    );
}

function smallerTimeStudyCauseOf(error: unknown): { cause: string; detail: string } {
    if (error instanceof Error) {
        const reason = (error as { reason?: unknown }).reason;
        const code = typeof reason === "object" && reason !== null && typeof (reason as { code?: unknown }).code === "string"
            ? (reason as { code: string }).code : undefined;
        return { cause: code ?? error.name, detail: error.message };
    }
    return { cause: "Error", detail: String(error) };
}

/**
 * Runs the one pending smaller Time Study trial for the open top-level allowance, if one is waiting.
 * Shared by Node generation (`generateAllAlternatives`) and the site's `derived` worker task (`runTask`).
 */
function runPendingSmallerTimeStudy(
    config: Config,
    logger: Logger,
    report: ((detail: string) => void) | undefined,
    assessed: ReadonlySet<string> | undefined,
    verification_cache: Map<string, VerificationAssessment> | undefined,
    on_not_made: ((clock: NotMadeClock) => void) | undefined,
    settle_unstable: boolean,
    existing_runs: readonly (ListedClockRun | null)[],
): { run: ClockAlternativeRun | null; composition_parts?: CheckedGroupedPart[] } | undefined {
    if (currentRegionScope() !== undefined) return undefined;
    const allowance = smallerTimeStudyAllowance;
    const pending = allowance?.pending;
    if (allowance === undefined || pending === undefined) return undefined;
    allowance.pending = undefined;
    const { swings, lcm, swings_config, trial_options } = pending;
    if (allowance.tried.has(`${swings}×${lcm}`)) return undefined;
    const trialConfig = withInternalTerminalSwingCount(withPlanningPeriod(swings_config, lcm), swings);
    const definition: AlternativeDefinition = {
        ...TIME_STUDY_WINDOWS_MAKER,
        id: SMALLER_TIME_STUDY_MAKER,
        description: SMALLER_TIME_STUDY_DESCRIPTION,
        planned_on: trialConfig,
        repeat_lcm: lcm,
        run: () => {
            let result: BlueprintGenerationResult;
            try {
                result = timeStudyWindowsClock(trialConfig, trial_options, "always");
            } catch (error) {
                const { cause, detail } = smallerTimeStudyCauseOf(error);
                throw smallerTimeStudyRefusalError(swings, lcm, cause, detail);
            }
            if (result.used_terminal_swing_count !== swings || result.used_lcm !== lcm) {
                throw smallerTimeStudyRefusalError(swings, lcm, "pair_mismatch",
                    `used ${result.used_terminal_swing_count} swings and repeat ${result.used_lcm} instead of ${swings} and ${lcm}`);
            }
            return result;
        },
    };
    const emitDirectRefusal = (refusal: CodedError) => {
        logger.log(`Clock "${definition.label}" could not be generated: ${refusal.message}`);
        on_not_made?.({ id: SMALLER_TIME_STUDY_MAKER, label: definition.label, reason: refusal.message });
        emitMakerLog(() => notMadeEvent(SMALLER_TIME_STUDY_MAKER, refusal.reason));
    };
    return timedMaker(SMALLER_TIME_STUDY_MAKER, () => {
        try {
            const held_not_made: NotMadeClock[] = [];
            const { value: made, events } = heldMakerLog(() => runWithParts(definition, config, logger, report, assessed,
                verification_cache, clock => { held_not_made.push(clock); }, settle_unstable));
            if (made.run !== null && hasListedIdCollision(existing_runs, made.run)) {
                emitDirectRefusal(smallerTimeStudyRefusalError(swings, lcm, "listed_id_collision",
                    "reused an already listed clock ID"));
                return undefined;
            }
            events.forEach(event => emitMakerLog(() => event));
            held_not_made.forEach(clock => on_not_made?.(clock));
            return made;
        } catch (error) {
            const { cause, detail } = smallerTimeStudyCauseOf(error);
            emitDirectRefusal(smallerTimeStudyRefusalError(swings, lcm, cause, detail));
            return undefined;
        }
    });
}
const MOVED_OUTPUT_SWING_MAKER = { id: "uneven-output", label: nameOf("moved_output_swing"), strategy: "moved_output_swing" } as const;

function observedWindowCycleExceedsLimit(window_cycle_ticks: number): boolean {
    return window_cycle_ticks > MAX_OBSERVED_WINDOWS_WINDOW_CYCLE_TICKS;
}

/** The alternative every run starts with, and the one the others are described against */
const TAKT_BATCHES = nameOf("batched_swings");

/** The words the labels of the clocks with a shorter window cycle carry after their strategy's name: the setting's chip */
const SHORTER_WINDOW_CYCLE = settingChipsOf({ output_count: { kind: "output_swings", count: 0 }, window_cycle: [{ kind: "shorter_window_cycle" }], belt_pickups: [] })[1].label;

/**
 * A text of a batched swings definition that starts with the name it was written with (Takt Batches), starting with the name of the
 * strategy the run made: Round-Robin Polling where that rule built the windows. Other definitions name their strategy for sure.
 */
function withResolvedName(definition: Pick<AlternativeDefinition, "strategy">, text: string, strategy: ClockStrategy): string {
    if (definition.strategy !== "batched_swings" || !text.startsWith(TAKT_BATCHES)) return text;
    return `${strategyRowOf(strategy).name}${text.slice(TAKT_BATCHES.length)}`;
}


const RESULTS_IN_TURN_ID = "results-in-turn";
const RESULTS_IN_TURN_DESCRIPTION = "For results that come by small chances. The inserters that take each result out of the container "
    + "the machine fills open once a window cycle, in turn, each for as many hands as its results give in all but 1 window cycle in 740, "
    + "with room for the part hand it may still hold. The window cycle time is the longest whose results the container holds at the "
    + "worst moment, just before an opening.";

const BATCHED_SWINGS_DESCRIPTION = "The swing schedule the generator plans for the setpoint. The build is simulated with each "
    + "inserter waiting on its machine's inventory, and each inserter's enable windows are the ticks it moved items. Swings are "
    + "grouped into batches that match the output cycle.";

/**
 * True when an inserter of the build takes fuel for its machine off a belt as well as an ingredient and a clock made again
 * gives it room (fuelRoomTicks): where its windows get no room for one more hand (a side pickup of an item both lanes
 * carry), or where they do and the fuel is on its near lane
 */
function takesFuelOffABelt(config: Config): boolean {
    return fuelRoomTicks(createEntityRegistryFromConfig(config)).size > 0;
}

/**
 * A clock that does not hold the expected output is made again with room for its fuel in the windows of the inserters
 * that take fuel off a belt as well as an ingredient (`withFuelHandRoom`, which gives nothing for a build without one,
 * see fuelRoomTicks), and that one is kept when it holds. The fuel slot asks for a hand in any window, whatever the lane
 * does. A clock that does not hold either way is offered as it is.
 */
export function withFuelHandRoomWhereNeeded(
    withoutRoom: () => BlueprintGenerationResult,
    withFuelHandRoom: () => BlueprintGenerationResult | undefined,
): BlueprintGenerationResult {
    let result: BlueprintGenerationResult | undefined;
    let refusal: unknown;
    try {
        result = withoutRoom();
    } catch (error) {
        if (!(error instanceof TaktOutputHandsError)) throw error;
        refusal = error;
    }
    // the room changes nothing where no clocked inserter picks up from a belt, or in a window cycle of part ticks
    if (result !== undefined && (holds(result) || result.belt === null || !Number.isInteger(result.simulation_duration.ticks))) {
        return result;
    }
    try {
        const with_room = withFuelHandRoom();
        if (with_room !== undefined && Object.keys(with_room.fuel_hand_room_ticks).length > 0 && holds(with_room)) {
            return with_room;
        }
    } catch (error) {
        if (isInternalError(error)) throw error;
    }
    if (result !== undefined) return result;
    throw refusal;
}


function primaryTaktDefinition(run: () => BlueprintGenerationResult): AlternativeDefinition {
    return { id: "planned-belt-slack", label: TAKT_BATCHES, description: BATCHED_SWINGS_DESCRIPTION, strategy: "batched_swings", run };
}

function primaryDefinition(config: Config, options: GenerateClockOptions, report?: (detail: string) => void): AlternativeDefinition {
    const generate = (belt_config: Config, fuel_hand_room: boolean = false) => generateClockWithSwingBackoff(
        { ...belt_config, overrides: { ...belt_config.overrides, derive_clock_windows: false } },
        { ...options, verify_as_built: true, lane_hand_room: "always", fuel_hand_room, on_progress_detail: report, takt_window_room: { call: "primary" } });
    const result = withFuelHandRoomWhereNeeded(() => generate(config), () => takesFuelOffABelt(config) ? generate(config, true) : undefined);
    if (result.exhaust !== undefined) {
        return { id: RESULTS_IN_TURN_ID, label: nameOf("exhaust"), description: RESULTS_IN_TURN_DESCRIPTION, strategy: "exhaust", run: () => result };
    }
    if (result.primitive_round_robin_polling !== undefined) {
        return { id: "primitive-grouped", label: `${nameOf("round_robin_polling")}, ${SHORTER_WINDOW_CYCLE}`,
            description: `${nameOf("round_robin_polling")} with a ${SHORTER_WINDOW_CYCLE}. Uses small output batches when the initial clock would be too long. Checked for timing margin, clock starts and recovery after interruptions.`,
            strategy: "round_robin_polling", settings: { shorter_window_cycle: true },
            run: () => result };
    }
    return primaryTaktDefinition(() => result);
}

/**
 * The entities whose swings a shifted cycle moved, by their names (entity-name.ts): "the inserters (1 and 2) that drop
 * chemical science pack; the inserter that takes advanced circuit and sulfur". An entity the build does not name has its
 * number and the items of its moved swings: "inserter 4: chemical science pack".
 */
function movedNamed(moved: readonly { entity_id: { type: string; number: number }; item_names: readonly ItemRef[] }[], build: ReturnType<typeof buildToNameOf>): string {
    const inserters = moved.filter(it => it.entity_id.type === "inserter").map(it => it.entity_id.number);
    const items = (ids: readonly ItemRef[]) => ids.map(textWords().item).join(", ");
    const named = insertersInSentence(inserters, build).text;
    const parts = /(^|and |, )inserters? \d/.test(named) || inserters.length === 0
        ? moved.filter(it => it.entity_id.type === "inserter").map(it => `inserter ${it.entity_id.number}: ${items(it.item_names)}`)
        : named.split(/, (?=the )| and (?=the )/);
    const others = moved.filter(it => it.entity_id.type !== "inserter").map(it => it.entity_id.type === "drill" && build.drills.some(drill => drill.id === it.entity_id.number)
        ? `the ${drillNameInText(it.entity_id.number, build)}` : `${it.entity_id.type} ${it.entity_id.number}: ${items(it.item_names)}`);
    return [...parts, ...others].join("; ");
}

/** Sentences for an alternative's description about the belt its clock is made for, and the room for a hand of fuel */
function beltNote(config: Config, result: BlueprintGenerationResult): string {
    const { belt } = result;
    if (belt === null) {
        return "";
    }
    const made_for = belt.kind === "moving"
        ? " Made for a moving belt. The pickup geometry times each pickup from the belt (a straight belt by default)."
        : " Made for a backed-up belt. Each belt inserter gets the enable windows it needs with backpressure at the pickup. "
            + "On a moving belt, an inserter can be switched off with a partial hand.";
    const room = Object.entries(result.fuel_hand_room_ticks);
    const config_ids = config.inserters.map((inserter, index) => inserter.id ?? index + 1);
    const inserter_ids = new Map(config_ids.map(id => [EntityId.forInserter(id).id, id]));
    // the inserters with the fuel on their near lane get room for the hand it delays, the others for a hand of fuel
    const delayed = room.length === 0 ? new Map<string, number>() : delayedHandRoomTicks(createEntityRegistryFromConfig(config));
    const build = buildToNameOf(config);
    const sentence = (entries: [string, number][], why: string) => {
        if (entries.length === 0) return "";
        const ids = entries.map(([key]) => inserter_ids.get(key)!);
        const named = insertersInSentence(ids, build);
        return ` ${capitalized(named.text)} ${named.plural ? "take" : "takes"} fuel off the belt as `
            + `well as an ingredient and stay${ids.length === 1 ? "s" : ""} enabled ${entries[0][1]} more ticks after each enable window, ${why}, `
            + "and this clock did not hold the expected output without the room for it.";
    };
    const fuel = sentence(room.filter(([key]) => !delayed.has(key)), "the ticks a hand of fuel takes to fill: the fuel slot asks for a hand in any "
        + "enable window, ahead of the hands the enable window is planned for")
        + sentence(room.filter(([key]) => delayed.has(key)), "on top of the room for one more hand: the fuel is on the lane nearest to "
        + `${room.filter(([key]) => delayed.has(key)).length === 1 ? "it" : "them"}, so a hand of fuel comes whenever the fuel slot has room, and the hand `
        + "the enable window is planned for comes a hand cycle later");
    return made_for + fuel;
}

/**
 * Every alternative after the primary one. A clock that does not hold is made again with room for a hand of fuel where the
 * build has an inserter that takes fuel off a belt (see withFuelHandRoomWhereNeeded).
 */
function alternativeDefinitions(
    config: Config,
    context: ClockAlternativeContext,
    quiet: QuietAlternativeOptions,
    with_chest_drill_fallbacks: boolean = true,
): AlternativeDefinition[] {
    if (isFluidSetpoint(config)) return [];
    const definitions = withChestDrillFallbacks(alternativeDefinitionsWithFuelHandRoom(config, context, quiet), config,
        with_chest_drill_fallbacks, fallback_config => alternativeDefinitions(fallback_config, context, quiet, false));
    // the same alternatives made with shared windows, made when one of them is a clock of the grouped hands rule (except
    // where a definition goes without, see no_shared_windows), and with the inserters that take out of a loop always
    // enabled, made when a clock with windows for them does not meet goal 1
    let shared: AlternativeDefinition[] | undefined;
    let without_loop: AlternativeDefinition[] | undefined;
    let without_in_loop: AlternativeDefinition[] | undefined;
    return definitions.map(definition => ({ ...definition, ...(definition.no_shared_windows !== true && { shared_windows: () => {
        shared ??= alternativeDefinitionsWithFuelHandRoom(config, context, { ...quiet, shared_windows: true });
        return shared.find(it => it.id === definition.id);
    } }), without_loop_windows: () => {
        without_loop ??= alternativeDefinitionsWithFuelHandRoom(config, context, { ...quiet, loop_windows: false });
        return without_loop.find(it => it.id === definition.id);
    }, without_in_loop_windows: () => {
        without_in_loop ??= alternativeDefinitionsWithFuelHandRoom(config, context, { ...quiet, loop_windows: "out-of-loop" });
        return without_in_loop.find(it => it.id === definition.id);
    } }));
}

function alternativeDefinitionsWithFuelHandRoom(
    config: Config,
    context: ClockAlternativeContext,
    quiet: QuietAlternativeOptions,
): AlternativeDefinition[] {
    let definitions = alternativeDefinitionsFor(config, context, quiet);
    if (takesFuelOffABelt(config)) {
        const with_fuel_hand_room = alternativeDefinitionsFor(config, context, { ...quiet, fuel_hand_room: true });
        definitions = definitions.map(definition => {
            const with_room = with_fuel_hand_room.find(it => it.id === definition.id);
            return with_room === undefined ? definition
                : { ...definition, run: () => withFuelHandRoomWhereNeeded(definition.run, with_room.run) };
        });
    }
    // This boundary also serves shared/loop/fuel/chest variants. Annotate the actual returned plan, not the request.
    return secondaryPlanningCountOf(config, context) === undefined ? definitions : definitions.map(definition => ({ ...definition,
        run: () => withSecondaryPlanningProvenance(definition.run()) }));
}

/**
 * Each definition with its chest drill fallbacks (see AlternativeDefinition), made lazily: the same definition on the
 * config with the drills' windows a tick longer, then with the drills always enabled. A fallback's clock is checked
 * on the config it was made on.
 */
function withChestDrillFallbacks(
    definitions: AlternativeDefinition[],
    config: Config,
    wanted: boolean,
    definitionsOn: (config: Config) => AlternativeDefinition[],
): AlternativeDefinition[] {
    if (!wanted || !hasPlannedChestDrill(config)) {
        return definitions;
    }
    const fallbacks = (["one tick longer", "always enabled"] as const).map(fallback => {
        let made: AlternativeDefinition[] | undefined;
        const fallback_config = chestDrillFallbackConfig(config, fallback);
        return (id: string) => () => {
            made ??= definitionsOn(fallback_config);
            const definition = made.find(it => it.id === id);
            return definition === undefined ? undefined : { ...definition, planned_on: definition.planned_on ?? fallback_config };
        };
    });
    return definitions.map(definition => ({ ...definition, chest_drill_fallbacks: fallbacks.map(of => of(definition.id)) }));
}

/** The alternatives as the config asks for them, each made once */
const EVEN_HANDS_DESCRIPTION = "One enable window for each hand an inserter moves in the window cycle, the enable windows spread evenly over the window cycle "
    + "and each a tick shorter than the inserter's swing time, so an enable window moves one hand whenever in it the source "
    + "has the hand and the sink takes it. Inserters that move the same hands each window cycle, such as those of two "
    + "halves of a build that do the same thing, get the same enable windows and share an enable window decider. Only offered "
    + "where every inserter takes from a machine or a chest and moves a whole number of hands each window cycle.";

/** Try longer repeats at the same planner swing count, before any of them reaches simulation. */
type RepeatWindows = Pick<BlueprintGenerationResult, "clock_windows" | "unplanned_inserter_clocks">;

const TILED_LCM_REPEAT = Symbol("tiled LCM repeat");
class SkippedWindowVariant extends Error {}

/** Compare enable windows and separate fuel clocks. Ignore only the specified entity windows. */
function tilesPrimary(primary: RepeatWindows, repeat: RepeatWindows, ticks: number, multiplier: number,
    ignoredWindows?: ReadonlySet<string>): boolean {
    const ownClocks = (clock: RepeatWindows) => Object.entries(clock.unplanned_inserter_clocks ?? {})
        .filter(([, control]) => control.own_clock);
    const primary_own = ownClocks(primary);
    const repeat_own = ownClocks(repeat);
    if (primary_own.length !== repeat_own.length || primary_own.some(([id, control]) => {
        const other = repeat.unplanned_inserter_clocks?.[id];
        return other?.own_clock !== true || other.modulus !== control.modulus
            || other.window.start !== control.window.start || other.window.end !== control.window.end;
    })) return false;

    const reduce = (ranges: SerializableClockWindows[string]) =>
        OpenRange.reduceRanges(ranges.map(({ start, end }) => OpenRange.from(start, end)));
    const usedWindows = (clock: RepeatWindows) => Object.entries(clock.clock_windows)
        .filter(([id, ranges]) => !ignoredWindows?.has(id) && ranges.length > 0);
    const primary_windows = usedWindows(primary);
    if (primary_windows.length !== usedWindows(repeat).length) return false;
    return primary_windows.every(([id, ranges]) => {
        const tiled = reduce(Array.from({ length: multiplier }, (_, index) => ranges.map(({ start, end }) =>
            ({ start: start + index * ticks, end: end + index * ticks }))).flat());
        const actual = reduce(repeat.clock_windows[id] ?? []);
        return tiled.length === actual.length && tiled.every((range, index) =>
            range.start_inclusive === actual[index].start_inclusive && range.end_inclusive === actual[index].end_inclusive);
    });
}

function uncheckedRepeatWindows(config: Config, options: GenerateClockOptions): BlueprintGenerationResult {
    // Compare the planned clock with room for belt pickups before the starts used to choose that room or shape the windows.
    return generateClockForConfig(config, { ...options, verify_as_built: false, lane_hand_room: "always",
        fuel_consumption_view: false, modulo_blueprint: false });
}

function repeatWindowsOf(result: BlueprintGenerationResult): RepeatWindows {
    return { clock_windows: result.clock_windows, unplanned_inserter_clocks: result.unplanned_inserter_clocks };
}

function lcmRepeatDefinitions(config: Config, context: ClockAlternativeContext, quiet: QuietAlternativeOptions): AlternativeDefinition[] {
    const plan = context.lcm_repeat;
    if (plan === undefined || planningPeriodOf(config) !== undefined || config.overrides?.terminal_swing_count !== undefined) return [];
    const { terminal_swing_count, computed_lcm } = plan;
    if (!swingCountAllowed(context.output_swing_pass, terminal_swing_count)) return [];
    const containerDrills = new Set(config.drills?.configs
        .filter(drill => drill.target.type === "chest").map(drill => EntityId.forDrill(drill.id).id));
    return [2, 3].flatMap(multiplier => {
        const ticks = context.window_cycle_ticks * multiplier;
        if (observedWindowCycleExceedsLimit(ticks)) return [];
        const lcm = computed_lcm * multiplier;
        const repeated: PlanningConfig = { ...config, overrides: { ...config.overrides, derive_clock_windows: false, lcm } };
        const planned_on = withInternalTerminalSwingCount(repeated, terminal_swing_count);
        return [{
            id: `lcm-${lcm}`,
            label: `${TAKT_BATCHES}, ${multiplier}× repeat`,
            description: `${TAKT_BATCHES} with a clock that repeats after ${lcm} output cycles, keeping the number of output swings each cycle.`,
            strategy: "batched_swings",
            repeat_lcm: lcm,
            planned_on,
            run: () => {
                const requireRepeatPlan = (result: BlueprintGenerationResult) => {
                    const planned_ticks = result.simulation_duration.ticks;
                    const planned_swings = plannedTerminalSwingCount(result.output_cycle_plan) ?? null;
                    if (planned_ticks === ticks && result.computed_lcm === computed_lcm && planned_swings === terminal_swing_count) return;
                    throw new CodedError("The longer repeat did not preserve the primary output cycle plan.", reasonOf("lcm_repeat_plan_changed", {
                        expected_ticks: ticks, planned_ticks,
                        expected_swings: terminal_swing_count, planned_swings,
                        expected_computed_lcm: computed_lcm, planned_computed_lcm: result.computed_lcm,
                    }));
                };
                if (plan.primary_plan !== undefined && quiet.shared_windows !== true
                    && quiet.lane_hand_room !== "never" && quiet.lane_hand_room !== "inside") {
                    const unchecked = uncheckedRepeatWindows(planned_on, quiet);
                    requireRepeatPlan(unchecked);
                    if (tilesPrimary(plan.primary_plan, unchecked, context.window_cycle_ticks, multiplier)) throw TILED_LCM_REPEAT;
                }
                const result = generateClockForConfig(planned_on, {
                    ...quiet, takt_window_room: { call: "higher_swings", swings: terminal_swing_count },
                });
                requireRepeatPlan(result);
                // A different drill pulse alone does not justify a longer clock for a container-fed build.
                if (tilesPrimary(plan.primary, result, context.window_cycle_ticks, multiplier, containerDrills)) throw TILED_LCM_REPEAT;
                return { ...result, used_terminal_swing_count: terminal_swing_count };
            },
            no_shared_windows: true,
        }];
    });
}

/**
 * Whether the clock of this output swing count (`swings-N`) can never be selected while a stable clock with counted wake-ups is
 * on offer: its window cycle is one whose wake-ups the long run cannot count (`isWakeLessLongRunPeriod`), so it ranks below
 * every such clock on its cost. Not where the config forces the count, where machine output shares may be retried equal on a
 * shorter repeat, nor where Round-Robin Polling could make the count on a shorter whole window cycle. Decided on the config the
 * alternatives are made for, never one with an internal count. Arithmetic only, as the planning run plans the count; false
 * where the arithmetic throws, so that the alternative is made, or refused, as before.
 */
export function isWakeLessSwingsCandidate(config: Config, count: number): boolean {
    if (userForcedTerminalSwingCount(config)) return false;
    try {
        const candidate = withInternalTerminalSwingCount(config, count);
        const registry = createEntityRegistryFromConfig(candidate);
        const target = TargetProductionRate.fromConfig(candidate.setpoint);
        const cycle = OutputCyclePlan.create(target, registry, candidate, fraction(count), candidate.overrides);
        if (usesMachineOutputShares(cycle)) return false;
        const ignored = ignoredLcmItemsOf(cycle);
        const effective_lcm = planningPeriodOf(candidate)
            ?? EntityTransferCountMap.lcm(cycle.entity_transfer_map, ignored.length > 0 ? ignored : undefined, target.exact_setpoint);
        const period = composedPeriod(cycle.total_duration_ticks, effective_lcm, target.exact_setpoint);
        const exact = target.exact_setpoint ? { numerator: period.getNumerator, denominator: period.getDenominator } : undefined;
        if (!isWakeLessLongRunPeriod(period.toDecimal(), exact)) return false;
        return !canRoundRobinPollingShorten(candidate, registry, cycle, effective_lcm);
    } catch {
        return false;
    }
}

/**
 * The swing counts whose wake-ups the long run cannot count (`wake_less_fallback`) to make after every other clock but the
 * per-branch one: all of them while no stable clock with counted wake-ups is on offer in `runs` (`stableClockOnOffer`, by the
 * search's own ranking), none once one is, as it ranks above each of them. Node's generation and the site's coordinator alike.
 */
export function wakeLessFallbacksToRun<T extends { id: string; label: string }, D>(
    runs: (ClockAlternativeRun<T> | null)[],
    rankingOf: (alternative: T) => ClockRanking,
    waiting: D[],
): D[] {
    return stableClockOnOffer(runs, rankingOf) === undefined ? waiting : [];
}

/**
 * On builds with more than 8 eligible lower output swing counts, tries the 8 shortest predicted window cycles (plus
 * ties at the 8th) first and skips the remaining lower counts once a counted stable clock is on offer.
 */
const SHORTEST_SWING_COUNTS_INITIAL_LIMIT = 8;

/** Predicted window cycle ticks of `swings-N` by pure cycle arithmetic, matching `isWakeLessSwingsCandidate`, or `Infinity` if arithmetic throws. */
export function predictedSwingCountWindowCycleTicks(config: Config, count: number): number {
    try {
        const candidate = withInternalTerminalSwingCount(config, count);
        const registry = createEntityRegistryFromConfig(candidate);
        const target = TargetProductionRate.fromConfig(candidate.setpoint);
        const cycle = OutputCyclePlan.create(target, registry, candidate, fraction(count), candidate.overrides);
        const ignored = ignoredLcmItemsOf(cycle);
        const effective_lcm = planningPeriodOf(candidate)
            ?? EntityTransferCountMap.lcm(cycle.entity_transfer_map, ignored.length > 0 ? ignored : undefined, target.exact_setpoint);
        const ticks = composedPeriod(cycle.total_duration_ticks, effective_lcm, target.exact_setpoint).toDecimal();
        return Number.isFinite(ticks) ? ticks : Infinity;
    } catch {
        return Infinity;
    }
}

/**
 * Splits `first`-stage definitions when Search deeper is off, the terminal swing count is not user-forced, and there
 * are more than 8 eligible lower output swing counts. When any gate is false, returns `{ first_run: first, deferred_lower: [] }` untouched.
 */
export function splitLowerSwingDefinitions<D extends { lower_swing_count?: number }>(
    config: Config,
    first: D[],
): { first_run: D[]; deferred_lower: D[] } {
    if (config.overrides?.search_for_fewer_wake_ups === true || userForcedTerminalSwingCount(config)) {
        return { first_run: first, deferred_lower: [] };
    }
    // Wake-less lower counts carry fallback: true, so onlyWhenNeeded has already moved them out of first.
    const eligible = first.flatMap((definition, slot) =>
        definition.lower_swing_count !== undefined
            ? [{ definition, slot, count: definition.lower_swing_count }]
            : []);
    if (eligible.length <= SHORTEST_SWING_COUNTS_INITIAL_LIMIT) {
        return { first_run: first, deferred_lower: [] };
    }
    const scored = eligible.map(item => ({
        ...item,
        predicted_ticks: predictedSwingCountWindowCycleTicks(config, item.count),
    }));
    const sorted = [...scored].sort((a, b) =>
        a.predicted_ticks === b.predicted_ticks ? a.slot - b.slot : a.predicted_ticks - b.predicted_ticks);
    const cutoff = sorted[SHORTEST_SWING_COUNTS_INITIAL_LIMIT - 1].predicted_ticks;
    const initial_lower = sorted.filter(item => item.predicted_ticks <= cutoff).map(item => item.definition);
    const deferred_lower = scored.filter(item => item.predicted_ticks > cutoff).map(item => item.definition);
    const eligible_set = new Set(eligible.map(item => item.definition));
    const insert_at = eligible[0].slot;
    const first_run: D[] = [];
    for (let i = 0; i < first.length; i++) {
        if (i === insert_at) first_run.push(...initial_lower);
        if (!eligible_set.has(first[i])) first_run.push(first[i]);
    }
    return { first_run, deferred_lower };
}

function alternativeDefinitionsFor(
    config: Config,
    context: ClockAlternativeContext,
    quiet: QuietAlternativeOptions,
): AlternativeDefinition[] {
    const secondary = secondaryPlanningCountOf(config, context);
    const base: Config = { ...config, overrides: { ...config.overrides, derive_clock_windows: false } };
    const base_config = secondary === undefined ? base : withInternalTerminalSwingCount(base, secondary.terminal_swing_count);
    const { swings } = context;
    // as the primary alternative makes it (see primaryDefinition), on the config's own counts
    const small_batches_config: Config = { ...config, overrides: { ...config.overrides, derive_clock_windows: false } };
    const withSwings = (count: number, extra: GenerateClockOptions) => generateClockForConfig(
        withInternalTerminalSwingCount(base_config, count), extra);
    // a forced count applies to every alternative
    const swings_forced = userForcedTerminalSwingCount(config);
    // the counts the build plan lists its main-period choices for (planner/periods.ts)
    const { lower: lower_counts, higher: higher_counts } = swingCountsListed(swings, context.planned_swings ?? swings, swings_forced, context.window_cycle_ticks, context.output_swing_pass);
    // a target that counts an item destroyed is planned by arithmetic: its window cycle and every inserter's hands are worked
    // out, not tried, so no other count or search is offered; even hands moves the same hands
    if (config.setpoint.counts === "destroyed" && context.exhaust === true) {
        // results that come by small chances: the windows are worked out, and the primary clock opens them in turn
        return [];
    }
    if (config.setpoint.counts === "destroyed") {
        return [{
            id: "even-hands",
            label: nameOf("time_division_windows"),
            description: EVEN_HANDS_DESCRIPTION,
            strategy: "time_division_windows",
            run: () => generateClockWithSwingBackoff(base_config, quiet, timeDivisionWindowsClock),
        }];
    }
    const observed_windows_over_limit = observedWindowCycleExceedsLimit(context.window_cycle_ticks);
    const observedWindows = (options: GenerateClockOptions, mode: "ordinary" | "wider") =>
        generateClockWithSwingBackoff(base_config, options, (swings_config, trial_options) => {
            const result = timeStudyWindowsClock(swings_config, trial_options, "always");
            observeTimeStudyResult(swings_config, trial_options, result, activeOutputSwingPass(base_config), mode);
            return result;
        });
    const movedSwing = (options: GenerateClockOptions) => {
        // One search at the planned swing count. Swing backoff would repeat it at every lower count.
        const result = timeStudyWindowsClock(base_config, options, "moved_output_swing");
        if (result.search?.kind !== "moved output swing" || result.search.picked === null) {
            throw new CodedError("no moved output swing passes the clock-only check", reasonOf("no_search_pick", { search: "moved_output_swing" }));
        }
        return result;
    };
    const wider = { ...quiet, time_study_hand_room_outside: true };
    return [
        ...(context.fractional_is_primary === true ? [] : [{
            id: "fractional",
            label: nameOf("euclidean_swings"),
            description: `${TAKT_BATCHES} with fractional swings turned on: an inserter that needs e.g. 3/2 swings each output cycle alternates `
                + "between 1 and 2 swings instead of rounding, which can need fewer or shorter enable windows.",
            strategy: "euclidean_swings" as const,
            // planned with fractional swings asked for: its clock's runs are planned so too, as its cycle plan says
            run: () => generateClockWithSwingBackoff(base_config, { ...quiet, fractional_swings: true },
                quiet[quiet_fractional_generator]),
            // the config it is checked on is the alternatives' own, as with the other definitions, and stays so for its
            // chest drill fallbacks, whose own configs would otherwise take its place (withChestDrillFallbacks)
            planned_on: config,
            no_shared_windows: true as const,
        }]),
        {
            id: "even-hands",
            label: nameOf("time_division_windows"),
            description: EVEN_HANDS_DESCRIPTION,
            strategy: "time_division_windows" as const,
            run: () => generateClockWithSwingBackoff(base_config, quiet, timeDivisionWindowsClock),
        },
        ...(observed_windows_over_limit ? [] : [{
            ...TIME_STUDY_WINDOWS_MAKER,
            description: "Built from what the inserters actually do rather than from the planned schedule. The build is simulated with only "
                + "the output inserters clocked and every other inserter running freely; each inserter's enable windows are the ticks "
                + "it was busy picking up, swinging and dropping, plus a few ticks of padding. Swings end up spread out, roughly "
                + `one per craft, so its inserters usually have more enable windows than in ${TAKT_BATCHES}, which groups several swings into one enable window. An inserter between two machines that waits at `
                + "its source for a full hand gets short, evenly spaced enable windows instead when they stay stable, so it grabs a hand "
                + "that is already there rather than staying enabled while the machine crafts.",
            run: () => observedWindows(quiet, "ordinary"),
            run_wider: () => observedWindows(wider, "wider"),
            search: true,
        }]),
        ...(observed_windows_over_limit ? [] : [{
            ...MOVED_OUTPUT_SWING_MAKER,
            description: `${TIME_STUDY_WINDOWS_MAKER.label} with one output swing moved off its planned start, so the output swings are not evenly `
                + "spaced. A machine only has to make up for what the output inserter takes over the whole window cycle, so it can "
                + "craft more between one pair of swings than the next and carry the difference in its output slot. The swing is "
                + "tried at positions a craft apart and every other inserter's enable windows are observed again for each; a position "
                + "whose neighbours work too is used, the smallest move of those. Only offered when the window cycle has more than one "
                + "output swing and a moved swing passes the clock-only check.",
            run: () => movedSwing(quiet),
            run_wider: () => movedSwing(wider),
            search: true,
        }]),
        {
            id: "shifted-swings",
            label: nameOf("phase_shifted_batch"),
            strategy: "phase_shifted_batch" as const,
            description: `${TAKT_BATCHES} with one round of swings moved together to another place in the `
                + "window cycle: an output swing and the input swings planned with it. The plan spaces these rounds evenly, but a "
                + "machine takes a swing whenever its limits allow: an input hand once it is below its insertion limit and before "
                + "it runs out of that ingredient, an output hand once a full one is ready and before the output fills up. Within "
                + "those limits a round can run earlier or later. Enable window lengths and their spacing within the round are kept, so "
                + "swings stay as batched as planned. Every shift is checked with the clock-only check and a shift whose "
                + "neighbours work too is used, the smallest of those. Only offered when the window cycle has more than one round "
                + "and a shift passes.",
            run: () => {
                // one search at the planned swing count, like uneven output swings
                const result = phaseShiftedBatchClock(base_config, { ...quiet, lane_hand_room: "always" });
                if (!(result.search?.kind === "shifted cycle" && result.search.picked !== null)) {
                    throw new CodedError(`no ${nameOf("phase_shifted_batch")} passes the clock-only check`, reasonOf("no_search_pick", { search: "phase_shifted_batch" }));
                }
                return result;
            },
            search: true,
        },
        ...higher_counts.map(higher => ({
            id: `swings-${higher}`,
            label: `${TAKT_BATCHES}: ${higher} output swings each output cycle`,
            strategy: "batched_swings" as const,
            offers_output_count: true as const,
            description: `${TAKT_BATCHES} with a longer output cycle: the output inserter takes ${higher} hands each output cycle instead of `
                + `${swings} while the machine keeps crafting between swings. Batches more swings into fewer, longer enable windows.`,
            run: () => withSwings(higher, { ...quiet, takt_window_room: { call: "higher_swings", swings: higher } }),
            no_shared_windows: true as const,
            ...(isWakeLessSwingsCandidate(config, higher) && { fallback: true, wake_less_fallback: true as const }),
        })),
        ...lower_counts.map(lower => ({
            id: `swings-${lower}`,
            label: `${TAKT_BATCHES}: ${lower} output swing${lower === 1 ? "" : "s"} each output cycle`,
            strategy: "batched_swings" as const,
            offers_output_count: true as const,
            description: `${TAKT_BATCHES} with the output inserter limited to ${lower} swing${lower === 1 ? "" : "s"} each output cycle `
                + `instead of ${swings}. The output machine buffers more between swings; useful when the higher swing count `
                + "is unstable.",
            run: () => withSwings(lower, { ...quiet, takt_window_room: { call: "lower_swings", swings: lower } }),
            lower_swing_count: lower,
            no_shared_windows: true as const,
            ...(isWakeLessSwingsCandidate(config, lower) && { fallback: true, wake_less_fallback: true as const }),
        })),
        ...lcmRepeatDefinitions(config, context, quiet),
        {
            id: "full-hand",
            label: nameOf("pitch_pickups"),
            strategy: "pitch_pickups" as const,
            description: "Output inserters swing once per enable window, evenly spaced and timed so the machine already holds a full hand when "
                + "the inserter arrives, instead of grabbing a few items at a time while the machine crafts. Only offered when the "
                + "planned output inserters often need more than one grab per hand and a full hand fits below the output block. The timing is "
                + "searched with clock-only checks, preferring the fewest pickups that wait for items. The timing must "
                + "let the build go back to its rate by itself when the output machines are full; if it does not, some enable windows are lengthened so a second grab can drain the "
                + `surplus. Other inserters keep the enable windows of ${TAKT_BATCHES}.`,
            // the swings back off from the plan's count until a clock holds, whether or not the primary clock holds. Started instead at
            // the first lower count whose planned clock holds where the primary did not, it ended on that count's planned windows on the
            // row of nine automation science assemblers on their line, which lost the full-hand windows Coordinated Sources is built from
            run: () => generateClockWithSwingBackoff(base_config, { ...quiet, lane_hand_room: "always" }, pitchPickupsClock),
            search: true,
        },
        // Round-Robin Polling with a shorter window cycle, where its first plan's window cycle was not too long, so the primary did not try it: a fallback, made
        // only where no clock made before it can be selected as stable, so it never moves a clock that was selected
        ...(context.primitive_tried === true || !primitiveRoundRobinPollingOptionsSupported(small_batches_config, SMALL_BATCHES_OPTIONS)
            || !primitiveRoundRobinPollingConfigSupported(small_batches_config) ? [] : [{
            id: "primitive-grouped",
            label: `${nameOf("round_robin_polling")}, ${SHORTER_WINDOW_CYCLE}`,
            strategy: "round_robin_polling" as const,
            settings: { shorter_window_cycle: true as const },
            description: `${nameOf("round_robin_polling")} with a ${SHORTER_WINDOW_CYCLE}. Uses small output batches when no planned clock holds. Checked for timing margin, clock starts and recovery after interruptions.`,
            run: () => {
                const made = verifiedPrimitiveRoundRobinPollingClock(small_batches_config, { ...quiet, ...SMALL_BATCHES_OPTIONS },
                    context.planned_swings ?? swings, "no-count-holds");
                if (made.clock === null) {
                    const reason = made.report.reason ?? `no ${nameOf("round_robin_polling")} clock with a ${SHORTER_WINDOW_CYCLE} holds`;
                    if (made.hand_limit !== undefined) throw new CodedError(reason, reasonOf("primitive_grouped_hand_limit", { ...made.hand_limit }));
                    throw new Error(reason);
                }
                return made.clock;
            },
            fallback: true,
        }]),
        // only the takers of a machine that feeds two or more of the machines that make the target are clocked: a fallback, made
        // only where no clock made before it can be selected as stable, so it never moves a clock that was selected
        {
            id: "metered-takers",
            label: `${nameOf("round_robin_polling")}, metered takers`,
            strategy: "round_robin_polling" as const,
            settings: { metered_takers: true as const },
            description: `${nameOf("round_robin_polling")} with only the takers of a machine that feeds two or more of the machines that make the target clocked: `
                + "each opens long enough to collect a full hand and begin its swing when supplied, in turn with the other takers of its machine. Every other inserter is always enabled. "
                + "The window cycle is the shortest on which each taker moves whole hands and whole crafts of its machine.",
            run: () => meteredTakersClock(config, quiet.logger ?? defaultLogger),
            fallback: true,
        },
    ];
}

/** Sentences for an alternative's description about what the clock-only check found beyond the output count */
function asBuiltNotes(as_built: AsBuiltStabilityCheck | undefined, expected_output_items: number): string {
    if (as_built === undefined) {
        return "";
    }
    let notes = "";
    if (as_built.repeat_window_cycles !== undefined && as_built.repeat_output_items !== undefined) {
        const expected = expected_output_items * as_built.repeat_window_cycles;
        notes += ` In the clock-only check the build repeats every ${as_built.repeat_window_cycles} window cycles instead of every window cycle, `
            + `moving ${as_built.repeat_output_items} of ${expected} items over them.`;
    }
    notes += confirmationCutNote(as_built.confirmation_cut, as_built.start_phases_checked);
    return notes;
}

/**
 * The verdict of the disturbance trials of a clock with those on the copies that share a lane: a new verdict, the one of the
 * trials of one copy unchanged (a memo keeps it). A loss after which a copy is not back makes it one the clock does not get
 * back from.
 */
function withCopiesTrial(verdict: DisturbanceTrialVerdict | null, copies: CopiesTrialVerdict | null): DisturbanceTrialVerdict | null {
    if (verdict === null || copies === null) return verdict;
    // the window cycles to be back stay those of one copy, which the ranking reads; the copies' are in `on_copies`
    if (copies.survives) return withSampledCounterRecovery({ ...verdict, on_copies: copies },
        needsSampledCounterRecovery(verdict) || needsSampledCounterRecovery(copies));
    return { ...verdict, survives: false, broken_by: [...verdict.broken_by, `${copies.broken_by} on the copies that share a lane`], recovered_after_window_cycles: null, on_copies: copies };
}

/** A sentence for an alternative's description about the losses its clock does not get back from, or why none was tried */
function disturbanceTrialNote(verdict: DisturbanceTrialVerdict | null, not_tried: string | undefined): string {
    if (verdict === null) {
        return not_tried === undefined ? "" : ` Its supply stops and output blockages could not be tried, so whether it goes back to its rate by itself after one is not known: ${not_tried.replace(/\.$/, "")}.`;
    }
    if (verdict.survives) {
        return "";
    }
    return verdict.broken_by.length === 0 ? " It was off its expected output in the run used for the loss trials, so it is not counted as stable."
        : ` It is not stable: the build does not go back to its expected output by itself under this clock after ${verdict.broken_by.join(", or after ")}.${notTriedSentence(verdict.not_tried)}`
            + (verdict.on_copies?.text === undefined ? "" : ` ${verdict.on_copies.text}`);
}


/**
 * Items a second the clock moves over all copies. A whole number of copies keeps the plain product; a fractional one
 * is multiplied as an exact fraction, so 5.5 copies carry no float error of their own.
 */
function itemsPerSecondOverCopies(items_per_window_cycle: number, window_cycle_ticks: number, copies: number): number {
    if (Number.isInteger(copies)) {
        return items_per_window_cycle * 60 / window_cycle_ticks * copies;
    }
    return fraction(copies).multiply(items_per_window_cycle * 60).divide(window_cycle_ticks).toDecimal();
}

type VerificationAssessment = DisturbanceTrialAssessment & Pick<ClockAssessment, "start_dependence"> & {
    /** The wake-ups of the clock from the starts, once tried: null where its build has no loop */
    wake_ups_from_starts?: WakeUpsFromStarts | null;
};

/** A clock already assessed by another task can still be needed for the hand room comparison. */
interface HandRoomComparison {
    assess_merged: (result: BlueprintGenerationResult) => boolean;
    alternative?: ClockAlternative;
}

/**
 * A sentence for an alternative's description about its wake-ups from more than one start, on a build with a loop, whose
 * wake-ups depend on the start: the mean it is ranked by, the cold start's figure and the range.
 */
function wakeUpsFromStartsNote(from_starts: WakeUpsFromStarts | undefined, cold: number | null): string {
    if (from_starts === undefined) {
        return "";
    }
    const figures = from_starts.wake_ups_per_minute;
    const round = (figure: number) => Math.round(figure).toLocaleString("en-US");
    return ` With a loop in the build, its wakeups depend on where its clock is when the build starts: from ${figures.length} start points,`
        + ` ${round(Math.min(...figures))} to ${round(Math.max(...figures))} a minute, ${round(from_starts.mean)} on average, which it is ranked by`
        + (cold === null ? "." : ` (${round(cold)} from a cold start).`);
}

/** Whether a clock has windows the generator made for a drill into a chest */
function plannedChestDrillWindows(result: BlueprintGenerationResult): boolean {
    return result.chest_drills?.some(drill => drill.planned && drill.enabled_ticks !== null) ?? false;
}

/**
 * A run of the alternative and, where its clock is the grouped hands rule's, the runs of its variants listed after it (`also`):
 * the per-hand windows of its guarded takers (`perHandRun`), then the same alternative with shared windows (`sharedRun`).
 */
function runAlternative(
    definition: AlternativeDefinition,
    config: Config,
    logger: Logger,
    report?: (detail: string) => void,
    assessed?: ReadonlySet<string>,
    verification_cache?: Map<string, VerificationAssessment>,
    on_not_made?: (clock: NotMadeClock) => void,
    settle_unstable?: boolean,
): ClockAlternativeTaskResult {
    const run_wider = definition.run_wider;
    if (run_wider === undefined) {
        return runWithParts(definition, config, logger, report, assessed, verification_cache, on_not_made, settle_unstable);
    }
    const check = (trial: AlternativeDefinition, assess_merged: HandRoomComparison["assess_merged"]) => {
        const comparison: HandRoomComparison = { assess_merged };
        const not_made: NotMadeClock[] = [];
        const { value, events } = heldMakerLog(() => runWithParts(trial, config, logger, report, assessed, verification_cache,
            on_not_made && (clock => not_made.push(clock)), settle_unstable, comparison));
        return { value, compared: comparison.alternative, keep: () => {
            events.forEach(event => emitMakerLog(() => event));
            not_made.forEach(clock => on_not_made?.(clock));
        } };
    };
    const roomInside = (result: BlueprintGenerationResult) => result.derived_clock_windows?.hand_room_inside === true;
    const tight = check(definition, roomInside);
    const narrowed_run = tight.value.run;
    const narrowed = narrowed_run?.alternatives[0] ?? tight.compared;
    if (!narrowed_run || !narrowed || !roomInside(narrowed.result)) {
        tight.keep();
        return tight.value;
    }
    const wide = check({ ...definition, run: run_wider }, () => true);
    const baseline = wide.value.run;
    const original = baseline?.alternatives[0] ?? wide.compared;
    if (original && regressesAgainst(narrowed, original)) {
        wide.keep();
        return wide.value;
    }
    tight.keep();
    if (narrowed_run.merged_away || !baseline || baseline.signature === narrowed_run.signature || !original) return tight.value;
    // The wider clock's windows are still a fallback for composition even when another task lists that clock.
    const planned_on = definition.repeat_lcm === undefined ? config : definition.planned_on ?? config;
    const { signature, parts, alternatives } = wide.compared === undefined ? baseline
        : withParts({ ...baseline, alternatives: [original] }, planned_on, []);
    return { ...tight.value, run: { ...narrowed_run, wider_composition: {
        signature, parts, alternatives: alternatives.map(({ id, strategy, ranking }) => ({ id, strategy, ranking })),
    } } };
}

function regressesAgainst(narrowed: ClockAlternative, wider: ClockAlternative): boolean {
    const { assessment: before } = wider;
    const { assessment: after } = narrowed;
    return (before.holds && !after.holds)
        || (wider.verdict === "stable" && narrowed.verdict !== "stable")
        || (wider.verdict === "no recovery" && narrowed.verdict === "unstable")
        || (before.disturbance_trial?.survives === true && after.disturbance_trial?.survives !== true)
        || ((before.shared_lane_losses?.length ?? 0) === 0 && (after.shared_lane_losses?.length ?? 0) > 0)
        || costKey(narrowed.ranking) > costKey(wider.ranking);
}

function runWithParts(
    definition: AlternativeDefinition,
    config: Config,
    logger: Logger,
    report?: (detail: string) => void,
    assessed?: ReadonlySet<string>,
    verification_cache?: Map<string, VerificationAssessment>,
    on_not_made?: (clock: NotMadeClock) => void,
    settle_unstable?: boolean,
    comparison?: HandRoomComparison,
): ClockAlternativeTaskResult {
    const { value: made, parts, checked_grouped_parts } = collectingParts(() => {
        const run = runAlternativeOf(definition, config, logger, report, assessed, verification_cache, on_not_made, settle_unstable, comparison);
        if (run === null) return run;
        const per_hand = perHandRun(definition, run, config, logger, report, assessed, verification_cache, settle_unstable);
        const with_per_hand = per_hand === null ? run : { ...run, also: [...(run.also ?? []), per_hand] };
        return sharedRun(definition, with_per_hand, config, logger, report, assessed, verification_cache, settle_unstable);
    });
    const planned_on = definition.repeat_lcm === undefined ? config : definition.planned_on ?? config;
    return made === null ? { run: null, ...(checked_grouped_parts.length > 0 && { composition_parts: checked_grouped_parts }) }
        : { run: withParts(made, planned_on, parts) };
}

/**
 * A run with its parts for the per-branch clock (`ClockAlternativeRun.parts`): every alternative it lists, its own and those of
 * the runs listed after it, then the ways the constructions offered while it ran (`ways`)
 */
function withParts(run: ClockAlternativeRun, config: Config, ways: readonly CoordinatedSourcesPart[]): ClockAlternativeRun {
    const listed: ClockAlternative[] = [];
    const walk = (it: ClockAlternativeRun) => { listed.push(...it.alternatives); it.also?.forEach(walk); };
    walk(run);
    const parts = [...listed.map(alternative => alternativePart(config, alternative)), ...ways,
        ...(run.parts ?? []).filter(part => part.alternative_id === undefined)];
    return parts.length === 0 ? run : { ...run, parts };
}

/** An alternative as a part of the per-branch clock, with how its clock is planned */
function alternativePart(config: Config, alternative: ClockAlternative): CoordinatedSourcesPart {
    const { result } = alternative;
    const planning = verificationPlanningConfigOf(config, result);
    const { overrides } = planning;
    const period = planningPeriodOf(planning);
    return {
        name: alternative.id, alternative_id: alternative.id, verdict: alternative.verdict, holds: alternative.assessment.holds, wake_ups_per_minute: clockCost(alternative.ranking),
        window_cycle_ticks: result.simulation_duration.ticks, windows: result.clock_windows,
        counted: result.stability_check.as_built?.wake_ups !== undefined,
        ...(result.metered_takers !== undefined && { metered_takers: result.metered_takers }),
        ...(result.always_on_reasons !== undefined && { always_on: result.always_on_reasons }),
        plan: { ...(overrides?.terminal_swing_count !== undefined && { terminal_swing_count: overrides.terminal_swing_count }),
            ...(period !== undefined && { lcm: period }),
            ...fractionalSwingsOf(result.output_cycle_plan) },
    };
}

/**
 * The run of a grouped hands clock with guarded takers made with a window of a tick at each of their swings (`perHandWindowsClock`),
 * listed right after the clock it varies (`also`) when it holds the rate and recovers and is another clock; null elsewhere
 */
function perHandRun(
    definition: AlternativeDefinition,
    run: ClockAlternativeRun,
    config: Config,
    logger: Logger,
    report?: (detail: string) => void,
    assessed?: ReadonlySet<string>,
    verification_cache?: Map<string, VerificationAssessment>,
    settle_unstable?: boolean,
): ClockAlternativeRun | null {
    const varied = run.alternatives.find(it => it.result.round_robin_polling?.guarded_takers !== undefined && it.result.primitive_round_robin_polling === undefined);
    if (varied === undefined) return null;
    const per_hand = runAlternativeOf({
        ...definition,
        run: () => {
            const made = perHandWindowsClock(varied.result);
            if (made === null) throw new SkippedWindowVariant("no per-hand enable windows");
            return made;
        },
        id: `${definition.id}-per-hand`,
        label: `${definition.label}, one enable window a swing`,
        settings: { ...definition.settings, window_a_swing: true },
        description: `${definition.description} ${PER_HAND_WINDOWS_NOTE}`,
        chest_drill_fallbacks: undefined,
        shared_windows: undefined,
        without_loop_windows: undefined,
        without_in_loop_windows: undefined,
    }, config, logger, report, new Set([...(assessed ?? []), run.signature]), verification_cache, undefined, settle_unstable);
    const listed = per_hand?.alternatives.filter(it => it.verdict === "stable") ?? [];
    return per_hand === null || listed.length === 0 ? null : { ...per_hand, alternatives: listed };
}

/**
 * The run of the alternative with shared windows (`also`), where its clock is the grouped hands rule's, when that holds the rate and
 * recovers and is another clock than the separate one; the run as it is elsewhere
 */
function sharedRun(
    definition: AlternativeDefinition,
    run: ClockAlternativeRun,
    config: Config,
    logger: Logger,
    report?: (detail: string) => void,
    assessed?: ReadonlySet<string>,
    verification_cache?: Map<string, VerificationAssessment>,
    settle_unstable?: boolean,
): ClockAlternativeRun {
    if (definition.shared_windows === undefined || !run.alternatives.some(it => it.result.round_robin_polling !== undefined
        && it.result.primitive_round_robin_polling === undefined)) {
        return run;
    }
    let shared_definition: AlternativeDefinition | undefined;
    try {
        shared_definition = definition.shared_windows();
    } catch (error) {
        if (isInternalError(error)) throw error;
        logger.log(`Clock "${definition.label}" with shared enable windows could not be generated: ${error instanceof Error ? error.message : String(error)}`);
        return run;
    }
    if (shared_definition === undefined) {
        return run;
    }
    const shared_run = shared_definition.run;
    const shared = runAlternativeOf({
        ...shared_definition,
        // a clock that is not the grouped hands' with shared windows is not an alternative, and not worth assessing
        run: () => {
            const made = shared_run();
            if (made.round_robin_polling?.shared_windows !== true) throw new SkippedWindowVariant("no shared enable windows hold");
            return made;
        },
        id: `${definition.id}-shared`,
        label: `${definition.label}, shared enable windows`,
        description: `${definition.description} ${SHARED_WINDOWS_NOTE}`,
        shared_windows: undefined,
    }, config, logger, report, new Set([...(assessed ?? []), run.signature]), verification_cache, undefined, settle_unstable);
    const listed = shared?.alternatives.filter(it => it.verdict === "stable" && it.result.round_robin_polling?.shared_windows === true) ?? [];
    return shared === null || listed.length === 0 ? run : { ...run, also: [...(run.also ?? []), { ...shared, alternatives: listed }] };
}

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
    return outcome.trials.every((trial, i) => indexes.has(i) && !trial.copies_not_judged?.length
        && exactWitnessTrial(trial, trial.copies, outcome.expected_per_bin));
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
        const windows = new Map(Object.entries(clock_windows).map(([arm, ranges]) =>
            [arm, ranges.map(range => OpenRange.from(range.start, range.end))]));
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

export function runAlternativeOf(
    definition: AlternativeDefinition,
    config: Config,
    logger: Logger,
    report?: (detail: string) => void,
    /** Signatures of clocks another run assesses: a run that makes one of them again is merged away, so it skips assessing it */
    assessed?: ReadonlySet<string>,
    verification_cache?: Map<string, VerificationAssessment>,
    on_not_made?: (clock: NotMadeClock) => void,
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
    } catch (error) {
        if (error === TILED_LCM_REPEAT || error instanceof NoAllowedOutputSwingCount) {
            withdrawFindMaker(definition.id, "skipped");
            return null;
        }
        const refused = error instanceof CodedError
            && (error.reason.code === "keeps_recommended_clock" || error.reason.code === "no_search_pick");
        withdrawFindMaker(definition.id, error instanceof SkippedWindowVariant || refused ? "skipped" : "exception");
        if (isInternalError(error)) throw error;
        const reason = error instanceof Error ? error.message : String(error);
        logger.log(`Clock "${definition.label}" could not be generated: ${reason}`);
        on_not_made?.({ id: definition.id, label: definition.label, reason });
        if (on_not_made !== undefined) emitMakerLog(() => notMadeEvent(definition.id, reasonOfError(error)));
        return null;
    }
    if (planningRunMovedNothing(result)) {
        withdrawFindMaker(definition.id, "dropped");
        // an empty clock is not listed: it goes into the clocks not made, shown only where nothing holds
        const refusal = planningRunMovedNothingError(result);
        logger.log(`Clock "${definition.label}" could not be generated: ${refusal.message}`);
        on_not_made?.({ id: definition.id, label: definition.label, reason: refusal.message, only_where_nothing_holds: true });
        if (on_not_made !== undefined) emitMakerLog(() => notMadeEvent(definition.id, refusal.reason));
        return null;
    }
    const { id } = definition;
    const signature = clockVerificationSignature(definition.planned_on ?? config, result);
    const merged = assessed?.has(signature) === true;
    if (merged && result.stability_check.as_built !== undefined) withdrawFindCheck(result.stability_check.as_built, "deduplicated");
    const originally_held = holds(result);
    // A site search still needs recovery evidence for a shortened confirmation, even if it merges away the clock.
    const check_merged = originally_held && result.stability_check.as_built?.confirmation_cut !== undefined;
    const compare_merged = merged && comparison?.assess_merged(result) === true;
    const list = (alternative: ClockAlternative, merged_windows?: ClockAlternative): ClockAlternativeRun => {
        if (!merged) {
            noteClockCompletion(alternative);
            if (merged_windows !== undefined) noteClockCompletion(merged_windows);
            return { signature, alternatives: [alternative], ...(merged_windows !== undefined && { merged_windows: { 0: merged_windows } }) };
        }
        if (compare_merged && comparison) comparison.alternative = alternative;
        return { signature, alternatives: [], merged_away: mergedClockCheck(originally_held, check_merged ? alternative : undefined) };
    };
    if (merged && !check_merged && !compare_merged) {
        return { signature, alternatives: [], merged_away: { holds: originally_held } };
    }
    const entity_registry = createEntityRegistryFromConfig(config);
    // the planning simulation drives inserters from inventory levels and can over- or undershoot
    // where the exported clock does not; in game, recordings matched the clock-only check
    let held = originally_held;
    const completed = result.primitive_round_robin_polling?.verification;
    const cached = completed?.signature === signature ? { disturbance_trial: completed.disturbance_trial,
        disturbance_trial_not_tried: undefined, start_dependence: completed.start_dependence, recovery_proof_rows: completed[primitiveRecoveryRows] }
        : verification_cache?.get(signature);
    let loss: DisturbanceTrialAssessment = cached
        ? { disturbance_trial: cached.disturbance_trial, disturbance_trial_not_tried: cached.disturbance_trial_not_tried, recovery_proof_rows: cached.recovery_proof_rows }
        : !held ? { disturbance_trial: null } : result.output_witness?.feed_gates
            ? witnessDisturbanceVerdict(definition.planned_on ?? config, result, logger, report)
            : disturbanceTrialVerdictOf(definition.planned_on ?? config, result, logger, report);
    let used = definition;
    // the inserters of a loop on windows: a clock that does not meet goal 1 with them is made again with the loop's own
    // inserters always enabled, then with those out of the loop always enabled too, as every clock was before they had
    // windows (see trialWithLoopWindows), until one does
    const remakes = [
        { made: definition.without_in_loop_windows, applies: (it: BlueprintGenerationResult) => (it.loop_windows?.in_loop_ids?.length ?? 0) > 0,
            what: "the enable windows of its loop's own inserters", left: "the loop's own inserters always enabled" },
        { made: definition.without_loop_windows, applies: (it: BlueprintGenerationResult) => it.loop_windows !== undefined,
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
    entityRoutesOf(entity_registry, result, clockedByConfig(used.planned_on ?? config), strategy, definition.beside_sources);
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
        if (made !== undefined) return made.judged_config();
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
            const check = sharedLaneCheck(trial);
            const judgement = check?.judgement ?? null;
            const stopped = check?.losses.find(isNotChecked);
            checked_lanes_of.set(trial, checkedLanesOf({ config: on, holds: trial.held,
                judged: stopped !== undefined ? { stopped } : judgement, window_cycle_ticks: trial.clock_window_cycle, copies_trial, judged_config: judgedConfigOf(trial), logger }));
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
            as_built: { ...settled_check.as_built, counters: withNetwork(settled_check.as_built.counters, row.result.blueprint, windowDeciderCount(row.result.blueprint)) } };
        if (settled_check.as_built !== undefined && settled.as_built !== undefined) carryFindPreview(settled_check.as_built, settled.as_built);
        trial = { ...trial, result: { ...trial.result, stability_check: settled } };
        row = { ...row, result: { ...row.result, stability_check: settled } };
        noteFindJudgement(row.result, () => withExportedWiring(withInternalTerminalSwingCount(used.planned_on ?? config,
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
        if (!judged_listing || recovery_rows.length === 0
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
        const id = definition.id === SHORT_PERIOD_CLOCK_ID ? SHORT_PERIOD_CLOCK_ID
            : definition.tightened_listing?.id ?? alternativeIdOf(listed_strategy, definition);
        const return_witnesses = materializeReturnWitnesses(id, proof_ledger);
        const clock = { id, maker: definition.id === SMALLER_TIME_STUDY_MAKER ? SMALLER_TIME_STUDY_MAKER : row.id, label: row.label, description, result: row.result, ...(row.rounded && { rounded: row.rounded }),
            ...(checked_lanes !== null && { checked_lanes }), ...(return_witnesses !== undefined && { return_witnesses }), ...(loss_note !== "" && { shared_lane_loss_note: loss_note.trimStart() }),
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
        if (from_starts === null) {
            return { ...clock, ranking };
        }
        const with_mean = { ...clock, description: definition.tightened_listing?.description ?? clock.description + wakeUpsFromStartsNote(from_starts, assessment.wake_ups_per_minute),
            assessment: { ...assessment, wake_ups_per_minute: from_starts.mean, wake_ups_from_starts: from_starts },
            insights: withWakeUpsFromStarts(clock.insights, from_starts) };
        return { ...with_mean, ranking: rankingOf(with_mean, config, no_enable_windows) };
    };
    const exact_trial: Trial = { result, held, loss, start_dependence, clock_window_cycle: window_cycle_ticks, exact_window_cycle: result.simulation_duration.exact_ticks };
    const exact = alternativeOf(exact_trial, { id, label, description_suffix: "", result });
    logger.log(`Clock "${label}": windows=${inserter_window_count} verdict=${exact.verdict} stable=${disturbance_trial?.survives ?? "not tried"} as-built=${as_built?.actual_output_items}/${expected_output_items} planned=${actual_output_items} belt=${clockBeltLabel(belt) || "none"}`);
    if (result.simulation_duration.exact_ticks ? result.simulation_duration.exact_ticks.denominator === 1 : Number.isInteger(window_cycle_ticks)) {
        // A separate pass after the maker's own checks. A rejected merge never changes its verification cache or listing.
        // A short clock is listed with the exported wiring that earned its repeat certificate.
        if (definition.id === SHORT_PERIOD_CLOCK_ID || merged || currentRegionScope() !== undefined || exact.verdict !== "stable"
            || exact.assessment.disturbance_trial?.survives !== true) return list(exact);
        const on = used.planned_on ?? config;
        let kept = exact;
        const optimized = mergeCloseWindows(on, result, logger, candidate => {
            if (windowDeciderCount(candidate.blueprint) >= kept.deciders) return null;
            const loss = disturbanceTrialVerdictOf(on, candidate, logger, report);
            if (loss.disturbance_trial?.survives !== true) return null;
            const start_dependence = config.overrides?.check_start_dependence === true
                ? startDependenceVerdictOf(on, candidate, true, logger, report) : null;
            if (config.overrides?.check_start_dependence === true && start_dependence?.verdict !== "stable") return null;
            const trial = { ...exact_trial, result: candidate, loss, start_dependence };
            const listed = alternativeOf(trial, { id, label, description_suffix: "", result: candidate });
            if (!acceptsWindowMerge(kept, listed)) return null;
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

/** Accept a saving only with the same output, no more wake-ups, no lower rank and all checks still passing. */
function acceptsWindowMerge(before: ClockAlternative, after: ClockAlternative): boolean {
    const previous = before.assessment;
    const next = after.assessment;
    const copies = next.disturbance_trial?.on_copies;
    const prior_copies = previous.disturbance_trial?.on_copies;
    const prior_wait = before.judged_output_wait;
    const prior_wakes = before.result.stability_check.as_built?.wake_ups?.wake_ups_per_minute;
    const wakes = after.result.stability_check.as_built?.wake_ups?.wake_ups_per_minute;
    return after.verdict === "stable" && next.disturbance_trial?.survives === true && !next.disturbance_trial.not_tried?.length
        && next.items_per_second === previous.items_per_second
        && next.wake_ups_per_minute !== null && Number.isFinite(next.wake_ups_per_minute)
        && previous.wake_ups_per_minute !== null && next.wake_ups_per_minute <= previous.wake_ups_per_minute
        && prior_wakes !== undefined && wakes !== undefined && wakes <= prior_wakes
        && byRank(after.ranking, before.ranking) <= 0
        && (previous.wake_ups_from_starts === undefined || next.wake_ups_from_starts !== undefined)
        && (prior_copies === undefined || copies?.survives === true) && copies?.not_tried === undefined
        && (copies?.copies_not_judged ?? []).every(copy => prior_copies?.copies_not_judged?.includes(copy))
        && (typeof prior_wait !== "number" || qualifiesAtOutputWait(after, prior_wait))
        && (after.result.loop_windows?.in_loop_ids === undefined || (next.loop_stock_bound?.sink_stock_margin_crafts ?? -1) >= 0);
}

/**
 * The sentence for a clock under which a copy loses swings on a lane the copies share, or is short as its side belt is full
 * at its join onto the output belt, or whose shared lanes could not be checked, with a space before it; empty for any other
 */
function sharedLaneLossNote(losses: readonly ClockSharedLaneLoss[]): string {
    if (losses.length === 0) return "";
    const loss = losses[0];
    if (isNotChecked(loss)) return ` It is not counted as stable. ${loss.text}`;
    return loss.join_full !== undefined ? ` It is not stable on its output belt. ${loss.text}` : ` It is not stable on a lane its copies share. ${loss.text}`;
}

/** A share as a percentage the labels print: "0.02%", "1.14%", "under 0.01%" */
function fastPercent(share: number): string {
    const percent = share * 100;
    return percent < 0.005 ? "under 0.01%" : `${Number(percent.toFixed(2))}%`;
}

/**
 * Items a second the machines that make the target item can make together, over all copies: each one's main product
 * rate as its Yield trait gives it, as a decimal, added up in the order the entity registry holds the machines
 */
export function outputCapacityPerSecond(config: Config): number {
    const item = TargetProductionRate.fromConfig(config.setpoint).machine_production_rate.item;
    return machinesInOrder(config, traitsOf(config)).map(machine => machine.yield.results[0])
        .filter(main => sameItem(main.item, item))
        .reduce((sum, main) => sum + decimalOf(main.per_second), 0) * (config.setpoint.copies ?? 1);
}

function shouldRecordProof(config: Config, options: GenerateClockOptions): boolean {
    return options.record_proof_replay === true || proofRequested(config, options);
}

/** Runs the primary (batched swings) alternative and lists the rest as independent tasks */
export function planClockAlternatives(
    config: Config,
    options: GenerateClockOptions = {},
    /**
     * Called with the tasks once the primary clock is made, before it is assessed (its backpressure losses tried): the
     * tasks need its clock, not its assessment, so they can run alongside the rest of the primary alternative. A task
     * that makes the primary clock again can pass its signature to runClockAlternativeTask.
     */
    on_tasks?: (context: ClockAlternativeContext, tasks: ClockAlternativeTask[], primary_signature: string | null) => void,
    pass?: OutputSwingPass,
): ClockAlternativesPlan {
    const plan = withRunMemo(() => withBuildFeeders(config, () => {
        const build = withoutOutsideSupply(config);
        // the detection, once, before any clock is planned (made here where no generation running has made it): every planner
        // reads it (`currentBuildRegions`, the context)
        const regions = currentBuildRegions() ?? buildRegionsOf(build);
        return withBuildRegions(regions, () => withOutputSwingPass(build, pass ?? activeOutputSwingPass(config), () => planPrimaryAndTasks(build, options, regions, on_tasks)));
    }), undefined, undefined, shouldRecordProof(config, options));
    reportClockArrival(plan.primary, options.on_clock_arrival);
    return plan;
}

function planPrimaryAndTasks(
    config: Config,
    options: GenerateClockOptions,
    regions: BuildRegions,
    on_tasks?: (context: ClockAlternativeContext, tasks: ClockAlternativeTask[], primary_signature: string | null) => void,
): ClockAlternativesPlan {
    const logger = options.logger ?? defaultLogger;
    // the primary clock is made here, before its run: the ways its constructions offer are the primary run's parts
    // the seconds and ticks of this planning are counted to a maker of their own: it is made before any maker runs
    const pass = activeOutputSwingPass(config);
    const makePrimary = () => timedMaker(PRIMARY_PLANNING_MAKER, () => collectingParts(() => {
        try {
            const definition = inFindMaker("primary", () => primaryDefinition(config, options, options.on_progress_detail));
            return { definition, result: definition.run(), hand_refusal: null };
        } catch (error) {
            if (!(error instanceof TaktOutputHandsError)) throw error;
            return { definition: primaryTaktDefinition(() => { throw error; }), result: null, hand_refusal: error };
        }
    }));
    const { value: { definition, result, hand_refusal }, parts: primary_ways, checked_grouped_parts } =
        withOutputSwingPass(config, undefined, makePrimary);
    // Listing inputs come from the unpruned primary, even when the pass cannot use that clock.
    const refused = result === null || planningRunMovedNothing(result);
    const primary_allowed = result === null || swingCountAllowed(pass, result.used_terminal_swing_count);
    const unpruned_count = result?.swing_backoff_report?.window_cycle_limit_pruning?.requested_terminal_swing_count
        ?? result?.swing_backoff_report?.initial_terminal_swing_count ?? result?.used_terminal_swing_count;
    const pass_primary = primary_allowed ? undefined : unpruned_count === undefined || !swingCountAllowed(pass, unpruned_count)
        ? null : makePrimary();
    const pass_result = pass_primary === undefined ? result : pass_primary?.value.result ?? null;
    const actual_definition = pass_primary?.value.definition ?? definition;
    // once a generation; where it goes changes no result, since the coverage check reads the game data itself when it comes first
    warnUncalibratedBeltPickups(config, logger);
    warnLanesSharedByCopies(config, logger);
    warnSideLoadedDrops(config, logger);
    warnMachinePrototypes(config, logger);
    const primary = {
        ...withChestDrillFallbacks([actual_definition], config, true,
            fallback_config => [primaryDefinition(fallback_config, options, options.on_progress_detail)])[0],
        shared_windows: () => primaryDefinition(config, { ...options, shared_windows: true }, options.on_progress_detail),
        without_loop_windows: () => primaryDefinition(config, { ...options, loop_windows: false }, options.on_progress_detail),
        without_in_loop_windows: () => primaryDefinition(config, { ...options, loop_windows: "out-of-loop" }, options.on_progress_detail),
    };
    const terminal_swing_count = result === null ? undefined : plannedTerminalSwingCount(result.output_cycle_plan);
    const { ticks, exact_ticks } = result?.simulation_duration ?? { ticks: 0 };
    const can_repeat = result !== null && !refused
        && terminal_swing_count !== undefined && Number.isInteger(terminal_swing_count) && terminal_swing_count > 0
        && Number.isInteger(ticks) && ticks > 0 && (exact_ticks === undefined || exact_ticks.denominator === 1)
        && !observedWindowCycleExceedsLimit(ticks * 2)
        && !plannedWithFractionalSwings(result.output_cycle_plan) && !isFluidSetpoint(config)
        && config.setpoint.counts !== "destroyed" && result.exhaust === undefined && result.primitive_round_robin_polling === undefined
        && planningPeriodOf(config) === undefined && config.overrides?.terminal_swing_count === undefined;
    const primary_plan = can_repeat && options.shared_windows !== true ? timedMaker(PRIMARY_PLANNING_MAKER, () => {
        try {
            const repeated: PlanningConfig = { ...config, overrides: { ...config.overrides, derive_clock_windows: false,
                terminal_swing_count, lcm: result.used_lcm } };
            const planned = uncheckedRepeatWindows(repeated,
            { ...options, fuel_hand_room: Object.keys(result.fuel_hand_room_ticks).length > 0 });
            return planned.simulation_duration.ticks === ticks ? repeatWindowsOf(planned) : undefined;
        } catch (error) {
            if (isInternalError(error)) throw error;
            return undefined;
        }
    }) : undefined;
    const context: ClockAlternativeContext = {
        ...(can_repeat && { lcm_repeat: {
            terminal_swing_count, computed_lcm: result.computed_lcm,
            primary: repeatWindowsOf(result), primary_plan,
        } }),
        ...(result?.primitive_round_robin_polling === undefined ? {} : { secondary_planning: {
            source: "primitive-primary" as const, terminal_swing_count: result.primitive_round_robin_polling.terminal_swing_count } }),
        swings: result === null ? hand_refusal.terminal_swing_count : terminalCountForAlternativePlanning(result),
        planned_swings: result?.primitive_round_robin_polling?.terminal_swing_count ?? result?.swing_backoff_report?.window_cycle_limit_pruning?.requested_terminal_swing_count
            ?? result?.swing_backoff_report?.initial_terminal_swing_count ?? hand_refusal?.terminal_swing_count,
        primary_stable: pass_result !== null && !planningRunMovedNothing(pass_result) && holds(pass_result),
        window_cycle_ticks: result === null ? hand_refusal.window_cycle_ticks : result.simulation_duration.ticks,
        ...((result?.primitive_round_robin_polling !== undefined || result?.swing_backoff_report?.primitive_grouped_attempt !== undefined) && { primitive_tried: true }),
        ...(result?.exhaust !== undefined && { exhaust: true }),
        ...(result !== null && !refused && withOutputSwingPass(config, undefined, () => fractionalMakesThePrimary(config, definition, result)) && { fractional_is_primary: true as const }),
        ...(pass !== undefined && { output_swing_pass: pass }),
        regions,
    };
    if (pass !== undefined) {
        Object.assign(context, pass.listing);
        const listed = swingCountsListed(context.swings, context.planned_swings ?? context.swings, false, context.window_cycle_ticks);
        context.output_swing_skipped = skippedOutputSwingCounts(pass, Math.max(context.planned_swings ?? 0, context.swings, ...listed.higher));
    }
    const fluid_setpoint = isFluidSetpoint(config);
    if (!fluid_setpoint && config.setpoint.counts !== "destroyed" && observedWindowCycleExceedsLimit(context.window_cycle_ticks)) {
        reportObservedWindowCycleLimit(context.window_cycle_ticks, logger, options.on_not_made);
    }
    const tasks: ClockAlternativeTask[] = fluid_setpoint ? [] : [...runnable(alternativeDefinitions(config, context, {}), options)
        .map(definition => ({
            id: definition.id, label: definition.label, only_when_needed: onlyWhenNeeded(definition, config),
            ...(definition.fallback === true ? { fallback: true } : {}),
            ...(definition.wake_less_fallback === true ? { wake_less_fallback: true as const } : {}),
            ...(isExplored(definition.strategy) && { explored: true as const }),
        })), ...(options.explore_strategies === true || !isExplored("coordinated_sources") ? [{
            id: COORDINATED_SOURCES_MAKER, label: COORDINATED_SOURCES_LABEL, only_when_needed: false, coordinated_sources: true as const,
            ...(isExplored("coordinated_sources") && { explored: true as const }),
        }] : [])];
    // a refused primary is not listed, so no task is merged away as its duplicate
    on_tasks?.(context, tasks, pass_result === null || planningRunMovedNothing(pass_result) ? null : clockVerificationSignature(config, pass_result));
    if (pass_result === null && !primary_allowed) return { primary: null, context, tasks };
    const made = timedMaker(primary.id, () => runAlternative(primary, config, logger, options.on_progress_detail, undefined, undefined, options.on_not_made));
    const primary_run = made.run;
    const composition_parts = [...(pass_primary?.checked_grouped_parts ?? checked_grouped_parts), ...made.composition_parts ?? []];
    return { primary: primary_run === null ? null : withParts(primary_run, config, pass_primary?.parts ?? primary_ways), context, tasks,
        ...(primary_run === null && composition_parts.length > 0 && { composition_parts }) };
}

function reportObservedWindowCycleLimit(window_cycle_ticks: number, logger: Logger, on_not_made?: (clock: NotMadeClock) => void): void {
    const limit_ticks = MAX_OBSERVED_WINDOWS_WINDOW_CYCLE_TICKS;
    const reason = `The primary clock's ${window_cycle_ticks.toLocaleString("en-US")}-tick window cycle exceeds the `
        + `${limit_ticks.toLocaleString("en-US")}-tick limit.`;
    for (const { id, label } of [TIME_STUDY_WINDOWS_MAKER, MOVED_OUTPUT_SWING_MAKER]) {
        logger.log(`Clock "${label}" could not be generated: ${reason}`);
        on_not_made?.({ id, label, reason });
        emitMakerLog(() => notMadeEvent(id, reasonOf("observed_window_cycle_limit", { window_cycle_ticks, limit_ticks })));
    }
}

/**
 * Whether the "Euclidean Swings" alternative would make the primary clock again, and so the same run with nothing to
 * add: its first plan starts where the machines' crafts put it, at the primary's own count, whole, with every inserter's
 * hands a cycle whole, so that it is the primary's plan; the primary held on that first plan, with nothing tried after
 * it (no lower count, no window cycle limit, no room for fuel, no loop windows, no chest drill windows to fall back from), so
 * the alternative's run, which keeps the room for one hand where the clock holds with it, makes the same clock; and its
 * checks are those of the primary's, which planning them with fractional swings does not change. Then its clock is the
 * primary's, and is merged into it. Where the primary keeps the room inside its windows (`withHandRoomInside`), the
 * alternative's run makes the same windows with the room added after them, which the primary beats on wake-ups: it is
 * left out as well.
 */
function fractionalMakesThePrimary(config: Config, primary: AlternativeDefinition, result: BlueprintGenerationResult): boolean {
    const start = fractionalStartOf(result.output_cycle_plan)?.toDecimal();
    const report = result.swing_backoff_report;
    return primary.id === "planned-belt-slack" && holds(result) && config.setpoint.counts !== "destroyed"
        && config.overrides?.terminal_swing_count === undefined
        && report !== undefined && !report.triggered && report.window_cycle_limit_pruning === undefined && report.primitive_grouped_attempt === undefined
        && !takesFuelOffABelt(config)
        && result.loop_windows === undefined && !hasPlannedChestDrill(config)
        && start !== undefined && Number.isInteger(start) && start === result.used_terminal_swing_count
        && EntityTransferCountMap.lcm(result.output_cycle_plan.entity_transfer_map) === 1
        && !fractionalSwingsChangeChecksOf(config, result);
}

/**
 * The label of an alternative with the output swings each output cycle it ended up with, e.g. "Takt Batches: 6 output swings
 * each output cycle", or, for a target that counts an item destroyed, the hands of it brought in each output cycle
 * ("Time-Division Windows: 5 hands brought in each output cycle"). The alternatives named after a swing count already say it.
 */
function withOutputSwings(definition: Pick<AlternativeDefinition, "label" | "strategy" | "offers_output_count">, strategy: ClockStrategy, swings: number, counts?: TargetCounts): string {
    // the name of the strategy the run made, in place of the one the label was written with (batched swings: Takt Batches or Round-Robin Polling)
    const label = withResolvedName(definition, definition.label, strategy);
    if (definition.offers_output_count === true) {
        return label;
    }
    const count = Number.isInteger(swings) ? `${swings}` : swings.toFixed(2).replace(/0+$/, "");
    return counts === "destroyed" ? `${label}: ${count} hand${swings === 1 ? "" : "s"} brought in each output cycle`
        : `${label}: ${count} output swing${swings === 1 ? "" : "s"} each output cycle`;
}

/** Generates one alternative listed by planClockAlternatives; progress goes to options.on_progress_detail */
export function runClockAlternativeTask(
    config: Config,
    context: ClockAlternativeContext,
    task_id: string,
    options: GenerateClockOptions = {},
    /** Signatures of clocks other runs assess, as the primary alternative's (see planClockAlternatives) */
    assessed_signatures: readonly string[] = [],
    /**
     * For a search of the stage of searches: the stable clock on offer when the stage started, which its confirmations are cut
     * against as Node's generation cuts them (confirmation-cut.ts). A task that is no such search, or a build that may not cut,
     * ignores it.
     */
    cut?: TaskConfirmationCut,
): ClockAlternativeRun | null {
    return runClockAlternativeTaskWithParts(config, context, task_id, options, assessed_signatures, cut).run;
}

/** Runs a worker task and exposes its composition-only parts alongside the listing result. */
export function runClockAlternativeTaskWithParts(
    config: Config, context: ClockAlternativeContext, task_id: string, options: GenerateClockOptions = {},
    assessed_signatures: readonly string[] = [], cut?: TaskConfirmationCut,
    smaller_time_study?: SmallerTimeStudyTaskOptions,
): ClockAlternativeTaskResult {
    const execute = () => withRunMemo(() => withBuildFeeders(config, () => {
        const build = withoutOutsideSupply(config);
        return withBuildRegions(context.regions ?? buildRegionsOf(build), () => withOutputSwingPass(build, context.output_swing_pass,
            () => runTask(build, context, task_id, options, assessed_signatures, cut, smaller_time_study?.listed_ids)));
    }), undefined, undefined, shouldRecordProof(config, options));
    return task_id === TIME_STUDY_WINDOWS_MAKER.id && currentRegionScope() === undefined
        ? withSmallerTimeStudyAllowance(config, execute, smaller_time_study?.allowance) : execute();
}

function runTask(
    config: Config,
    context: ClockAlternativeContext,
    task_id: string,
    options: GenerateClockOptions,
    assessed_signatures: readonly string[],
    cut: TaskConfirmationCut | undefined,
    listed_ids?: readonly string[],
): ClockAlternativeTaskResult {
    const logger = options.logger ?? defaultLogger;
    const definition = runnable(alternativeDefinitions(config, context, quietOptions(options, logger, options.on_progress_detail)), options)
        .find(it => it.id === task_id);
    assert(definition !== undefined, `Unknown clock task "${task_id}"`);
    const assessed = new Set(assessed_signatures);
    // a search, as Node's generation cuts it (cutOf in generateAllAlternatives): its clocks not made are held until the run that is kept
    const cut_context = cut !== undefined && onlyWhenNeeded(definition, config) && definition.fallback !== true
        && confirmationCutApplies(config, options.confirmation_cut, currentRegionScope() !== undefined)
        ? { maker: definition.id, incumbent: cut.incumbent, on_cut: options.on_confirmation_cut } : undefined;
    let composition_parts: CheckedGroupedPart[] | undefined;
    const run = madeUnderConfirmationCut(cut_context, () => {
        const held_not_made: NotMadeClock[] = [];
        const on_not_made = options.on_not_made === undefined ? undefined : (clock: NotMadeClock) => { held_not_made.push(clock); };
        const { value, events } = heldMakerLog(() => runAlternative(definition, config, logger, options.on_progress_detail, assessed, undefined, on_not_made,
            !context.primary_stable));
        return { run: value.run, keep: () => {
            composition_parts = value.composition_parts;
            events.forEach(event => emitMakerLog(() => event));
            held_not_made.forEach(clock => options.on_not_made?.(clock));
        } };
    }, new Set(cut?.stable_signatures ?? []));
    let smaller_time_study: { run: ClockAlternativeRun | null; composition_parts?: CheckedGroupedPart[] } | undefined;
    let smaller_time_study_allowance: SmallerTimeStudyAllowanceState | undefined;
    if (definition.id === TIME_STUDY_WINDOWS_MAKER.id) {
        const smaller_assessed = run === null ? assessed : new Set([...assessed, run.signature]);
        const existing_runs: (ListedClockRun | null)[] = [
            run,
            ...(listed_ids !== undefined && listed_ids.length > 0 ? [{ alternatives: listed_ids.map(id => ({ id })) }] : []),
        ];
        const smaller = runPendingSmallerTimeStudy(config, logger, options.on_progress_detail, smaller_assessed, undefined,
            options.on_not_made, !context.primary_stable, existing_runs);
        if (smaller !== undefined && (smaller.run !== null || smaller.composition_parts !== undefined)) {
            smaller_time_study = smaller;
        }
        if (smallerTimeStudyAllowance !== undefined && currentRegionScope() === undefined) {
            smaller_time_study_allowance = {
                decided: smallerTimeStudyAllowance.decided,
                tried: [...smallerTimeStudyAllowance.tried],
            };
        }
    }
    return { run, ...(composition_parts !== undefined && { composition_parts }),
        ...(smaller_time_study !== undefined && { smaller_time_study }),
        ...(smaller_time_study_allowance !== undefined && { smaller_time_study_allowance }) };
}

/** The id of the per-branch clock (DESIGN D7) */
export const COORDINATED_SOURCES_MAKER = "per-branch";
/** The maker the log counts the planning of the primary clock to: it is made before any maker runs, and is not a clock's `maker` */
export const PRIMARY_PLANNING_MAKER = "primary-planning";
const COORDINATED_SOURCES_LABEL = nameOf("coordinated_sources");
const COORDINATED_SOURCES_DESCRIPTION = "The inserters of each source use the enable windows of one other clock made for the build, on one shared window cycle. "
    + "A source is a machine, belt or chest that inserters take from. The generator sets the sources one at a time, from the output "
    + "upstream. It keeps the setting with the smallest number of wakeups for the full clock, until no source changes.";

/**
 * Makes the per-branch clock (candidates/coordinated-sources.ts) from the parts of the runs before it and the clock they recommend
 * (`coordinatedSourcesInputOf`), checked as every alternative is; listed only where it is stable and another clock than those runs'
 * (`assessed_signatures`). A clock made that is not stable is not listed: it goes to `options.on_not_made` with what its check
 * found, and the task gives null. Null also where there is nothing to compose, and where the clock composed is one of those runs':
 * each goes to `options.on_not_made` too, with the parts whose windows were not taken and why.
 *
 * It is made on the window cycle of each clock of the input (`onWindowCycles`), around that clock, and the run listed is the one
 * whose clock the selection puts first, of equals the earlier window cycle's. Its `not_made` entries and its log are the ones
 * given, those of the first window cycle where none is listed; of the other window cycles the log keeps only the compositions
 * judged before the end (not `final`).
 */
export function runCoordinatedSourcesTask(
    given: Config,
    input: CoordinatedSourcesInput,
    options: GenerateClockOptions = {},
    assessed_signatures: readonly string[] = [],
    /** The detection of the build (`ClockAlternativeContext.regions`); made again where it is not given and no generation running has it */
    regions?: BuildRegions,
): ClockAlternativeRun | null {
    return withRunMemo(() => withBuildFeeders(given, () => {
        const config = withoutOutsideSupply(given);
        return withBuildRegions(regions ?? currentBuildRegions() ?? buildRegionsOf(config), () => composeWithHandRoomFallback(config, input, options, assessed_signatures));
    }), undefined, undefined, shouldRecordProof(given, options));
}

function composeWithHandRoomFallback(config: Config, input: CoordinatedSourcesInput, options: GenerateClockOptions,
    assessed_signatures: readonly string[]): ClockAlternativeRun | null {
    if (input.wider === undefined) return coordinatedSourcesOnWindowCycles(config, input, options, assessed_signatures);
    const compose = (trial: CoordinatedSourcesInput) => {
        const not_made: NotMadeClock[] = [];
        const { value, events } = heldMakerLog(() => coordinatedSourcesOnWindowCycles(config, trial, {
            ...options, on_not_made: options.on_not_made && (clock => not_made.push(clock)),
        }, assessed_signatures));
        return { value, keep: () => {
            events.forEach(event => emitMakerLog(() => event));
            not_made.forEach(clock => options.on_not_made?.(clock));
            return value;
        } };
    };
    const tight = compose(input);
    const wide = compose(input.wider);
    const narrowed = tight.value?.alternatives[0];
    const original = wide.value?.alternatives[0];
    return original && (!narrowed || regressesAgainst(narrowed, original)) ? wide.keep() : tight.keep();
}

function coordinatedSourcesOnWindowCycles(
    config: Config,
    input: CoordinatedSourcesInput,
    options: GenerateClockOptions,
    assessed_signatures: readonly string[],
): ClockAlternativeRun | null {
    {
        const tried: { not_made: NotMadeClock[]; events: MakerLogEvent[] }[] = [];
        const listed = onWindowCycles(input, around => {
            const not_made: NotMadeClock[] = [];
            const on_not_made = options.on_not_made === undefined ? undefined : (clock: NotMadeClock) => { not_made.push(clock); };
            const { value, events } = heldMakerLog(() => coordinatedSourcesRunOf(config, around, { ...options, on_not_made }, assessed_signatures));
            tried.push({ not_made, events });
            return value;
        }, runs => {
            const { alternatives, selected_index } = combineClockAlternativeRuns([...runs], it => it.ranking);
            return runs.findIndex(run => run.alternatives.includes(alternatives[selected_index]));
        });
        const kept = listed?.index ?? 0;
        tried.forEach(({ not_made, events }, index) => {
            for (const event of events) {
                if (index === kept || (event.event === "composition" && event.final !== true)) emitMakerLog(() => event);
            }
            if (index === kept) not_made.forEach(clock => options.on_not_made?.(clock));
        });
        return listed?.made ?? null;
    }
}

/** The per-branch clock composed around the input's recommended clock, on its window cycle (see `runCoordinatedSourcesTask`) */
function coordinatedSourcesRunOf(
    config: Config,
    input: CoordinatedSourcesInput,
    options: GenerateClockOptions,
    assessed_signatures: readonly string[],
): ClockAlternativeRun | null {
    const logger = options.logger ?? defaultLogger;
    const quiet = quietOptions(options, logger, options.on_progress_detail);
    const beside_sources = input.parts.find(part => part.alternative_id === input.recommended_id)?.strategy;
    let not_admitted: readonly NotAdmittedPart[] = [];
    const on_not_made = options.on_not_made === undefined ? undefined
        : (clock: NotMadeClock) => options.on_not_made!({ ...clock, reason: withNotAdmitted(clock.reason, not_admitted) });
    const run = runAlternativeOf({ id: COORDINATED_SOURCES_MAKER, label: COORDINATED_SOURCES_LABEL, description: COORDINATED_SOURCES_DESCRIPTION, strategy: "coordinated_sources",
        ...(beside_sources !== undefined && { beside_sources }), run: () => coordinatedSourcesClock(config, input, { ...quiet, logger }, it => { not_admitted = it; }) },
        config, logger, options.on_progress_detail, new Set(assessed_signatures), undefined, on_not_made, false);
    const listed = run?.alternatives.filter(it => it.verdict === "stable") ?? [];
    if (run !== null && run.alternatives.length === 0) {
        on_not_made?.({ id: COORDINATED_SOURCES_MAKER, label: COORDINATED_SOURCES_LABEL, reason: "Made, and the same clock as one made before it, which is listed." });
        emitMakerLog(() => ({ event: "composition", outcome: "dropped", final: true, parts: null, reason: reasonOf("same_as_listed_clock") }));
        if (on_not_made !== undefined) emitMakerLog(() => notMadeEvent(COORDINATED_SOURCES_MAKER, reasonOf("same_as_listed_clock")));
    }
    if (run !== null && run.alternatives.length > 0 && listed.length === 0) {
        options.on_not_made?.({ id: COORDINATED_SOURCES_MAKER, label: COORDINATED_SOURCES_LABEL, reason: notStableReason(run.alternatives) });
    }
    // the clock made is listed where it is stable, and otherwise logged with what the checks found of it: the clocks the copies drop are here
    if (run !== null) {
        for (const alternative of run.alternatives) {
            const not_stable = reasonOf("not_stable", { verdict: alternative.verdict });
            emitMakerLog(() => madeCompositionEvent(config, alternative, alternative.verdict === "stable" ? "listed" : "dropped", alternative.verdict === "stable" ? null : not_stable));
        }
        if (run.alternatives.length > 0 && listed.length === 0 && options.on_not_made !== undefined) {
            emitMakerLog(() => notMadeEvent(COORDINATED_SOURCES_MAKER, reasonOf("not_stable", { verdict: run.alternatives[0].verdict })));
        }
    }
    return run === null || listed.length === 0 ? null : { ...run, alternatives: listed };
}

/** What the check found of a clock made that is not stable, for its entry in `not_made`: each alternative made, on its window cycle */
function notStableReason(alternatives: readonly ClockAlternative[]): string {
    return alternatives.map(({ id, result, assessment }) => {
        const found = (assessment.holds ? "" : " It does not reach its expected output.")
            + (assessment.start_dependence !== null && assessment.start_dependence.verdict !== "stable" ? " It does not reach it from every start." : "")
            + sharedLaneLossNote(assessment.shared_lane_losses ?? [])
            + (assessment.disturbance_trial?.survives === false ? " It does not get back from a loss." : "");
        return `${alternatives.length > 1 ? `${id}: m` : "M"}ade on ${Number(result.simulation_duration.ticks.toFixed(3))} ticks and not stable.${found}`;
    }).join(" ");
}

const REGION_LAYER_DESCRIPTION = "The build has repeated groups of machines. This clock was made for one group alone and is used on every group, "
    + "each group's inserters with the enable windows of the matching inserters of that group.";

/** What the region step reads of the clock the runs before it recommend */
export function recommendedForRegions(clock: ClockAlternative) {
    return { id: clock.id, wake_ups: clock.assessment.wake_ups_per_minute, window_cycle_ticks: clock.result.simulation_duration.ticks, windows: clock.result.clock_windows };
}

/**
 * The region step (region-layer.ts): the first repeated group of machines cut out and generated alone, its stagger step judged on
 * the whole build; its recommended clock and each stable clock of it with fewer wakeups than the clock recommended before, on every
 * group, checked as every alternative is. The clocks that are stable are listed, each under its own id (the group's clock's, with
 * `_region`) and the maker `region-layer`; one that is a clock listed before (`assessed_signatures`) is left out. Null where nothing
 * is listed. Its events are held: only those of the group's stagger step reach the log (`region_stagger`).
 */
export function runRegionLayerTask(
    given: Config,
    input: RegionLayerInput,
    options: GenerateClockOptions = {},
    assessed_signatures: readonly string[] = [],
): ClockAlternativeRun | null {
    return withLaneCheckObserver(options.on_lane_check, options.logger, () => withRunMemo(() => withBuildFeeders(given, () => withBuildRegions(input.regions, () =>
        regionLayerRunOf(withoutOutsideSupply(given), input, options, assessed_signatures))),
        undefined, undefined, shouldRecordProof(given, options)));
}

function regionLayerRunOf(config: Config, input: RegionLayerInput, options: GenerateClockOptions, assessed_signatures: readonly string[]): ClockAlternativeRun | null {
    if (currentRegionScope() !== undefined) return null;
    const made = regionCutOf(config, input.regions);
    if (made === null) return null;
    const logger = options.logger ?? defaultLogger;
    const silent: Logger = { log: () => { }, warn: () => { }, error: logger.error.bind(logger), debug: () => { } } as Logger;
    const region: RegionScope = { whole: config, feeders: currentLaneFeeders(), lift: made.lift, stagger_log: [] };
    const { value: listed } = heldAsOneMaker(REGION_LAYER_MAKER, () => {
        const cut_options: GenerateClockOptions = { ...options, logger: silent, on_progress: undefined, on_clock_arrival: undefined, on_progress_detail: undefined, on_not_made: undefined,
            maker_log: undefined };
        // the cut group's generation, with the cut config's own detection, never the whole build's
        const cut = withLaneCheckScope("region_cut", () => withoutFindPreview(() => withRegionScope(region, () => withBuildFeeders(made.cut, () => {
            const build = withoutOutsideSupply(made.cut);
            return withBuildRegions(buildRegionsOf(build), () => generateAllAlternatives(build, cut_options, false));
        }))));
        const besides = cut.order.map(index => cut.alternatives[index].strategy).find(it => it.id !== null && it.tuning_method !== null);
        const clocks: CutClock[] = cut.alternatives.map(it => ({ id: it.id, label: it.label, verdict: it.verdict, wake_ups: it.assessment.wake_ups_per_minute,
            strategy: it.strategy, result: it.result }));
        const assessed = new Set(assessed_signatures);
        const runs: ClockAlternativeRun[] = [];
        for (const clock of clocksToLift(clocks, cut.selected_index, input.recommended.wake_ups)) {
            options.on_progress_detail?.(clock.label);
            const lifted = withLaneCheckScope("region_lift", () => inFindMaker(REGION_LAYER_MAKER,
                () => liftedClockOf(config, made.lift, made.region, clock, input.recommended, { logger: silent, verify_as_built: true })));
            if (lifted === null) continue;
            const run = withLaneCheckScope("region_lift", () => listedLiftedClock(config, clock, lifted.result, besides, silent, assessed));
            if (run === null) continue;
            assessed.add(run.signature);
            if (run.alternatives.length > 0) runs.push(run);
        }
        return runs;
    });
    if (makerLogOn()) for (const event of regionStaggerEvents(made.region, region.stagger_log)) emitMakerLog(() => event);
    return listed.length === 0 ? null : { ...listed[0], ...(listed.length > 1 && { also: [...(listed[0].also ?? []), ...listed.slice(1)] }) };
}

/** A lifted clock listed as every alternative is, under the id of the group's clock with `_region` and the maker `region-layer`; only where it is stable */
function listedLiftedClock(config: Config, clock: CutClock, result: BlueprintGenerationResult, besides: ClockStrategy | undefined, logger: Logger,
    assessed: ReadonlySet<string>): ClockAlternativeRun | null {
    const { strategy } = clock;
    const shared = strategy.settings.shared_windows;
    const settings: DefinitionSettings = { ...(strategy.settings.window_cycle.some(it => it.kind === "shorter_window_cycle") && { shorter_window_cycle: true as const }),
        ...(shared === "window_a_swing" && { window_a_swing: true as const }), ...(shared === "metered_takers" && { metered_takers: true as const }) };
    const shift = result.region_layer?.shift;
    const definition: AlternativeDefinition = {
        id: REGION_LAYER_MAKER, label: `${clock.label}: ${REGION_LAYER_LABEL.toLowerCase()}`,
        description: REGION_LAYER_DESCRIPTION + (shift === undefined ? "" : " The groups take from one machine they share, so each group's windows are moved "
            + "by the offset that the other clocks of the build have between the groups."),
        strategy: strategy.id ?? "coordinated_sources", settings, offers_output_count: true,
        ...(strategy.id === null && besides !== undefined && { beside_sources: { id: besides.id!, tuning_method: besides.tuning_method! } }),
        run: () => result,
    };
    let run: ClockAlternativeRun | null;
    try {
        run = runAlternativeOf(definition, config, logger, undefined, assessed, undefined, undefined, false);
    } catch (error) {
        // a lifted Coordinated Sources clock whose sources name no strategy for an arm: not listed
        if (error instanceof EntityRouteError) return null;
        throw error;
    }
    if (run === null) return null;
    const listAsRegion = (it: ClockAlternative) => ({ ...it, id: `${clock.id}_region`, maker: REGION_LAYER_MAKER });
    const alternatives = run.alternatives.filter(it => it.verdict === "stable").map(listAsRegion);
    const merged = run.merged_windows?.[0];
    return { signature: run.signature, alternatives, ...(merged !== undefined && { merged_windows: { 0: listAsRegion(merged) } }) };
}

/** Runs the final whole-build task after the caller has checked the combined shipped listings. */
export function runTaktWitnessTask(
    configuration: Config,
    options: GenerateClockOptions = {},
    assessed_signatures: readonly string[] = [],
): ClockAlternativeRun | null {
    if (currentRegionScope() !== undefined || !taktWitnessEligible(configuration, {
        shared_windows: options.shared_windows,
        ...(isFluidSetpoint(configuration) && { is_fluid_setpoint: true }),
    })) return null;

    return withRunMemo(() => withBuildFeeders(configuration, () => {
        const config = withoutOutsideSupply(configuration);
        return withBuildRegions(buildRegionsOf(config), () => runTaktWitnessOnBuild(config, options, assessed_signatures));
    }), undefined, undefined, shouldRecordProof(configuration, options));
}

function runTaktWitnessOnBuild(config: Config, options: GenerateClockOptions, assessed_signatures: readonly string[]): ClockAlternativeRun | null {
    return timedMaker(TAKT_WITNESS_MAKER, () => {
        const logger = options.logger ?? defaultLogger;
        const label = TAKT_WITNESS_LABEL;
        const refuse = (error: CodedError) => {
            logger.log(`${label}: ${error.message}`);
            options.on_not_made?.({ id: TAKT_WITNESS_MAKER, label, reason: error.message });
            emitMakerLog(() => notMadeEvent(TAKT_WITNESS_MAKER, error.reason));
            return null;
        };
        const refuseRunError = (error: unknown) => {
            if (error instanceof NoAllowedOutputSwingCount) return null;
            if (error instanceof CodedError) return refuse(error);
            if (error instanceof EntityRouteError || error instanceof ClockWindowCycleLimitError || error instanceof LaneCapacityError
                || error instanceof FeasibilityError || error instanceof InserterCoverageError) {
                const cause = error.message;
                return refuse(new CodedError(cause, reasonOf("takt_witness_unproved", { cause })));
            }
            throw error;
        };
        let witness: ReturnType<typeof outputWitnessClock>;
        try {
            if (config.inserters.some(arm => arm.overrides?.enable_control?.mode === "CLOCKED"
                || arm.overrides?.enable_control?.mode === "CONDITIONAL")
                || config.drills?.configs.some(drill => drill.overrides?.enable_control?.mode === "CLOCKED")) {
                witnessRefusal("The build has a configured enable rule that the output clock cannot preserve.");
            }
            witness = inFindMaker(TAKT_WITNESS_MAKER, () => outputWitnessClock(unclockedRun(config, options), options));
        } catch (error) {
            withdrawFindMaker(TAKT_WITNESS_MAKER, error instanceof NoAllowedOutputSwingCount ? "skipped" : "exception");
            return refuseRunError(error);
        }
        const sharedRecoveryNeeded = modelLanesOf(config).some(lane => lane.shared);
        for (const make of [() => witness.compiled, witness.qualifyOutputOnly]) {
            let result: BlueprintGenerationResult | undefined;
            try {
                result = inFindMaker(TAKT_WITNESS_MAKER, make);
            } catch (error) {
                withdrawFindMaker(TAKT_WITNESS_MAKER, error instanceof NoAllowedOutputSwingCount ? "skipped" : "exception");
                return refuseRunError(error);
            }
            if (result === undefined) continue;
            const run = runAlternativeOf({
                id: TAKT_WITNESS_MAKER, label, strategy: "batched_swings",
                description: result.output_witness?.feed_gates
                    ? "Times the target output inserters and verified supply inserters together."
                    : "Times the target output inserters and leaves the verified supply inserters always on.",
                run: () => result,
            }, config, logger, options.on_progress_detail, new Set(assessed_signatures));
            if (run === null) {
                if (result !== witness.compiled) return null;
                continue;
            }
            const alternatives = run.alternatives.filter(clock => {
                const recovery = clock.assessment.disturbance_trial;
                const copies = recovery?.on_copies;
                return clock.assessment.holds && clock.verdict === "stable" && recovery?.survives === true
                    && (recovery.not_tried?.length ?? 0) === 0
                    && (!sharedRecoveryNeeded || (copies?.survives === true && copies.not_tried === undefined
                        && (copies.copies_not_judged?.length ?? 0) === 0));
            });
            if (alternatives.length > 0) {
                return { ...run, alternatives: alternatives.map(clock => ({ ...clock, id: `${clock.id}_witness`, maker: TAKT_WITNESS_MAKER })) };
            }
            if (result === witness.compiled) {
                logger.debug(`Supply clock did not pass recovery: ${JSON.stringify(run.alternatives.map(clock => ({
                    verdict: clock.verdict, recovery: clock.assessment.disturbance_trial,
                })))}`);
            }
        }
        const cause = "The output clock did not pass the recovery trials.";
        return refuse(new CodedError(cause, reasonOf("takt_witness_unproved", { cause })));
    });
}

/** The signatures of every run and the runs listed after it, for a run that must not make one of their clocks again */
/** Build the same small task input for an in-process run or a worker listing. */
export function tightenSelectedInputOf(alternative: ClockAlternative, output_swing_wait?: number): TightenSelectedInput | undefined {
    if (!canTightenSelected(alternative)) return undefined;
    const { result, assessment, id, maker, label, description, verdict, strategy, belt } = alternative;
    const wake_ups = assessment.wake_ups_per_minute!;
    const { ticks: period, exact_ticks } = result.simulation_duration;
    const { clock_windows, used_terminal_swing_count, used_lcm, always_on_reasons, coordinated_sources, region_layer,
        search, fuel_hand_room_ticks, chest_drills, unplanned_inserter_clocks, derived_clock_windows, metered_takers,
        round_robin_polling, window_maker, pickups_from_entry, metered_input_windows, metered_output_windows, staggered_input_windows,
        region_copies } = result;
    return { id, maker, label, description, verdict, strategy, belt, period, wake_ups, clock_windows, used_terminal_swing_count,
        used_lcm, always_on_reasons, coordinated_sources, region_layer, search, fuel_hand_room_ticks, chest_drills, unplanned_inserter_clocks,
        derived_clock_windows, metered_takers, round_robin_polling, window_maker, pickups_from_entry, as_built_holds: true,
        ...(metered_input_windows && { metered_input_windows }), ...(metered_output_windows && { metered_output_windows }),
        ...(staggered_input_windows && { staggered_input_windows }), ...(region_copies && { region_copies }),
        ...fractionalSwingsOf(result.output_cycle_plan, exact_ticks),
        disturbance_trial: assessment.disturbance_trial, shared_lane_losses: assessment.shared_lane_losses,
        beside_sources: alternative.beside_sources,
        ...(output_swing_wait === undefined ? {} : { output_swing_wait }),
        wired_inserters: result.schedule.inserter_combinators.flatMap(decider => decider.inserter_ids) };
}

/**
 * A tightened clock is taken only when it is no worse than the clock it was tightened from on any count, and keeps that clock's
 * window deciders: inserters that shared one still share one, with no more deciders and no more signals a minute from them.
 * When the clock uses a Slice 3 edit, its first exported blueprint also fits the untightened clock's combinator count.
 * `counted_before` are the counters of the clock it was tightened from, on the same kind of run as the clock's own.
 */
export function acceptsTightenedClock(selected: TightenSelectedInput, clock: ClockAlternative, needs_sampled_starts: boolean,
    counted_before: InserterCounters | undefined, export_baseline?: { combinators: number | undefined }): boolean {
    const { assessment } = clock;
    const loss = assessment.disturbance_trial;
    const baseline = selected.disturbance_trial;
    const copies = loss?.on_copies;
    const baseline_copies = baseline?.on_copies;
    const recoversAsBefore = (before: number | null | undefined, after: number | null | undefined) =>
        before == null || (after != null && after <= before);
    return clock.verdict === selected.verdict && assessment.holds
        && (selected.output_swing_wait === undefined || qualifiesAtOutputWait(clock, selected.output_swing_wait))
        && (!needs_sampled_starts || assessment.wake_ups_from_starts !== undefined)
        && costKey(clock.ranking) < costKey({ wake_ups_per_minute: selected.wake_ups })
        && (baseline?.survives !== true || loss?.survives === true)
        && (loss?.not_tried ?? []).every(trial => baseline?.not_tried?.includes(trial))
        && (baseline_copies?.survives !== true || copies?.survives === true)
        && (copies?.not_tried === undefined || copies.not_tried === baseline_copies?.not_tried)
        && recoversAsBefore(baseline_copies?.recovered_after_window_cycles, copies?.recovered_after_window_cycles)
        && (assessment.shared_lane_losses?.length ?? 0) <= (selected.shared_lane_losses?.length ?? 0)
        && keepsDecidersOf(selected, clock, counted_before)
        && (export_baseline === undefined || keepsExportCount(clock.result, export_baseline.combinators));
}

function keepsExportCount({ blueprint, modulo_blueprint }: BlueprintGenerationResult, limit: number | undefined): boolean {
    return limit === undefined ? modulo_blueprint === undefined : (modulo_blueprint ?? blueprint).entities.length <= limit;
}

/** Circuit counts and wake-ups of a verified listing, small enough to send with the worker task. */
export function windowMergeCostOf({ result, ranking, assessment, deciders }: ClockAlternative): WindowMergeCost {
    const groups = result.schedule.inserter_combinators.map(decider => decider.inserter_ids.map(id => `inserter:${id}`));
    const planned = groups.map(group => group.filter(id => result.clock_windows[id] !== undefined
        && result.unplanned_inserter_clocks?.[id] === undefined));
    const counters = result.stability_check.as_built?.counters;
    return {
        deciders, groups, plain_count: result.blueprint.entities.length,
        export_count: (result.modulo_blueprint ?? result.blueprint).entities.length,
        wake_ups_per_minute: ranking.wake_ups_per_minute,
        signals_per_minute: assessment.signals_per_minute ?? null,
        inserter_signals_per_minute: counters === undefined ? null : inserterSignalsOf(planned, counters),
    };
}

function signalsWithin(after: number | null, before: number | null): boolean {
    // Sums of the same per-minute figures in another order may differ in the last bit.
    return before != null && after != null && after <= before + 1e-9 * Math.max(1, before);
}

function keepsWindowMergeCost(before: WindowMergeCost, after: WindowMergeCost): boolean {
    return after.deciders <= before.deciders && keepsDeciderGroups(before.groups, after.groups)
        && after.plain_count <= before.plain_count && after.export_count <= before.export_count
        && signalsWithin(after.signals_per_minute, before.signals_per_minute)
        && signalsWithin(after.inserter_signals_per_minute, before.inserter_signals_per_minute);
}

function keepsDecidersOf(selected: TightenSelectedInput, clock: ClockAlternative, counted_before: InserterCounters | undefined): boolean {
    const before = deciderGroupsOf(selected.clock_windows, selected.wired_inserters, selected.unplanned_inserter_clocks);
    const planned = new Set(before.flat());
    const after = clock.result.schedule.inserter_combinators
        .map(decider => decider.inserter_ids.map(number => `inserter:${number}`).filter(id => planned.has(id)))
        .filter(ids => ids.length > 0);
    const counted_after = clock.result.stability_check.as_built?.counters;
    if (!keepsDeciderGroups(before, after) || counted_before === undefined || counted_after === undefined) return false;
    return signalsWithin(inserterSignalsOf(after, counted_after), inserterSignalsOf(before, counted_before));
}

function tightenSelectedOnBuild(config: Config, selected: TightenSelectedInput, options: GenerateClockOptions,
    export_count?: number): ClockAlternativeRun | null {
    // its checks of the shared lanes are the tightening's (lane-check-observer.ts)
    return withLaneCheckScope("tighten", () => tightenSelectedOn(config, selected, options, export_count));
}

function tightenSelectedOn(config: Config, selected: TightenSelectedInput, options: GenerateClockOptions,
    export_count?: number): ClockAlternativeRun | null {
    return timedMaker(TIGHTEN_SELECTED_MAKER, () => withoutShortStartMemo(() => {
        const logger = options.logger ?? defaultLogger;
        const needs_sampled_starts = hasStockTheClockDoesNotSet(createEntityRegistryFromConfig(config));
        const takt_step = taktStepOf(selected.clock_windows);
        const export_baseline = { combinators: export_count };
        let baseline_blueprint = selected.baseline_blueprint;
        try {
            // each pass is held to the clock it started from, so the second is no worse than the first on any count
            const legacy_export = export_count === undefined && baseline_blueprint === undefined ? export_baseline : undefined;
            return tightenInPasses({ config, selected, options, logger, legacy_export }, (result, from, counted_before, uses_slice_three) => {
                const run = runAlternativeOf({
                    id: selected.maker, label: selected.label, description: selected.description,
                    strategy: selected.strategy.id ?? "coordinated_sources", beside_sources: selected.beside_sources,
                    tightened_listing: selected, ...(uses_slice_three && { keep_merge_cost: true }), run: () => result,
                }, config, logger, options.on_progress_detail, undefined, undefined, undefined, false);
                const clock = run?.alternatives[0];
                if (uses_slice_three && baseline_blueprint !== undefined) {
                    const { blueprint, blueprint_book } = decodeBlueprintFileBrowser(baseline_blueprint);
                    export_baseline.combinators = (blueprint_book?.blueprints[0]?.blueprint ?? blueprint)?.entities.length;
                    baseline_blueprint = undefined;
                }
                if (clock === undefined || !acceptsTightenedClock(from, clock, needs_sampled_starts, counted_before,
                    uses_slice_three ? export_baseline : undefined)) return null;
                const baseline = selected.merged_baseline;
                if (uses_slice_three && baseline !== undefined) {
                    // Check the version that will replace the original run's verified merge.
                    // Without M0's as-built counters there is no measured inserter signal limit, so the cost check refuses the edit.
                    const shipped = windowMergeCostOf(run?.merged_windows?.[0] ?? clock);
                    if (!keepsWindowMergeCost(baseline, shipped) || costKey(shipped) >= costKey(baseline)) return null;
                }
                if (takt_step !== undefined) noteTaktStep(clock.result.clock_windows, takt_step);
                return run;
            }, run => tightenSelectedInputOf(run.alternatives[0], selected.output_swing_wait),
            run => clockCost((run.merged_windows?.[0] ?? run.alternatives[0]).ranking) ?? undefined);
        } catch (error) {
            if (error instanceof EntityRouteError) return null;
            throw error;
        }
    }));
}

/** A stateless worker runs just the selected whole-build clock. */
export function runTightenSelectedTask(configuration: Config, selected: TightenSelectedInput, options: GenerateClockOptions = {}): ClockAlternativeRun | null {
    if (currentRegionScope() !== undefined) return null;
    return withLaneCheckObserver(options.on_lane_check, options.logger, () => withRunMemo(() => withBuildFeeders(configuration, () => {
        const config = withoutOutsideSupply(configuration);
        return withBuildRegions(buildRegionsOf(config), () => selected.output_swing_wait === undefined
            ? tightenSelectedOnBuild(config, selected, options)
            : withOutputWaitEvidence(config, () => tightenSelectedOnBuild(config, selected, options)));
    }), undefined, undefined, shouldRecordProof(configuration, options)));
}

function signaturesOf(runs: readonly (ClockAlternativeRun | null)[]): string[] {
    const out: string[] = [];
    const walk = (run: ClockAlternativeRun) => { out.push(run.signature); run.also?.forEach(walk); };
    for (const run of runs) if (run !== null) walk(run);
    return out;
}

/** The start dependence of a build's clocks in a line: that it was not checked, or which clocks depend on the start */
export function startDependenceSummary(config: Config, alternatives: readonly Pick<ClockAlternative, "id" | "assessment">[]): Pick<ClockAlternativesResult, "start_dependence_checked" | "start_dependence_note"> {
    if (config.overrides?.check_start_dependence !== true) {
        return { start_dependence_checked: false, start_dependence_note: startDependenceNotChecked(judgedStartOf(config.overrides)) };
    }
    const dependent = alternatives.filter(it => it.assessment.start_dependence?.verdict === "start-dependent").map(it => it.id);
    const counts = alternatives.flatMap(it => it.assessment.start_dependence?.starts.length ? [it.assessment.start_dependence.starts.length] : []);
    const unavailable = alternatives.length - counts.length;
    const minimum = counts.length > 0 ? Math.min(...counts) : 0;
    const maximum = counts.length > 0 ? Math.max(...counts) : 0;
    const samples = minimum === maximum ? `${minimum} starts` : `${minimum}–${maximum} starts`;
    return {
        start_dependence_checked: counts.length > 0 && unavailable === 0,
        start_dependence_note: alternatives.length === 0 ? "No clocks were available to check for start dependence."
            : counts.length === 0 ? "Start dependence was requested but no sampled-start results are available."
                : `Start dependence was checked from ${samples} per clock for ${counts.length} of ${alternatives.length} clocks: `
                    + (dependent.length === 0 ? "no evaluated clock is start-dependent." : `start-dependent: ${dependent.join(", ")}.`)
                    + (unavailable > 0 ? ` Results are unavailable for ${unavailable} clock${unavailable === 1 ? "" : "s"}.` : ""),
    };
}

/**
 * Generates the same config several ways (batched swings, derived
 * per-craft windows, fractional swings toggled, lower output swing counts, full-hand output) and checks each
 * with the clock-only simulation from several start phases. Alternatives with identical windows are listed once.
 *
 * The four searches come last and only run when none of the clocks made before them can be selected as stable
 * (`searchesAreNeeded`), unless the config asks for them on every build (`overrides.search_for_fewer_wake_ups`);
 * where one can, the two that can still improve on it run on a short window cycle where it has wake-ups (`searchesToRun`).
 * After them, on a config whose belts have backpressure, a clock made for a moving belt, when still none can. The
 * alternatives are listed in the same order either way.
 *
 * Runs everything in sequence; the UI runs the tasks from planClockAlternatives in parallel workers instead.
 */
export function generateClockAlternatives(
    config: Config,
    options: GenerateClockOptions = {},
): ClockAlternativesResult {
    // Public calls can read caller-initialized game data and report progress through caller options.
    return generateAlternativesWithOptions(config, options, false);
}

/** The command-line listing owns both its options and its quiet logger. */
export function generateQuietClockAlternatives(configuration: Config): ClockAlternativesResult {
    const options: GenerateClockOptions = { logger: { log() {}, warn() {}, error() {}, debug() {} } };
    const generate = () => generateAlternativesWithOptions(configuration, options, true);
    // The command owns its options. A supplied or inherited observer, or a generation already open, keeps its own path.
    // The maker log reads the generation and changes none of it: it keeps the start checks a quiet generation keeps.
    if (currentRunMemo() !== undefined || fillsAreObserved()
        || ["on_progress", "on_clock_arrival", "on_progress_detail", "on_not_made", "maker_log"].some(key => key in options)
        || !isPlainJsonConfiguration(configuration) || !FactorioDataService.hasPlainBundledData()) return generate();
    return withQuietSampledStarts(generate, proofRequested(configuration, options));
}

// Try the initial count and at most one backoff.
const SHORT_PERIOD_SWING_ATTEMPTS = 2;

function listsOrdinaryClock(run: ClockAlternativeRun): boolean {
    return run.alternatives.some(isListedOrdinaryClock) || (run.also?.some(listsOrdinaryClock) ?? false);
}

type ClockArrival = NonNullable<GenerateClockOptions["on_clock_arrival"]>;

function reportClockArrival(run: ClockAlternativeRun | null, on_arrival?: ClockArrival): void {
    publishFindRun(run);
    if (run !== null && (run.alternatives.length > 0 || (run.also?.length ?? 0) > 0)) on_arrival?.(run);
}

export function runShortPeriodClock(given: Config, options: GenerateClockOptions = {}): ClockAlternativeRun | null {
    const short = withRunMemo(() => currentLaneFeeders() === undefined
        ? withBuildFeeders(given, () => shortPeriodClockOf(given, options)) : shortPeriodClockOf(given, options),
        undefined, undefined, shouldRecordProof(given, options));
    reportClockArrival(short, options.on_clock_arrival);
    return short;
}

function shortPeriodClockOf(given: Config, options: GenerateClockOptions): ClockAlternativeRun | null {
    if (given.setpoint.counts === "destroyed" || isFluidSetpoint(given) || options.fractional_swings === true
        || planningPeriodOf(given) !== undefined
        || currentRegionScope() !== undefined) return null;
    const config = withoutOutsideSupply(given);
    const logger = options.logger ?? defaultLogger;
    checkShortPeriodPreflight(config, logger);
    const selectPlan = (build: Config) => {
        try {
            return withTickPurpose("planning", () => coreShortPeriodPlan(build));
        } catch (error) {
            if (isInternalError(error)) throw error;
            return null;
        }
    };
    const initial = selectPlan(config);
    if (initial === null) return null;
    const last_swings = Math.max(1, initial.swings - SHORT_PERIOD_SWING_ATTEMPTS + 1);
    for (let swings = initial.swings; swings >= last_swings; swings--) {
        const atCount = { ...config, overrides: { ...config.overrides, terminal_swing_count: swings } };
        const plan = swings === initial.swings ? initial : selectPlan(atCount);
        const divisor = plan?.divisor;
        if (divisor === undefined || divisor === null) continue;
        const candidate: PlanningConfig = { ...atCount, overrides: { ...atCount.overrides, lcm: divisor, derive_clock_windows: false } };
        const short = withShortPeriodPlan(() => withRepeatCertificate(() => {
            const definition: AlternativeDefinition = {
                id: SHORT_PERIOD_CLOCK_ID,
                label: "Short-period clock (simulator only)",
                description: "This clock has a shorter window cycle.",
                strategy: "batched_swings",
                planned_on: candidate,
                run: () => {
                    const result = generateClockForConfig(candidate, { logger, verify_as_built: true,
                        lane_hand_room: "always", prove_start_phases: options.prove_start_phases });
                    if (result.stability_check.as_built?.repeat_certification === undefined) {
                        throw new Error("The short window cycle did not earn a repeat certificate.");
                    }
                    return result;
                },
            };
            return runAlternativeOf(definition, candidate, logger);
        }));
        const clock = short?.alternatives[0];
        if (clock?.assessment.holds && clock.verdict === "stable" && clock.assessment.disturbance_trial?.survives === true
            && clock.result.stability_check.as_built?.repeat_certification !== undefined) return short;
    }
    return null;
}

let nextFindLogRun = 0;

function generateAlternativesWithOptions(config: Config, options: GenerateClockOptions, owns_options: boolean): ClockAlternativesResult {
    try {
        return withSmallerTimeStudyAllowance(config, () => generateWithStartPhaseProof(config, options, owns_options));
    } finally {
        releaseReturnWitnessInterning();
    }
}

function generateWithStartPhaseProof(config: Config, options: GenerateClockOptions, owns_options: boolean): ClockAlternativesResult {
    const logPreview = typeof process === "undefined" ? undefined : process.env.CLOCK_FIND_PREVIEW;
    const log = options.maker_log;
    const preview: FindPreviewObserver | undefined = options.find_preview ?? (log === undefined || (logPreview !== "0" && logPreview !== "1") ? undefined : {
        run: `log-${++nextFindLogRun}`,
        ...(logPreview === "1" && { on_preview: preview => log({ event: "find_preview", preview }) }),
        on_confirmed: confirmed => log({ event: "find_confirmed", ...confirmed }),
        on_examined: examined => log({ event: "find_examined", ...examined }),
    });
    // the makers and searches below make their options again: each check reads the switch instead (startPhaseProofOn)
    return withLaneCheckObserver(options.on_lane_check, options.logger, () => withStartPhaseProof(options.prove_start_phases === true, () => withMakerLog(options.maker_log, () => withRunMemo(() => withBuildFeeders(config, () => {
        const build = withoutOutsideSupply(config);
        // the detection, once, before any clock is planned: the generation and every planner read it
        // Retire any pending Find previews before pricing can contradict the selected clock's sample.
        return withBuildRegions(buildRegionsOf(build), () => withSharedRunPreflight(() => withSelectedProof(withFindPreview(preview, () => {
            let attempted: ClockAlternativeRun | null | undefined;
            const tryShortClock = () => {
                if (attempted === undefined) {
                    attempted = timedMaker(SHORT_PERIOD_CLOCK_ID, () =>
                        withOutputSwingPass(build, undefined, () => runShortPeriodClock(build, options)));
                }
                return attempted;
            };
            // Keep progress reads on the caller's options, including callbacks installed during generation.
            const legacy = generateWithOutputSwingPasses(build, options, owns_options, run => {
                options.on_clock_arrival?.(run);
                if (attempted === undefined && listsOrdinaryClock(run)) tryShortClock();
            });
            // Try once at the end if the ordinary search listed no clock with enable windows.
            const short = tryShortClock();
            if (short === null) return legacy;
            const index = legacy.alternatives.length;
            const alternatives = [...legacy.alternatives, ...short.alternatives];
            const ranking = canRecommendClock(SHORT_PERIOD_CLOCK_ID)
                ? combineClockAlternativeRuns([{ signature: "final", alternatives }], clock => clock.ranking)
                : { alternatives, selected_index: index === 0 ? -1 : legacy.selected_index, order: [...legacy.order, index] };
            if (makerLogOn()) {
                for (const event of resultEvents(build, ranking, options.logger ?? defaultLogger, index)) emitMakerLog(() => event);
            }
            return { ...legacy, ...ranking };
        }), config, options)));
    }), undefined, undefined, shouldRecordProof(config, options)),
        { repeat_check: options.maker_log_repeat_check === true }, result => result.alternatives)));
}

function withSelectedProof(result: ClockAlternativesResult, config: Config, options: GenerateClockOptions): ClockAlternativesResult {
    if (!proofRequested(config, options)) return result;
    const selected = result.alternatives[result.selected_index];
    const ledger = selected?.assessment.proof_ledger;
    if (ledger === undefined || selected.id === SHORT_PERIOD_CLOCK_ID) return result;
    const proof = priceClockLedger(ledger);
    if (proof === undefined) return result;
    const return_witnesses = materializeReturnWitnesses(selected.id, proof.proof_ledger, selected.return_witnesses);
    const alternatives = [...result.alternatives];
    alternatives[result.selected_index] = {
        ...selected,
        ...(return_witnesses !== undefined && { return_witnesses }),
        assessment: { ...selected.assessment, ...proof },
    };
    return { ...result, alternatives };
}

function generateWithOutputSwingPasses(config: Config, options: GenerateClockOptions, owns_options: boolean,
    on_arrival: ClockArrival): ClockAlternativesResult {
    const limit = outputSwingLimitOf(config);
    if (limit === undefined || options.fractional_swings === true) return generateAllAlternatives(config, options, owns_options, on_arrival);
    const seen = new Set<number>();
    const skipped = new Set<number>();
    let wait: number | null = 0;
    let listing: OutputSwingListing | undefined;
    while (wait !== null) {
        const pass: OutputSwingPass = { limit, wait, listing };
        const result = withOutputSwingPass(config, pass,
            () => generateAllAlternatives(config, options, owns_options, on_arrival, context => { listing ??= outputSwingListingOf(context); }));
        for (const count of result.output_swing_skipped ?? []) skipped.add(count);
        if (result.alternatives.some(clock => qualifiesAtOutputWait(clock, pass.wait))) {
            return withOutputSwingReport(result, { wait, skipped: [...skipped].sort((a, b) => a - b), placement: limit.placement });
        }
        wait = nextOutputSwingPass(pass, result.alternatives, seen);
        nextFindPreviewPass();
    }
    const result = generateAllAlternatives(config, options, owns_options, on_arrival);
    return withOutputSwingReport(result, { wait: null, skipped: [], placement: limit.placement });
}

function withOutputSwingReport(result: ClockAlternativesResult, report: OutputSwingReport): ClockAlternativesResult {
    return { ...result, alternatives: result.alternatives.map((clock, index) => index === result.selected_index
        ? { ...clock, insights: [...clock.insights, ...outputSwingLimitInsights(report)] } : clock) };
}

function generateAllAlternatives(config: Config, options: GenerateClockOptions, owns_options: boolean,
    on_arrival?: ClockArrival, freeze?: (context: ClockAlternativeContext) => void,
): ClockAlternativesResult {
    const logger = options.logger ?? defaultLogger;
    let current_step = TAKT_BATCHES;
    let completed = 0;
    let total: number | null = null;
    const report = (detail?: string) => options.on_progress?.({ step: current_step, detail, completed, total });

    const not_made: NotMadeClock[] = [];
    const on_not_made = (clock: NotMadeClock) => {
        not_made.push(clock);
        options.on_not_made?.(clock);
    };

    report();
    const pass = activeOutputSwingPass(config);
    const plan = planClockAlternatives(config, { ...options, on_clock_arrival: on_arrival, on_progress_detail: report, on_not_made });
    freeze?.(plan.context);
    completed++;

    // Request-local: a new generation (or changed config/data) never inherits another run's verdict.
    const verification_cache = new Map<string, VerificationAssessment>();
    if (plan.primary?.alternatives[0]) {
        const {disturbance_trial, disturbance_trial_not_tried, start_dependence, proof_ledger} = plan.primary.alternatives[0].assessment;
        const recovery_proof_rows = proof_ledger?.filter((row): row is RecoveryProof => row.part === "recovery" && row.status !== "not_tried" && row.copies_run === undefined);
        verification_cache.set(plan.primary.signature, {disturbance_trial, disturbance_trial_not_tried, start_dependence, recovery_proof_rows});
    }
    const quiet: QuietAlternativeOptions = quietOptions(options, logger, report);
    if (owns_options) {
        quiet[quiet_fractional_generator] = (config, trial_options) =>
            generateClockForQuietFractionalAlternative(config, trial_options, () => ownedProgressIsUnobserved(options));
    }
    const all_definitions = runnable(alternativeDefinitions(config, plan.context, quiet), options);
    // the explored ones are made after every shipped one and take no part in choosing what is made or selected (see exploredRuns)
    const definitions = all_definitions.filter(definition => !isExplored(definition.strategy));
    // listed in the order of the definitions, whichever are made first
    let runs: (ClockAlternativeRun | null)[] = [plan.primary, ...definitions.map(() => null)];
    const refused_parts: (CheckedGroupedPart[] | undefined)[] = [plan.composition_parts];
    // the confirmation cut (confirmation-cut.ts), where the options ask for it: a search's checks compared with the stable clock on
    // offer when the stage of searches started, never one a search of the same stage made, as the site's coordinator sends it
    const may_cut = confirmationCutApplies(config, options.confirmation_cut, currentRegionScope() !== undefined);
    const cutOf = (definition: AlternativeDefinition, incumbent: StableClockOnOffer | undefined) => {
        if (incumbent === undefined || !may_cut || !onlyWhenNeeded(definition, config) || definition.fallback === true) return undefined;
        return { maker: definition.id, incumbent, on_cut: options.on_confirmation_cut };
    };
    const generate = (made: AlternativeDefinition[], incumbent?: StableClockOnOffer) => {
        for (const definition of made) {
            const index = 1 + definitions.indexOf(definition);
            current_step = definition.label;
            report();
            // a run made again without the cut starts from the verifications made before the first
            const verified_before = new Map(verification_cache);
            let made_runs = 0;
            const run = madeUnderConfirmationCut(cutOf(definition, incumbent), () => {
                if (made_runs++ > 0) {
                    verification_cache.clear();
                    verified_before.forEach((verified, signature) => verification_cache.set(signature, verified));
                }
                const held_not_made: NotMadeClock[] = [];
                const { value, events } = heldMakerLog(() => timedMaker(definition.id, () => runAlternative(definition, config, logger, report, undefined,
                    verification_cache, clock => { held_not_made.push(clock); }, !plan.context.primary_stable)));
                return { run: value.run, keep: () => {
                    refused_parts[index] = value.composition_parts;
                    events.forEach(event => emitMakerLog(() => event));
                    held_not_made.forEach(on_not_made);
                } };
            });
            completed++;
            runs[index] = run;
            reportClockArrival(run, on_arrival);
            if (definition.id === TIME_STUDY_WINDOWS_MAKER.id) {
                const smaller = runPendingSmallerTimeStudy(config, logger, report, undefined, verification_cache, on_not_made,
                    !plan.context.primary_stable, runs);
                if (smaller !== undefined && (smaller.run !== null || smaller.composition_parts !== undefined)) {
                    const slot = runs.length;
                    runs[slot] = smaller.run;
                    refused_parts[slot] = smaller.composition_parts;
                    if (smaller.run !== null) reportClockArrival(smaller.run, on_arrival);
                }
            }
        }
    };

    const waiting = definitions.filter(definition => onlyWhenNeeded(definition, config));
    const searches = waiting.filter(definition => definition.fallback !== true);
    const fallbacks = waiting.filter(definition => definition.fallback === true && definition.wake_less_fallback !== true);
    const wake_less_fallbacks = waiting.filter(definition => definition.wake_less_fallback === true);
    const first = definitions.filter(definition => !waiting.includes(definition));
    const { first_run, deferred_lower } = splitLowerSwingDefinitions(config, first);
    total = 1 + first_run.length;
    generate(first_run);
    const searchRanking = (clock: ClockAlternative) => outputSwingRanking(clock, pass);
    if (deferred_lower.length > 0) {
        if (stableClockOnOffer(runs, searchRanking) === undefined) {
            logger.log(`Fallback (${deferred_lower.length} deferred lower output swing counts): no stable clock with counted wake-ups is on offer.`);
            total += deferred_lower.length;
            generate(deferred_lower);
        } else {
            logger.log(`Not made (${deferred_lower.map(it => it.label).join(", ")}): a stable clock with counted wake-ups is on offer from the shortest output swing counts.`);
        }
    }
    const searched = searches.length === 0 ? [] : searchesToRun(runs, searchRanking, searches, plan.context.window_cycle_ticks);
    const not_searched = searches.filter(it => !searched.includes(it));
    total += searched.length;
    generate(searched, stableClockOnOffer(runs, searchRanking));
    if (not_searched.length > 0) {
        logger.log(`Not searched (${not_searched.map(it => it.label).join(", ")}): a clock made without a search is stable. `
            + "Set overrides.search_for_fewer_wake_ups to search for one with fewer wakeups.");
    }
    // last, a clock for another belt than the config's, where nothing made so far can be selected as stable
    if (fallbacks.length > 0 && searchesAreNeeded(runs, searchRanking)) {
        total += fallbacks.length;
        generate(fallbacks);
    }
    // then the swing counts whose wake-ups the long run cannot count, where no stable clock with counted wake-ups is on offer
    if (wake_less_fallbacks.length > 0) {
        const wake_less_run = wakeLessFallbacksToRun(runs, searchRanking, wake_less_fallbacks);
        if (wake_less_run.length === 0) {
            logger.log(`Not made (${wake_less_fallbacks.map(it => it.label).join(", ")}): a stable clock with counted wake-ups ranks above `
                + "every clock whose wake-ups the long run cannot count.");
        }
        total += wake_less_run.length;
        generate(wake_less_run);
    }
    // and after every other clock, the per-branch clock, composed from their parts on the window cycles of the best two of them,
    // the one they recommend first (their ids in the selection's order)
    const so_far = combineClockAlternativeRuns(runs, it => it.ranking);
    const ranked_ids = so_far.order.map(index => so_far.alternatives[index].id);
    const fluid = isFluidSetpoint(config);
    if (!fluid && ranked_ids.length > 0 && !isExplored("coordinated_sources")) {
        current_step = COORDINATED_SOURCES_LABEL;
        total++;
        report();
        const run = timedMaker(COORDINATED_SOURCES_MAKER, () =>
            runCoordinatedSourcesTask(config, coordinatedSourcesInputOf(runs, ranked_ids, refused_parts), { ...options, on_progress_detail: report, on_not_made }, signaturesOf(runs),
                plan.context.regions));
        runs.push(run);
        reportClockArrival(run, on_arrival);
        completed++;
    }
    // then, where the build has repeated groups of machines, one group's clocks on every group (region-layer.ts), beside the clocks above;
    // not inside a group's own generation
    const region_input = !fluid && currentRegionScope() === undefined ? regionLayerInputOf(runs, plan.context.regions, it => it.ranking, recommendedForRegions) : null;
    const region_applicable = region_input !== null && regionCutOf(config, region_input.regions) !== null;
    const region_deferred = region_applicable && !regionSearchIsNeeded(runs, searchRanking, config.overrides?.search_for_fewer_wake_ups === true);
    if (region_deferred) {
        logger.log(`Not searched (${REGION_LAYER_LABEL}): a stable clock with counted wakeups is on offer. `
            + "Set overrides.search_for_fewer_wake_ups to search for one with fewer wakeups.");
    }
    if (region_applicable && !region_deferred) {
        current_step = REGION_LAYER_LABEL;
        total++;
        report();
        const run = runRegionLayerTask(config, region_input, { ...options, on_progress_detail: report }, signaturesOf(runs));
        runs.push(run);
        reportClockArrival(run, on_arrival);
        completed++;
    }

    const shipped = preferOutputSwingClock(combineClockAlternativeRuns(runs, searchRanking), pass);
    const witness = currentRegionScope() === undefined ? taktWitnessTaskOf(config, shipped.alternatives, {
        shared_windows: options.shared_windows, ...(fluid && { is_fluid_setpoint: true }),
    }) : null;
    if (witness !== null) {
        current_step = witness.label;
        total++;
        report();
        const run = runTaktWitnessOnBuild(config, { ...options, on_progress_detail: report, on_not_made }, signaturesOf(runs));
        runs.push(run);
        reportClockArrival(run, on_arrival);
        completed++;
    }

    if (currentRegionScope() === undefined) {
        const combined = witness === null ? shipped : preferOutputSwingClock(combineClockAlternativeRuns(runs, searchRanking), pass);
        const selected = combined.alternatives[combined.selected_index];
        const merged = selected === undefined ? undefined : mergedWindowReplacementOf(runs, selected);
        const task = selected === undefined ? null : tightenSelectedTaskOf({ tightenInput: tightenSelectedInputOf(selected, pass?.wait) },
            merged === undefined ? undefined : windowMergeCostOf(merged));
        if (task !== null) {
            const original = selected.result;
            const count = (original.modulo_blueprint ?? original.blueprint).entities.length;
            const tightened = withoutFindPreview(() => tightenSelectedOnBuild(config, task.input, { ...options, on_progress_detail: undefined }, count));
            if (tightened !== null) {
                const replaced = replaceAlternativeInRuns(runs, tightened, selected);
                if (replaced !== runs) withoutFindPreview(() => reportClockArrival(tightened, on_arrival));
                runs = replaced;
            }
        }
    }

    // the explored strategies last, from the same runs: the selection below is of the shipped runs only
    const explored = options.explore_strategies !== true ? undefined : withoutFindPreview(() => exploredRuns({ config, logger, report,
        definitions: all_definitions.filter(it => isExplored(it.strategy)), shipped: runs, refused_parts, ranked_ids, verification_cache,
        settle_unstable: !plan.context.primary_stable, options }));

    current_step = "Done";
    report();
    const ranked = combineClockAlternativeRuns(runs, searchRanking, currentRegionScope() === undefined,
        pass === undefined ? undefined : clock => qualifiesAtOutputWait(clock, pass.wait));
    // each clock's "what changes it" names another clock of this result that holds with all the copies (checked-lanes.ts)
    const combined = { ...ranked, alternatives: withOtherClocks(ranked.alternatives, ranked.selected_index, config.setpoint.copies) };
    if (makerLogOn()) for (const event of resultEvents(config, combined, logger)) emitMakerLog(() => event);
    return {
        ...combined,
        ...(plan.context.output_swing_skipped === undefined ? {} : { output_swing_skipped: plan.context.output_swing_skipped }),
        lanes: buildLanesOf(config),
        ...localFeedsField(config, logger),
        skipped_searches: [...not_searched.map(it => it.label), ...(region_deferred ? [REGION_LAYER_LABEL] : [])],
        ...startDependenceSummary(config, combined.alternatives),
        not_made,
        why_not_stable: whyNotStableOf(config, combined.alternatives, combined.selected_index, not_made),
        ...(explored !== undefined && { explored: exploredClocksOf(combined.alternatives[combined.selected_index], explored.runs, explored.same_as_shipped) }),
    };
}

/**
 * Makes the clocks of the explored strategies (`STRATEGY_STATUS`), each one whether or not a shipped run would have waited for it: an
 * explore generation is asked for to see them. They are made after every shipped run and read what those made, so that nothing they make
 * reaches a shipped run; a clock a shipped run made too is not assessed again.
 */
function exploredRuns(input: {
    config: Config;
    logger: Logger;
    report: (detail?: string) => void;
    definitions: AlternativeDefinition[];
    shipped: (ClockAlternativeRun | null)[];
    refused_parts: (CheckedGroupedPart[] | undefined)[];
    /** The ids of the shipped runs' clocks in the selection's order, the one they recommend first, which Coordinated Sources composes from when it is explored */
    ranked_ids: readonly string[];
    verification_cache: Map<string, VerificationAssessment>;
    settle_unstable: boolean;
    options: GenerateClockOptions;
}): { runs: (ClockAlternativeRun | null)[]; same_as_shipped: string[] } {
    const { config, logger, report, options } = input;
    // a copy: what an explored run learns about a clock is not looked up by a shipped run
    const verification_cache = new Map(input.verification_cache);
    const shipped_signatures = signaturesOf(input.shipped);
    const same_as_shipped: string[] = [];
    const runs: (ClockAlternativeRun | null)[] = [];
    const made = (id: string, run: ClockAlternativeRun | null) => {
        if (run !== null && run.alternatives.length === 0) same_as_shipped.push(id);
        runs.push(run);
    };
    for (const definition of input.definitions) {
        report(definition.label);
        // not_made is the shipped runs' list, which says why the selected clock is not stable
        made(definition.id, runAlternative(definition, config, logger, report, new Set(shipped_signatures), verification_cache, undefined, input.settle_unstable).run);
    }
    if (isExplored("coordinated_sources") && input.ranked_ids.length > 0) {
        report(COORDINATED_SOURCES_LABEL);
        made(COORDINATED_SOURCES_MAKER, runCoordinatedSourcesTask(config, coordinatedSourcesInputOf(input.shipped, input.ranked_ids, input.refused_parts),
            { ...options, on_progress_detail: report, on_not_made: undefined }, shipped_signatures));
    }
    return { runs, same_as_shipped };
}

/** Why the selected clock of a generation does not meet goal 1, from its alternatives (see whyNotStable) */
export function whyNotStableOf(
    config: Config,
    alternatives: readonly ClockAlternative[],
    selected_index: number,
    not_made: readonly NotMadeClock[],
): WhyNotStable | null {
    const clocks = alternatives.map(alternative => whyNotStableClockOf({ ...alternative,
        as_built: alternative.result.stability_check.as_built, expected_output_items: alternative.result.stability_check.expected_output_items }));
    return whyNotStable(clocks, selected_index, {
        target_items_per_second: rateDecimal(config.setpoint.items_per_second),
        ...(typeof config.setpoint.items_per_second !== "number" && { target_rate_text: rateText(config.setpoint.items_per_second) }),
        not_made,
        entity_names: entityNamesInSentence(config),
        belt_buffer_chests: beltBufferChestIdsOf(config),
    });
}
