import { useMemo, type ReactNode } from 'react';
import { useEventCallback } from '@mui/material/utils';
import type { ConfigurationActions, ConfigurationState } from './configurationTypes';
import { ConfigurationActionsContext, ConfigurationStateContext } from './useConfiguration';

export function ConfigurationProvider({ state, actions, children }: { state: ConfigurationState; actions: ConfigurationActions; children: ReactNode }) {
    // Each command is made once and calls the handler of the last commit: call them from events and effects, not while rendering
    const { undoable, duplicate, updateInsertersUndoable } = actions;
    const current = useEventCallback(() => actions);
    const commands = useMemo<ConfigurationActions>(() => ({
        updateSetpoint: (...args) => current().updateSetpoint(...args), updateOverrides: (...args) => current().updateOverrides(...args),
        addMachine: (...args) => current().addMachine(...args), updateMachine: (...args) => current().updateMachine(...args),
        patchMachine: (...args) => current().patchMachine(...args),
        addInserter: (...args) => current().addInserter(...args), updateInserter: (...args) => current().updateInserter(...args),
        addBelt: (...args) => current().addBelt(...args), updateBelt: (...args) => current().updateBelt(...args),
        addChest: (...args) => current().addChest(...args), updateChest: (...args) => current().updateChest(...args),
        addDrill: (...args) => current().addDrill(...args), updateDrill: (...args) => current().updateDrill(...args),
        undoable, duplicate, updateInsertersUndoable,
        dismissLoadNotice: () => current().dismissLoadNotice(), handleBuildByHand: () => current().handleBuildByHand(), handleBuildInLayout: () => current().handleBuildInLayout(),
        dismissIntro: () => current().dismissIntro(), reviewPickup: id => current().reviewPickup(id),
        editOutputInserter: id => current().editOutputInserter(id),
        applyResearchProfile: (...args) => current().applyResearchProfile(...args),
        setConfigView: view => current().setConfigView(view), chooseSection: next => current().chooseSection(next),
        setAdvancedOpen: open => current().setAdvancedOpen(open),
        handleInserterFix: (issue, fix) => current().handleInserterFix(issue, fix), goToTarget: target => current().goToTarget(target),
        handleConvertRepeatedUnit: () => current().handleConvertRepeatedUnit(),
        fixOutputRoute: (machine_id, item) => current().fixOutputRoute(machine_id, item),
        openDiagramFullscreen: () => current().openDiagramFullscreen(), handleCheckOnly: () => current().handleCheckOnly(),
        selectEntity: selection => current().selectEntity(selection),
        setDiagramDetailed: detailed => current().setDiagramDetailed(detailed),
    }), [current, undoable, duplicate, updateInsertersUndoable]);
    return (
        <ConfigurationActionsContext value={commands}>
            <ConfigurationStateContext value={state}>{children}</ConfigurationStateContext>
        </ConfigurationActionsContext>
    );
}
