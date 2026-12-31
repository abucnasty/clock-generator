/** Named entry for ordinary search scheduling, ranking, eligibility, and replay reuse. */
export {
    SMALLER_TIME_STUDY_MAKER,
    listedForFind,
    findContextOf,
    recommendationOf,
    nothingQualifies,
    confirmationIncumbent,
    clockCost,
    costKey,
    signalsKey,
    searchesToRun,
    stableClockOnOffer,
    regionSearchIsNeeded,
    rankingWindowCount,
    combineClockAlternativeRuns,
    listWithModel,
    hasListedIdCollision,
    eachRun,
    distanceFromSetpointKey,
    recoveryKey,
    legacyRecoveryKey,
    periodKey,
    openOrdinaryModel,
    rankWithModel,
    byRank,
    nearerWithoutWindows,
    isListedOrdinaryClock,
    type StableClockOnOffer,
    type ListedClockRun,
} from "./rank";
export { TARGET_RATE_TOLERANCE, ROUNDED_CLOCK_MAX_FAST, roundedRateAllowed, rankingOf, selectableAsStable, findFailedClause, findQualification, type ClockRanking, type RoundedClock, type FindTopology, type FindFailedClause, type FindQualification } from "./verification/eligibility";
export {
    RANKING_MODEL, isKnownRankingModel,
    type OrdinaryRankingModelId, type PreferenceModel, type RankingModelIdentity,
} from "./models/ordinary";
export { wakeLessFallbacksToRun, smallerAfterParent } from "./ordinary/gates";
export { stagesFor } from "./ordinary/stages";
export {
    open, advance, dispatchInput, inLastStep, listing, continuePass, signaturesOf, ORDINARY_MODEL_VERSION,
    type State, type Ticket, type Event, type Row, type Run,
} from "./ordinary/planner";
export { CHECK_SELECTED_MAKER, CHECK_SELECTED_LABEL, followChange, rowsOf, type CheckedRuns } from "./ordinary/selected-check";
export { DISPLACED_CLOCK_MAKER, DISPLACED_CLOCK_LABEL, PRE_TIGHTEN_MAKER, PRE_TIGHTEN_LABEL } from "./ordinary/displaced-clock";
export { NEIGHBOUR_CLOCKS_MAKER, NEIGHBOUR_CLOCKS_LABEL, type NeighbourClocksInput } from "./ordinary/neighbour-clocks";
export { rebind, canCaptureReplay, smallerStudyForReuse, type Binding } from "./ordinary/resume";
