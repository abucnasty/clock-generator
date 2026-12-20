// For which clock stays selected as results arrive or are restored, see selectionAfterRun in ./selection.
export { ResultsWorkspace } from './ResultsWorkspace';
export { ResultsProvider } from './ResultsProvider';
export { pickRuleOf, recommendedIndexOf, restoredRecommendation, type OrdinaryRow, type PickRule } from './recommendedClock';
export { useClockCopy } from './copy/useClockCopy';
export { StaleCopyDialog } from './copy/StaleCopyDialog';
export { useResultsActions, useResultsState, type ResultsProviderProps } from './useResults';
