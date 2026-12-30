import { withoutPastedBuild } from 'clock-generator/light';
import type { EditOutcome } from 'clock-generator/light';
import type { Config, LayoutBuild } from 'clock-generator/browser';
import { editLayout, editLayoutSetpoint, emptyLayoutForm, redoLayout, undoLayout } from '@/utils/configForm/layoutForm';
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

type SettingArgs = Parameters<typeof formEdits.updateOverrides>;

export function useConfigForm(storage: BuildStorage) {
    // Puts a form in place as it is, for Undo and a paste. An edit is one of `edits` instead
    const { setConfig: replaceConfig, readAgain, ...build } = useOpenBuild(storage);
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
            /** `joins` is for a build saved as its blueprint: edits with the same one are one step of its Undo */
            updateSetpoint: <Field extends keyof ConfigFormData['setpoint']>(field: Field, value: ConfigFormData['setpoint'][Field], joins?: string) => replaceConfig(prev => {
                const next = updateSetpoint(prev, field, value);
                return prev._layout ? editLayoutSetpoint(prev, next.setpoint, joins) : next;
            }),
            updateOverrides: editUnmarked((prev, field: SettingArgs[1], value: SettingArgs[2]) => {
                const next = formEdits.updateOverrides(prev, field, value);
                return prev._layout ? editLayout(prev, { ...prev._layout.build, advanced: next.overrides }) : next;
            }),
            applyResearch: editUnmarked((prev, researched: ConfigFormData) => {
                if (prev._layout === undefined || researched.research === undefined) return researched;
                const { profile, template, bonuses } = researched.research;
                return editLayout(prev, { ...prev._layout.build, research: { profile, template, bonuses } });
            }),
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

    // a build saved as its blueprint: every edit of it goes through here, and an edit of its rows counts for nothing
    const layout_state = config._layout;
    const layout_edits = useMemo(() => ({
        /** One edit, or several of `editInOneStep`, as one step. Gives the edit's own outcome: a refusal changes nothing. `joins`: as in `editLayout` */
        edit: (change: (build: LayoutBuild) => EditOutcome, joins?: string): EditOutcome | null => {
            let outcome: EditOutcome | null = null;
            replaceConfig(prev => {
                if (prev._layout === undefined) return prev;
                outcome = change(prev._layout.build);
                return outcome.kind === 'edited' ? editLayout(prev, outcome.build, joins) : prev;
            });
            return outcome;
        },
        undo: () => replaceConfig(undoLayout),
        redo: () => replaceConfig(redoLayout),
        readAgain,
    }), [replaceConfig, readAgain]);
    const layout = useMemo(() => layout_state === undefined ? null : {
        ...layout_edits, build: layout_state.build, read: layout_state.read,
        can_undo: layout_state.past.length > 0, can_redo: layout_state.future.length > 0,
    }, [layout_state, layout_edits]);

    const openEmptyLayout = useCallback((research: LayoutBuild['research']) => replaceConfig(emptyLayoutForm(research)), [replaceConfig]);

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

    return { ...build, ...edits, layout, exportable_layout: (unchecked ?? config)._layout?.build ?? null, replaceConfig, importConfig, openEmptyLayout, engine_config, exportable_config };
}
