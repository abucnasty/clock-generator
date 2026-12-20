import { useMemo, type ReactNode } from 'react';
import { useEventCallback } from '@mui/material/utils';
import { ImportStateContext, ImportActionsContext, type ImportPanelState, type ImportPanelActions } from './useImport';

export function ImportProvider({ state, actions, children }: { state: ImportPanelState; actions: ImportPanelActions; children: ReactNode }) {
    const current = useEventCallback(() => actions);
    // An absent action hides its control. Preserve that distinction when selection mode changes.
    const clear = !!actions.onClearAnswer, stale = !!actions.onStaleAnswers, filter = !!actions.onFilterEdit;
    const units = !!actions.onSelectUnits, product = !!actions.onSelectProduct, rates = !!actions.onRateDraftsChange;
    const commands = useMemo<ImportPanelActions>(() => ({
        onProfileChange: id => current().onProfileChange(id),
        onAnswer: (key, value) => current().onAnswer(key, value),
        onClearAnswer: clear ? key => current().onClearAnswer?.(key) : undefined,
        onStaleAnswers: stale ? keys => current().onStaleAnswers?.(keys) : undefined,
        onFilterEdit: filter ? (id, items) => current().onFilterEdit?.(id, items) : undefined,
        onSelectUnits: units ? ids => current().onSelectUnits?.(ids) : undefined,
        onSelectProduct: product ? item => current().onSelectProduct?.(item) : undefined,
        onRateDraftsChange: rates ? count => current().onRateDraftsChange?.(count) : undefined,
    }), [current, clear, stale, filter, units, product, rates]);
    return (
        <ImportActionsContext value={commands}>
            <ImportStateContext value={state}>{children}</ImportStateContext>
        </ImportActionsContext>
    );
}
