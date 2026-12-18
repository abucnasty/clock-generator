/**
 * Browser-compatible exports for clock-generator.
 * 
 * This module provides all the necessary exports for using clock-generator
 * in a browser environment, including React applications.
 */

// ============================================================================
// Config Types and Loader
// ============================================================================

export {
    Config,
    ParsedConfig,
    ConfigSchema,
    TargetProductionRateConfigSchema,
    MachineConfigurationSchema,
    DrillsConfigSchema,
    MiningDrillConfigSchema,
    InserterConfigSchema,
    BeltConfigSchema,
    ChestConfigSchema,
    BufferChestConfigSchema,
    InfinityChestConfigSchema,
    ConfigOverridesSchema,
    // Enable Control Types
    EnableControlOverrideConfig,
    EnableControlRange,
    RuleSet,
    Condition,
    ValueReference,
    // Enable Control Enums
    EnableControlMode,
    EntityReference,
    ComparisonOperator,
    ValueReferenceType,
    RuleOperator,
    TargetType,
} from './config/schema';

export {
    parseConfigFromObject,
    parseConfigFromObjectSafe,
    parseConfigFromJson,
    parseConfigFromJsonSafe,
    ConfigParseResult,
} from './config/config-browser';

export { suggestedTargetOf } from './config/suggested-target';
export { CONFIG_FORMAT, configFormatMessage, configFormatProblem, RETIRED_PERIOD_SETTINGS, retiredPeriodSettingMessage, retiredPeriodSettingsOf, retiredPeriodSettingsProblem, retiredPeriodSettingsSentence, withConfigFormat } from './config/format';
export type { ConfigFormatProblem, RetiredPeriodSetting } from './config/format';
export { refusalOfPick, refusalOfSetpoint } from './config/setpoint-check';
export { FluidModelError } from './config/fluid-topology';
export { setpointOutputOf, setpointOutputOfRecipe } from './data/setpoint-output';
export * from './data/item-ref';
export { recipeWithItemQuality } from './entities/machine/recipe/recipe-metadata';
export type { SuggestedTarget } from './config/suggested-target';
export * as Option from 'fp-ts/Option';

export {
    BeltPickupSinkError,
    BeltPickupSinkInserter,
    ConfigValidationError,
    ConfigValidationIssue,
    CopiesUnit,
    FeasibilityError,
    FeasibilityIssue,
    FeasibilityRule,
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
} from './config/errors';

export { validateCopies, findRepeatedUnits } from './config/copies-validator';
export type { RepeatedUnits } from './config/copies-validator';
export { planRepeatedUnitConversion, repeatedUnitStructure } from './config/repeated-unit-conversion';
export { isFluidSetpoint } from './config/setpoint-check';
export type { WitnessSummary } from './crafting/generate-blueprint';
export { withoutOutsideSupply } from './config/outside-supply';
export { AssertionError } from './common/assert';
export type {
    ConversionEntityKind, RetainedConversionEntity, RetainedConversionEntities,
    RepeatedUnitConversionReasonCode, RepeatedUnitConversionReason,
    RepeatedUnitConversionPlan, RepeatedUnitConversionResult, RepeatedUnitSource, RepeatedUnitStructure,
} from './config/repeated-unit-conversion';

export {
    validateInserterCoverage,
    createInserterCoverageValidator,
    assertInserterCoverage,
} from './config/inserter-coverage-validator';
export { insertersScopeProblem, beltPickupSinkRefusal } from './config/inserter-scope';
export { pasteRefusals, type PasteRefusal } from './config/paste-refusals';
export { uncalibratedBeltPickups, beltPickupNotTestedNote } from './config/pickup-calibration';
export { laneCapacityIssues, outputLinesLoads, lanesExactlyFull, lanesExactlyFullWarning, lanesSharedByCopies, laneSharedByCopiesWarning } from './config/lane-capacity-validator';
// the facts of each lane of a config, its end and its role among them, as the engine reads them
export { laneFactsOfConfig } from './entities/traits/build-traits';
export { copyGapNeededNote } from './config/drop-spacing';
export { dropRoomNote } from './crafting/drop-room-note';
export { sideLoadedDrops, sideLoadedDropWarning } from './config/side-loaded-drop';
export type { UncalibratedBeltPickup } from './config/pickup-calibration';
export { machinePrototypeIssues, machineRuleOf } from './config/machine-prototype';
export type { MachinePrototypeIssue } from './config/machine-prototype';
export { machineFuelOf } from './config/supplied-fuel';

// ============================================================================
// Blueprint Generation
// ============================================================================

export type { ClockStrategy, StrategyId, StrategyRef } from "./crafting/clock-strategy";
export { catalogRowOf, routerRowOf, settingChipsOf, strategyRowOf } from "./crafting/strategy-catalog";
export type { StrategyCatalogRow, TuningMethod, Selection, EnableControlStrategyRouter, EnableControl, SourceControl, ClockRouting, ClockSettings, SettingChip, OutputCountSetting, WindowCycleSetting, SharedWindowsSetting, LoopsSetting, DrillWindowsSetting, BeltPickupSetting } from "./crafting/strategy-catalog";
export {
    generateClockForConfig,
    validateConfig,
    generateClockWithSwingBackoff,
    generateClockAlternatives,
    blueprintFileFor,
    planClockAlternatives,
    runClockAlternativeTask,
    runCoordinatedSourcesTask,
    COORDINATED_SOURCES_MAKER,
    runRegionLayerTask,
    runTaktWitnessTask,
    runTightenSelectedTask,
    tightenSelectedInputOf,
    windowMergeCostOf,
    TIGHTEN_SELECTED_MAKER,
    TAKT_WITNESS_MAKER,
    REGION_LAYER_MAKER,
    regionLayerInputOf,
    regionLayerTaskOf,
    RegionLayerInput,
    CoordinatedSourcesInput,
    CoordinatedSourcesPart,
    combineClockAlternativeRuns,
    searchesAreNeeded,
    clockBeltLabel,
    BlueprintGenerationResult,
    ClockAlternative,
    ClockBelt,
    ClockAlternativesResult,
    ClockAlternativeRun,
    ClockRanking,
    rankingOf,
    ClockAssessment,
    ClockVerdict,
    clockVerdictOf,
    ClockProof,
    clockProofOf,
    ClockAlternativeContext,
    ClockAlternativeTask,
    ClockAlternativesPlan,
    GenerationProgress,
    AsBuiltStabilityCheck,
    ClockOnlyRun,
    FuelConsumptionView,
    SearchReport,
    SearchCandidate,
    SearchRangeEdge,
    ConfigValidation,
    SerializableClockWindows,
    GenerateClockOptions,
    SimulationStabilityCheck,
    SwingAttemptResult,
    SwingBackoffReport,
    AlwaysOnReason,
    AlwaysOnReasons,
} from './crafting/generate-blueprint';

export { runClockAlternativeTaskWithParts, runShortPeriodClock } from './crafting/alternatives';
export type { SmallerTimeStudyAllowanceState } from './crafting/alternatives';
export type { CheckedGroupedPart } from './crafting/candidates/coordinated-sources-parts';
export type { ConfirmationCutEvent, TaskConfirmationCut } from './crafting/confirmation-cut';
export { observeFills } from './crafting/fill-report';
export { regionCutOf } from './crafting/region-layer';
export type { StableClockOnOffer } from './crafting/rank';

export { combinatorLetters, CombinatorLetter, CombinatorGroups } from './crafting/combinator-letters';

export {
    FuelPlan,
    FuelMachinePlan,
    FuelInserterPlan,
    FuelLevelSeries,
} from './crafting/fuel-view';

export {
    SerializableTransferPlan,
    SerializableEntityTransferCount,
    SerializableItemTransfer,
} from './crafting/sequence/cycle/swing-counts';

export {
    encodeBlueprintFileBrowser,
    decodeBlueprintFileBrowser,
} from './blueprints/serde-browser';

// ============================================================================
// The import of a pasted blueprint
// ============================================================================

export { importBlueprint, isBlockingQuestion, isPleaseCheck, NOTE_CODES, OUTPUT_END_ANSWERS, SHARING_ANSWERS, READ_KINDS } from './import';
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
} from './import';

// ============================================================================
// Research on a build
// ============================================================================

export { ResearchBlockSchema } from './config/research-block';
export type { ResearchBase, ResearchBlock, ResearchBonuses } from './config/research-block';
export { applyResearch, researchDifferences } from './import/apply-research';
export type {
    OutsideReason,
    ResearchBuild,
    ResearchChoice,
    ResearchDifferences,
    ResearchEdit,
    ResearchKind,
    ResearchOutside,
} from './import/apply-research';

export {
    FactorioBlueprint,
    FactorioBlueprintFile,
} from './blueprints/blueprint';

// ============================================================================
// Factorio Data Service
// ============================================================================

export {
    FactorioDataService,
    EnrichedRecipe,
    EnrichedIngredient,
} from './data/factorio-data-service';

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
} from './data/factorio-data-types';

// ============================================================================
// Debug and Logging
// ============================================================================

export {
    Logger,
    ConsoleLogger,
    CollectingLogger,
    StreamingLogger,
    CompositeLogger,
    LogMessage,
    defaultLogger,
} from './common/logger';

// ============================================================================
// Common Types
// ============================================================================

export {
    Duration,
} from './data-types';

// Belt, Chest, and Mining Drill Types
export {
    BeltType,
    BeltStrategy,
    ChestType,
    chestName,
    MiningDrillType,
} from './common/entity-types';

// ============================================================================
// Transfer History (for visualization)
// ============================================================================

export { recordSimulationTimeline } from './crafting/record-timeline';
export type { RecordTimelineRequest } from './crafting/record-timeline';
export type { TimelineRecording, TimelineEntity, TimelineEvent, TimelineSeries, TimelineValue } from './crafting/timeline-recording';

export {
    SerializableTransferHistory,
    SerializableTransferEntry,
    SerializableEntityTransferHistory,
    serializeTransferHistory,
} from './crafting/sequence/transfer-history-serializer';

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
} from './crafting/sequence/compact-history';

export {
    StateTransitionEntityType,
    EntityStatus,
} from './crafting/sequence/state-transition-history';

// ============================================================================
// Status Types and Categories
// ============================================================================

export {
    InserterStatus,
    MachineStatus,
    DrillStatus,
} from './state/entity-status';

export {
    StatusCategory,
    statusToCategory,
    getAllStatusCategories,
} from './state/status-category';

// ============================================================================
// Entity Types and Categories
// ============================================================================

export {
    EntityType,
} from './entities/entity-type';

// ============================================================================
// Machine Facts (for on-the-fly computation in UI)
// ============================================================================

export {
    SerializableMachineFacts,
    SerializableMachineOutput,
    SerializableMachineInput,
} from './data-types';

export { Machine } from './entities/machine';
export { computeMachineFacts } from './entities/traits/machine-facts-of';
export type { ComputeMachineFactsParams } from './entities/traits/machine-facts-of';
export { computeMachineTargetRates } from './crafting/machine-target-rates';
export type { MachineTargetRate } from './crafting/machine-target-rates';
export { targetRateMaxOf } from './crafting/feasibility/max-rate';
export type { TargetRateMax } from './crafting/feasibility/max-rate';
export type { ClockInsight, MachineFactsEntry, SwingComparison } from './crafting/insights';
export type { DisturbanceTrialVerdict, TrialCount } from './crafting/disturbance-trial';
export type { OscillationFacts, OutputReason } from './crafting/long-run';
export { whyNotStable, whyNotStableClockOf } from './crafting/why-not-stable';
export type { NotMadeClock, SpareTime, WhyNotStable, WhyNotStableBuild, WhyNotStableCause, WhyNotStableClock } from './crafting/why-not-stable';
export { buildLanesOf, localFeedsOf, rowStatusOf, withOtherClocks } from './crafting/checked-lanes';
export type { BuildLane, CausePart, CheckedLaneProvenance, CheckedLaneRow, CheckedLaneRowStatus, CheckedLanes, CheckedLaneState, CheckedLine, CopyMissed, LaneEndGivenBy, LaneNotCheckedReason, LaneRunProvenance, LaneTogether, LocalFeedEntry, MissedInWindowCycle, MissedSwingCause, MissedSwings, SharedLaneCause, SharedLaneReason, SharedLaneReasonCode } from './crafting/checked-lanes';
export { judgedConfigHashOf } from './crafting/judged-config-hash';
export type { JudgedConfigHash, JudgedConfigInput, JudgedConfigUnavailable } from './crafting/judged-config-hash';
export type { LaneCheckEvent, LaneCheckObserver, LaneCheckScope } from './crafting/lane-check-observer';
export { rowMembersOf } from './crafting/shared-lane-model';
export type { CopyLaneMembers, LaneRowLayout } from './crafting/shared-lane-model';
export type { OutputLinesStatus } from './crafting/plan/core-result';
export { deadlockRiskNote } from './crafting/deadlock-risk';
export { machineNameInText, machineNameOf } from './crafting/machine-name';
export type { MachineToName, MachineWords } from './crafting/machine-name';
export { beltNameInText, capitalized, chestNameInText, drillNameInText, entityNameOf, inserterNameInText, insertersInSentence, laneNameInText, lanesInSentence, NO_BUILD, textWords, theName } from './crafting/entity-name';
export type { BuildToName, ItemWords, TextWords } from './crafting/entity-name';
export { buildToNameOf, entityNamesInSentence } from './crafting/build-names';
export { beltBufferChestIdsOf } from './config/belt-buffer';
export type { SharedItemDeadlockRisk } from './crafting/deadlock-risk';
export { DEFAULT_KICK_START_ITEMS } from './crafting/kick-start';


export { regionOrbitsOfConfig } from "./crafting/graph/regions";
export type { FoundOrbit } from "./crafting/graph/regions";

export { deriveOutputTransfers } from "./config/output-transfer";
export type { OutputTransferTarget, OutputTransferResult, OutputTransferSummary } from "./config/output-transfer";
export { outputTransferGenerationIssues, assertOutputTransferGenerationSupported } from "./config/output-transfer-generation";
export type { OutputTransferGenerationIssue } from "./config/output-transfer-generation";

export type { SetpointRate } from "./config/setpoint-rate";

// ============================================================================
// The run backend: the Rust core behind the run seam, installed by the site's generation workers where it is switched on
// ============================================================================

export { SimulatorExecutionError } from "./crafting/plan/core-check";
export { installRunBackend, runBackendCounts } from "./crafting/plan/run-backend";
export { registerOutputLinesPreflight, plannedOutputLinesOf, outputLinesEligibilityOf } from "./config/output-lines-plan";
export type { DropEligibility, OutputLinesPreflight, PlannedOutputLines } from "./config/output-lines-plan";
export type { CoreCall, RunBackend, RunCounts } from "./crafting/plan/run-backend";
// the ticks a request simulated, which the site shows under "Stats for nerds"
export { withTickLedger } from "./crafting/tick-ledger";
export { publishFindRun, withFindPreview } from "./crafting/find-production-preview";
export type { FindConfirmation, FindPreviewEntry, FindPreviewEvent, FindWithdrawal } from "./crafting/find-preview-events";
export type { TickLedgerRow, TickStage } from "./crafting/tick-ledger";

export { outputSwingLimitOf } from "./crafting/plan/output-swing-limit";
export { preflightOf, terminalRanOnGraph, CURRENT_CHECKER_CAPABILITIES, PREFLIGHT_EXPANSION_LIMIT } from "./crafting/preflight/verification-preflight";
export type { CheckerCapabilities, PlannerRefusal, PreflightError, PreflightLane, PreflightObligation, PreflightRateSource, PreflightReading, PreflightRequirement, PreflightResult,
    PreflightScope, PreflightScopeCheck, PreflightScopes, PreflightSeams, PreflightStep, PreflightTaker, PreflightTerminal, PreflightUnresolvedScope } from "./crafting/preflight/verification-preflight";
export { checkSolidInputConservation, solidInputConservationOf, SOLID_INPUT_EXCLUSION_REASONS } from "./crafting/preflight/solid-input-conservation";
export type { ExactInt, SolidInputCheck, SolidInputCheckUnknownReason, SolidInputConservationMachineRow, SolidInputConservationPreflight, SolidInputConservationSeams,
    SolidInputExcluded, SolidInputExclusionReason, SolidInputFeeder, SolidInputIngredient, SolidInputNotComputedReason, SolidInputPremises, SolidInputProposal,
    SolidInputRelaxReason } from "./crafting/preflight/solid-input-conservation";
export { checkInFlightInventoryBound, inFlightInventoryBoundOf, IN_FLIGHT_EXCLUSION_REASONS, pickupAdmittedAtVisit } from "./crafting/preflight/in-flight-inventory-bound";
export type { InFlightCheck, InFlightCheckedInput, InFlightCheckUnknownReason, InFlightConfirmations, InFlightEvenRefusal, InFlightExcluded, InFlightExclusionReason,
    InFlightFeeder, InFlightHand, InFlightInput, InFlightInventoryBoundOptions, InFlightInventoryBoundPreflight, InFlightInventoryBoundSeams, InFlightMachineRow,
    InFlightNotComputedReason, InFlightPremises, InFlightProposal, InFlightSnapshot, PickupAdmission, PickupGateFailure, PickupVisit,
    PickupVisitUnknownReason } from "./crafting/preflight/in-flight-inventory-bound";
export { checkTerminalCoverage, frozenPlanFromOutputCyclePlan, terminalCoverageOf } from "./crafting/preflight/terminal-coverage";
export type { CopyLaneMembersRow, ExactRational, FrozenCandidatePlan, FrozenPlanTransfer, RationalInput, TerminalCoverageCandidateContext,
    TerminalCoverageCandidateEvidence, TerminalCoverageComputed, TerminalCoverageError, TerminalCoverageEvidenceRef, TerminalCoverageNotComputed,
    TerminalCoverageNotComputedReason, TerminalCoveragePreflight, TerminalCoveragePreflightInput, TerminalCoverageReason, TerminalCoverageResult,
    TerminalCoverageRow, TerminalCoverageRowKind, TerminalCoverageStatus } from "./crafting/preflight/terminal-coverage";
export { outputArmsOf } from "./crafting/sequence/cycle/target-ends";
export type { JudgedOutputWait, OutputSwingListing, OutputSwingPass, OutputSwingReport } from "./crafting/output-swing-pass";
export { clockProofReplayOf, restoreClockProofReplay, type ClockProofReplay } from "./crafting/proof-ledger";
export type {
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
} from "./crafting/return-witness";
export { hasPricedProof, priceClockLedger } from "./crafting/priced-proof";
export { clockIdentityInput } from "./crafting/clock-identity-input";
