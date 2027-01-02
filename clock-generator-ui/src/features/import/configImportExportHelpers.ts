import type { StorageLike } from '@/utils/buildLibrary';
import type { ConfigFormData } from '@/utils/configForm/formData';
import DarkModeOutlined from '@mui/icons-material/DarkModeOutlined';
import LightModeOutlined from '@mui/icons-material/LightModeOutlined';
import BrightnessAutoOutlined from '@mui/icons-material/BrightnessAutoOutlined';
import { canonicalRate, withConfigFormat } from 'clock-generator/light';
import type { ReactNode, Ref } from 'react';
import type { Config, LayoutBuild, LayoutRoutePiece } from 'clock-generator/browser';
import type { DisplayScheme } from '@/utils/displayPreferences';
import { isBuildFile } from '@/utils/sidecarExport';
import type { TargetValues } from '@/utils/pasteTarget';
import { isInOtherDialog, isTextField } from '@/utils/undoKeys';
import type { PastedBlueprint } from '@/worker/types';

export const SAVED_MESSAGE = 'Build saved to a file.';

/** The open build as it was at a press, to ask of it once the answer is there */
export interface EditWatch {
    /** Whether it is saved as its entities */
    is_layout: boolean;
    wasEdited: () => boolean;
}

/**
 * Whether the build was edited since the press. A field that writes its text only when it is left is left first, so that
 * this text counts as the edit it is; the user then goes on in the same field.
 */
export function wasEditedSince(watch: EditWatch | undefined): boolean {
    if (watch === undefined) return false;
    if (watch.wasEdited()) return true;
    const field = document.activeElement;
    if (!(field instanceof HTMLElement) || !isTextField(field) || isInOtherDialog(field)) return false;
    field.blur();
    if (!watch.wasEdited()) return false;
    field.focus({ preventScroll: true });
    return true;
}

export function editedMeanwhileMessage(source: 'file' | 'example' | 'blueprint'): string {
    if (source === 'blueprint') {
        return 'The blueprint was not opened, because you edited the build while the blueprint was read. Your edit is kept. Paste the blueprint again to open it.';
    }
    if (source === 'example') {
        return 'The example was not opened, because the build was changed while it was loaded. Open it again.';
    }
    return 'The file was not opened, because the build was changed while the file was read. Open it again to replace the build.';
}

export const CONFIG_COPIED_MESSAGE = 'Build copied as text.';

export const CONFIG_COPY_FAILED_MESSAGE = 'Could not copy the build. Check your clipboard permissions and try again.';

export const EXAMPLE_FAILED_MESSAGE = 'Could not load the example. Check your connection and try again.';

/** The open build when it is saved as its entities, and the name that its file takes along; null while it has none */
export interface LayoutBuildFile {
    build: LayoutBuild;
    name: string | null;
}

const LEFT_OUT_OVERRIDE_LABELS: Readonly<Record<string, string>> = {
    check_start_dependence: 'Other-start checks',
    kick_start_items: 'Kick start',
    disturbance_trials_on_copies: 'Disturbance trials on copies',
    derive_clock_windows: 'Derive clock windows',
};

const storedAdvancedKeyOf = (key: string) => (key === 'terminal_swing_count' ? 'setpoint_swing_count' : key);

/** Tells the user which overrides of the open configuration were left out of the Layout build; undefined when none were */
export function leftOutOverridesNotice(overrides: Config['overrides'] | undefined, kept: LayoutBuild['advanced'] | undefined): string | undefined {
    if (overrides === undefined) return undefined;
    const kept_record: Readonly<Record<string, unknown>> = kept ?? {};
    const dropped = Object.entries(overrides)
        .filter(([key, value]) => value !== undefined && kept_record[storedAdvancedKeyOf(key)] === undefined)
        .map(([key]) => LEFT_OUT_OVERRIDE_LABELS[key] ?? key.replaceAll('_', ' '));
    if (dropped.length === 0) return undefined;
    const names = new Intl.ListFormat('en', { type: 'conjunction' }).format(dropped);
    return `Left out ${names}, which the Layout view does not hold.`;
}

/** The configuration text shared by Save build file and Copy configuration. */
export function configurationFileText(config: Config, layout?: LayoutBuildFile | null): string {
    if (layout) {
        const { format, name: _name, ...build } = layout.build;
        void _name;
        return JSON.stringify({ format, ...(layout.name !== null && { name: layout.name }), ...build }, null, 2);
    }
    return JSON.stringify(withConfigFormat(canonicalRate(config)), null, 2);
}


/**
 * A reply with the route pieces the session keeps: the reply's own where it gives them (the first reply for a text), else
 * the kept ones put back on the whole paste's layout (the cut's whole, or the reply itself where it is not cut)
 */
export function withRouteGeometry(pasted: PastedBlueprint, kept: readonly LayoutRoutePiece[] | undefined): { pasted: PastedBlueprint; route_pieces: readonly LayoutRoutePiece[] | undefined } {
    const whole = pasted.whole ?? pasted;
    const given = whole.layout.route_pieces;
    if (given !== undefined || kept === undefined) return { pasted, route_pieces: given ?? kept };
    const layout = { ...whole.layout, route_pieces: kept as LayoutRoutePiece[] };
    return { pasted: pasted.whole ? { ...pasted, whole: { ...pasted.whole, layout } } : { ...pasted, layout }, route_pieces: kept };
}

export const THEME_CHOICES = [
    { scheme: 'dark', label: 'Theme: Dark', icon: DarkModeOutlined },
    { scheme: 'light', label: 'Theme: Light', icon: LightModeOutlined },
    { scheme: 'system', label: 'Theme: Auto (device)', icon: BrightnessAutoOutlined },
] satisfies { scheme: DisplayScheme; label: string; icon: typeof DarkModeOutlined }[];


/** JSON that parses and is not a build file: an export of the Sidecar mod, which the site no longer reads */
export function isSidecarExportText(text: string): boolean {
    try {
        return !isBuildFile(JSON.parse(text));
    } catch {
        return false;
    }
}


/** The shell starts an import from the intro card and retires it when the build changes. */
export interface BuildEntryHandle {
    /** Reads the clipboard, so it must be called from the click itself */
    pasteFromFactorio: () => void;
    openExamples: () => void;
    retireEntry: () => void;
    /** Stops an Import that waits for its stored blueprint; its dialog stays open */
    stopImport: () => void;
}


/** A build arriving from a file, example, paste, or empty-layout action. */
export interface IncomingBuild {
    kind: 'layout' | 'form';
    form: ConfigFormData;
    name: string | null;
    /** Said when it takes the open build's place */
    message: string;
    /** What is said of it wherever it opens */
    details?: string;
    notice?: string;
    /** Runs instead of replacing with `form` when the incoming build takes the open build's place. */
    apply?: () => void;
    /** Runs when Undo takes back this replacement (e.g. restoring the previous research profile after a paste). */
    onUndo?: () => void;
}

export interface ConfigImportExportProps {
    profile_storage: StorageLike;
    onEntryStart?: () => void;
    /** Marks an asynchronous incoming build load (example, file, paste) in the app's shared loading state; returns its idempotent release handle. */
    onBeginIncomingLoad?: () => () => void;
    ref?: Ref<BuildEntryHandle>;
    /** Null disables Save build file */
    config: Config | null;
    /** Raw destination counts/references remain available even while the build cannot be exported. */
    current_form: ConfigFormData;
    /** The form's Target Output, which a paste fills in only when its recipe is empty */
    target: TargetValues;
    onImport: (config: Config, prototypeSource?: 'sample') => void;
    /** Given while the open build is saved as its entities: Save and Copy then write it and not `config` */
    layout_build?: LayoutBuildFile | null;
    /** Receives an incoming build (layout or form) so the shell can keep a touched build open beside it or replace with Undo. */
    onOpenIncoming?: (incoming: IncomingBuild) => boolean | void;
    /** Watches the open build from the choice of a file on: whether it is saved as its entities, and whether it was edited since */
    watchEdits?: () => EditWatch;
    /** Live storage check for whether the open build was deleted in another tab */
    isOpenBuildDeleted?: () => boolean;
    /** Commits a selected paste as one form edit, preserving retained raw fields and row identity. */
    onApplyPaste: (form: ConfigFormData) => void;
    onReset: () => void;
    /** Called after Open, Paste, an example or Reset replaced the build, so the clocks and the check of the old one go */
    onBuildReplaced: () => void;
    /** Call just before the build is replaced, so the app can snapshot it for Undo; the message says what happened */
    onUndoable: (message: string, options?: { revert?: (before: ConfigFormData) => void }) => void;
    /** "Getting started": shows the intro card again */
    onShowIntro: () => void;
    /**
     * The header's Paste is the next step, and so the filled button: a blank build with the intro card closed. With the card
     * shown its own Paste is the filled one; with a build, Generate or Copy is (one filled next step per state)
     */
    paste_is_next_step: boolean;
    /** The open build's title, which Save build file names the file after */
    build_title: string;
    /**
     * Items of the page's own put in ⋮ after Getting started (Terms, Developer tools): this menu shows them and calls
     * them with the ⋮ button, which a popover they open can hang from. One with `checked` is a check item.
     */
    tools_menu_items?: ToolsMenuItem[];
    /** Place the entry action and global menu in separate toolbar groups. */
    renderControls?: (paste: ReactNode, menu: ReactNode) => ReactNode;
    onInstall?: () => void;
    onCheckOnly?: () => void;
    check_disabled?: boolean;
    /** Opens the research profiles; the menu shows its item only when this is given */
    onOpenResearchProfiles?: () => void;
    /** The items a question of a pasted blueprint and its setpoint can name */
    item_names?: string[];
    /** What a drill can mine, for the question of what a pasted drill mines */
    mined_item_names?: readonly string[];
}


export interface ToolsMenuItem {
    key: string;
    label: string;
    icon: ReactNode;
    /** A setting that is on or off: the item is a menuitemcheckbox, ticked while on */
    checked?: boolean;
    onClick: (menuButton: HTMLElement | null) => void;
}
