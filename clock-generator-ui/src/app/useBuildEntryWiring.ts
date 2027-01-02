import { useCallback, useEffect, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { flushSync } from 'react-dom';
import type { ItemRef } from 'clock-generator/light';
import type { BuildView } from '@/components/BuildPanel';
import { useBuildLibrary } from '@/features/configuration';
import { isUntouchedForm, isUntouchedLayout } from '@/features/configuration/build/savedBuild';
import type { BuildEntryHandle, IncomingBuild } from '@/features/import';
import { useNotify } from '@/hooks/useMessages';
import { useUndo } from '@/hooks/useUndo';
import { NEW_BUILD_NOT_SAVED_MESSAGE, notKeptMessage, openedBesideMessage } from '@/utils/buildLibrary';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { NO_ROWS_KEY } from '@/utils/configForm/layoutForm';
import { focusAfterIntro } from '@/utils/introCard';
import { UNDO_EMPTY_LAYOUT_MESSAGE } from '@/utils/undoSnapshot';
import { watchUnfinishedText } from '@/utils/unfinishedText';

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
    buildByHand?: (build_id: string) => void;
    closeIntro?: () => void;
    showLayoutView?: () => void;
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
    getActiveProfileRevision?: () => number;
}

type IncomingEntry = IncomingBuild & { prefer_beside?: boolean };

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
    buildByHand = noop,
    closeIntro = noop,
    showLayoutView = noop,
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
    getActiveProfileRevision,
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
    const { offerUndo, withdrawUndo, attachNotice, registerEditor, isEditing } = useUndo(
        config,
        replaceConfig,
        is_config_loaded,
        library.current_id,
        retirePendingEntry,
    );

    // a build that is still being read is not known yet, so it is not one to write over; renamed or non-empty builds stay
    const isUntouchedNow = useCallback(
        () => is_config_loaded && library.current_meta.name === null && blank_build && (!is_layout
            ? isUntouchedForm(config)
            : isUntouchedLayout(config, emptyLayout())),
        [is_config_loaded, library.current_meta.name, blank_build, is_layout, config, emptyLayout],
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
    // one file, example or paste is on its way at a time: the next one ends the watch before
    const unfinished_ref = useRef<ReturnType<typeof watchUnfinishedText> | null>(null);
    useEffect(() => () => unfinished_ref.current?.end(), []);
    const watchEdits = useCallback(() => {
        unfinished_ref.current?.end();
        const unfinished = unfinished_ref.current = watchUnfinishedText();
        const { build_id, revision, form, name } = captureBuildMutation();
        const profile_revision = getActiveProfileRevision?.() ?? 0;
        return {
            is_layout: form._layout !== undefined,
            wasEdited: () => {
                // what an open editor or a field still holds is in no revision yet
                if (isEditing() || unfinished.isThere()) return true;
                if ((getActiveProfileRevision?.() ?? 0) !== profile_revision) return true;
                const now = captureBuildMutation();
                return now.build_id !== build_id || now.revision !== revision || now.name !== name;
            },
            end: unfinished.end,
        };
    }, [captureBuildMutation, isEditing, getActiveProfileRevision]);

    // the same for a switch to another build, which says `message` once it is known whether its clocks come back
    const handleBuildSwitched = useCallback((message: string | ((restored: boolean) => void)) => {
        onSwitchMessage?.(message);
        clearForBuildChange();
    }, [onSwitchMessage, clearForBuildChange]);

    /** A build file, example or paste that is still on its way ends, as when a run is started after it */
    const stopImport = useCallback(() => build_entry_ref.current?.stopImport(), []);
    const retireCurrentConversion = useCallback(() => retire_conversion_ref.current(), []);
    const handle_new_ref = useRef<() => void>(noop);
    const onNewBuild = useCallback(() => handle_new_ref.current(), []);
    const isLayoutNow = useCallback(() => captureBuildMutation().form._layout !== undefined, [captureBuildMutation]);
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
        onNewBuild,
        offerUndoOfBuild,
        attachNoticeToUndo: attachNotice,
        clearForBuildChange,
        isLayoutNow,
        handleBuildReplaced,
        handleBuildSwitched,
    });
    const { openBeside } = builds;

    const handleEntryStart = useCallback(() => {
        retireLoad();
        retire_pending_conversion_ref.current();
    }, [retireLoad]);

    // Source of truth: where this page cannot save at all (blocked storage or a list written by a newer site), there is
    // no "beside": every incoming build and New build takes the open build's place with Undo. Otherwise, another tab's
    // newer save, New build, or a touched build meeting a Layout build opens beside; the rest take its place with Undo.
    const openIncomingBuild = useCallback((incoming: IncomingEntry): boolean => {
        const unsaved = library.unsavedReason();
        const untouched = isUntouchedNow();
        if (unsaved !== null) {
            // this replacement message carries the not-saving notice, so the save effect must not replace it and withdraw Undo
            library.noteNotSaving(unsaved);
        } else {
            const openItBeside = () => {
                const opened = openBeside(incoming.form, incoming.name);
                if (opened === null) return false;
                closeIntro();
                notify({ severity: 'info', text: openedBesideMessage(opened.previous_stays, incoming.details) });
                return true;
            };
            if (incoming.prefer_beside || library.hasOtherTabChange() || (!untouched && (is_layout || incoming.kind === 'layout'))) return openItBeside();
            const kept = incoming.must_be_saved ? library.saveInPlace(incoming.form) : 'saved';
            if (kept === 'newer') return openItBeside();
            if (kept === 'failed') {
                notify({ severity: 'warning', text: NEW_BUILD_NOT_SAVED_MESSAGE });
                return false;
            }
        }
        const { name: name_before } = library.current_meta;
        const sets_name = unsaved !== null || incoming.name !== null;
        const renames = sets_name && incoming.name !== name_before;
        const next_view: BuildView | undefined = incoming.kind === 'layout' ? 'layout' : is_layout ? 'list' : undefined;
        offerUndoOfBuild([
            incoming.message,
            incoming.details,
            unsaved !== null && notKeptMessage(unsaved, !untouched || library.hasUnsavedBuild()),
        ].filter(Boolean).join(' '), {
            revert: before => {
                if (renames) library.renameBuild(name_before);
                replaceConfig(before);
            },
        });
        if (incoming.apply) incoming.apply();
        else replaceConfig(incoming.form);
        if (renames) library.renameBuild(incoming.name);
        closeIntro();
        handleBuildReplaced(next_view);
        return true;
    }, [isUntouchedNow, is_layout, openBeside, closeIntro, notify, library, offerUndoOfBuild, replaceConfig, handleBuildReplaced]);

    const handleNewBuild = useCallback(() => {
        if (openIncomingBuild({ kind: 'layout', form: emptyLayout(), name: null, message: UNDO_EMPTY_LAYOUT_MESSAGE, prefer_beside: true })) {
            buildByHand(captureBuildMutation().build_id);
        }
    }, [openIncomingBuild, emptyLayout, buildByHand, captureBuildMutation]);
    useLayoutEffect(() => {
        handle_new_ref.current = handleNewBuild;
    }, [handleNewBuild]);

    const handleBuildByHand = useCallback(() => {
        if (config._layout !== undefined && config._layout.build.entities.length === 0
            && (library.unsavedReason() !== null || !library.hasOtherTabChange())) {
            flushSync(() => {
                if (config_view !== 'layout') showLayoutView();
                buildByHand(captureBuildMutation().build_id);
            });
            focusAfterIntro();
            return;
        }
        let opened = false;
        flushSync(() => {
            opened = openIncomingBuild({ kind: 'layout', form: emptyLayout(), name: null, message: UNDO_EMPTY_LAYOUT_MESSAGE });
            if (opened) buildByHand(captureBuildMutation().build_id);
        });
        if (opened) focusAfterIntro();
    }, [config._layout, library, config_view, showLayoutView, buildByHand, captureBuildMutation, openIncomingBuild, emptyLayout]);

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
        stopImport,
        handleEntryStart,
        openIncomingBuild,
        handleBuildByHand,
    };
}
