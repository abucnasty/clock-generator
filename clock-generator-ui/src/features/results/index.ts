// Recommendation: what the published listing recommends and ranks (./recommendedClock).
// Viewed clock: which clock stays selected as results arrive or are restored (selectionAfterRun in ./selection).
// Displayed table: row keys, held order, groups and rail (./table/), private to Results.
export { ResultsWorkspace } from './ResultsWorkspace';
export { ResultsProvider } from './ResultsProvider';
export { defaultSelectionIndexOf, displayedRecommendedIndexOf, pickRuleOf, rankOrderOf, recommendedIndexOf, restoredRecommendation, setListingOutputWait, type OrdinaryRow, type PickRule } from './recommendedClock';
export { useClockCopy } from './copy/useClockCopy';
export { StaleCopyDialog } from './copy/StaleCopyDialog';
export { ClockStatusMark } from './table/ClockStatusMark';
