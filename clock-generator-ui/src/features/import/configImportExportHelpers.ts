import type { StorageLike } from '@/utils/buildLibrary';
import type { ConfigFormData } from '@/utils/configForm/formData';
import DarkModeOutlined from '@mui/icons-material/DarkModeOutlined';
import LightModeOutlined from '@mui/icons-material/LightModeOutlined';
import BrightnessAutoOutlined from '@mui/icons-material/BrightnessAutoOutlined';
import { canonicalRate, withConfigFormat } from 'clock-generator/light';
import type { ReactNode, Ref } from 'react';
import type { BuildView } from '@/components/BuildPanel';
import type { Config, LayoutBuild } from 'clock-generator/browser';
import type { DisplayScheme } from '@/utils/displayPreferences';
import { isBuildFile } from '@/utils/sidecarExport';

export const SAVED_MESSAGE = 'Build saved to a file.';

/** The open build as it was at a press, to ask of it once the answer is there */
export interface EditWatch {
    /** Whether it is saved as its entities */
    is_layout: boolean;
    /** Also while a field or an open dialog holds something that is not in the build yet */
    wasEdited: () => boolean;
    /** The file or paste is done: what is typed from now on is not looked at */
    end: () => void;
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

/** The configuration text shared by Save build file and Copy configuration. */
export function configurationFileText(config: Config, layout?: LayoutBuildFile | null): string {
    if (layout) {
        const { format, name: _name, ...build } = layout.build;
        void _name;
        return JSON.stringify({ format, ...(layout.name !== null && { name: layout.name }), ...build }, null, 2);
    }
    return JSON.stringify(withConfigFormat(canonicalRate(config)), null, 2);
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
    /** Stops a pending file, example or paste load without closing any open dialog */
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
    /** Refused, with the page as it was, when the browser has no room to save it */
    must_be_saved?: boolean;
    /** Runs instead of replacing with `form` when the incoming build takes the open build's place. */
    apply?: () => void;
}

export interface ConfigImportExportProps {
    profile_storage: StorageLike;
    onEntryStart?: () => void;
    /** Marks an asynchronous incoming build load (example, file, paste) in the app's shared loading state; returns its idempotent release handle. */
    onBeginIncomingLoad?: () => () => void;
    ref?: Ref<BuildEntryHandle>;
    /** Null disables Save build file */
    config: Config | null;
    onImport: (config: Config, prototypeSource?: 'sample') => void;
    /** Given while the open build is saved as its entities: Save and Copy then write it and not `config` */
    layout_build?: LayoutBuildFile | null;
    /** Receives an incoming build (layout or form) so the shell can keep a touched build open beside it or replace with Undo. */
    onOpenIncoming?: (incoming: IncomingBuild) => boolean | void;
    /** Watches the open build from the choice of a file on: whether it is saved as its entities, and whether it was edited since */
    watchEdits?: () => EditWatch;
    /** Live storage check for whether the open build was deleted in another tab */
    isOpenBuildDeleted?: () => boolean;
    onReset: () => void;
    /** Called after Open, Paste, an example or Reset replaced the build, so the clocks and the check of the old one go */
    onBuildReplaced: (next_view?: BuildView) => void;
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
}


export interface ToolsMenuItem {
    key: string;
    label: string;
    icon: ReactNode;
    /** A setting that is on or off: the item is a menuitemcheckbox, ticked while on */
    checked?: boolean;
    onClick: (menuButton: HTMLElement | null) => void;
}
