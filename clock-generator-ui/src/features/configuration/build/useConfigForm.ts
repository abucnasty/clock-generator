import { useCallback, useMemo } from 'react';
import type { Config } from 'clock-generator/browser';
import { configToFormData, formDataToConfig } from '@/utils/configForm/configMapping';
import { removeEntity, reorderEntity } from '@/utils/configForm/rowEdits';
import * as formEdits from '@/utils/configForm/edits';
import type { ConfigFormData, MachineFormData } from '@/utils/configForm/formData';
import { applyInserterFix } from '@/utils/configForm/inserterFix';
import type { usePersistedConfigForm } from '@/hooks/usePersistedConfigForm';
import { patchMachine, updateBelt, updateInserter, updateInserters, updateMachine, updateSetpoint } from '../editor';

/**
 * The open build as the page edits it. The shell passes in the saved form it holds in browser storage; this adds the
 * edits, each a plain function of the form state, and the engine config read from it.
 */
export function useConfigForm(saved: ReturnType<typeof usePersistedConfigForm>) {
    const { config, setConfig, unchecked } = saved;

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

    return { ...saved, ...edits, importConfig, engine_config, exportable_config };
}
