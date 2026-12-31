import { useMemo, type ReactNode } from 'react';
import { useEventCallback } from '@mui/material/utils';
import { ResultsStateContext, ResultsActionsContext, useWorkspaceState, ResultsLogContext, type ResultsActions, type ResultsProviderProps } from './useResults';

export function ResultsProvider({ children, ...props }: ResultsProviderProps & { children: ReactNode }) {
    const workspace = useWorkspaceState(props);
    const { simulation: { logs }, developer: { stream_logs } } = props;
    const log = useMemo(() => ({ logs, stream_logs }), [logs, stream_logs]);
    const current = useEventCallback(() => props);
    const review = !!props.onReviewInserter;
    const commands = useMemo<ResultsActions>(() => ({
        selectAlternative: index => current().simulation.selectAlternative(index),
        selectDisplayRankingModel: model => current().simulation.selectDisplayRankingModel(model),
        clearLogs: () => current().simulation.clearLogs(),
        onInstall: () => current().install.onOpen(), onInstallClose: () => current().install.onClose(),
        onCopy: () => current().copy.onCopy(), onSearchDeeper: keep => current().search.onSearchDeeper(keep),
        onGenerate: () => current().stale.onGenerate(), onStreamLogsChange: stream => current().developer.onStreamLogsChange(stream),
        onReviewInserter: review ? id => current().onReviewInserter?.(id) : undefined,
    }), [current, review]);
    return (
        <ResultsActionsContext value={commands}>
            <ResultsStateContext value={workspace}>
                <ResultsLogContext value={log}>{children}</ResultsLogContext>
            </ResultsStateContext>
        </ResultsActionsContext>
    );
}
