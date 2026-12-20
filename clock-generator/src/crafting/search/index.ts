/** Named entry for ordinary search scheduling, ranking, eligibility, and replay reuse. */
export {
    TARGET_RATE_TOLERANCE, ROUNDED_CLOCK_MAX_FAST, SHORT_PERIOD_CLOCK_ID, SMALLER_TIME_STUDY_MAKER,
    roundedRateAllowed, rankingOf, selectableAsStable, canRecommendClock, findFailedClause, findQualification,
    listedForFind, findContextOf, recommendationOf, nothingQualifies, confirmationIncumbent, clockCost, costKey, signalsKey,
    searchesToRun, stableClockOnOffer, regionSearchIsNeeded, rankingWindowCount,
    combineClockAlternativeRuns, listWithModel, hasListedIdCollision, eachRun,
    distanceFromSetpointKey, recoveryKey, legacyRecoveryKey, periodKey,
    openOrdinaryModel, rankWithModel, byRank, nearerWithoutWindows, isListedOrdinaryClock,
    type ClockRanking, type RoundedClock, type FindTopology, type FindFailedClause, type FindQualification,
    type StableClockOnOffer, type ListedClockRun,
} from "./rank";
export { type PreferenceModel } from "./models/ordinary";
export { wakeLessFallbacksToRun, smallerAfterParent, startsShort } from "./ordinary/gates";
export { stagesFor } from "./ordinary/stages";
export {
    open, advance, dispatchInput, listing, continuePass, signaturesOf, ORDINARY_MODEL_VERSION,
    type State, type Ticket, type Event, type Row, type Run,
} from "./ordinary/planner";
export { rebind, canCaptureReplay, smallerStudyForReuse, type Binding } from "./ordinary/resume";
