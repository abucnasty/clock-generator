import { useMemo, type ReactNode } from 'react';
import { useEventCallback } from '@mui/material/utils';
import type { ConfigurationActions, ConfigurationState } from './configurationTypes';
import { ConfigurationActionsContext, ConfigurationStateContext } from './useConfiguration';

export function ConfigurationProvider({ state, actions, children }: { state: ConfigurationState; actions: ConfigurationActions; children: ReactNode }) {
    // Each command is made once and calls the handler of the last commit: call them from events and effects, not while rendering
    const current = useEventCallback(() => actions);
    const commands = useMemo<ConfigurationActions>(() => ({
        updateSetpoint: (...args) => current().updateSetpoint(...args),
        updateOverrides: (...args) => current().updateOverrides(...args),
        dismissLoadNotice: () => current().dismissLoadNotice(),
        handleBuildByHand: () => current().handleBuildByHand(),
        dismissIntro: () => current().dismissIntro(),
        setConfigView: view => current().setConfigView(view),
        setAdvancedOpen: open => current().setAdvancedOpen(open),
        goToTarget: target => current().goToTarget(target),
        openDiagramFullscreen: () => current().openDiagramFullscreen(),
        handleCheckOnly: () => current().handleCheckOnly(),
        selectEntity: selection => current().selectEntity(selection),
        setDiagramDetailed: detailed => current().setDiagramDetailed(detailed),
    }), [current]);
    return (
        <ConfigurationActionsContext value={commands}>
            <ConfigurationStateContext value={state}>{children}</ConfigurationStateContext>
        </ConfigurationActionsContext>
    );
}
