import type { BuildMeta, ConflictState, SavedBuildProblem } from '@/utils/buildLibrary';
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
    current_id: string;
    current_meta: BuildMeta;
    /** Checks and opens a saved build; false when invalid or superseded by a newer action */
    openBuild: (id: string) => Promise<boolean>;
    /** Opens a new blank build; null when an unsaved edit keeps the open build here */
    newBuild: () => BuildMeta | null;
    /** Opens `form` as a new build once it is saved and listed; null, with the open build left as it is, when it cannot be */
    addSavedBuild: (form: ConfigFormData, name: string | null) => BuildMeta | null;
    /** Opens a copy of the open build; null when an unsaved edit keeps the open build here */
    duplicateBuild: () => BuildMeta | null;
    /** Null names it after its target recipe. Returns false when saving the new name failed. */
    renameBuild: (name: string | null) => boolean;
    /**
     * Removes the open build and opens the most recently opened other one, or a new blank one; gives the removed row,
     * and the id of the blank build made in its place (which an Undo removes again). Null when superseded.
     * `beforeApply` runs only once the load is checked and still current, just before the deletion.
     */
    deleteBuild: (beforeApply?: () => void) => Promise<{ deleted: BuildMeta; made_id: string | null } | null>;
    /** Adds a build and opens it, or puts it in the place of `replaceId`; gives its id and the row of the build open before */
    addBuild: (form: ConfigFormData, name: string | null, options?: { replace_id?: string }) => { id: string; previous: BuildMeta };
    /** For an Undo: removes `removeId`, puts `meta` back with `form`, and opens it, with no check (the form was open before) */
    restore: (args: { meta: BuildMeta; form: ConfigFormData; remove_id?: string }) => void;
    /** The listed builds that are not read for their format, by id: never opened, offered for Download and Remove */
    refused: ReadonlyMap<string, RefusedBuild>;
    /** Removes a listed build that is not read; it is not the open one */
    removeRefused: (id: string) => void;
    /** True when this tab has an edit that is not durably saved. */
    unsaved_edit: boolean;
    /** True when this tab has an edit that is not durably saved. */
    hasUnsavedEdit: () => boolean;
    /** True when auto-Undo messages must stay out of the way so a storage or conflict warning remains visible. */
    suppressAutoUndo: () => boolean;
    /** Another tab saving this build */
    conflict: ConflictState;
    /** Loads the other tab's version, calling `beforeApply` just before (for Undo); false when it could not */
    loadOtherTabVersion: (beforeApply: () => void) => Promise<boolean>;
    closeConflict: () => void;
}
