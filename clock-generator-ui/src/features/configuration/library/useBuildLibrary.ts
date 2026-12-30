import type { ConfigFormData } from '@/utils/configForm/formData';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import type { ItemRef } from 'clock-generator/light';
import type { BuildSwitcher } from './BuildSwitcher';
import type { BuildLibraryDialogs } from './BuildLibraryDialogs';
import { useSharedBuildLink } from './useSharedBuildLink';
import { useAnnounce, useDismissMessage, useNotify } from '@/hooks/useMessages';
import type { BuildLibrary } from './libraryTypes';
import type { useUndo } from '@/hooks/useUndo';
import { configToFormData } from '@/utils/configForm/configMapping';
import { ANNOUNCEMENTS } from '@/utils/workflowAnnouncement';
import {
    buildFileName,
    buildTitles,
    CHANGED_ELSEWHERE_MESSAGE,
    cleanName,
    deletedBuildMessage,
    duplicatedAnnouncement,
    itemTitle,
    LOAD_OTHER_TAB_LABEL,
    LOADED_OTHER_TAB_MESSAGE,
    NEW_BUILD_ANNOUNCEMENT,
    NEW_BUILD_NOT_SAVED_MESSAGE,
    openedBuildAnnouncement,
    renameBuild,
    renamedAnnouncement,
    UNTITLED_BUILD,
    type BuildMeta,
} from '@/utils/buildLibrary';
import { sharedBuildSummary, sharedOpenedMessage, sharedPlaceNote, type SharedBuild } from '@/utils/shareLink';

type OfferUndoOptions = Parameters<ReturnType<typeof useUndo>['offerUndo']>[1];

/** The app owns and persists `library`; the callbacks retire the page's work for the build being left */
interface BuildLibraryShell {
    library: BuildLibrary;
    is_initialized: boolean;
    /** Whether the open build is as a fresh one, so that another can take its place */
    is_untouched: boolean;
    itemLabel: (id: string | ItemRef) => string;
    retireConversion: () => void;
    /** Before a build is checked for opening: an import that still waits would write into the build being left */
    stopImport: () => void;
    saveDeparture: () => void;
    cancelRestore: () => void;
    forgetBuild: (id: string) => void;
    withdrawUndo: () => void;
    afterReset: () => void;
    /** What a new build in the Layout view starts with */
    emptyLayout: () => ConfigFormData;
    offerUndoOfBuild: (message: string, options?: OfferUndoOptions) => ((suffix?: string) => void) | undefined;
    clearForBuildChange: (reason?: 'undo') => void;
    handleBuildReplaced: () => void;
    handleBuildSwitched: (message: string | ((restored: boolean) => void)) => void;
}

export type BuildLibraryControls = ReturnType<typeof useBuildLibrary>;

/** Your builds: the switcher, rename, delete with Undo, another tab's save and an opened share link */
export function useBuildLibrary({
    library, is_initialized, is_untouched, itemLabel, retireConversion, stopImport, saveDeparture,
    cancelRestore, forgetBuild, withdrawUndo, afterReset, emptyLayout, offerUndoOfBuild,
    clearForBuildChange, handleBuildReplaced, handleBuildSwitched,
}: BuildLibraryShell) {
    const announce = useAnnounce();
    const notify = useNotify();
    const dismiss = useDismissMessage();
    const titles = useMemo(() => buildTitles(library.builds, itemLabel), [library.builds, itemLabel]);
    /** The title a build has, or would have with `extra` in the list (one just made or renamed) */
    const titleOf = useCallback((id: string, extra?: BuildMeta) => {
        if (!extra) return titles.get(id) ?? UNTITLED_BUILD;
        const rows = [...library.builds.filter((build) => build.id !== extra.id), extra];
        return buildTitles(rows, itemLabel).get(id) ?? UNTITLED_BUILD;
    }, [titles, library.builds, itemLabel]);
    const current_title = titleOf(library.current_id);
    const switcher_builds = useMemo(() => [...library.builds]
        .sort((a, b) => b.openedAt - a.openedAt)
        .map((build) => ({
            id: build.id,
            title: titles.get(build.id) ?? UNTITLED_BUILD,
            secondary: build.name !== null && build.item !== null ? itemTitle(build.item, itemLabel) : null,
            // a saved build that is not read for its format: listed with Download and Remove, never opened
            refused: library.refused.get(build.id) ?? null,
        })), [library.builds, library.refused, titles, itemLabel]);
    // Download of a refused build: its saved text as it is, as a file named after it
    const handleDownloadRefused = useCallback((id: string) => {
        const refused = library.refused.get(id);
        if (!refused) return;
        const url = URL.createObjectURL(new Blob([refused.text], { type: 'application/json' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = buildFileName(titles.get(id) ?? UNTITLED_BUILD);
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }, [library.refused, titles]);
    const switcher_ref = useRef<HTMLButtonElement>(null);
    const focusSwitcher = useCallback(() => switcher_ref.current?.focus(), []);

    // opening another build ends any Undo offer (the form is replaced, as by an edit), and its clocks go
    const handleOpenBuild = useCallback(async (id: string) => {
        retireConversion();
        stopImport();
        saveDeparture();
        cancelRestore();
        if (await library.openBuild(id)) {
            withdrawUndo();
            handleBuildSwitched(openedBuildAnnouncement(titleOf(id)));
        }
    }, [retireConversion, stopImport, saveDeparture, cancelRestore, library, withdrawUndo, handleBuildSwitched, titleOf]);
    const handleNewBuild = useCallback(() => {
        saveDeparture();
        const added = library.newBuild();
        forgetBuild(added.id);
        withdrawUndo();
        handleBuildSwitched(NEW_BUILD_ANNOUNCEMENT);
        // blank: the intro card shows again, unless it was closed
        afterReset();
    }, [saveDeparture, forgetBuild, library, withdrawUndo, handleBuildSwitched, afterReset]);
    /** Opens a build in the Layout view beside the open one; false, and says why, when that one has to stay open */
    const openBeside = useCallback((form: ConfigFormData, name: string | null): boolean => {
        saveDeparture();
        const added = library.addSavedBuild(form, name);
        if (added === null) {
            notify({ severity: 'warning', text: NEW_BUILD_NOT_SAVED_MESSAGE });
            return false;
        }
        forgetBuild(added.id);
        withdrawUndo();
        handleBuildSwitched(NEW_BUILD_ANNOUNCEMENT);
        return true;
    }, [saveDeparture, library, notify, forgetBuild, withdrawUndo, handleBuildSwitched]);
    const handleNewLayout = useCallback(() => { openBeside(emptyLayout(), null); }, [openBeside, emptyLayout]);
    const handleDuplicateBuild = useCallback(() => {
        saveDeparture();
        const copy = library.duplicateBuild();
        forgetBuild(copy.id);
        withdrawUndo();
        handleBuildSwitched(duplicatedAnnouncement(titleOf(copy.id, copy)));
    }, [saveDeparture, forgetBuild, library, withdrawUndo, handleBuildSwitched, titleOf]);
    // a new dialog for each opening, so its field starts from the name
    const [renaming, setRenaming] = useState({ key: 0, open: false });
    const handleRenameBuild = useCallback(() => setRenaming((state) => ({ key: state.key + 1, open: true })), []);
    const closeRename = useCallback(() => setRenaming((state) => ({ ...state, open: false })), []);
    // the field starts from the name shown; left as the recipe's name, the build stays named after its recipe
    const automatic_name = library.current_meta.item === null ? UNTITLED_BUILD : itemTitle(library.current_meta.item, itemLabel);
    const handleRenameSave = useCallback((text: string) => {
        const typed = cleanName(text);
        const name = typed === automatic_name ? null : typed;
        const id = library.current_id;
        library.renameBuild(name);
        closeRename();
        const renamed = renameBuild({ version: 1, builds: [library.current_meta] }, id, name).builds[0];
        announce(renamedAnnouncement(titleOf(id, renamed)));
    }, [library, automatic_name, closeRename, announce, titleOf]);
    const restoreBuild = useCallback((snapshot: Parameters<BuildLibrary['restore']>[0]) => {
        clearForBuildChange('undo');
        library.restore(snapshot);
    }, [clearForBuildChange, library]);

    // Delete offers Undo, which brings the build back and opens it
    const handleDeleteBuild = useCallback(async () => {
        retireConversion();
        stopImport();
        saveDeparture();
        cancelRestore();
        const deleted = library.current_meta;
        // Only offer Undo and clear this build's results if the checked deletion is still current.
        let deleting: ReturnType<typeof library.deleteBuild> | null = null;
        deleting = library.deleteBuild(() => {
            offerUndoOfBuild(deletedBuildMessage(current_title), {
                revert: (form) => {
                    void deleting?.then(result => {
                        if (result) restoreBuild({ meta: deleted, form, remove_id: result.made_id ?? undefined });
                    });
                },
            });
            forgetBuild(deleted.id);
            clearForBuildChange();
        });
        await deleting;
    }, [retireConversion, stopImport, saveDeparture, cancelRestore, forgetBuild, library, current_title, offerUndoOfBuild, clearForBuildChange, restoreBuild]);

    // another tab saved this build: one warning per episode, whose action loads that tab's version (with Undo)
    const conflict_status = library.conflict.status;
    const { loadOtherTabVersion, closeConflict } = library;
    const conflict_message_ref = useRef<number | null>(null);
    useEffect(() => {
        if (conflict_status === 'raised' && conflict_message_ref.current === null) {
            conflict_message_ref.current = notify({
                severity: 'warning',
                duration_ms: null,
                text: CHANGED_ELSEWHERE_MESSAGE,
                action: {
                    label: LOAD_OTHER_TAB_LABEL,
                    onClick: () => {
                        stopImport();
                        loadOtherTabVersion(() => offerUndoOfBuild(LOADED_OTHER_TAB_MESSAGE)).then((loaded) => {
                            if (loaded) {
                                handleBuildReplaced();
                                // the message and its button are gone: focus goes to the switcher
                                focusSwitcher();
                            }
                        });
                    },
                },
                onClose: closeConflict,
            });
        } else if (conflict_status === 'none' && conflict_message_ref.current !== null) {
            // ended here (an edit, another build): the warning goes, as its action would now throw that away
            dismiss(conflict_message_ref.current);
            conflict_message_ref.current = null;
        }
    }, [conflict_status, notify, dismiss, loadOtherTabVersion, closeConflict, offerUndoOfBuild, handleBuildReplaced, focusSwitcher, stopImport]);

    // a share link: asked first, then added as a new build (or in the place of an empty one), with Undo
    const shared = useSharedBuildLink(is_initialized);
    // kept while the dialog closes, so its text does not go blank
    const [shared_shown, setSharedShown] = useState<SharedBuild | null>(null);
    if (shared.pending !== null && shared.pending !== shared_shown) {
        setSharedShown(shared.pending);
    }
    const shared_replaces_blank = is_untouched && library.current_meta.name === null;
    const sharedTitle = useCallback((build: SharedBuild) => build.name
        ?? (build.config.setpoint.item === null ? UNTITLED_BUILD : itemTitle(build.config.setpoint.item, itemLabel)), [itemLabel]);
    const handleOpenShared = useCallback(() => {
        const build = shared.accept();
        if (!build) return;
        saveDeparture();
        const previous = library.current_meta;
        const replace_id = shared_replaces_blank ? previous.id : undefined;
        // the build the link added, which its Undo takes out again (none when it took the empty build's place)
        const added: { id?: string } = {};
        const complete = offerUndoOfBuild(sharedOpenedMessage(sharedTitle(build)), {
            defer_announcement: true,
            revert: (form) => restoreBuild({ meta: previous, form, remove_id: replace_id === undefined ? added.id : undefined }),
        });
        added.id = library.addBuild(configToFormData(build.config), build.name, { replace_id }).id;
        forgetBuild(added.id);
        handleBuildSwitched((back) => complete?.(back ? ANNOUNCEMENTS.itsClocksBack : undefined));
    }, [saveDeparture, forgetBuild, shared, library, shared_replaces_blank, sharedTitle, offerUndoOfBuild, handleBuildSwitched, restoreBuild]);

    const switcher: ComponentProps<typeof BuildSwitcher> = {
        ref: switcher_ref,
        builds: switcher_builds,
        current_id: library.current_id,
        current_title,
        onOpen: handleOpenBuild,
        onNew: handleNewBuild,
        onNewLayout: handleNewLayout,
        onDuplicate: handleDuplicateBuild,
        onRename: handleRenameBuild,
        onDelete: handleDeleteBuild,
        onDownloadRefused: handleDownloadRefused,
        onRemoveRefused: library.removeRefused,
        read_only: !library.writable,
    };

    // the app adds Paste from Factorio, offered in place of a refused shared build
    const dialogs: Omit<ComponentProps<typeof BuildLibraryDialogs>, 'onPasteRefused'> = {
        rename: {
            key_value: renaming.key,
            open: renaming.open,
            initial_name: library.current_meta.name ?? automatic_name,
            onSave: handleRenameSave,
            onClose: closeRename,
        },
        shared: {
            open: shared.pending !== null,
            title: shared_shown ? sharedTitle(shared_shown) : '',
            summary: shared_shown ? sharedBuildSummary(shared_shown.config, itemLabel, { withItem: shared_shown.name !== null }) : '',
            place_note: sharedPlaceNote(shared_replaces_blank, current_title),
            onOpen: handleOpenShared,
            onCancel: shared.cancel,
        },
        refused: shared.refused,
        onCloseRefused: shared.closeRefused,
        onExited: focusSwitcher,
    };

    return { current_title, switcher, dialogs, openBeside };
}
