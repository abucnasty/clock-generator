import { withoutPastedBuild } from 'clock-generator/light';
import type { Config } from 'clock-generator/browser';
import { configToFormData, formDataToConfig } from '@/utils/configForm/configMapping';
import { removeEntity, reorderEntity } from '@/utils/configForm/rowEdits';
import * as formEdits from '@/utils/configForm/edits';
import { applyInserterFix } from '@/utils/configForm/inserterFix';
import { patchMachine, updateBelt, updateInserter, updateInserters, updateMachine, updateSetpoint } from '../editor';
import { useCallback, useMemo } from 'react';
import type { ConfigFormData, MachineFormData } from '@/utils/configForm/formData';
import type { BuildStorage } from './savedBuild';
import { useOpenBuild } from './useOpenBuild';

export function useConfigForm(storage: BuildStorage) {
    const build = useOpenBuild(storage);
    const { config, setConfig, unchecked } = build;
    const edits = useMemo(() => {
        const edit = <A extends unknown[]>(fn: (prev: ConfigFormData, ...args: A) => ConfigFormData) =>
            (...args: A) => setConfig((prev) => fn(prev, ...args));
        return {
            removeEntity: edit(removeEntity),
            reorderEntity: edit(reorderEntity),
            duplicateEntity: edit(formEdits.duplicateEntity),
            updateInserters: edit(updateInserters),
            updateSetpoint: edit(updateSetpoint),
            addMachine: edit(formEdits.addMachine),
            updateMachine: edit(updateMachine),
            patchMachine: edit(patchMachine),
            addInserter: edit(formEdits.addInserter),
            updateInserter: edit(updateInserter),
            addBelt: edit(formEdits.addBelt),
            updateBelt: edit(updateBelt),
            addChest: edit(formEdits.addChest),
            updateChest: edit(formEdits.updateChest),
            switchChestType: edit(formEdits.switchChestType),
            addDrill: edit(formEdits.addDrill),
            updateDrill: edit(formEdits.updateDrill),
            updateOverrides: edit(formEdits.updateOverrides),
            applyInserterFix: edit(applyInserterFix),
        };
    }, [setConfig]);

    const importConfig = useCallback((imported: Config, prototype_source?: MachineFormData['_prototype_source']) => {
        setConfig(configToFormData(imported, prototype_source));
    }, [setConfig]);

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

    return { ...build, ...edits, importConfig, engine_config, exportable_config };
}
