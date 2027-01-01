/**
 * The values of the browser exports that need neither the simulation, the game data nor zod: the enum-like
 * constants, the status categories, the clock ranking, the lane facts of a config (a lane's capacity from the engine's
 * belt speeds, its role from the items the caller says each inserter carries), the other clock that a clock's checked lanes
 * name in "what changes it" and fp-ts's Option.
 *
 * A page that runs the generator in a web worker can take its values on the main thread from here, and only types
 * from `browser/index.ts`, so the generator itself is bundled once, in the worker. The "light entry" test in
 * browser.test.ts keeps it small.
 */

export { RESEARCH_TEMPLATES, researchTemplateOf, type ResearchTemplateId } from "../import/research-templates";
export { BULK_CAPACITY_MAX, PROFILE_NAME_MAX, countsInserterHandOverride, laneStack, researchedHand } from "../config/research-values";
export { sharedRoomOf } from "../config/shared-room";
export { ChestType, chestName } from "../common/entity-types";
export { entityLabel, type LabelKind } from "../common/entity-label";
export { ITEM_QUALITIES, ItemMap, ItemSet, compareItems, isItemQuality, isItemRef, itemLabel, itemLabelInError, itemRef, itemRefOf, itemRefOrNullOf, sameItem, compareRecipes, isRecipeRef, recipeLabel, recipeLabelInError, recipeRef, recipeRefOf, RecipeMap, RecipeSet, sameRecipe, unknownRecipeText } from "../data/item-ref";
export type { ItemRef, ItemQuality, RecipeRef } from "../data/item-ref";
export { DEFAULT_DIRECT_MACHINE_STOP_MARGIN, drillStopMarginForResearch } from "../common/rule-constants";

export { combinatorLetters } from "../crafting/installation/combinator-letters";
export type { CombinatorGroups, CombinatorLetter } from "../crafting/installation/combinator-letters";
export { windowsRoundedTo } from "../crafting/installation/rounded-windows";
export { WIRING_DETAILS_OPEN_LIMIT, wiringGroupCount, wiringGroupSummary } from "../crafting/installation/wiring-summary";
export { loopMembership } from "../crafting/graph/components";
export { FindPreviewTracker, findPreviewKey } from "../crafting/run-log/find-preview-events";

export {
    EnableControlMode,
    EntityReference,
    ComparisonOperator,
    ValueReferenceType,
    RuleOperator,
    TargetType,
} from "../common/enable-control-types";

export { EntityType } from "../entities/entity-type";

export { machineCanMake, machineForRecipe, machineForRule } from "../entities/machine/machine-rule";

export { machineNameInText, machineNameOf } from "../crafting/names/machine-name";
export type { MachineToName, MachineWords } from "../crafting/names/machine-name";
export { beltNameInText, capitalized, chestNameInText, drillNameInText, entityNameOf, inserterNameInText, insertersInSentence, laneNameInText, lanesInSentence, NO_BUILD, theName } from "../crafting/names/entity-name";
export type { BuildToName, ItemWords, TextWords } from "../crafting/names/entity-name";
export type { CraftingMachineRuleFacts, NamedCraftingMachine } from "../entities/machine/machine-rule";
export { prototypeTraitsOf } from "../entities/traits/prototype-traits";
export type { CraftingMachineTraitFacts, PrototypeTraits } from "../entities/traits/prototype-traits";

export { InserterStatus, MachineStatus, DrillStatus } from "../state/entity-status";

export { expandStateTransitionHistory, factorioStatesOf, portableFromSerializable, toPortable, transitionsOf } from "../crafting/sequence/compact-history";
export type {
    CompactEntityStateTransitions,
    CompactStateTransitionHistory,
    PortableStateTransitionHistory,
} from "../crafting/sequence/compact-history";

export { StatusCategory, statusToCategory } from "../state/status-category";

export { clockProofOf, proofRequested, type ClockProof } from "../crafting/assessment/proof-ledger";
export {
    combineClockAlternativeRuns, legacyRecoveryKey, nearerWithoutWindows, isListedOrdinaryClock,
    periodKey, recoveryKey, regionSearchIsNeeded, nothingQualifies, findContextOf, confirmationIncumbent, recommendationOf,
    searchesToRun, SMALLER_TIME_STUDY_MAKER, signalsKey, stableClockOnOffer, type StableClockOnOffer,
    open as openOrdinary, advance as advanceOrdinary, dispatchInput as ordinaryDispatchInput, inLastStep,
    listing as ordinaryListing, continuePass as continueOrdinaryPass, ORDINARY_MODEL_VERSION,
    RANKING_MODEL, PRISM_RANKING_MODEL, RANKING_MODELS, isKnownRankingModel, rankingModelOf,
    type OrdinaryRankingModelId, type PrismRankingModelId, type RankingModelId, type RankingModelIdentity, type SemanticVersion,
    PRISM_1_0_PRICES, PRISM_1_0_UNPRICED_ITEMS, estimatePrismClock, rankFinishedList,
    type FinishedListClock, type FinishedListReason, type PrismBorrowedCount, type PrismBorrowedEstimate,
    type PrismClockCounts, type PrismClockEstimate, type PrismCountUnit, type PrismDisputedPartId,
    type PrismEstimatePart, type PrismPartId, type PrismPickUncertainty, type PrismPriceReversal,
    type PrismPriceRule, type PrismUnpricedDifference, type PrismUnpricedItem, type PrismUnpricedItemId,
    type PrismUnpricedRule, type RankedFinishedList,
    CHECK_SELECTED_MAKER, CHECK_SELECTED_LABEL, followChange, rowsOf, DISPLACED_CLOCK_MAKER, DISPLACED_CLOCK_LABEL, NEIGHBOUR_CLOCKS_MAKER, NEIGHBOUR_CLOCKS_LABEL, PRE_TIGHTEN_MAKER, PRE_TIGHTEN_LABEL, type NeighbourClocksInput,
    type State as OrdinaryState, type Ticket as OrdinaryTicket,
} from "../crafting/search";
export { withLongerRun } from "../crafting/explain/refused-clock";
export type { FinishedClock, RatedClockLoss, SelectedClockCheck } from "../crafting/trial/selected-clock-check";
export { fillsAreObserved, observeFills, reportFill, type FillReport } from "../crafting/generate/fill-report";
export { REGION_LAYER_LABEL } from "../crafting/alternatives/region-layer-task";
export { canonicalVerificationJson } from "../crafting/search/verification/verification-signature";

export type { SourcesEnd } from "../crafting/candidates/sources-end";
export { coordinatedSourcesInputOf } from "../crafting/candidates/coordinated-sources-parts";

export { closedWindowsRefusal, whyNotStable, whyNotStableClockOf } from "../crafting/explain/why-not-stable";

export { withOtherClocks } from "../crafting/shared-lanes/other-clocks";

export { everyInputLaneIsDeadEnd, withEveryLaneEnd, withUnstatedLaneEnds } from "../entities/traits/lane-ends";
export { beltLaneFactsOf } from "../entities/traits/lane-facts";

export { beltBufferChestIdsOf, beltBufferItemsOf, infinityBeltVerdict, isBeltChestOfNoItem } from "../config/belt-buffer";
export type { InfinityBeltVerdict } from "../config/belt-buffer";
export type { BeltLaneFacts, FlowDirection, LaneEnd, LaneSharing } from "../entities/traits/lane-facts";
export { laneRolesOf } from "../entities/traits/lane-role";
export type { CarriedItemsOf, LaneRole, LaneRolesOfBuild } from "../entities/traits/lane-role";
export type { Ratio } from "../entities/traits/ratio";

export * as Option from "fp-ts/Option";

export { COPIES_DECIMAL_ERROR, copiesValueIssue, isShortDecimalCopies, multipliedCopies } from "../config/copies-value";
export { CONFIG_FORMAT, configFormatMessage, configFormatProblem, RETIRED_PERIOD_SETTINGS, retiredPeriodSettingMessage, retiredPeriodSettingsOf, retiredPeriodSettingsProblem, retiredPeriodSettingsSentence, withConfigFormat } from "../config/format";
export type { ConfigFormatProblem, RetiredPeriodSetting } from "../config/format";
export { BUILD_FORMAT, buildFormatOf } from "../build/format";
export type { BuildFormat } from "../build/format";
export { fraction, mod } from "../data-types/fraction";
export { followResearch, followRowNumbers } from "../config/row-numbers";
export { remapSplitterFeeds } from "../config/splitter-feeds";
export { fluidSetpointProductOf, modeledFluidProducts, reasonString, refusalOfPickIn } from "../config/setpoint-refusal";
export type { SetpointReason } from "../config/setpoint-refusal";
export type { SetpointOutput } from "../data/setpoint-output";
export { BLOCKED_SLOT_MARKERS } from "../config/slot-markers";
export { containerSupplyMessage, decodedItemRef, inserterFilterRowStanding, isActiveRequestSection, requestRowStanding, slotFilterRowStanding, type ContainerSupplyReason } from "../config/chest-filters";
export type { InserterFilterRowReason, InserterFilterRowStanding, RequestRowInput, RequestRowStanding, RequestSectionMeta, SlotFilterRowInput, SlotFilterRowStanding } from "../config/chest-filters";

export { BELT_PICKUP_LAYOUTS, BELT_PICKUP_LAYOUT_LABELS, isBendPickup, pickupLengthForLayout } from "../common/belt-pickup-layout";
export type { BeltPickupLayout } from "../common/belt-pickup-layout";

export type {
    CapacityGroup,
    ContainerNode,
    DrillNode,
    EdgeFloorFacts,
    EdgeFloorStanding,
    EdgeHandFacts,
    EdgePlannedFacts,
    EnergyFacts,
    FactsRatio,
    FactsStanding,
    InputLimitsFacts,
    InserterEdge,
    InserterLandsIn,
    LaneFacts,
    LaneNode,
    LoopFacts,
    MachineNode,
    NodeProductionFacts,
    OutputBlockFacts,
    PlacementEdge,
    PlacementFacts,
    PlacementLandsIn,
    PlannerEdge,
    PlannerFacts,
    PlannerNode,
    PlannerTarget,
    ProductionFacts,
    SpoilageFacts,
    StorageFacts,
    YieldFacts,
} from "../data-types/planner-facts";

export type {
    GraphComponent,
    GraphEdge,
    GraphEdgeVia,
    GraphNode,
    GraphNodeKind,
    GraphShared,
    PlannerGraph,
    SharedVertex,
    TerminalKind,
} from "../data-types/planner-graph";

export { catalogRowOf, routerRowOf, settingChipsOf, strategyRowOf } from "../crafting/clock/strategy-catalog";

export { buildKeyOf, withoutPastedBuild } from "../config/pasted-build";
export type { SetpointRate } from "../config/setpoint-rate";
export { canonicalRate, compareRateToCapacity, exactRateUnits, exceedsRatePrecision, isAboveCapacity, isPositiveRate, isRatePair, rateDecimal, rateText, RATE_PRECISION_ERROR } from "../config/setpoint-rate";

export type { SideLoadedDrop } from "../config/side-loaded-drop";
export { OUTPUT_BELT_MISS_COPY, OUTPUT_LINE_ADVISORY_COPY, UNMAPPED_SIDE_LOAD_ADVICE, UNMAPPED_SIDE_LOAD_TITLE, UNMAPPED_SIDE_LOAD_WHY, unmappedSideLoadCopies, outputDropName, outputLineAdvisoryGroups, outputLineFallbackFact } from "../config/output-line-advisories";
export type { OutputLineAdvisoryGroup, OutputLineFallbackFact } from "../config/output-line-advisories";
export { outputLinesAtSetpoint, refusedOutputLines } from "../config/output-lines-at-setpoint";
export { TAKT_WITNESS_MAKER, taktWitnessTaskOf } from "../crafting/alternatives/takt-witness-task";

export { TIGHTEN_SELECTED_MAKER, tightenSelectedTaskOf, mergedWindowReplacementOf, replaceAlternativeInRuns,
    type PrescreenedTightening, type TightenSelectedInput, type WindowMergeCost } from "../crafting/generate/tighten-selected-task";

export { nextOutputSwingPass, outputSwingLimitInsights, outputSwingListingOf, outputSwingRanking, preferOutputSwingClock, qualifiesAtOutputWait } from "../crafting/generate/output-swing-pass";

export { isBlockingQuestion, OUTPUT_END_ANSWERS, type ImportList, type OutputEndAnswer } from "../import/outcome";
export { configurationFromImport, importReplaces, IMPORT_LISTS } from "../import/configuration-from-import";
export type { ImportSelections } from "../import/configuration-from-import";
export { removedCargoProblem } from "../config/removed-cargo";

export { setBeltAdditions, setEntityAdditions } from "../build/edits/additions";
export type { BeltAdditionPatch, EntityAdditionPatch } from "../build/edits/additions";
export { removeBeltLine, setBeltLine } from "../build/edits/belt-line";
export { drawBelt } from "../build/edits/draw-belt";
export { copyEntities, moveEntities, placeEntities, removeEntities, turnEntities } from "../build/edits/entities";
export type { GroupMove, NewEntity } from "../build/edits/entities";
export { setAdvanced, withWholeSection } from "../build/edits/head";
export { inserterEndsIn, type InserterEndsInBuild } from "../build/edits/inserter-ends";
export { beaconReceiverKind } from "../common/beacon-area";
export { beaconQualityInfo, beaconReachIn, beaconSupplyArea, type BeaconReachInBuild } from "../build/edits/beacon-reach";
export { itemRequestPlaceOf, moduleSlotsOfPrototype, removeItemRequest, setModules, setModuleSlots, storedModulePlaceOf, type ItemRequestPlace, type ModuleSlotChange, type StoredModulePlace } from "../build/edits/modules";
export { withReadRecords } from "../build/edits/of-read";
export { editInOneStep } from "../build/edits/one-step";
export { PLACES as STATED_PLACES } from "../build/edits/places";
export type { StatedOfEntity, StatedOfLane } from "../build/edits/places";
export type { Edited, EditOutcome, LayoutEdit } from "../build/edits/records";
export type { BeltNotice, EditBeaconData, EditBeaconQuality, EditData, EditPrototype, EditRefusal, EditRefusalCode, TileStep } from "../build/edits/types";
export { beltRateHintsOf, isSideFeedEdge, preSideFeedPiecesOf } from "../common/belt-stretch";
export type { BeltDropLanding, BeltLineConnections, BeltRateHints, BeltRateHintsBuild, BeltStretchPiece } from "../common/belt-stretch";
export { setValues } from "../build/edits/values";
export type { EntityValues } from "../build/edits/values";
