import type { BuildMeta, BuildSyncBanner, ConflictState, SavedBuildProblem, UnsavedReason } from '@/utils/buildLibrary';
import type { ConfigFormData } from '@/utils/configForm/formData';


/** A saved build that is not read for its format, as Your builds lists it */
export interface RefusedBuild {
    problem: SavedBuildProblem;
    /** As saved, for Download */
    text: string;
}


/** Your builds, as the page uses them */
export interface BuildLibrary {
    /** The index's rows, in the order saved */
    builds: BuildMeta[];
    /** False when a newer version of the site wrote the list: it is read, and never written here */
    writable: boolean;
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
    /** Null names it after its target recipe. Returns false when saving the new name failed. */
    renameBuild: (name: string | null) => boolean;
    /**
     * Removes the open build and opens the most recently opened other one, or a new blank one; gives the removed row,
     * and the id of the blank build made in its place (which an Undo removes again). Null when superseded.
     * `beforeApply` runs only once the load is checked and still current, just before the deletion.
     */
    deleteBuild: (beforeApply?: () => void) => Promise<{ deleted: BuildMeta; made_id: string | null } | null>;
    /** Adds a build and opens it, or puts it in the place of `replaceId`; gives its id, the row of the build open before, and the text this tab last read or wrote for it */
    addBuild: (form: ConfigFormData, name: string | null, options?: { replace_id?: string }) => { id: string; previous: BuildMeta; last_text: string | null };
    /** For an Undo: removes `removeId`, puts `meta` back with `form`, and opens it, with no check (the form was open before) */
    restore: (args: { meta: BuildMeta; form: ConfigFormData; remove_id?: string; last_text?: string | null }) => void;
    /** The listed builds that are not read for their format, by id: never opened, offered for Download and Remove */
    refused: ReadonlyMap<string, RefusedBuild>;
    /** Removes a listed build that is not read; it is not the open one */
    removeRefused: (id: string) => void;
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
    /** Loads the other tab's version, calling `beforeApply` just before (for Undo); false when it could not */
    loadOtherTabVersion: (beforeApply: () => void) => Promise<boolean>;
    /** Invalidates any in-flight saved-build load (open, delete, other-tab reload) and releases its loading indicator. */
    retireLoad: () => void;
    closeConflict: () => void;
}
