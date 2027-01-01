import type { ConfigFormData } from '@/utils/configForm/formData';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import type { ItemRef } from 'clock-generator/light';
import type { BuildSwitcher } from './BuildSwitcher';
import type { BuildLibraryDialogs } from './BuildLibraryDialogs';
import { useSharedBuildLink } from './useSharedBuildLink';
import { useAnnounce, useDismissMessage, useNotify } from '@/hooks/useMessages';
import { useIncomingLoadSlot } from '@/hooks/useIncomingBuildLoad';
import type { BuildLibrary } from './libraryTypes';
import type { useUndo } from '@/hooks/useUndo';
import { configToFormData } from '@/utils/configForm/configMapping';
import { ANNOUNCEMENTS } from '@/utils/workflowAnnouncement';
import {
    buildFileName,
    buildTitles,
    cleanName,
    DELETED_ELSEWHERE_MESSAGE,
    deletedBuildMessage,
    duplicatedAnnouncement,
    itemTitle,
    LOAD_OTHER_TAB_LABEL,
    LOADED_OTHER_TAB_MESSAGE,
    NEW_BUILD_ANNOUNCEMENT,
    NEW_BUILD_NOT_SAVED_MESSAGE,
    OPENED_BESIDE_MESSAGE,
    openedBuildAnnouncement,
    renameBuild,
    renamedAnnouncement,
    STORAGE_FULL_MESSAGE,
    UNSAVED_BUILD_STAYS_MESSAGE,
    UNTITLED_BUILD,
    type BuildMeta,
} from '@/utils/buildLibrary';
import { downloadText } from '@/utils/downloadText';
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
    /** Marks an asynchronous build switch/delete/reload in the shared incoming-load state; returns an idempotent release handle. */
    beginIncomingLoad?: () => () => void;
    /** Current open form reference, so an edit superseding an in-flight saved-build read releases its loading slot immediately. */
    current_form?: ConfigFormData;
    saveDeparture: () => void;
    cancelRestore: () => void;
    forgetBuild: (id: string) => void;
    withdrawUndo: () => void;
    emptyLayout: () => ConfigFormData;
    closeIntro: () => void;
    offerUndoOfBuild: (message: string, options?: OfferUndoOptions) => ((suffix?: string) => void) | undefined;
    clearForBuildChange: () => void;
    handleBuildReplaced: () => void;
    handleBuildSwitched: (message: string | ((restored: boolean) => void)) => void;
}

export type BuildLibraryControls = ReturnType<typeof useBuildLibrary>;

/** Your builds: the switcher, rename, delete with Undo, another tab's save and an opened share link */
export function useBuildLibrary({
    library, is_initialized, is_untouched, itemLabel, retireConversion, stopImport, beginIncomingLoad, current_form, saveDeparture,
    cancelRestore, forgetBuild, withdrawUndo, emptyLayout, closeIntro, offerUndoOfBuild,
    clearForBuildChange, handleBuildReplaced, handleBuildSwitched,
}: BuildLibraryShell) {
    const announce = useAnnounce();
    const notify = useNotify();
    const dismiss = useDismissMessage();
    const library_load = useIncomingLoadSlot(beginIncomingLoad);
    const current_owner_ref = useRef({ id: library.current_id, form: current_form });
    useEffect(() => { current_owner_ref.current = { id: library.current_id, form: current_form }; }, [library.current_id, current_form]);
    const load_owner_ref = useRef<{ id: string; form: ConfigFormData | undefined } | null>(null);
    const startLibraryLoad = useCallback(() => {
        const owner = { ...current_owner_ref.current };
        load_owner_ref.current = owner;
        const release = library_load.start();
        return () => {
            if (load_owner_ref.current === owner) load_owner_ref.current = null;
            release();
        };
    }, [library_load]);
    const retireLibraryLoad = useCallback(() => {
        load_owner_ref.current = null;
        library_load.release();
    }, [library_load]);
    // Any build switch or edit to the open build supersedes an in-flight saved-build read in `useOpenBuild`.
    useEffect(() => {
        const owner = load_owner_ref.current;
        if (owner !== null && (owner.id !== library.current_id || owner.form !== current_form)) {
            retireLibraryLoad();
        }
    }, [library.current_id, current_form, retireLibraryLoad]);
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
        downloadText(refused.text, buildFileName(titles.get(id) ?? UNTITLED_BUILD));
    }, [library.refused, titles]);
    const switcher_ref = useRef<HTMLButtonElement>(null);
    const focusSwitcher = useCallback(() => switcher_ref.current?.focus(), []);

    // Single effect showing the one status banner derived from the whole sync state (storage full > conflict > deleted).
    const { banner, loadOtherTabVersion, closeConflict, isEditHeld } = library;
    const banner_kind = banner.kind;
    const banner_text = banner.kind === 'conflict' ? banner.text : null;
    const banner_stored_text = banner.kind === 'conflict' ? banner.stored_text : null;
    const banner_message_ref = useRef<number | null>(null);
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
                    const endLoad = startLibraryLoad();
                    void loadOtherTabVersion(() => offerUndoOfBuild(LOADED_OTHER_TAB_MESSAGE)).then((loaded) => {
                        if (loaded) {
                            handleBuildReplaced();
                            focusSwitcher();
                        }
                    }).finally(endLoad);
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
    }, [notify, loadOtherTabVersion, closeConflict, offerUndoOfBuild, handleBuildReplaced, focusSwitcher, stopImport, startLibraryLoad]);
    const warnBlockedSwitch = useCallback((text: string) => {
        if (library.conflict.status !== 'none') showConflictBanner(text);
        else notify({ severity: 'warning', text });
    }, [library.conflict.status, showConflictBanner, notify]);
    useEffect(() => {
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

    // opening another build ends any Undo offer (the form is replaced, as by an edit), and its clocks go
    const handleOpenBuild = useCallback(async (id: string) => {
        if (isEditHeld()) {
            warnBlockedSwitch(UNSAVED_BUILD_STAYS_MESSAGE);
            return;
        }
        retireConversion();
        stopImport();
        saveDeparture();
        cancelRestore();
        const endLoad = startLibraryLoad();
        try {
            if (await library.openBuild(id)) {
                withdrawUndo();
                handleBuildSwitched(openedBuildAnnouncement(titleOf(id)));
            }
        } finally {
            endLoad();
        }
    }, [isEditHeld, warnBlockedSwitch, retireConversion, stopImport, startLibraryLoad, saveDeparture, cancelRestore, library, withdrawUndo, handleBuildSwitched, titleOf]);
    /** Opens a build in the Layout view beside the open one; false, and says why, when that one has to stay open */
    const openBeside = useCallback((form: ConfigFormData, name: string | null): boolean => {
        if (isEditHeld()) {
            warnBlockedSwitch(UNSAVED_BUILD_STAYS_MESSAGE);
            return false;
        }
        retireLibraryLoad();
        saveDeparture();
        const added = library.addSavedBuild(form, name);
        if (added === null) {
            warnBlockedSwitch(NEW_BUILD_NOT_SAVED_MESSAGE);
            return false;
        }
        forgetBuild(added.id);
        withdrawUndo();
        handleBuildSwitched(NEW_BUILD_ANNOUNCEMENT);
        return true;
    }, [isEditHeld, retireLibraryLoad, saveDeparture, library, warnBlockedSwitch, forgetBuild, withdrawUndo, handleBuildSwitched]);
    const handleNewBuild = useCallback(() => {
        if (!openBeside(emptyLayout(), null)) return;
        notify({ severity: 'info', text: OPENED_BESIDE_MESSAGE });
        closeIntro();
    }, [openBeside, emptyLayout, notify, closeIntro]);
    const handleDuplicateBuild = useCallback(() => {
        if (isEditHeld()) {
            warnBlockedSwitch(UNSAVED_BUILD_STAYS_MESSAGE);
            return;
        }
        retireLibraryLoad();
        saveDeparture();
        const copy = library.duplicateBuild();
        forgetBuild(copy.id);
        withdrawUndo();
        handleBuildSwitched(duplicatedAnnouncement(titleOf(copy.id, copy)));
    }, [isEditHeld, warnBlockedSwitch, retireLibraryLoad, saveDeparture, forgetBuild, library, withdrawUndo, handleBuildSwitched, titleOf]);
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
        const saved = library.renameBuild(name);
        closeRename();
        if (!saved) return;
        const renamed = renameBuild({ version: 1, builds: [library.current_meta] }, id, name).builds[0];
        announce(renamedAnnouncement(titleOf(id, renamed)));
    }, [library, automatic_name, closeRename, announce, titleOf]);
    const restoreBuild = useCallback((snapshot: Parameters<BuildLibrary['restore']>[0]) => {
        retireLibraryLoad();
        library.restore(snapshot);
    }, [retireLibraryLoad, library]);

    // Delete offers Undo, which brings the build back and opens it
    const handleDeleteBuild = useCallback(async () => {
        retireConversion();
        stopImport();
        saveDeparture();
        cancelRestore();
        const endLoad = startLibraryLoad();
        try {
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
        } finally {
            endLoad();
        }
    }, [retireConversion, stopImport, startLibraryLoad, saveDeparture, cancelRestore, forgetBuild, library, current_title, offerUndoOfBuild, clearForBuildChange, restoreBuild]);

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
        retireLibraryLoad();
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
    }, [retireLibraryLoad, saveDeparture, forgetBuild, shared, library, shared_replaces_blank, sharedTitle, offerUndoOfBuild, handleBuildSwitched, restoreBuild]);

    const switcher: ComponentProps<typeof BuildSwitcher> = {
        ref: switcher_ref,
        builds: switcher_builds,
        current_id: library.current_id,
        current_title,
        onOpen: handleOpenBuild,
        onNew: handleNewBuild,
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

    return { current_title, switcher, dialogs, openBeside, retireLibraryLoad };
}
