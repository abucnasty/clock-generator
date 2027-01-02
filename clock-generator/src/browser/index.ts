/**
 * Browser-compatible exports for clock-generator.
 *
 * This module provides all the necessary exports for using clock-generator
 * in a browser environment, including React applications.
 */

// ============================================================================
// Config Types and Loader
// ============================================================================

export { TargetProductionRateConfigSchema, MachineConfigurationSchema, DrillsConfigSchema, MiningDrillConfigSchema, InserterConfigSchema } from '../config/schema-entities';
export { EnableControlOverrideConfig, EnableControlRange, RuleSet, Condition, ValueReference } from '../config/schema-entities';
export { EnableControlMode, EntityReference, ComparisonOperator, ValueReferenceType, RuleOperator, TargetType } from '../common/enable-control-types';
export { FeasibilityError, FeasibilityIssue, FeasibilityRule } from '../config/feasibility-errors';
export {
    Config,
    ParsedConfig,
    ConfigSchema,
    BeltConfigSchema,
    ChestConfigSchema,
    BufferChestConfigSchema,
    InfinityChestConfigSchema,
    ConfigOverridesSchema,
} from '../config/schema';

export {
    parseConfigFromObject,
    parseConfigFromObjectSafe,
    parseConfigFromJson,
    parseConfigFromJsonSafe,
    ConfigParseResult,
} from '../config/config-browser';

export { withReadablePastedBuild } from '../config/readable-pasted-build';
export { normalizePickupCaptureConfig } from '../config/pickup-capture';
export { suggestedTargetOf } from '../config/suggested-target';
export { CONFIG_FORMAT, configFormatMessage, configFormatProblem, RETIRED_PERIOD_SETTINGS, retiredPeriodSettingMessage, retiredPeriodSettingsOf, retiredPeriodSettingsProblem, retiredPeriodSettingsSentence, withConfigFormat } from '../config/format';
export type { ConfigFormatProblem, RetiredPeriodSetting } from '../config/format';
export { BUILD_FORMAT, buildFormatOf } from '../build/format';
export type { BuildFormat } from '../build/format';
export { refusalOfPick, refusalOfSetpoint } from '../config/setpoint-check';
export { FluidModelError } from '../config/fluid-topology';
export { setpointOutputOf, setpointOutputOfRecipe } from '../data/setpoint-output';
export * from '../data/item-ref';
export { recipeWithItemQuality } from '../entities/machine/recipe/recipe-metadata';
export type { SuggestedTarget } from '../config/suggested-target';
export * as Option from 'fp-ts/Option';

export {
    BeltPickupSinkError,
    BeltPickupSinkInserter,
    ConfigValidationError,
    ConfigValidationIssue,
    CopiesUnit,
    FlowAcrossCopySpacingError,
    FlowAcrossCopySpacingIssue,
    InserterCoverageError,
    InserterCoverageIssue,
    InserterCoverageIssueKind,
    InserterFixOption,
    LaneCapacityError,
    LaneCapacityIssue,
    LaneRateError,
    LaneRateIssue,
    SharedLaneSupplyError,
    SharedLaneSupplyIssue,
} from '../config/errors';

export { UnknownRecipeError } from '../config/unknown-recipe';
export { validateCopies, findRepeatedUnits } from '../config/copies-validator';
export type { RepeatedUnits } from '../config/copies-validator';
export { planRepeatedUnitConversion, repeatedUnitStructure } from '../config/repeated-unit-conversion';
export { isFluidSetpoint } from '../config/setpoint-check';
export type { WitnessSummary } from '../crafting/plan/takt-output-witness-helpers';
export { byProductRuleOf } from '../config/by-product-lanes';
export { withoutOutsideSupply } from '../config/outside-supply';
export { AssertionError } from '../common/assert';
export type {
    ConversionEntityKind, RetainedConversionEntity, RetainedConversionEntities,
    RepeatedUnitConversionReasonCode, RepeatedUnitConversionReason,
    RepeatedUnitConversionPlan, RepeatedUnitConversionResult, RepeatedUnitSource, RepeatedUnitStructure,
} from '../config/repeated-unit-conversion';

export {
    validateInserterCoverage,
    createInserterCoverageValidator,
    assertInserterCoverage,
} from '../config/inserter-coverage-validator';
export { insertersScopeProblem, beltPickupSinkRefusal } from '../config/inserter-scope';
export { pasteRefusals, type PasteRefusal, type RefusedRows } from '../config/paste-refusals';
export { uncalibratedBeltPickups, beltPickupNotTestedNote } from '../config/pickup-calibration';
export { laneCapacityIssues, outputLinesLoads, lanesExactlyFull, lanesExactlyFullWarning, lanesSharedByCopies, laneSharedByCopiesWarning, oneSideOverfilledWarning, sidesOverfilledByOneCopy } from '../config/lane-capacity-validator';
// the facts of each lane of a config, its end and its role among them, as the engine reads them
export { laneFactsOfConfig } from '../entities/traits/build-traits';
export { copyGapNeededNote } from '../config/drop-spacing';
export { beltsReadForSharing } from '../config/drop-spacing-lines';
export { dropRoomNote } from '../crafting/explain/drop-room-note';
export { sideLoadedDrops, sideLoadedDropWarning } from '../config/side-loaded-drop';
export type { UncalibratedBeltPickup } from '../config/pickup-calibration';
export { machinePrototypeIssues, machineRuleOf } from '../config/machine-prototype';
export type { MachinePrototypeIssue } from '../config/machine-prototype';
export { machineFuelOf } from '../config/supplied-fuel';

// ============================================================================
// Blueprint Generation
// ============================================================================

export type { ClockStrategy, StrategyId, StrategyRef } from "../crafting/clock/clock-strategy";
export { catalogRowOf, routerRowOf, settingChipsOf, strategyRowOf } from "../crafting/clock/strategy-catalog";
export type { StrategyCatalogRow, TuningMethod, Selection, EnableControlStrategyRouter, EnableControl, SourceControl, ClockRouting, ClockSettings, SettingChip, OutputCountSetting, WindowCycleSetting, SharedWindowsSetting, LoopsSetting, DrillWindowsSetting, BeltPickupSetting } from "../crafting/clock/strategy-catalog";
export { generateClockForConfig, generateClockWithSwingBackoff } from '../crafting/generate/single-clock';
export { validateConfig, ConfigValidation } from '../crafting/plan/validate-config';
export { planClockAlternatives, runClockAlternativeTask, runClockAlternativeTaskWithParts } from '../crafting/alternatives/alternatives-plan';
export { runCoordinatedSourcesTask, runPreTightenTask, runTaktWitnessTask, runTightenSelectedTask, tightenSelectedInputOf } from '../crafting/alternatives/alternatives-tasks';
export { runCheckSelectedTask } from '../crafting/alternatives/selected-check-task';
export { runNeighbourClocksTask } from '../crafting/alternatives/neighbour-clocks-task';
export { CHECK_SELECTED_MAKER, DISPLACED_CLOCK_MAKER, NEIGHBOUR_CLOCKS_MAKER, PRE_TIGHTEN_MAKER } from '../crafting/search';
export { finishedClockOf } from '../crafting/trial/selected-clock-check';
export { COORDINATED_SOURCES_MAKER, windowMergeCostOf, ClockAlternative, ClockAlternativesResult, ClockAlternativeRun, ClockAlternativeContext, ClockAlternativeTask, ClockAlternativesPlan } from '../crafting/alternatives/alternatives-types';
export { TIGHTEN_SELECTED_MAKER } from '../crafting/generate/tighten-selected-task';
export { TAKT_WITNESS_MAKER } from '../crafting/alternatives/takt-witness-task';
export { copiesLayerTaskOf } from '../crafting/alternatives/copies-layer-task';
export { REGION_LAYER_MAKER, regionLayerInputOf, regionLayerTaskOf, RegionLayerInput } from '../crafting/alternatives/region-layer-task';
export { CoordinatedSourcesInput, CoordinatedSourcesPart } from '../crafting/candidates/coordinated-sources-parts';
export {
    combineClockAlternativeRuns, nothingQualifies, type FindQualification, ClockRanking, rankingOf,
    RANKING_MODEL, PRISM_RANKING_MODEL, RANKING_MODELS, isKnownRankingModel, rankingModelOf,
    type OrdinaryRankingModelId, type PrismRankingModelId, type RankingModelId, type RankingModelIdentity, type SemanticVersion,
    PRISM_1_0_PRICES, PRISM_1_0_UNPRICED_ITEMS, estimatePrismClock, rankFinishedList,
    type FinishedListClock, type FinishedListReason, type PrismBorrowedCount, type PrismBorrowedEstimate,
    type PrismClockCounts, type PrismClockEstimate, type PrismCountUnit, type PrismDisputedPartId,
    type PrismEstimatePart, type PrismPartId, type PrismPickUncertainty, type PrismPriceReversal,
    type PrismPriceRule, type PrismUnpricedDifference, type PrismUnpricedItem, type PrismUnpricedItemId,
    type PrismUnpricedRule, type RankedFinishedList,
} from '../crafting/search';
export { clockBeltLabel, ClockBelt, SerializableClockWindows } from '../crafting/clock/clock';
export { BlueprintGenerationResult, GenerationProgress, ClockOnlyRun, FuelConsumptionView, GenerateClockOptions, SimulationStabilityCheck, SwingAttemptResult, SwingBackoffReport } from '../crafting/plan/unclocked-run-types';
export { SearchReport, SearchCandidate, SearchRangeEdge } from '../crafting/candidates/search';
export { AlwaysOnReason, AlwaysOnReasons } from '../crafting/clock/enable-control-router';

export { generateClockAlternatives, runCopiesLayerTask, runRegionLayerTask } from '../crafting/alternatives/alternatives';
export type { SmallerTimeStudyAllowanceState } from '../crafting/alternatives/alternatives-types';
export type { CheckedGroupedPart } from '../crafting/candidates/coordinated-sources-parts';
export type { ConfirmationCutEvent, TaskConfirmationCut } from '../crafting/trial/confirmation-cut';
export { observeFills } from '../crafting/generate/fill-report';
export { regionCutOf } from '../crafting/alternatives/region-layer';
export type { StableClockOnOffer } from '../crafting/search';

export { blueprintFileFor, combinatorLetters, type CombinatorLetter, type CombinatorGroups } from '../crafting/installation';

export {
    FuelPlan,
    FuelMachinePlan,
    FuelInserterPlan,
    FuelLevelSeries,
} from '../crafting/explain/fuel-view';

export {
    SerializableTransferPlan,
    SerializableEntityTransferCount,
    SerializableItemTransfer,
} from '../crafting/sequence/cycle/swing-counts';

export {
    encodeBlueprintFileBrowser,
    decodeBlueprintFileBrowser,
} from '../blueprints/serde-browser';

// ============================================================================
// The import of a pasted blueprint
// ============================================================================

export { importBlueprint, storedBlueprint, isBlockingQuestion, isPleaseCheck, NOTE_CODES, OUTPUT_END_ANSWERS, SHARING_ANSWERS, READ_KINDS } from '../import';
export type {
    DropLane,
    DropPosition,
    GroundInserter,
    ImportBuild,
    ImportCutLane,
    ImportEntity,
    ImportInputs,
    ImportList,
    ImportLayout,
    ImportNote,
    ImportOutcome,
    ImportProblem,
    ImportQuestion,
    ImportResearch,
    ImportSpeed,
    ImportUnit,
    ImportPart,
    ImportSelection,
    ImportWhole,
    LayoutDrill,
    LayoutHeldBack,
    LayoutInserterLines,
    LayoutLine,
    LayoutPiece,
    LayoutRoutePiece,
    NoteCode,
    OutputEndAnswer,
    OutputLine,
    QuestionKind,
    ReadKind,
} from '../import';

// ============================================================================
// Research on a build
// ============================================================================

export { ResearchBlockSchema } from '../config/research-block';
export type { ResearchBase, ResearchBlock, ResearchBonuses } from '../config/research-block';
export { applyResearch, researchDifferences } from '../import/apply-research';
export type {
    OutsideReason,
    ResearchBuild,
    ResearchChoice,
    ResearchDifferences,
    ResearchEdit,
    ResearchKind,
    ResearchOutside,
} from '../import/apply-research';

export {
    FactorioBlueprint,
    FactorioBlueprintFile,
} from '../blueprints/blueprint';

// ============================================================================
// Factorio Data Service
// ============================================================================

export {
    FactorioDataService,
    EnrichedRecipe,
    EnrichedIngredient,
} from '../data/factorio-data-service';

export {
    FactorioData,
    Recipe,
    Item,
    Ingredient,
    ItemName,
    RecipeName,
    ResourceName,
    Resource,
    MiningDrillSpec,
} from '../data/factorio-data-types';

// ============================================================================
// Debug and Logging
// ============================================================================

export {
    Logger,
    ConsoleLogger,
    CollectingLogger,
    StreamingLogger,
    LogMessage,
    default_logger as defaultLogger,
} from '../common/logger';

// ============================================================================
// Common Types
// ============================================================================

export {
    Duration,
} from '../data-types';

// Belt, Chest, and Mining Drill Types
export {
    BeltType,
    BeltStrategy,
    ChestType,
    chestName,
    MiningDrillType,
} from '../common/entity-types';

// ============================================================================
// Transfer History (for visualization)
// ============================================================================

export { recordSimulationTimeline } from '../crafting/run-log/record-timeline';
export type { RecordTimelineRequest } from '../crafting/run-log/record-timeline';
export type { TimelineRecording, TimelineEntity, TimelineEvent, TimelineSeries, TimelineValue } from '../crafting/run-log/timeline-recording';

export {
    SerializableTransferHistory,
    SerializableTransferEntry,
    SerializableEntityTransferHistory,
    serializeTransferHistory,
} from '../crafting/sequence/transfer-history-serializer';

// ============================================================================
// State Transition History (for visualization)
// ============================================================================

export {
    SerializableStateTransitionHistory,
    SerializableEntityStateTransitions,
    SerializableFactorioState,
    SerializableStateTransition,
    CompactEntityStateTransitions,
    CompactStateTransitionHistory,
    PortableStateTransitionHistory,
    expandStateTransitionHistory,
    factorioStatesOf,
    portableFromSerializable,
    toPortable,
    transitionsOf,
} from '../crafting/sequence/compact-history';

export {
    StateTransitionEntityType,
    EntityStatus,
} from '../crafting/sequence/state-transition-history';

// ============================================================================
// Status Types and Categories
// ============================================================================

export {
    InserterStatus,
    MachineStatus,
    DrillStatus,
} from '../state/entity-status';

export {
    StatusCategory,
    statusToCategory,
    getAllStatusCategories,
} from '../state/status-category';

// ============================================================================
// Entity Types and Categories
// ============================================================================

export {
    EntityType,
} from '../entities/entity-type';

// ============================================================================
// Machine Facts (for on-the-fly computation in UI)
// ============================================================================

export {
    SerializableMachineFacts,
    SerializableMachineOutput,
    SerializableMachineInput,
} from '../data-types';

export { Machine } from '../entities/machine';
export { computeMachineFacts } from '../entities/traits/machine-facts-of';
export type { ComputeMachineFactsParams } from '../entities/traits/machine-facts-of';
export { computeMachineTargetRates } from '../crafting/generate/machine-target-rates';
export type { MachineTargetRate } from '../crafting/generate/machine-target-rates';
export { computeBeltTargetRates } from '../crafting/generate/belt-target-rates';
export type { BeltTargetRate, BeltTargetRateScope } from '../crafting/generate/belt-target-rates';
export type { BeltDropLanding, BeltLineConnections, BeltRateHints, BeltRateHintsBuild } from '../common/belt-stretch';
export { setpointLimitsOf } from '../crafting/generate/setpoint-limits';
export type { SetpointLimitPool, SetpointLimitProducer, SetpointLimits } from '../crafting/generate/setpoint-limits';
export { highestEqualRateOf, highestRateOf, targetRateMaxOf, type TargetRateMax } from '../crafting/plan/max-rate';
export { targetRefusalOf, type TargetRefusal } from '../crafting/sequence/cycle/target-ends';
export type { ClockInsight, MachineFactsEntry, SwingComparison } from '../crafting/explain/insights-core';
export type { DisturbanceTrialVerdict, TrialCount } from '../crafting/trial/disturbance-trial';
export type { OscillationFacts, OutputReason } from '../crafting/assessment';
export { whyNotStable, whyNotStableClockOf } from '../crafting/explain/why-not-stable';
export type { NotMadeClock, SpareTime, WhyNotStable, WhyNotStableBuild, WhyNotStableCause, WhyNotStableClock } from '../crafting/explain/why-not-stable';
export { buildLanesOf, localFeedsOf, rowStatusOf } from '../crafting/shared-lanes/checked-lanes-types';
export { withOtherClocks } from '../crafting/shared-lanes/other-clocks';
export type { BuildLane, CausePart, CheckedLaneProvenance, CheckedLaneRow, CheckedLaneRowStatus, CheckedLanes, CheckedLaneState, CheckedLine, CopyMissed, LaneEndGivenBy, LaneNotCheckedReason, LaneRunProvenance, LaneTogether, LocalFeedEntry, MissedSwings, SharedLaneCause, SharedLaneReason, SharedLaneReasonCode } from '../crafting/shared-lanes/checked-lanes-types';
export type { MissedInWindowCycle, MissedSwingCause } from '../crafting/shared-lanes/shared-lane-verdict-types';
export { judgedConfigHashOf } from '../crafting/shared-lanes/judged-config-hash';
export type { JudgedConfigHash, JudgedConfigInput } from '../crafting/shared-lanes/judged-config-hash';
export type { JudgedKeyUnavailable as JudgedConfigUnavailable } from '../crafting/shared-lanes/shared-lane-trial';
export type { LaneCheckEvent, LaneCheckObserver, LaneCheckScope } from '../crafting/shared-lanes/lane-check-observer';
export { rowMembersOf } from '../crafting/shared-lanes/shared-lane-model';
export type { CopyLaneMembers, LaneRowLayout } from '../crafting/shared-lanes/shared-lane-model';
export type { OutputLinesStatus } from '../crafting/plan/core-result';
export { deadlockRiskNote } from '../crafting/explain/deadlock-risk';
export { machineNameInText, machineNameOf } from '../crafting/names/machine-name';
export type { MachineToName, MachineWords } from '../crafting/names/machine-name';
export { beltNameInText, capitalized, chestNameInText, drillNameInText, entityNameOf, inserterNameInText, insertersInSentence, laneNameInText, lanesInSentence, NO_BUILD, textWords, theName } from '../crafting/names/entity-name';
export type { BuildToName, ItemWords, TextWords } from '../crafting/names/entity-name';
export { buildToNameOf, entityNamesInSentence } from '../crafting/names/build-names';
export { errorWithEntityNames, withEntityNames } from '../crafting/names/entity-keys-in-text';
export { beltBufferChestIdsOf } from '../config/belt-buffer';
export type { SharedItemDeadlockRisk } from '../crafting/explain/deadlock-risk';
export { DEFAULT_KICK_START_ITEMS, kickStartTaken } from '../crafting/explain/kick-start';


export { regionOrbitsOfConfig } from "../crafting/graph/regions";
export type { FoundOrbit } from "../crafting/graph/regions";

export { deriveOutputTransfers } from "../config/output-transfer";
export type { OutputTransferTarget, OutputTransferResult, OutputTransferSummary } from "../config/output-transfer";
export { outputTransferGenerationIssues, assertOutputTransferGenerationSupported } from "../config/output-transfer-generation";
export type { OutputTransferGenerationIssue } from "../config/output-transfer-generation";

export type { SetpointRate } from "../config/setpoint-rate";

// ============================================================================
// The run backend: the Rust core behind the run seam, installed by the site's generation workers where it is switched on
// ============================================================================

export { installRunBackend, runBackendCounts, SimulatorExecutionError } from "../crafting/plan/run-backend";
export { registerOutputLinesPreflight, plannedOutputLinesOf, outputLinesEligibilityOf } from "../config/output-lines-plan";
export type { DropEligibility, OutputLinesPreflight, PlannedOutputLines } from "../config/output-lines-plan";
export type { CoreCall, RunBackend, RunCounts } from "../crafting/plan/run-backend";
// the ticks a request simulated, which the site shows under "Stats for nerds"
export { withTickLedger } from "../crafting/run-log/tick-ledger";
export { publishFindRun, withFindPreview } from "../crafting/run-log/find-production-preview";
export type { FindConfirmation, FindPreviewEntry, FindPreviewEvent, FindWithdrawal } from "../crafting/run-log/find-preview-events";
export type { TickLedgerRow, TickStage } from "../crafting/run-log/tick-ledger";

export { outputSwingLimitOf } from "../crafting/plan/output-swing-limit";
export { evenOutputSwings, outputArmsOf } from "../crafting/sequence/cycle/target-ends";
export type { JudgedOutputWait, OutputSwingListing, OutputSwingPass, OutputSwingReport } from "../crafting/generate/output-swing-pass";
export { ClockAssessment, ClockVerdict, clockVerdictOf, ClockProof, clockProofOf, AsBuiltStabilityCheck } from "../crafting/assessment";
export type {
    RecoveryFailure,
    ReturnWitness,
    ReturnWitnessHand,
    ReturnWitnessItemCount,
    ReturnWitnessKind,
    ReturnWitnessLane,
    ReturnWitnessMachine,
    ReturnWitnessPart,
    ReturnWitnessPartialCopy,
    ReturnWitnessPartialCopyPart,
    ReturnWitnessScope,
} from "../crafting/assessment";
export { hasPricedProof, priceClockLedger } from "../crafting/trial/priced-proof";
export { clockHash } from "../crafting/clock/clock-identity";

// a build that is saved as one record for each entity
export { readStoredBuild as readLayoutBuild } from "../stored-build/read";
export { storedBuildOfPaste as layoutBuildOfPaste } from "../stored-build/of-paste";
export type { StoredBuild as LayoutBuild } from "../build/build";
export type { EntityRecord } from "../entities/record/all";
export type { BeltLanes, LaneItems } from "../layout-build/belt-lanes";
export type { BeaconArea, BeltTile, LayoutBuildOutcome, LayoutBuildRead, PartialBuildRead, ReadyBuildRead } from "../layout-build/read";
export type { PasteChoices } from "../layout-build/of-paste";
export type { BeltAdditionQuestion, ReadMissing, StatedEntityField, StatedField, StatedLaneField, StatedValue } from "../resolve/result";
export type { CalculatedValue, StatedValueState } from "../import/stated-marks";
// what the edits of the light entry need of the game data
export { editDataOf } from "../stored-build/edit-data";
