import { withoutPastedBuild } from 'clock-generator/light';
import type { Config } from 'clock-generator/browser';
import { configToFormData, formDataToConfig } from '@/utils/configForm/configMapping';
import { removeEntity, reorderEntity } from '@/utils/configForm/rowEdits';
import * as formEdits from '@/utils/configForm/edits';
import { applyInserterFix } from '@/utils/configForm/inserterFix';
import { markPastedBuild } from '@/utils/configForm/pastedBuildMark';
import { patchMachine, updateBelt, updateInserter, updateInserters, updateMachine, updateSetpoint } from '../editor';
import { useCallback, useMemo } from 'react';
import type { ConfigFormData, MachineFormData } from '@/utils/configForm/formData';
import type { BuildStorage } from './savedBuild';
import { useOpenBuild } from './useOpenBuild';

export function useConfigForm(storage: BuildStorage) {
    // Puts a form in place as it is, for Undo and a paste. An edit is one of `edits` instead
    const { setConfig: replaceConfig, ...build } = useOpenBuild(storage);
    const { config, unchecked } = build;
    const edits = useMemo(() => {
        type Edit<A extends unknown[]> = (prev: ConfigFormData, ...args: A) => ConfigFormData;
        /** An edit that marks a pasted build as changed when it contradicts the blueprint: every edit but the four below */
        const edit = <A extends unknown[]>(fn: Edit<A>) =>
            (...args: A) => replaceConfig((prev) => markPastedBuild(prev, fn(prev, ...args)));
        /** An edit that never contradicts the blueprint, whatever values of the rows it recalculates */
        const editUnmarked = <A extends unknown[]>(fn: Edit<A>) =>
            (...args: A) => replaceConfig((prev) => fn(prev, ...args));
        return {
            reorderEntity: editUnmarked(reorderEntity),
            updateSetpoint: editUnmarked(updateSetpoint),
            updateOverrides: editUnmarked(formEdits.updateOverrides),
            applyResearch: editUnmarked((_prev, researched: ConfigFormData) => researched),
            removeEntity: edit(removeEntity),
            duplicateEntity: edit(formEdits.duplicateEntity),
            updateInserters: edit(updateInserters),
            addMachine: edit(formEdits.addMachine),
            updateMachine: edit(updateMachine),
            patchMachine: edit(patchMachine),
            addInserter: edit(formEdits.addInserter),
            updateInserter: edit(updateInserter),
            addBelt: edit(formEdits.addBelt),
            updateBelt: edit(updateBelt),
            addChest: edit(formEdits.addChest),
            updateChest: edit(formEdits.updateChest),
            enableChestRemoval: edit(formEdits.enableChestRemoval),
            switchChestType: edit(formEdits.switchChestType),
            addDrill: edit(formEdits.addDrill),
            updateDrill: edit(formEdits.updateDrill),
            applyInserterFix: edit(applyInserterFix),
        };
    }, [replaceConfig]);

    const importConfig = useCallback((imported: Config, prototype_source?: MachineFormData['_prototype_source']) => {
        replaceConfig(configToFormData(imported, prototype_source));
    }, [replaceConfig]);

    const saved_config = useMemo(() => formDataToConfig(config), [config]);
    // checks and clocks are of the build alone: the pasted blueprint kept with it goes into its files only
    const engine_config = useMemo(() => withoutPastedBuild(saved_config), [saved_config]);

    // Before validation, let the player export the saved build even if worker startup fails.
    const exportable_config = useMemo((): Config | null => {
        if (unchecked === null) {
            return saved_config;
        }
        try {
            return formDataToConfig(unchecked);
        } catch {
            return null;
        }
    }, [unchecked, saved_config]);

    return { ...build, ...edits, replaceConfig, importConfig, engine_config, exportable_config };
}
