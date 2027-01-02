import { useCallback, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import type { ItemRef } from 'clock-generator/light';
import type { BuildView } from '@/components/BuildPanel';
import { useBuildLibrary } from '@/features/configuration';
import { isEmptyLayout, isUntouchedForm } from '@/features/configuration/build/savedBuild';
import type { BuildEntryHandle, IncomingBuild } from '@/features/import';
import { useNotify } from '@/hooks/useMessages';
import { useUndo } from '@/hooks/useUndo';
import { openedBesideMessage } from '@/utils/buildLibrary';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { NO_ROWS_KEY } from '@/utils/configForm/layoutForm';
import { UNDO_EMPTY_LAYOUT_MESSAGE } from '@/utils/undoSnapshot';

type BuildLibrary = Parameters<typeof useBuildLibrary>[0]['library'];

export interface BuildEntryWiringOptions {
    config: ConfigFormData;
    is_layout: boolean;
    blank_build: boolean;
    is_config_loaded: boolean;
    is_initialized: boolean;
    library: BuildLibrary;
    replaceConfig: Dispatch<SetStateAction<ConfigFormData>>;
    captureBuildMutation: () => { build_id: string; revision: number; form: ConfigFormData; name: string | null };
    emptyLayout: () => ConfigFormData;
    itemLabel: (id: string | ItemRef) => string;
    config_view?: BuildView;
    closeIntro?: () => void;
    cancelRestore?: () => void;
    saveDeparture?: () => void;
    forgetBuild?: (id: string) => void;
    resetForReplacement?: (next_view?: BuildView) => void;
    discardDroppedResults?: () => void;
    getSourceKey?: () => string;
    onBuildCleared?: (reason: 'undo' | { form_key?: string }) => void;
    onSwitchMessage?: (message: string | ((restored: boolean) => void)) => void;
    retireConversion?: () => void;
    retirePendingConversion?: () => void;
}

const noop = () => {};

/**
 * Shared build-entry and library wiring used by both `App` and owner-level tests:
 * undo, incoming-load retirement at user presses, build replacement/switch cleanup,
 * `useBuildLibrary`, and deciding whether an incoming build replaces in place or opens beside.
 */
export function useBuildEntryWiring({
    config,
    is_layout,
    blank_build,
    is_config_loaded,
    is_initialized,
    library,
    replaceConfig,
    captureBuildMutation,
    emptyLayout,
    itemLabel,
    config_view,
    closeIntro = noop,
    cancelRestore = noop,
    saveDeparture = noop,
    forgetBuild = noop,
    resetForReplacement = noop,
    discardDroppedResults,
    getSourceKey,
    onBuildCleared,
    onSwitchMessage,
    retireConversion = noop,
    retirePendingConversion = noop,
}: BuildEntryWiringOptions) {
    const notify = useNotify();
    const { retireLoad } = library;
    const build_entry_ref = useRef<BuildEntryHandle>(null);
    const retire_conversion_ref = useRef(retireConversion);
    const retire_pending_conversion_ref = useRef(retirePendingConversion);
    useLayoutEffect(() => {
        retire_conversion_ref.current = retireConversion;
        retire_pending_conversion_ref.current = retirePendingConversion;
    }, [retireConversion, retirePendingConversion]);
    const replaced_key_ref = useRef<string | null>(null);

    const retirePendingEntry = useCallback(() => {
        retireLoad();
        build_entry_ref.current?.retireEntry();
    }, [retireLoad]);
    const { offerUndo, withdrawUndo, registerEditor, isEditing } = useUndo(
        config,
        replaceConfig,
        is_config_loaded,
        library.current_id,
        retirePendingEntry,
    );

    // a build that is still being read is not known yet, so it is not one to write over; renamed or non-empty builds stay
    const isUntouchedNow = useCallback(
        () => is_config_loaded && library.current_meta.name === null && (!is_layout
            ? blank_build && isUntouchedForm(config)
            : isEmptyLayout(config)),
        [is_config_loaded, library.current_meta.name, is_layout, blank_build, config],
    );
    const is_untouched = isUntouchedNow();

    const clearForBuildChange = useCallback((reason?: 'undo') => {
        cancelRestore();
        retire_conversion_ref.current();
        build_entry_ref.current?.retireEntry();
        const form_key = replaced_key_ref.current ?? undefined;
        replaced_key_ref.current = null;
        onBuildCleared?.(reason ?? { form_key });
    }, [cancelRestore, onBuildCleared]);

    const offerUndoOfBuild = useCallback((message: string, options?: Parameters<typeof offerUndo>[1], source_key?: string) => {
        const key = source_key ?? getSourceKey?.() ?? NO_ROWS_KEY;
        replaced_key_ref.current = key === NO_ROWS_KEY ? null : key;
        const view_before = config_view;
        return offerUndo(message, {
            ...options,
            revert: options?.revert ?? (before => replaceConfig(before)),
            onUndo: () => {
                resetForReplacement(view_before);
                clearForBuildChange('undo');
            },
            onExpire: discardDroppedResults,
        });
    }, [offerUndo, getSourceKey, clearForBuildChange, discardDroppedResults, replaceConfig, resetForReplacement, config_view]);

    const handleBuildReplaced = useCallback((next_view?: BuildView) => {
        resetForReplacement(next_view);
        clearForBuildChange();
    }, [resetForReplacement, clearForBuildChange]);

    // whether the build was edited or renamed since; a file that is still being read does not go over such an edit
    const watchEdits = useCallback(() => {
        const { build_id, revision, form, name } = captureBuildMutation();
        return {
            is_layout: form._layout !== undefined,
            wasEdited: () => {
                // a dialog that edits an entity has a draft that is in no revision yet
                if (isEditing()) return true;
                const now = captureBuildMutation();
                return now.build_id !== build_id || now.revision !== revision || now.name !== name;
            },
        };
    }, [captureBuildMutation, isEditing]);

    // the same for a switch to another build, which says `message` once it is known whether its clocks come back
    const handleBuildSwitched = useCallback((message: string | ((restored: boolean) => void)) => {
        onSwitchMessage?.(message);
        clearForBuildChange();
    }, [onSwitchMessage, clearForBuildChange]);

    const stopImport = useCallback(() => build_entry_ref.current?.stopImport(), []);
    const retireCurrentConversion = useCallback(() => retire_conversion_ref.current(), []);
    const builds = useBuildLibrary({
        library,
        is_initialized,
        is_untouched,
        itemLabel,
        retireConversion: retireCurrentConversion,
        stopImport,
        saveDeparture,
        cancelRestore,
        forgetBuild,
        withdrawUndo,
        emptyLayout,
        closeIntro,
        offerUndoOfBuild,
        clearForBuildChange,
        handleBuildReplaced,
        handleBuildSwitched,
    });
    const { openBeside } = builds;

    const handleEntryStart = useCallback(() => {
        retireLoad();
        retire_pending_conversion_ref.current();
    }, [retireLoad]);

    // One rule: if another tab saved newer text under this id, or a touched build meets a Layout build (open or incoming),
    // the incoming build opens beside it with its own id; otherwise it takes its place with Undo.
    const openIncomingBuild = useCallback((incoming: IncomingBuild): boolean => {
        const said = [incoming.details, incoming.notice].filter(Boolean).join(' ');
        if (library.hasOtherTabChange() || (!isUntouchedNow() && (is_layout || incoming.kind === 'layout'))) {
            const opened = openBeside(incoming.form, incoming.name);
            if (opened === null) return false;
            notify({ severity: incoming.notice ? 'warning' : 'info', text: openedBesideMessage(opened.previous_stays, said) });
            return true;
        }
        const { name: name_before } = library.current_meta;
        const renames = incoming.name !== null && incoming.name !== name_before;
        const next_view: BuildView | undefined = incoming.kind === 'layout' ? 'layout' : is_layout ? 'list' : undefined;
        offerUndoOfBuild(said ? `${incoming.message} ${said}` : incoming.message, {
            revert: before => {
                incoming.onUndo?.();
                if (renames) library.renameBuild(name_before);
                replaceConfig(before);
            },
        });
        if (incoming.apply) incoming.apply();
        else replaceConfig(incoming.form);
        if (incoming.name !== null) library.renameBuild(incoming.name);
        handleBuildReplaced(next_view);
        return true;
    }, [isUntouchedNow, is_layout, openBeside, notify, library, offerUndoOfBuild, replaceConfig, handleBuildReplaced]);

    const handleBuildInLayout = useCallback(() => {
        if (is_layout && isUntouchedNow() && !library.hasOtherTabChange()) {
            closeIntro();
            return;
        }
        if (openIncomingBuild({ kind: 'layout', form: emptyLayout(), name: null, message: UNDO_EMPTY_LAYOUT_MESSAGE })) closeIntro();
    }, [is_layout, isUntouchedNow, library, openIncomingBuild, emptyLayout, closeIntro]);

    return {
        build_entry_ref,
        builds,
        offerUndo,
        withdrawUndo,
        registerEditor,
        isEditing,
        clearForBuildChange,
        offerUndoOfBuild,
        handleBuildReplaced,
        handleBuildSwitched,
        watchEdits,
        handleEntryStart,
        openIncomingBuild,
        handleBuildInLayout,
    };
}
