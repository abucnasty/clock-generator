import { useMemo, type ReactNode } from 'react';
import { useEventCallback } from '@mui/material/utils';
import { ResultsStateContext, ResultsActionsContext, stateOf, type ResultsActions, type ResultsProviderProps } from './useResults';

export function ResultsProvider({ children, ...props }: ResultsProviderProps & { children: ReactNode }) {
    const current = useEventCallback(() => props);
    const review = !!props.onReviewInserter;
    const commands = useMemo<ResultsActions>(() => ({
        selectAlternative: index => current().simulation.selectAlternative(index),
        clearLogs: () => current().simulation.clearLogs(),
        onInstall: () => current().install.onOpen(), onInstallClose: () => current().install.onClose(),
        onCopy: () => current().copy.onCopy(), onSearchDeeper: keep => current().search.onSearchDeeper(keep),
        onGenerate: () => current().stale.onGenerate(), onStreamLogsChange: stream => current().developer.onStreamLogsChange(stream),
        onReviewInserter: review ? id => current().onReviewInserter?.(id) : undefined,
    }), [current, review]);
    return (
        <ResultsActionsContext value={commands}>
            <ResultsStateContext value={stateOf(props)}>{children}</ResultsStateContext>
        </ResultsActionsContext>
    );
}
