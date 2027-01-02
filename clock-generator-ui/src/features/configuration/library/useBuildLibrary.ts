import type { BuildView } from '@/components/BuildPanel';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import type { ItemRef } from 'clock-generator/light';
import type { BuildSwitcher } from './BuildSwitcher';
import type { BuildLibraryDialogs } from './BuildLibraryDialogs';
import { useShareLink } from './useShareLink';
import { useAnnounce, useDismissMessage, useNotify } from '@/hooks/useMessages';
import type { BuildLibrary } from './libraryTypes';
import type { useUndo } from '@/hooks/useUndo';
import { ANNOUNCEMENTS } from '@/utils/workflowAnnouncement';
import {
    buildFileName,
    buildTitles,
    CHANGED_ELSEWHERE_UNCHECKED_MESSAGE,
    cleanName,
    DELETED_ELSEWHERE_MESSAGE,
    deletedBuildMessage,
    deletedHereMessage,
    duplicatedAnnouncement,
    itemTitle,
    LOAD_OTHER_TAB_LABEL,
    LOADED_OTHER_TAB_MESSAGE,
    NEW_BUILD_ANNOUNCEMENT,
    NEW_BUILD_NOT_SAVED_MESSAGE,
    NOT_PUT_BACK_MESSAGE,
    NOT_REMOVED_MESSAGE,
    NOTHING_TO_DOWNLOAD_MESSAGE,
    notSavingBannerMessage,
    ONLY_IN_UNDO_MESSAGE,
    openedBuildAnnouncement,
    putBackAnnouncement,
    putBackBesideMessage,
    REMOVED_BUILD_UNDO,
    removedBuildMessage,
    renameBuild,
    renamedAnnouncement,
    STORAGE_FULL_MESSAGE,
    UNSAVED_BUILD_STAYS_MESSAGE,
    UNTITLED_BUILD,
    type BuildMeta,
} from '@/utils/buildLibrary';
import { downloadText } from '@/utils/downloadText';

type OfferUndoOptions = Parameters<ReturnType<typeof useUndo>['offerUndo']>[1];

/** The app owns and persists `library`; the callbacks retire the page's work for the build being left */
interface BuildLibraryShell {
    library: BuildLibrary;
    is_initialized: boolean;
    itemLabel: (id: string | ItemRef) => string;
    retireConversion: () => void;
    /** Before a build is checked for opening: an import that still waits would write into the build being left */
    stopImport: () => void;
    saveDeparture: () => void;
    cancelRestore: () => void;
    forgetBuild: (id: string) => void;
    withdrawUndo: () => void;
    onNewBuild: () => void;
    offerUndoOfBuild: (message: string, options?: OfferUndoOptions) => ((suffix?: string) => void) | undefined;
    attachNoticeToUndo?: (text: string) => boolean;
    clearForBuildChange: () => void;
    isLayoutNow: () => boolean;
    handleBuildReplaced: (next_view?: BuildView) => void;
    handleBuildSwitched: (message: string | ((restored: boolean) => void)) => void;
}

export type BuildLibraryControls = ReturnType<typeof useBuildLibrary>;

/** Your builds: the switcher, rename, delete with Undo, another tab's save, and what a share link gets */
export function useBuildLibrary({
    library, is_initialized, itemLabel, retireConversion, stopImport, saveDeparture,
    cancelRestore, forgetBuild, withdrawUndo, onNewBuild, offerUndoOfBuild, attachNoticeToUndo,
    clearForBuildChange, isLayoutNow, handleBuildReplaced, handleBuildSwitched,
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
            // one that is not opened is listed with Download and Remove, or with Undo once it is removed
            refused: library.refused.get(build.id) ?? null,
        })), [library.builds, library.refused, titles, itemLabel]);
    // as it is saved at the press: a page of an earlier version can still be saving it, which changes nothing in the list
    const handleDownloadRefused = useCallback((id: string) => {
        const text = library.readSaved(id);
        if (text === null) notify({ severity: 'warning', text: NOTHING_TO_DOWNLOAD_MESSAGE });
        else downloadText(text, buildFileName(titleOf(id)));
    }, [library, notify, titleOf]);
    const switcher_ref = useRef<HTMLButtonElement>(null);
    const removal_message_ref = useRef<{ row_id: string; message_id: number } | null>(null);
    const banner_message_ref = useRef<number | null>(null);
    const refuseUnsaved = useCallback(() => {
        const unsaved = library.unsavedReason();
        if (unsaved === null) return false;
        library.noteNotSaving(unsaved);
        banner_message_ref.current = notify({ severity: 'warning', duration_ms: null, text: notSavingBannerMessage(unsaved) });
        return true;
    }, [library, notify]);
    const handleUndoRemoved = useCallback((row_id: string, title = titleOf(row_id)) => {
        const back = library.putBackRefused(row_id);
        if (back === 'gone') return;
        if (back === 'failed') {
            const unsaved = library.unsavedReason();
            if (unsaved !== null) {
                library.noteNotSaving(unsaved);
                banner_message_ref.current = notify({
                    severity: 'error',
                    text: `${NOT_PUT_BACK_MESSAGE} ${notSavingBannerMessage(unsaved)}`,
                });
            } else {
                notify({ severity: 'error', text: NOT_PUT_BACK_MESSAGE });
            }
            return;
        }
        // the message after Remove offers the same Undo, which is done
        if (removal_message_ref.current?.row_id === row_id) dismiss(removal_message_ref.current.message_id);
        if (back.beside) notify({ severity: 'info', text: putBackBesideMessage(buildTitles(back.builds, itemLabel).get(back.meta.id) ?? title) });
        else announce(putBackAnnouncement(title));
    }, [library, notify, dismiss, announce, titleOf, itemLabel]);
    // the removed build's row in the list has the way back: the message is at hand, and any other may replace it
    const handleRemoveRefused = useCallback((id: string) => {
        if (refuseUnsaved()) return;
        const title = titleOf(id);
        const row_id = library.removeRefused(id);
        if (row_id === null) {
            notify({ severity: 'warning', text: NOT_REMOVED_MESSAGE });
            return;
        }
        const message_id = notify({
            severity: 'info', duration_ms: null, text: removedBuildMessage(title),
            action: { label: REMOVED_BUILD_UNDO, onClick: () => handleUndoRemoved(row_id, title) },
            returnFocus: () => switcher_ref.current,
        });
        removal_message_ref.current = { row_id, message_id };
    }, [refuseUnsaved, library, notify, titleOf, handleUndoRemoved]);
    const focusSwitcher = useCallback(() => switcher_ref.current?.focus(), []);

    // Single effect showing the one status banner derived from the whole sync state (storage full > conflict > deleted).
    const { banner, conflict_check_failed, loadOtherTabVersion, closeConflict, isEditHeld } = library;
    const banner_kind = banner.kind;
    const banner_reason = banner.kind === 'not-saving' ? banner.reason : null;
    const banner_text = banner.kind === 'conflict' ? banner.text : null;
    const banner_stored_text = banner.kind === 'conflict' ? banner.stored_text : null;
    const told_not_saving_ref = useRef(false);
    useEffect(() => {
        if (!is_initialized || told_not_saving_ref.current || banner_kind !== 'not-saving' || banner_reason === null) return;
        told_not_saving_ref.current = true;
        const text = notSavingBannerMessage(banner_reason);
        if (attachNoticeToUndo?.(text)) return;
        banner_message_ref.current = notify({ severity: 'warning', duration_ms: null, text });
    }, [is_initialized, banner_kind, banner_reason, attachNoticeToUndo, notify]);
    const showConflictBanner = useCallback((text: string) => {
        const holder: { id: number | null } = { id: null };
        const id = notify({
            severity: 'warning',
            duration_ms: null,
            text,
            action: {
                label: LOAD_OTHER_TAB_LABEL,
                onClick: () => {
                    stopImport();
                    let was_layout = false;
                    loadOtherTabVersion(() => {
                        was_layout = isLayoutNow();
                        offerUndoOfBuild(LOADED_OTHER_TAB_MESSAGE);
                    }).then((loaded) => {
                        if (loaded) {
                            const now_layout = isLayoutNow();
                            handleBuildReplaced(now_layout === was_layout ? undefined : now_layout ? 'layout' : 'list');
                            focusSwitcher();
                        }
                    });
                },
            },
            onClose: () => {
                // Ignore close callbacks fired when replacing an older conflict banner with a newer banner.
                if (holder.id !== null && banner_message_ref.current === holder.id) {
                    banner_message_ref.current = null;
                    closeConflict();
                }
            },
        });
        holder.id = id;
        banner_message_ref.current = id;
    }, [notify, loadOtherTabVersion, closeConflict, offerUndoOfBuild, isLayoutNow, handleBuildReplaced, focusSwitcher, stopImport]);
    const warnBlockedSwitch = useCallback((text: string) => {
        if (library.conflict.status !== 'none') showConflictBanner(text);
        else notify({ severity: 'warning', text });
    }, [library.conflict.status, showConflictBanner, notify]);
    useEffect(() => {
        if (banner_kind === 'not-saving') return;
        if (banner_kind === 'storage-full') {
            banner_message_ref.current = notify({ severity: 'warning', text: STORAGE_FULL_MESSAGE });
        } else if (banner_kind === 'conflict' && banner_text !== null) {
            showConflictBanner(banner_text);
        } else if (banner_kind === 'deleted') {
            banner_message_ref.current = notify({ severity: 'warning', text: DELETED_ELSEWHERE_MESSAGE });
        } else if (banner_message_ref.current !== null) {
            const id = banner_message_ref.current;
            banner_message_ref.current = null;
            dismiss(id);
        }
    }, [banner_kind, banner_text, banner_stored_text, notify, showConflictBanner, dismiss]);
    // Each edit that is not saved after its check fails is told, when no conflict warning is on the page at that moment.
    const last_failed_check_ref = useRef(conflict_check_failed);
    useEffect(() => {
        if (conflict_check_failed === last_failed_check_ref.current) return;
        last_failed_check_ref.current = conflict_check_failed;
        if (banner_kind === 'conflict' && banner_message_ref.current === null) {
            showConflictBanner(CHANGED_ELSEWHERE_UNCHECKED_MESSAGE);
        }
    }, [conflict_check_failed, banner_kind, showConflictBanner]);

    const restoreBuild = useCallback((snapshot: Parameters<BuildLibrary['restore']>[0]) => {
        library.restore(snapshot);
    }, [library]);

    // opening another build ends any Undo offer (or offers Undo when no-save mode would lose unsaved work), and its clocks go
    const handleOpenBuild = useCallback(async (id: string) => {
        if (isEditHeld()) {
            warnBlockedSwitch(UNSAVED_BUILD_STAYS_MESSAGE);
            return;
        }
        retireConversion();
        stopImport();
        saveDeparture();
        cancelRestore();
        const previous = library.current_meta;
        let complete: ((suffix?: string) => void) | undefined;
        const opened = await library.openBuild(id, () => {
            if (!library.hasUnsavedBuild()) return;
            complete = offerUndoOfBuild(`${openedBuildAnnouncement(titleOf(id))} ${ONLY_IN_UNDO_MESSAGE}`, {
                defer_announcement: true,
                revert: (before) => restoreBuild({ meta: previous, form: before }),
            });
        });
        if (opened) {
            if (complete) {
                handleBuildSwitched((back) => complete?.(back ? ANNOUNCEMENTS.itsClocksBack : undefined));
            } else {
                withdrawUndo();
                handleBuildSwitched(openedBuildAnnouncement(titleOf(id)));
            }
        }
    }, [isEditHeld, warnBlockedSwitch, retireConversion, stopImport, saveDeparture, cancelRestore, library, offerUndoOfBuild, titleOf, restoreBuild, withdrawUndo, handleBuildSwitched]);
    /** Opens a build in the Layout view beside the open one; null, and says why, when that one has to stay open */
    const openBeside = useCallback((form: ConfigFormData, name: string | null): { previous_stays: boolean } | null => {
        if (isEditHeld()) {
            warnBlockedSwitch(UNSAVED_BUILD_STAYS_MESSAGE);
            return null;
        }
        saveDeparture();
        const added = library.addSavedBuild(form, name);
        if (added === null) {
            warnBlockedSwitch(NEW_BUILD_NOT_SAVED_MESSAGE);
            return null;
        }
        forgetBuild(added.meta.id);
        withdrawUndo();
        handleBuildSwitched(NEW_BUILD_ANNOUNCEMENT);
        return { previous_stays: added.previous_stays };
    }, [isEditHeld, saveDeparture, library, warnBlockedSwitch, forgetBuild, withdrawUndo, handleBuildSwitched]);
    const handleDuplicateBuild = useCallback(() => {
        if (refuseUnsaved()) return;
        if (isEditHeld()) {
            warnBlockedSwitch(UNSAVED_BUILD_STAYS_MESSAGE);
            return;
        }
        saveDeparture();
        const copy = library.duplicateBuild();
        forgetBuild(copy.id);
        withdrawUndo();
        handleBuildSwitched(duplicatedAnnouncement(titleOf(copy.id, copy)));
    }, [refuseUnsaved, isEditHeld, warnBlockedSwitch, saveDeparture, forgetBuild, library, withdrawUndo, handleBuildSwitched, titleOf]);
    // a new dialog for each opening, so its field starts from the name
    const [renaming, setRenaming] = useState({ key: 0, open: false });
    const handleRenameBuild = useCallback(() => setRenaming((state) => ({ key: state.key + 1, open: true })), []);
    const closeRename = useCallback(() => setRenaming((state) => ({ ...state, open: false })), []);
    // the field starts from the name shown; left as the recipe's name, the build stays named after its recipe
    const automatic_name = library.current_meta.item === null ? UNTITLED_BUILD : itemTitle(library.current_meta.item, itemLabel);
    const handleRenameSave = useCallback((text: string) => {
        if (refuseUnsaved()) {
            closeRename();
            return;
        }
        const typed = cleanName(text);
        const name = typed === automatic_name ? null : typed;
        const id = library.current_id;
        const saved = library.renameBuild(name);
        closeRename();
        if (!saved) return;
        const renamed = renameBuild({ version: 1, builds: [library.current_meta] }, id, name).builds[0];
        announce(renamedAnnouncement(titleOf(id, renamed)));
    }, [refuseUnsaved, library, automatic_name, closeRename, announce, titleOf]);

    // Delete offers Undo, which brings the build back and opens it
    const handleDeleteBuild = useCallback(async () => {
        if (refuseUnsaved()) return;
        retireConversion();
        stopImport();
        saveDeparture();
        cancelRestore();
        const deleted = library.current_meta;
        // Only offer Undo and clear this build's results if the checked deletion is still current.
        let deleting: ReturnType<typeof library.deleteBuild> | null = null;
        deleting = library.deleteBuild((other_stays) => {
            offerUndoOfBuild(other_stays ? deletedHereMessage(current_title) : deletedBuildMessage(current_title), {
                revert: (form) => {
                    void deleting?.then(result => {
                        if (result) restoreBuild({ meta: deleted, form, remove_id: result.made_id ?? undefined, last_text: result.last_text });
                    });
                },
            });
            forgetBuild(deleted.id);
            clearForBuildChange();
        });
        await deleting;
    }, [refuseUnsaved, retireConversion, stopImport, saveDeparture, cancelRestore, forgetBuild, library, current_title, offerUndoOfBuild, clearForBuildChange, restoreBuild]);

    const link = useShareLink(is_initialized);

    const switcher: ComponentProps<typeof BuildSwitcher> = {
        ref: switcher_ref,
        builds: switcher_builds,
        current_id: library.current_id,
        current_title,
        onOpen: handleOpenBuild,
        onNew: onNewBuild,
        onDuplicate: handleDuplicateBuild,
        onRename: handleRenameBuild,
        onDelete: handleDeleteBuild,
        onDownloadRefused: handleDownloadRefused,
        onRemoveRefused: handleRemoveRefused,
        onUndoRemoved: handleUndoRemoved,
        read_only: library.unsaved_reason !== null,
    };

    // the app adds Paste from Factorio, offered in place of a share link's build
    const dialogs: Omit<ComponentProps<typeof BuildLibraryDialogs>, 'onPasteRefused'> = {
        rename: {
            key_value: renaming.key,
            open: renaming.open,
            initial_name: library.current_meta.name ?? automatic_name,
            onSave: handleRenameSave,
            onClose: closeRename,
        },
        refused: link.refused,
        onCloseRefused: link.close,
        onExited: focusSwitcher,
    };

    return { current_title, switcher, dialogs, openBeside };
}
