import { useLayoutEffect, useMemo, type ReactNode } from 'react';
import { useEventCallback } from '@mui/material/utils';
import { ResultsStateContext, ResultsActionsContext, useWorkspaceState, ResultsLogContext, type ResultsActions, type ResultsProviderProps } from './useResults';

export function ResultsProvider({ children, ...props }: ResultsProviderProps & { children: ReactNode }) {
    const workspace = useWorkspaceState(props);
    const { simulation: { logs }, developer: { stream_logs } } = props;
    const log = useMemo(() => ({ logs, stream_logs }), [logs, stream_logs]);
    const current = useEventCallback(() => props);
    const review = !!props.onReviewInserter;
    const has_longer_check = !!props.simulation.runLongerCheck && !!props.simulation.stopLongerCheck;
    const is_stale = props.stale.stale_for !== null;
    const has_longer_check_run = props.simulation.longer_check_run != null;
    useLayoutEffect(() => {
        // Retire any active or failed manual longer check immediately when the user edits the build.
        if (is_stale && has_longer_check_run) {
            current().simulation.stopLongerCheck?.();
        }
    }, [current, has_longer_check_run, is_stale]);
    const commands = useMemo<ResultsActions>(() => ({
        selectAlternative: index => current().simulation.selectAlternative(index),
        selectDisplayRankingModel: model => current().simulation.selectDisplayRankingModel(model),
        runLongerCheck: has_longer_check ? index => current().simulation.runLongerCheck?.(index) : undefined,
        stopLongerCheck: has_longer_check ? () => current().simulation.stopLongerCheck?.() : undefined,
        clearLogs: () => current().simulation.clearLogs(),
        onInstall: () => current().install.onOpen(), onInstallClose: () => current().install.onClose(),
        onCopy: () => current().copy.onCopy(), onSearchDeeper: keep => current().search.onSearchDeeper(keep),
        onGenerate: () => current().stale.onGenerate(), onStreamLogsChange: stream => current().developer.onStreamLogsChange(stream),
        onReviewInserter: review ? id => current().onReviewInserter?.(id) : undefined,
    }), [current, has_longer_check, review]);
    return (
        <ResultsActionsContext value={commands}>
            <ResultsStateContext value={workspace}>
                <ResultsLogContext value={log}>{children}</ResultsLogContext>
            </ResultsStateContext>
        </ResultsActionsContext>
    );
}
