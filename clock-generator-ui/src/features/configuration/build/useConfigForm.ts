import { setAdvanced, withoutPastedBuild } from 'clock-generator/light';
import type { EditOutcome } from 'clock-generator/light';
import type { Config, LayoutBuild } from 'clock-generator/browser';
import { editedTo, editLayout, editLayoutSetpoint, redoLayout, undoLayout, type LayoutChange } from '@/utils/configForm/layoutForm';
import { formDataToConfig } from '@/utils/configForm/configMapping';
import { updateOverrides, updateSetpoint } from '@/utils/configForm/edits';
import { useCallback, useMemo, useRef } from 'react';
import type { ConfigFormData } from '@/utils/configForm/formData';
import type { BuildStorage } from './savedBuild';
import { useOpenBuild } from './useOpenBuild';

type SettingArgs = Parameters<typeof updateOverrides>;

/** What every edit of a layout build goes through, whatever part of the page makes it */
export interface LayoutEditStep {
    /** The edit itself, or another in its place */
    step: (change: LayoutChange) => LayoutChange;
    onRefused: (reason: string) => void;
}
type MakeEdit = (form: ConfigFormData, change: LayoutChange, joins?: string) => ConfigFormData | null;

export function useConfigForm(
    storage: BuildStorage,
    onBeginIncomingLoad?: () => () => void,
    emptyBuild?: () => ConfigFormData,
) {
    // Puts a build in place as it is, for Undo and a paste.
    const { setConfig: replaceConfig, readAgain, ...build } = useOpenBuild(storage, onBeginIncomingLoad, emptyBuild);
    const { config, unchecked } = build;
    const layout_step = useRef<LayoutEditStep | null>(null);
    /** Every edit of a layout build is made by `make`, which gives null for one that is refused */
    const editBuild = useCallback((edit: (prev: ConfigFormData, make: MakeEdit) => ConfigFormData): EditOutcome | null => {
        let outcome = null as EditOutcome | null;
        replaceConfig(prev => edit(prev, (form, change, joins) => {
            if (form._layout === undefined) return null;
            outcome = (layout_step.current?.step(change) ?? change)(form._layout.build);
            return outcome.kind === 'edited' ? editLayout(form, outcome.build, joins) : null;
        }));
        if (outcome?.kind === 'refused') layout_step.current?.onRefused(outcome.reason);
        return outcome;
    }, [replaceConfig]);
    const edits = useMemo(() => ({
        /** `joins` is for a build saved as its entities: edits with the same one are one step of its Undo */
        updateSetpoint: <Field extends keyof ConfigFormData['setpoint']>(field: Field, value: ConfigFormData['setpoint'][Field], joins?: string) => {
            editBuild((prev, make) => {
                const next = updateSetpoint(prev, field, value);
                return prev._layout ? editLayoutSetpoint(prev, next.setpoint, (form, change) => make(form, change, joins)) : next;
            });
        },
        updateOverrides: (field: SettingArgs[1], value: SettingArgs[2]) => {
            editBuild((prev, make) => {
                const next = updateOverrides(prev, field, value);
                return prev._layout ? make(prev, setAdvanced(next.overrides ?? {})) ?? prev : next;
            });
        },
    }), [editBuild]);

    // a build saved as its entities: every edit of it goes through here
    const layout_state = config._layout;
    const layout_edits = useMemo(() => ({
        /** One edit, or several of `editInOneStep`, as one step. Gives the edit's own outcome: a refusal changes nothing. `joins`: as in `editLayout` */
        edit: (change: LayoutChange, joins?: string): EditOutcome | null => editBuild((prev, make) => make(prev, change, joins) ?? prev),
        /** What each edit goes through from now on, those of the setpoint, the research and the Advanced settings too */
        passEditsThrough: (step: LayoutEditStep | null) => { layout_step.current = step; },
        /** The research that the build is read with. What the user typed over a value of it stays an override. */
        setResearch: (research: LayoutBuild['research']) => { editBuild((prev, make) => make(prev, build => editedTo({ ...build, research })) ?? prev); },
        undo: () => replaceConfig(undoLayout),
        redo: () => replaceConfig(redoLayout),
        readAgain,
    }), [replaceConfig, editBuild, readAgain]);
    const layout = useMemo(() => layout_state === undefined ? null : {
        ...layout_edits, build: layout_state.build, read: layout_state.read,
        can_undo: layout_state.past.length > 0, can_redo: layout_state.future.length > 0,
    }, [layout_state, layout_edits]);

    const saved_config = useMemo(() => formDataToConfig(config), [config]);
    // checks and clocks are of the build alone: the pasted blueprint kept with it goes into its files only
    const engine_config = useMemo(() => withoutPastedBuild(saved_config), [saved_config]);

    // Before validation, let the user export the saved build even if worker startup fails.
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

    return { ...build, ...edits, layout, exportable_layout: (unchecked ?? config)._layout?.build ?? null, replaceConfig, engine_config, exportable_config };
}
