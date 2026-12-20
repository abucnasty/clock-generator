import { useCallback, useMemo } from 'react';
import type { Config } from 'clock-generator/browser';
import { configToFormData, formDataToConfig } from '@/utils/configForm/configMapping';
import { removeEntity, reorderEntity } from '@/utils/configForm/rowEdits';
import * as formEdits from '@/utils/configForm/edits';
import { patchMachine, updateBelt, updateInserter, updateInserters, updateMachine } from '@/features/configuration/editor';
import type { ConfigFormData, MachineFormData } from '@/utils/configForm/formData';
import { applyInserterFix } from '@/utils/configForm/inserterFix';
import { usePersistedConfigForm } from './usePersistedConfigForm';

export function useConfigForm() {
    const { config, setConfig, resetConfig, captureBuildMutation, commitBuildReplacement,
        isLoaded, loadError, unchecked, loadNotice, dismissLoadNotice, library } = usePersistedConfigForm();

    // Each edit applies its plain function of the form state
    const edits = useMemo(() => {
        const edit = <A extends unknown[]>(fn: (prev: ConfigFormData, ...args: A) => ConfigFormData) =>
            (...args: A) => setConfig((prev) => fn(prev, ...args));
        return {
            removeEntity: edit(removeEntity),
            reorderEntity: edit(reorderEntity),
            duplicateEntity: edit(formEdits.duplicateEntity),
            updateInserters: edit(updateInserters),
            updateSetpoint: edit(formEdits.updateSetpoint),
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

    // Import/Export
    const importConfig = useCallback((imported: Config, prototype_source?: MachineFormData['_prototype_source']) => {
        setConfig(configToFormData(imported, prototype_source));
    }, [setConfig]);

    const engine_config = useMemo(() => formDataToConfig(config), [config]);

    // Before validation, let the player export the saved build even if worker startup fails.
    const exportable_config = useMemo((): Config | null => {
        if (unchecked === null) {
            return engine_config;
        }
        try {
            return formDataToConfig(unchecked);
        } catch {
            return null;
        }
    }, [unchecked, engine_config]);

    return {
        config,
        is_loaded: isLoaded,
        load_error: loadError,
        load_notice: loadNotice,
        dismissLoadNotice,
        library,
        setConfig,
        captureBuildMutation,
        commitBuildReplacement,
        ...edits,
        importConfig,
        engine_config,
        exportable_config,
        resetConfig,
    };
}
