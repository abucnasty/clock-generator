import type { BuildMeta, BuildSyncBanner, ConflictState, RefusedText, UnsavedReason } from '@/utils/buildLibrary';
import type { ConfigFormData } from '@/utils/configForm/formData';


/** A saved build that is not opened, as Your builds lists it. Its text is read from storage when it is asked for. */
export interface RefusedBuild extends RefusedText {
    /** Why, as the list says it, or what became of its removal */
    sentence: string;
    /** Taken out by Remove: this page alone has its text, and the list offers Undo in place of Remove */
    removed?: boolean;
}

/** Your builds, as the page uses them */
export interface BuildLibrary {
    /** The index's rows, in the order saved, and the removed builds of this page in their places */
    builds: BuildMeta[];
    /** Current known reason this page cannot save builds at all; null while saving is allowed. */
    unsaved_reason: UnsavedReason | null;
    /** Live check for why this page cannot save builds at all; null when saving is allowed (full storage is still null). */
    unsavedReason: () => UnsavedReason | null;
    /** Counts an action's own not-saving message as the one notice and marks the page read-only. */
    noteNotSaving: (reason: UnsavedReason) => void;
    /** True when this page cannot save and the open build holds work that is not saved in storage. */
    hasUnsavedBuild: () => boolean;
    current_id: string;
    current_meta: BuildMeta;
    /** Checks and opens a saved build; calls `beforeApply` just before switching once loaded; false when invalid or superseded */
    openBuild: (id: string, beforeApply?: () => void) => Promise<boolean>;
    /** Opens `form` as a new build once it is saved and listed; null, with the open build left as it is, when it cannot be. `previous_stays` is false when the build before was already gone from Your builds. */
    addSavedBuild: (form: ConfigFormData, name: string | null) => { meta: BuildMeta; previous_stays: boolean } | null;
    /**
     * Saves `form` under the open build's id before it takes its place on the page. 'failed' leaves all as it was saved
     * before; 'newer' too, when another tab saved another text under this id.
     */
    saveInPlace: (form: ConfigFormData) => 'saved' | 'failed' | 'newer';
    /** Opens a copy of the open build; gives its row */
    duplicateBuild: () => BuildMeta;
    /** Null names it after its target recipe. Returns false when saving the new name failed or was skipped because another tab changed it. */
    renameBuild: (name: string | null, options?: { expected_name?: string | null }) => boolean;
    /**
     * Removes the open build and opens the most recently opened other one that can be opened, or a new blank one; gives the
     * removed row, the id of the blank build made in its place (which an Undo removes again), and the last saved text of the
     * deleted build. Null when superseded or when saving is unavailable.
     * `beforeApply` runs only once the load is checked and still current, just before the deletion. A text that another tab
     * saved under its id and that is not known to open stays, with its row, which `beforeApply` is told.
     */
    deleteBuild: (beforeApply?: (other_stays: boolean) => void) => Promise<{ deleted: BuildMeta; made_id: string | null; last_text: string | null } | null>;
    /** For an Undo: removes `remove_id`, puts `meta` back with `form`, and opens it, with no check (the form was open before) */
    restore: (args: { meta: BuildMeta; form: ConfigFormData; remove_id?: string; last_text?: string | null }) => void;
    /** The listed builds that are not opened, by id: offered for Download and Remove, or for Undo once removed */
    refused: ReadonlyMap<string, RefusedBuild>;
    /** The text saved for a build right now, or the text of a removed build, which this page has; null when there is none or it cannot be read */
    readSaved: (id: string) => string | null;
    /** Removes a listed build that is not opened, and gives the id of its row from then on; null, with nothing removed, when it cannot be or opens by now */
    removeRefused: (id: string) => string | null;
    /**
     * Undo of Remove, by the id of the removed build's row: gives the row it is back under and the list with it, `beside` when another tab saved
     * under its id since. 'failed' when it could not be saved: the removed row stays. 'gone' when it is back already.
     */
    putBackRefused: (row_id: string) => { meta: BuildMeta; beside: boolean; builds: BuildMeta[] } | 'failed' | 'gone';
    /** True while a conflict on the page holds back an edit, so the open build has to stay */
    isEditHeld: () => boolean;
    /** True when storage now holds different text for the open build than this tab last read or wrote, whether told yet or not */
    hasOtherTabChange: () => boolean;
    /** True when the open build was deleted in another tab, whether told yet or not */
    isDeletedElsewhere: () => boolean;
    /** The one status banner derived from the whole sync state. */
    banner: BuildSyncBanner;
    /** Another tab saving this build */
    conflict: ConflictState;
    /** Incremented when a check of another tab's text fails while an edit waits on it */
    conflict_check_failed: number;
    /** Loads the other tab's version, calling `beforeApply` just before (for Undo); false when it could not */
    loadOtherTabVersion: (beforeApply: () => void) => Promise<boolean>;
    /** Invalidates any in-flight saved-build load (open, delete, other-tab reload) and releases its loading indicator. */
    retireLoad: () => void;
    closeConflict: () => void;
}
