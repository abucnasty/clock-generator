import type { StorageLike } from '@/utils/buildLibrary';
import type { MachineFormData } from '@/utils/configForm/formData';
import { DarkModeOutlined, LightModeOutlined, BrightnessAutoOutlined } from '@mui/icons-material';
import { canonicalRate, sameItem, withConfigFormat, type ItemRef, type SetpointRate } from 'clock-generator/light';
import type { ReactNode, Ref } from 'react';
import type { Config, RepeatedUnitConversionPlan, SuggestedTarget } from 'clock-generator/browser';
import type { DisplayScheme } from '@/utils/displayPreferences';
import { isBuildFile } from '@/utils/sidecarExport';
import type { TargetValues } from '@/utils/pasteTarget';
import type { ConfigFormData } from '@/utils/configForm/formData';
import type { ImportSelections, PasteCategory, PasteReferenceWarning } from '@/utils/pastePreview';
import { entityLabel } from '@/utils/entityLabel';
import type { PastedEntities } from '@/worker/types';
import type { ImportReduction } from '@/utils/importReduction';
import type { ImportInputs, LayoutRoutePiece } from 'clock-generator/browser';
import type { PastedBlueprint } from '@/worker/types';

/** A value of a machine the user typed over in the dialog, by the machine's entity number in the blueprint */
export type MachineOverrides = Readonly<Record<number, { crafting_speed?: number; productivity?: number }>>;

export const SAVED_MESSAGE = 'Build saved to a file.';

export const CONFIG_COPIED_MESSAGE = 'Configuration copied.';

export const CONFIG_COPY_FAILED_MESSAGE = 'Could not copy the configuration. Check your clipboard permissions and try again.';

export const TARGET_CAPTION_ID = 'paste-target-caption';

export const TARGET_MAXIMUM_ID = 'paste-target-maximum';

export const IMPORT_CAUSES_ID = 'paste-import-causes';

export const CLOCK_CAUSES_ID = 'paste-clock-causes';

export const GROUND_INSERTERS_ID = 'paste-ground-inserters';

export const IMPORT_LINE_ID = 'paste-import-line';

export const IMPORT_PROGRESS_ID = 'paste-import-progress';

export const PASTE_CATEGORIES: readonly PasteCategory[] = ['machines', 'drills', 'inserters', 'belts', 'chests'];

export const EXAMPLE_FAILED_MESSAGE = 'Could not load the example. Check your connection and try again.';

export const freshImportSelections = (): ImportSelections => ({ target: false, machines: true, drills: true, inserters: true, belts: true, chests: true });


/** The configuration text shared by Save configuration file and Copy configuration. */
export function configurationFileText(config: Config): string {
    return JSON.stringify(withConfigFormat(canonicalRate(config)), null, 2);
}


/**
 * A pasted blueprint while the confirm dialog is open: the text, what the user chose and typed, and the import's last
 * answer for them. The import is asked again after each answer and each change of the profile, the setpoint item or copies.
 */
export interface BlueprintSession {
    text: string;
    answers: ImportInputs["answers"];
    inserter_filters: NonNullable<ImportInputs['inserterFilters']>;
    profile_id: string;
    setpoint: TargetValues;
    overrides: MachineOverrides;
    /** The manual scope, before any product narrows it; none is the whole paste. */
    selection: readonly number[];
    /** Undefined for ordinary selection, null while waiting for a terminal product. */
    product?: ItemRef | null;
    /** The setpoint is the import's suggestion, which follows each answer, until the user types one */
    suggested: boolean;
    /** The user chose or cleared the item itself */
    item_edited: boolean;
    /** The user chose to keep this copy section as drawn. */
    prefer_whole_section?: boolean;
    pasted: PastedBlueprint;
    /** The last ask failed: the dialog says so and imports nothing */
    failed: boolean;
    /**
     * The whole paste's route pieces, kept from the first reply that gave them for this text: a recheck of the same text
     * asks without them, and they go back on each reply, so the picture keeps the same pieces across answers
     */
    route_pieces?: readonly LayoutRoutePiece[];
}

/** The answers without `key`: the import's own default or assumption applies again */
export function withoutAnswer(answers: ImportInputs['answers'], key: string): ImportInputs['answers'] {
    return Object.fromEntries(Object.entries(answers).filter(([name]) => name !== key));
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

export function hasCurrentProduct(session: BlueprintSession): boolean {
    const selected = session.pasted.selection;
    const choice = session.pasted.products?.find(product => sameItem(product.item, session.product));
    return choice !== undefined && choice.unavailable === undefined && selected != null && sameItem(selected.product, choice.item)
        && selected.units.length === choice.units.length && selected.units.every(unit => choice.units.includes(unit))
        && sameItem(session.setpoint.item, choice.item);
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


/** The entity number of each pasted machine, by its row id in the paste */
export const machineNumbersOf = (pasted: PastedBlueprint): Map<number, number> =>
    new Map(pasted.entities.flatMap(entity => entity.row?.list === 'machines' ? [[entity.row.id, entity.entity_number] as const] : []));


/** A unit plan's candidate with the values typed over its machines; the plan's own candidate where none was typed */
export function withUnitOverrides(candidate: Config, kept_of: ReadonlyMap<number, number>, number_of: ReadonlyMap<number, number>, overrides: MachineOverrides): Config {
    if (Object.keys(overrides).length === 0) return candidate;
    return { ...candidate, machines: candidate.machines.map(machine => {
        const source = kept_of.get(machine.id);
        const typed = source === undefined ? undefined : overrides[number_of.get(source) ?? -1];
        return typed ? { ...machine, ...typed } : machine;
    }) };
}


/**
 * The values typed under a unit plan, for the whole paste: each on the same machine of every unit like its kept one (the
 * same recipes in the same order), by entity number
 */
export function overridesInEveryCopy(plan: RepeatedUnitConversionPlan, typed: MachineOverrides, machines: readonly { id: number; recipe: MachineFormData['recipe'] }[],
    number_of: ReadonlyMap<number, number>): Record<number, MachineOverrides[number]> {
    const recipe_of = new Map(machines.map(machine => [machine.id, machine.recipe]));
    const id_of = new Map([...number_of].map(([id, number]) => [number, id]));
    const kindOf = (unit: { machines: number[] }) => JSON.stringify(unit.machines.map(id => recipe_of.get(id) ?? null));
    const out: Record<number, MachineOverrides[number]> = {};
    for (const [number, values] of Object.entries(typed)) {
        const id = id_of.get(Number(number));
        const unit = plan.units.find(candidate => id !== undefined && candidate.machines.includes(id));
        if (id === undefined || unit === undefined) continue;
        const place = unit.machines.indexOf(id);
        for (const twin of plan.units.filter(other => kindOf(other) === kindOf(unit))) {
            const twin_number = number_of.get(twin.machines[place]);
            if (twin_number !== undefined) out[twin_number] = { ...out[twin_number], ...values };
        }
    }
    return out;
}


/** Describe the destination of this exact preview without suggesting a silent rebind or renumber. */
export function crossingText(warning: PasteReferenceWarning): string {
    const imported = warning.direction === 'incoming-to-retained';
    return `${imported ? 'Imported' : 'Retained'} ${entityLabel(warning.owner_type, warning.owner_id)} ${warning.slot}`
        + ` → ${imported ? 'retained' : 'imported'} ${entityLabel(warning.endpoint_type, warning.endpoint_id)}`
        + (warning.destination_exists ? '.' : ' (missing from the resulting build).');
}


export interface PendingImport extends PastedEntities {
    /** Set for a pasted blueprint */
    blueprint?: BlueprintSession;
    original?: PendingImport;
    reduction?: ImportReduction;
    repeated_source_key?: string;
    original_selections?: ImportSelections;
    /** The Target Output the paste can fill in, and where it came from; null when it could not tell */
    fill: { values: TargetValues<SetpointRate, ItemRef>; source: SuggestedTarget['source']; belt_limit?: SuggestedTarget['belt_limit'];
        build_limit?: SuggestedTarget['build_limit'] } | null;
}


/** The shell starts an import from the intro card and retires it when the build changes. */
export interface BuildEntryHandle {
    /** Reads the clipboard, so it must be called from the click itself */
    pasteFromFactorio: () => void;
    openExamples: () => void;
    retireEntry: () => void;
}


export interface ConfigImportExportProps {
    profile_storage: StorageLike;
    onEntryStart?: () => void;
    ref?: Ref<BuildEntryHandle>;
    /** Null disables Save build file */
    config: Config | null;
    /** Raw destination counts/references remain available even while the build cannot be exported. */
    current_form: ConfigFormData;
    /** The form's Target Output, which a paste fills in only when its recipe is empty */
    target: TargetValues;
    onImport: (config: Config, prototypeSource?: 'sample') => void;
    /** Commits a selected paste as one form edit, preserving retained raw fields and row identity. */
    onApplyPaste: (form: ConfigFormData) => void;
    onReset: () => void;
    /** Called after Open, Paste, an example or Reset replaced the build, so the clocks and the check of the old one go */
    onBuildReplaced: () => void;
    /** Call just before the build is replaced, so the app can snapshot it for Undo; the message says what happened */
    onUndoable: (message: string) => void;
    /** "Getting started": shows the intro card again */
    onShowIntro: () => void;
    /**
     * The header's Paste is the next step, and so the filled button: a blank build with the intro card closed. With the card
     * shown its own Paste is the filled one; with a build, Generate or Copy is (one filled next step per state)
     */
    paste_is_next_step: boolean;
    /** The open build's own name, which a share link carries; null when it is named after its target recipe */
    build_name: string | null;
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


/** A share link made when the ⋮ menu opens, so a click can copy it at once; tagged with the build it was made for */
export interface PreparedLink {
    tag: string;
    promise: Promise<string>;
    link: string | null;
}


export interface ToolsMenuItem {
    key: string;
    label: string;
    icon: ReactNode;
    /** A setting that is on or off: the item is a menuitemcheckbox, ticked while on */
    checked?: boolean;
    onClick: (menuButton: HTMLElement | null) => void;
}
