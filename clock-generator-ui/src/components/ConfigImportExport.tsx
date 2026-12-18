import type { MachineFormData } from '../utils/configForm/formData';
import { Check, Download, Upload, ContentPaste, MoreVert, RestartAlt, Science, MenuBook, Link, DarkModeOutlined, LightModeOutlined, BrightnessAutoOutlined, Tune, ContentCopy } from '@mui/icons-material';
import { Box, Button, Alert, Tooltip, FormControlLabel, Checkbox, Typography, IconButton, Menu, MenuItem, ListItemIcon, ListItemText, Divider, TextField, useMediaQuery, useTheme } from '@mui/material';
import { copiesText, formatRateText } from '../utils/numberText';
import { canonicalRate, configFormatProblem, isBlockingQuestion, isItemRef, modeledFluidProducts, outputLinesAtSetpoint, retiredPeriodSettingsProblem, sameItem, withConfigFormat, type ItemRef, type SetpointRate } from 'clock-generator/light';
import { FLUIDS } from '../utils/fluids';
import { ratePrecisionProblem } from '../utils/ratePrecision';
import { useRef, useState, useCallback, useEffect, useImperativeHandle, type ReactNode, type Ref } from 'react';
import type { Config, ImportNote, PasteRefusal, RepeatedUnitConversionPlan, RepeatedUnitSource, SuggestedTarget } from 'clock-generator/browser';
import { Option } from 'clock-generator/light';
import { useConfigSnapshot } from "../hooks/useConfigSnapshot";
import { readConfigFile } from '../hooks/useConfigForm';
import { useDismissMessage, useNotify } from '../hooks/useMessages';
import { useGameNames } from '../hooks/useGameNames';
import { setpointRefusalWords } from '../utils/setpointRefusalText';
import { useDisplayPreferences } from '../hooks/useDisplayPreferences';
import type { DisplayScheme } from '../utils/displayPreferences';
import { countOf, describePaste, exampleUndoMessage, UNDO_IMPORT_MESSAGE, UNDO_RESET_MESSAGE } from '../utils/undoSnapshot';
import { BUTTON_NAMES } from '../utils/a11yLabels';
import { isBuildFile } from '../utils/sidecarExport';
import { INTRO_BUTTONS, openFileProblem, PASTE_PROMPTS, type PastePrompt } from '../utils/wayIn';
import { FLUID_SETPOINT_CAPTION, MODELED_FLUID_SETPOINT_CAPTION, maximumTargetNote, NO_TARGET_NOTE, replacesTargetNote, targetRowCaption, targetRowLabel, targetToFill, type TargetValues } from '../utils/pasteTarget';
import type { ExampleBuild } from '../utils/exampleBuilds';
import { focusSetpointHeading } from '../utils/introCard';
import { createDefaultConfig, type ConfigFormData } from '../utils/configForm/formData';
import { applyPaste, pastePreview, type ImportSelections, type PasteCategory, type PasteReferenceWarning } from '../utils/pastePreview';

import { InserterDetails } from './InserterDetails';
import { Disclosure } from './Disclosure';
import { chestTypesText } from '../utils/pasteText';
import { entityLabel } from '../utils/entityLabel';
import { buildFileName } from '../utils/buildLibrary';
import { configKeyOf } from '../utils/resultsStaleness';
import { GameName } from './GameName';
import {
    canShare,
    encodeShareLink,
    SHARE_COPIED_MESSAGE,
    SHARE_FALLBACK_TEXT,
    SHARE_TOO_BIG_MESSAGE,
    SHARE_UNSUPPORTED_MESSAGE,
    shareLinkNotice,
    shareLongMessage,
} from '../utils/shareLink';
import { askEngine } from '../worker/engineClient';
import { refusedConfigOf, type PastedEntities } from '../worker/types';
import { AppDialog } from './AppDialog';
import { RefusedConfigDialog, type RefusedKind } from './RefusedConfigDialog';
import { PasteFromFactorioDialog } from './PasteFromFactorioDialog';
import { ExamplesDialog } from './ExamplesDialog';
import { ImportSimplification } from './ImportSimplification';
import { PlanAs } from './PlanAs';
import { planUnitOutline, usePlanAs, usePlanStructure } from './planAsState';
import { importReduction, researchForPlan, type ImportReduction } from '../utils/importReduction';
import { formDataToConfig } from '../utils/configForm/configMapping';
import { remapGroundInserters } from '../utils/configForm/repeatedUnitConversion';
import { GroundInserterList } from './AdvisoryLine';
import { PickupGeometrySummary } from './PickupGeometrySummary';
import { BlueprintImportPanel, BlueprintMachineValues, BlueprintNotes, BlueprintSetpointRow, type MachineOverrides } from './BlueprintImportPanel';
import { BLUEPRINT_FAILED_PROMPT, BLUEPRINT_PROMPTS, CLOCK_CAUSES_HEADING, groundInsertersHeading, groundInsertersGuidance, IMPORT_CAUSES_HEADING, isJsonText, leftOutLine, noteText } from '../utils/blueprintPaste';
import { pasteBlockers, selectedPasteCauses, type PasteState } from '../utils/pasteBlockers';
import { openProfileStore, STARTING_TEMPLATE_ID } from '../utils/researchProfiles';
import { page_storage, researchChoiceOf } from '../utils/researchLine';
import type { ImportInputs } from 'clock-generator/browser';
import type { PastedBlueprint } from '../worker/types';

const SAVED_MESSAGE = 'Build saved to a file.';
const CONFIG_COPIED_MESSAGE = 'Configuration copied.';
const CONFIG_COPY_FAILED_MESSAGE = 'Could not copy the configuration. Check your clipboard permissions and try again.';
const TARGET_CAPTION_ID = 'paste-target-caption';
const TARGET_MAXIMUM_ID = 'paste-target-maximum';
const IMPORT_CAUSES_ID = 'paste-import-causes';
const CLOCK_CAUSES_ID = 'paste-clock-causes';
const GROUND_INSERTERS_ID = 'paste-ground-inserters';
const IMPORT_LINE_ID = 'paste-import-line';
const IMPORT_PROGRESS_ID = 'paste-import-progress';
const PASTE_CATEGORIES: readonly PasteCategory[] = ['machines', 'drills', 'inserters', 'belts', 'chests'];
const EXAMPLE_FAILED_MESSAGE = 'Could not load the example. Check your connection and try again.';
const freshImportSelections = (): ImportSelections => ({ target: false, machines: true, drills: true, inserters: true, belts: true, chests: true });

/** The configuration text shared by Save configuration file and Copy configuration. */
function configurationFileText(config: Config): string {
    return JSON.stringify(withConfigFormat(canonicalRate(config)), null, 2);
}

/**
 * A pasted blueprint while the confirm dialog is open: the text, what the user chose and typed, and the import's last
 * answer for them. The import is asked again after each answer and each change of the profile, the setpoint item or copies.
 */
interface BlueprintSession {
    text: string;
    answers: ImportInputs["answers"];
    inserter_filters: NonNullable<ImportInputs['inserter_filters']>;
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
}
function hasCurrentProduct(session: BlueprintSession): boolean {
    const selected = session.pasted.selection;
    const choice = session.pasted.products?.find(product => sameItem(product.item, session.product));
    return choice !== undefined && choice.unavailable === undefined && selected != null && sameItem(selected.product, choice.item)
        && selected.units.length === choice.units.length && selected.units.every(unit => choice.units.includes(unit))
        && sameItem(session.setpoint.item, choice.item);
}

const THEME_CHOICES = [
    { scheme: 'dark', label: 'Theme: Dark', icon: DarkModeOutlined },
    { scheme: 'light', label: 'Theme: Light', icon: LightModeOutlined },
    { scheme: 'system', label: 'Theme: Auto (device)', icon: BrightnessAutoOutlined },
] satisfies { scheme: DisplayScheme; label: string; icon: typeof DarkModeOutlined }[];

/** JSON that parses and is not a build file: an export of the Sidecar mod, which the site no longer reads */
function isSidecarExportText(text: string): boolean {
    try {
        return !isBuildFile(JSON.parse(text));
    } catch {
        return false;
    }
}

/** The entity number of each pasted machine, by its row id in the paste */
const machineNumbersOf = (pasted: PastedBlueprint): Map<number, number> =>
    new Map(pasted.entities.flatMap(entity => entity.row?.list === 'machines' ? [[entity.row.id, entity.entity_number] as const] : []));

/** A unit plan's candidate with the values typed over its machines; the plan's own candidate where none was typed */
function withUnitOverrides(candidate: Config, kept_of: ReadonlyMap<number, number>, number_of: ReadonlyMap<number, number>, overrides: MachineOverrides): Config {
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
function overridesInEveryCopy(plan: RepeatedUnitConversionPlan, typed: MachineOverrides, machines: readonly { id: number; recipe: MachineFormData['recipe'] }[],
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
function crossingText(warning: PasteReferenceWarning): string {
    const imported = warning.direction === 'incoming-to-retained';
    return `${imported ? 'Imported' : 'Retained'} ${entityLabel(warning.owner_type, warning.owner_id)} ${warning.slot}`
        + ` → ${imported ? 'retained' : 'imported'} ${entityLabel(warning.endpoint_type, warning.endpoint_id)}`
        + (warning.destination_exists ? '.' : ' (missing from the resulting build).');
}

interface PendingImport extends PastedEntities {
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

/** What the intro card starts in here */
export interface BuildEntryHandle {
    /** Reads the clipboard, so it must be called from the click itself */
    pasteFromFactorio: () => void;
    openExamples: () => void;
}

interface ConfigImportExportProps {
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
interface PreparedLink {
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

export function ConfigImportExport({
    ref,
    config,
    current_form,
    target: current_target,
    onImport,
    onApplyPaste,
    onReset,
    onBuildReplaced,
    onUndoable,
    onShowIntro,
    paste_is_next_step,
    build_name,
    build_title,
    tools_menu_items = [],
    renderControls, onInstall, onCheckOnly, check_disabled, onOpenResearchProfiles, item_names = [], mined_item_names,
}: ConfigImportExportProps) {
    const file_input_ref = useRef<HTMLInputElement>(null);
    // below 600px the app bar's Paste button says only "Paste", so the title keeps its room
    const theme = useTheme();
    const narrow = useMediaQuery(theme.breakpoints.down('sm'));
    const compact_toolbar = useMediaQuery(theme.breakpoints.down('lg'));
    const notify = useNotify();
    const { itemLabel, names } = useGameNames();
    const { scheme, setScheme } = useDisplayPreferences();
    const dismiss = useDismissMessage();
    // the last error of opening a build file or loading an example, which goes as soon as the player tries again
    const error_id_ref = useRef<number | null>(null);
    const closeLastError = useCallback(() => {
        if (error_id_ref.current !== null) {
            dismiss(error_id_ref.current);
            error_id_ref.current = null;
        }
    }, [dismiss]);

    // State for the hamburger menu
    const [menu_anchor_el, setMenuAnchorEl] = useState<null | HTMLElement>(null);
    const menu_open = Boolean(menu_anchor_el);

    // State for the import confirmation modal
    const [pending_import, setPendingImport] = useState<PendingImport | null>(null);
    const [import_selections, setImportSelections] = useState<ImportSelections>(freshImportSelections);
    // the paste setpoint row's field that holds a bad entry; Import stays off while it does
    const [setpoint_draft, setSetpointDraft] = useState<'rate' | 'copies' | null>(null);
    // the unit plan chosen for this exact preview, and the values typed over its machines, by the entity number of the pasted machine each keeps
    const [planned, setPlanned] = useState<{ source: PendingImport; plan: RepeatedUnitConversionPlan; overrides: MachineOverrides } | null>(null);

    // Consent belongs to this exact preview. Identity checks invalidate it in the same render as any change.
    const [acknowledged, setAcknowledged] = useState<{
        incoming: PendingImport; current: ConfigFormData; selections: ImportSelections;
    } | null>(null);
    const preview = pending_import ? pastePreview(current_form, pending_import, import_selections) : null;
    const blueprint = pending_import?.blueprint;
    const product_mode = blueprint?.product !== undefined;
    const section_product_mode = product_mode && blueprint.selection.length > 0;
    const current_product = blueprint !== undefined && hasCurrentProduct(blueprint);
    const writes_target = current_product || import_selections.target;
    const prospective_inserters = pending_import && preview?.counts.find(row => row.category === 'inserters')?.replacing ? pending_import.inserters : current_form.inserters;
    const prospective_machines = pending_import && preview?.counts.find(row => row.category === 'machines')?.replacing ? pending_import.machines : current_form.machines;
    const prospective_target = writes_target && pending_import?.fill ? pending_import.fill.values : current_target;
    const acknowledged_current = acknowledged?.incoming === pending_import && acknowledged?.current === current_form
        && acknowledged?.selections === import_selections;
    if (acknowledged && !acknowledged_current) setAcknowledged(null);
    // the last ask of a pasted blueprint is out: the preview still holds the answer of the ask before it
    const [blueprint_ask_out, setBlueprintAskOut] = useState(false);
    // the dialog's session and setpoint tick as they are now, for an answer that comes in after the user changed them
    const live_blueprint_ref = useRef<{ session: BlueprintSession | undefined; ticked: boolean }>({ session: undefined, ticked: false });
    useEffect(() => {
        live_blueprint_ref.current = { session: pending_import?.blueprint, ticked: import_selections.target };
    }, [pending_import, import_selections.target]);
    // the panel of a pasted blueprint shows the layout once a question was asked, so the dialog is wider then
    const blueprint_asked = pending_import?.blueprint !== undefined && !pending_import.reduction
        && (pending_import.blueprint.pasted.questions.length > 0 || Object.keys(pending_import.blueprint.answers).length > 0);
    // a pasted blueprint imports nothing while a blocking question is open, after its last ask failed, or while its last ask is out
    const blueprint_state: PasteState['blueprint'] = pending_import?.blueprint
        ? { questions: pending_import.blueprint.pasted.questions.filter(isBlockingQuestion).length, failed: pending_import.blueprint.failed, asking: blueprint_ask_out,
            missing_circuit_recipes: pending_import.blueprint.pasted.missing_circuit_recipes,
            requester_blockers: pending_import.blueprint.pasted.requester_blockers,
            choosing_product: product_mode && !current_product ? (section_product_mode ? 'section' : 'blueprint') : undefined } : null;
    // the paste's own causes, with no split: the split's candidate rests on these, so it cannot read its own
    const paste_causes = pending_import && preview ? pasteBlockers({ preview, writes_setpoint: writes_target && pending_import.fill != null,
        blueprint: blueprint_state, itemLabel, acknowledged: acknowledged_current }) : [];

    // Simplification can replace a complete import, never a category the user chose to retain.
    const complete_preview = pending_import && !pending_import.reduction && paste_causes.length === 0
        && preview?.counts.every(row => (row.incoming === 0 || row.replacing) && (row.current === 0 || row.replacing));
    const pasted_blueprint = pending_import?.blueprint;
    const picked_units = pasted_blueprint?.pasted.selection?.units;
    const section_copies = picked_units?.length ? pasted_blueprint?.pasted.parts.find(part => part.copies !== undefined
        && part.units.length === picked_units.length && part.units.every(key => picked_units.includes(key)))?.copies : undefined;
    const no_suggestion = pasted_blueprint !== undefined && Option.isNone(pasted_blueprint.pasted.suggested_target);
    let structure_source: RepeatedUnitSource | null = null;
    let simplification_config: Config | null = null;
    if (complete_preview && pending_import) {
        const rows = {
            machines: pending_import.machines,
            inserters: pending_import.inserters,
            belts: pending_import.belts,
            chests: pending_import.chests,
            ...(pending_import.drills.length > 0 && { drills: { configs: pending_import.drills } }),
        };
        if (no_suggestion) {
            if (rows.machines.length > 0) {
                const settings = current_form.overrides === undefined ? {} : { overrides: current_form.overrides };
                structure_source = { ...rows, ...settings,
                    ...(pending_import.output_lines != null && { output_lines: pending_import.output_lines }) };
                if (writes_target && pending_import.fill && prospective_target.item !== null) {
                    simplification_config = { ...rows, ...settings, setpoint: { ...prospective_target, item: prospective_target.item } };
                }
            }
        } else if (pending_import.fill && prospective_target.item !== null) {
            simplification_config = { ...formDataToConfig(current_form), ...rows, setpoint: { ...prospective_target, item: prospective_target.item } };
        }
        if (simplification_config) {
            // Prove the split with the output lines of these pasted rows and the setpoint it will use.
            const lines = pending_import.output_lines;
            const output_lines = lines == null ? null
                : outputLinesAtSetpoint(lines, pending_import.output_lines_item ?? null, simplification_config.setpoint);
            if (output_lines === null) delete simplification_config.output_lines;
            else simplification_config.output_lines = output_lines;
            delete simplification_config.output_belt;
            if (section_copies !== undefined) simplification_config.fluid_topology = pending_import.fluid_topology;
        }
    }

    const structure = usePlanStructure(structure_source);
    const { answer: plan_as, pending: checking_plan } = usePlanAs(pasted_blueprint ? simplification_config : null, no_suggestion ? pasted_blueprint : undefined);
    const plan_preview = !simplification_config && structure_source && pasted_blueprint
        ? { ...structure_source, setpoint: prospective_target } : simplification_config;
    const setpoint_prompt = !no_suggestion ? undefined : pending_import?.fill == null ? 'Set a setpoint to check these splits.'
        : !writes_target ? 'Select the Setpoint box to check these splits.' : undefined;
    const manual_plan = planned?.source === pending_import ? planned : null;
    const default_copy_plan = section_copies !== undefined && !pasted_blueprint?.prefer_whole_section;
    const source_key = simplification_config ? JSON.stringify(canonicalRate(simplification_config)) : null;
    const chosen_split = plan_as?.kind === 'available' ? plan_as.splits.find(choice => choice.kind === 'available'
        && choice.plan.source_config_key === source_key && (manual_plan ? choice.plan === manual_plan.plan
            : default_copy_plan && choice.split === section_copies)) : undefined;
    const selected_plan = chosen_split?.kind === 'available' ? chosen_split.plan : null;
    const copy_fallback_reason = simplification_config ? 'The copies split did not pass Check.'
        : pending_import?.fill ? 'Select the Setpoint box to check the copies split.' : 'Set a setpoint to check the copies split.';
    // a unit plan lists its kept machines, numbered as imported: each keeps a pasted machine, whose row in the paste it reads
    const kept_of = selected_plan && pending_import ? new Map(selected_plan.retained.machines.flatMap(it => {
        const source = it.source_id ?? pending_import.machines[it.source_index]?.id;
        return source === undefined ? [] : [[it.result_id, source] as const];
    })) : null;
    const candidate = selected_plan && pending_import?.blueprint && manual_plan ? withUnitOverrides(selected_plan.candidate, kept_of!, machineNumbersOf(pending_import.blueprint.pasted), manual_plan.overrides)
        : selected_plan?.candidate;
    // what Import applies: a repeated-unit candidate replaces the original rows, with its own output lines, never the original paste's
    const selected_incoming = selected_plan && candidate && pending_import ? { ...pending_import, machines: candidate.machines, inserters: candidate.inserters,
        belts: candidate.belts, chests: candidate.chests ?? [], drills: candidate.drills?.configs ?? [],
        fluid_topology: candidate.fluid_topology,
        ground_inserters: remapGroundInserters(pending_import.ground_inserters, (list, id) =>
            selected_plan.retained[list].find(row => (row.source_id ?? row.source_index + 1) === id)?.result_id),
        output_lines: candidate.output_lines ?? null, output_lines_item: candidate.output_lines === undefined ? null : candidate.setpoint.item,
        fill: { ...pending_import.fill!, values: candidate.setpoint } } : pending_import;
    const selected_selections = candidate || current_product ? { ...import_selections, target: true } : import_selections;
    const selected_policy = candidate ? 'complete-candidate' : 'selected-parts';
    const selected_preview = selected_incoming ? pastePreview(current_form, selected_incoming, selected_selections, selected_policy) : null;
    const selected_blueprint_state = blueprint_state && pasted_blueprint && pending_import && selected_incoming
        ? { ...blueprint_state, pasteCauses: selectedPasteCauses(pasted_blueprint.pasted,
            selected_plan === null ? null : { plan: selected_plan, source: pending_import, result: selected_incoming }) }
        : blueprint_state;
    // the setpoint Import writes: the chosen split's, the fallback's or the whole build's, as Import would apply it. Its rate
    // is checked for the exact precision at its own Copies, never at those of a plan Import will not use; while a copy
    // section's split is being checked, which plan Import uses is not known yet
    const written_setpoint = selected_selections.target ? selected_incoming?.fill?.values : undefined;
    const setpoint_precision = written_setpoint && !(default_copy_plan && checking_plan)
        ? ratePrecisionProblem(written_setpoint.items_per_second, written_setpoint.copies) : null;
    // why Import is off: the causes of what Import would apply, the candidate's where a split is picked
    const import_causes = selected_incoming && selected_preview ? pasteBlockers({ preview: selected_preview,
        writes_setpoint: selected_selections.target && selected_incoming.fill != null, blueprint: selected_blueprint_state, itemLabel, acknowledged: acknowledged_current,
        setpoint_draft, setpoint_precision }) : [];
    if (default_copy_plan && checking_plan) import_causes.push({ code: 'asking', text: 'Checking this section for import as copies…', progress: true });
    const can_import = pending_import !== null && import_causes.length === 0;
    // the build after import, as Import makes it: the paste's rows where they replace, the current build's where they do not
    const importedForm = (): ConfigFormData | null => {
        if (!pending_import || !selected_incoming) return null;
        const fill = selected_selections.target ? selected_incoming.fill : null;
        const blueprint = pending_import.blueprint;
        return applyPaste(current_form, selected_incoming, selected_selections, fill?.values,
            blueprint ? { research: selected_plan ? researchForPlan(blueprint.pasted.research, selected_plan) : blueprint.pasted.research,
                copy_offset: candidate ? candidate.setpoint.copy_offset ?? null : blueprint.pasted.copy_offset } : undefined, selected_policy);
    };
    // the clock generator's refusals of the inserters of the build after import, asked again whenever that build changes
    const refusal_config = (() => {
        if (!pending_import || import_causes.some(cause => cause.code === 'nothing' || cause.code === 'product')) return null;
        const form = importedForm();
        return form === null ? null : formDataToConfig(form);
    })();
    const refusal_snapshot = useConfigSnapshot(refusal_config);
    const refusal_key = refusal_snapshot?.key ?? null;
    const [clock_refusals, setClockRefusals] = useState<{ key: string; refusals: readonly PasteRefusal[] } | null>(null);
    useEffect(() => {
        if (refusal_snapshot === null) return;
        const { key: refusal_key, config } = refusal_snapshot;
        let live = true;
        // an answer that is no list (none, or a failed ask) shows no refusal: Check still refuses the build after import
        askEngine({ kind: 'paste-refusals', config }).then(
            refusals => { if (live) setClockRefusals({ key: refusal_key, refusals: Array.isArray(refusals) ? refusals : [] }); },
            () => { if (live) setClockRefusals({ key: refusal_key, refusals: [] }); });
        return () => { live = false; };
    }, [refusal_snapshot]);
    const refusals = clock_refusals !== null && clock_refusals.key === refusal_key ? clock_refusals.refusals : [];
    // a refused capture of an inserter imported with its pasted id is said in its note's words, and that note leaves Notes
    const pasted_inserters = pending_import?.blueprint && !candidate && selected_preview?.counts.find(row => row.category === 'inserters')?.replacing === true
        ? pending_import.blueprint.pasted : null;
    const notes_shown_as_causes = new Set<ImportNote>();
    const ground_inserters = selected_incoming?.ground_inserters ?? [];
    if (ground_inserters.length > 0) {
        for (const note of pasted_blueprint?.pasted.notes ?? []) {
            if (note.code.startsWith('inserter-left-out:ground-')) notes_shown_as_causes.add(note);
        }
    }
    const requester_notes = pending_import?.blueprint?.pasted.notes.filter(note => note.code === 'chest:requester-stock') ?? [];
    for (const note of requester_notes) notes_shown_as_causes.add(note);
    const clock_causes = refusals.map(refusal => {
        if (refusal.kind !== 'capture') return refusal.text;
        const id = refusal.inserter_ids[0];
        const entity = pasted_inserters?.entities.find(it => it.row?.list === 'inserters' && it.row.id === id);
        const note = entity && pasted_inserters!.notes.find(it => it.entity_number === entity.entity_number && it.code.startsWith('pickup:'));
        if (note) notes_shown_as_causes.add(note);
        return `${entityLabel('inserter', id)}: ${note ? noteText(note) : refusal.text}`;
    });
    const import_errors = import_causes.filter(cause => !cause.progress);
    // a wait that is not the first cause stands in a line of its own, so the line of the first cause does not hide it
    const later_progress = import_causes.slice(1).find(cause => cause.progress);
    // what each category row does not import of what the paste read, by reason: of the import's own answer, never of a split or a selection
    const left_out: Partial<Record<PasteCategory, string | null>> = pending_import?.blueprint && !pending_import.reduction
        ? Object.fromEntries(PASTE_CATEGORIES.map(category => [category, leftOutLine(category, pending_import.blueprint!.pasted)])) : {};
    const displayed_setpoint = candidate?.setpoint ?? pending_import?.blueprint?.setpoint;
    const imported_copies = (selected_selections.target ? selected_incoming?.fill?.values.copies : undefined) ?? current_target.copies;
    const fluid_products = pending_import?.blueprint?.pasted.fluid_products ?? [];
    const pasted = pending_import?.blueprint?.pasted;
    const paste_setpoint_refusal = pasted?.setpoint_refusal;
    const show_paste_setpoint_refusal = paste_setpoint_refusal !== undefined && (
        !pending_import?.fill || paste_setpoint_refusal.code !== 'unsupported-fluid-recipe'
        || pasted?.machines.some(machine => machine.recipe.name !== paste_setpoint_refusal.recipe)
    );
    // the items the paste names, each once: their qualities are picked in the item picker's quality row
    const file_items = [
        ...(pasted?.questions.flatMap(question => question.candidates) ?? []),
        ...(pasted?.belts.flatMap(belt => belt.lanes.map(lane => lane.ingredient)) ?? []),
        ...(pasted?.inserters.flatMap(inserter => inserter.filters ?? []) ?? []),
        ...(pasted?.products?.map(product => product.item) ?? []),
        ...(pasted?.suggested_target._tag === 'Some' ? [pasted.suggested_target.value.target.item] : []),
    ].filter(isItemRef);
    const paste_item_names = [...new Set([...item_names, ...file_items.map(item => item.name)])];
    const paste_setpoint_items = [...new Set([...paste_item_names, ...fluid_products.map(item => item.name)])];
    // the unit is the product's own: a fluid's, whether or not a pasted machine makes it
    const fluid_selected = displayed_setpoint !== undefined && displayed_setpoint.item !== null && FLUIDS.has(displayed_setpoint.item.name);
    const modeled_fluid = displayed_setpoint !== undefined && modeledFluidProducts(candidate?.fluid_topology
        ?? pending_import?.blueprint?.pasted.fluid_topology).some(entry => sameItem(entry, displayed_setpoint.item));
    const selected_inserters = candidate?.inserters ?? prospective_inserters;
    const selected_machines = candidate?.machines ?? prospective_machines;
    const unit_outline = planUnitOutline(plan_as, selected_plan, structure);
    const force_full_import = !pending_import?.blueprint && simplification_config !== null && pending_import?.repeated_source_key === JSON.stringify(canonicalRate(simplification_config));

    // the Paste from Factorio dialog, open when the clipboard could not be used, with why
    const [paste_dialog, setPasteDialog] = useState<{ prompt: PastePrompt | null; id: number; session: number } | null>(null);
    const paste_request_ref = useRef(0);
    const paste_busy_ref = useRef(false);
    const prompt_count_ref = useRef(0);
    const showPastePrompt = useCallback((prompt: PastePrompt) => {
        const id = ++prompt_count_ref.current;
        const session = paste_request_ref.current;
        setPasteDialog(current => ({ prompt, id, session: current?.session ?? session }));
    }, []);
    const resetPasteFlow = useCallback(() => {
        // A closed or replaced paste must not be reopened by an older clipboard read or engine response.
        paste_request_ref.current++;
        paste_busy_ref.current = false;
        setPendingImport(null);
        setPlanned(null);
        setBlueprintAskOut(false);
        setPasteDialog(null);
        setAcknowledged(null);
        setImportSelections(freshImportSelections());
    }, []);
    // what had the focus when the confirm dialog opened, for it to go back to; see handleConfirmExited
    const confirm_opener_ref = useRef<Element | null>(null);
    const [examples_open, setExamplesOpen] = useState(false);

    const handleExport = useCallback(() => {
        if (!config) return;
        const json_string = configurationFileText(config);
        const blob = new Blob([json_string], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = buildFileName(build_title);
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        notify({ severity: 'success', text: SAVED_MESSAGE });
    }, [config, build_title, notify]);

    const handleCopyConfiguration = useCallback(() => {
        if (!config) return;
        let writing: Promise<void>;
        try {
            writing = navigator.clipboard.writeText(configurationFileText(config));
        } catch (error) {
            // no clipboard API: a page not served over https, or an old browser
            writing = Promise.reject(error);
        }
        writing.then(
            () => notify({ severity: 'success', text: CONFIG_COPIED_MESSAGE }),
            () => notify({ severity: 'error', text: CONFIG_COPY_FAILED_MESSAGE }),
        );
    }, [config, notify]);

    // the share link, made when the menu opens: the copy then runs inside the click, which a browser asks of it
    const prepared_link_ref = useRef<PreparedLink | null>(null);
    const [fallback_link, setFallbackLink] = useState<string | null>(null);
    const prepareShareLink = useCallback((): PreparedLink | null => {
        if (!config || !canShare()) return null;
        const tag = `${configKeyOf(config)}\n${build_name ?? ''}`;
        if (prepared_link_ref.current?.tag === tag) return prepared_link_ref.current;
        const prepared: PreparedLink = {
            tag,
            promise: encodeShareLink({ name: build_name, config }, window.location.origin + window.location.pathname),
            link: null,
        };
        prepared.promise.then((link) => { prepared.link = link; }, () => {});
        prepared_link_ref.current = prepared;
        return prepared;
    }, [config, build_name]);

    const handleCopyShareLink = useCallback(() => {
        const prepared = prepareShareLink();
        if (!prepared) {
            notify({ severity: 'error', text: SHARE_UNSUPPORTED_MESSAGE });
            return;
        }
        const copy = (link: string) => {
            const notice = shareLinkNotice(link.length);
            if (notice === 'too-long') {
                notify({ severity: 'error', text: SHARE_TOO_BIG_MESSAGE });
                return;
            }
            const copied = () => notify(notice === 'long'
                ? { severity: 'warning', text: shareLongMessage(link.length) }
                : { severity: 'success', text: SHARE_COPIED_MESSAGE });
            let writing: Promise<void>;
            try {
                writing = navigator.clipboard.writeText(link);
            } catch (error) {
                // no clipboard API: a page not served over https, or an old browser
                writing = Promise.reject(error);
            }
            writing.then(copied, () => setFallbackLink(link));
        };
        if (prepared.link !== null) {
            copy(prepared.link);
        } else {
            prepared.promise.then(copy, (error) => {
                console.error('Share link error:', error);
                notify({ severity: 'error', text: SHARE_UNSUPPORTED_MESSAGE });
            });
        }
    }, [prepareShareLink, notify]);

    const handleImportClick = useCallback(() => {
        file_input_ref.current?.click();
    }, []);

    // a file, paste or example whose configuration the site does not read: the message, with Paste a blueprint
    const [refused, setRefused] = useState<RefusedKind | null>(null);
    const closeRefused = useCallback(() => setRefused(null), []);

    /** Replaces the build with the one a build file holds; throws when the text is not one; refuses one of another format */
    const importConfigText = useCallback(async (text: string, undo_message: string, prototype_source?: 'sample') => {
        // values out of bounds are kept, for the form to show; only a broken file is rejected
        let parsed_config: Config;
        try {
            parsed_config = await askEngine({ kind: 'config-file', config: readConfigFile(text) });
        } catch (error) {
            const refusal = refusedConfigOf(error);
            if (refusal === null) throw error;
            setRefused(refusal);
            return;
        }
        // its Undo message says what replaced the build
        onUndoable(undo_message);
        onImport(parsed_config, prototype_source);
        onBuildReplaced();
    }, [onImport, onBuildReplaced, onUndoable]);

    // the research profiles, for the chooser of a pasted blueprint; the choice is remembered
    const [profile_store] = useState(() => openProfileStore(page_storage));
    const blueprint_ask_ref = useRef(0);
    /** Asks the import for the session, with `item`: the item of the setpoint that holds after import */
    const askBlueprint = useCallback((session: Pick<BlueprintSession, 'text' | 'answers' | 'inserter_filters' | 'profile_id' | 'setpoint' | 'selection' | 'product'>, item: ItemRef | null) => {
        const entry = profile_store.find(session.profile_id) ?? profile_store.find(STARTING_TEMPLATE_ID)!;
        const research: ImportInputs['research'] = researchChoiceOf(entry);
        return askEngine({ kind: 'pasted-blueprint', text: session.text, inputs: {
            research, answers: session.answers, setpoint: {
                ...(item !== null && !(session.selection.length > 0 && session.product !== undefined) && { item }),
                copies: session.setpoint.copies,
            },
            ...(Object.keys(session.inserter_filters).length > 0 && { inserter_filters: session.inserter_filters }),
            ...(session.selection.length > 0 && { selection: session.selection }),
            ...(isItemRef(session.product) && (session.selection.length > 0
                ? { section_product: session.product } : { product: session.product })),
        } });
    }, [profile_store]);

    /** What the confirm dialog shows of a pasted blueprint: its lists, with the values the user typed over */
    const pendingOf = useCallback((session: BlueprintSession): PendingImport => {
        const { pasted } = session;
        const number_of = machineNumbersOf(pasted);
        const machines = pasted.machines.map(machine => {
            const typed = session.overrides[number_of.get(machine.id) ?? -1];
            return typed ? { ...machine, ...typed } : machine;
        });
        const suggestion = Option.toNullable(pasted.suggested_target);
        const values = { ...session.setpoint, ...(pasted.copy_offset !== null && { copy_offset: { ...pasted.copy_offset } }) };
        return {
            ...pasted, machines, blueprint: session,
            fill: values.item === null ? null : { values: { ...values, item: values.item }, source: suggestion?.source ?? 'inferred',
                ...(suggestion?.belt_limit !== undefined && { belt_limit: suggestion.belt_limit }),
                ...(suggestion?.build_limit !== undefined && { build_limit: suggestion.build_limit }) },
        };
    }, []);

    /**
     * The item of the setpoint that holds after import: the row's where it is ticked and has an item (Apply writes a row
     * with no item nowhere), or where the user's build has none; else the user's build's, which the import keeps
     */
    const heldItem = useCallback((session: Pick<BlueprintSession, 'setpoint' | 'product'>, ticked: boolean) => {
        if (session.product !== undefined) return session.product;
        return (ticked && session.setpoint.item !== null) || current_target.item === null ? session.setpoint.item : current_target.item;
    }, [current_target.item]);

    /**
     * The row where the paste suggests no setpoint: empty, as over a build with no setpoint, never the user's build's setpoint;
     * the copies are kept
     */
    const emptyRow = useCallback((copies: number): BlueprintSession['setpoint'] => {
        const empty = current_target.item === null ? current_target : createDefaultConfig().setpoint;
        return { item: empty.item, items_per_second: empty.items_per_second, copies };
    }, [current_target]);

    /**
     * Asks the import for the session's inputs, with the item that holds after import (`ticked`: the setpoint row is ticked).
     * While the row's setpoint is the import's suggestion (the user typed none), it follows the suggestion, which an answer
     * can change, and is emptied where the answer suggests none; the import is asked once more where that changes the item
     * that holds, which can settle a drill's ore. Gives the item the answer was asked with.
     */
    const settle = useCallback(async (
        session: Omit<BlueprintSession, 'pasted' | 'failed'>, ticked: boolean, followSuggestion: () => boolean = () => true,
    ): Promise<{ session: Omit<BlueprintSession, 'pasted' | 'failed'>; answer: Awaited<ReturnType<typeof askBlueprint>>; item: ItemRef | null }> => {
        let item = heldItem(session, ticked);
        let answer = await askBlueprint(session, item);
        if (answer.kind !== 'build') return { session, answer, item };
        if ((answer.products?.length ?? 0) <= 1 && session.product !== undefined) {
            const had_product = session.product !== null;
            session = { ...session, product: undefined, suggested: true, item_edited: false,
                setpoint: emptyRow(session.setpoint.copies) };
            if (had_product) {
                // An explicit product request can still return a cut when only one product remains.
                item = heldItem(session, ticked);
                answer = await askBlueprint(session, item);
                if (answer.kind !== 'build') return { session, answer, item };
            }
        }
        if ((answer.products?.length ?? 0) <= 1 && session.suggested && followSuggestion()) {
            const suggestion = Option.toNullable(answer.suggested_target);
            if (session.item_edited && !sameItem(suggestion?.target.item, item)) return { session, answer, item };
            const filled = suggestion === null ? null : targetToFill(suggestion);
            const setpoint = filled === null ? emptyRow(session.setpoint.copies)
                : { item: filled.item, items_per_second: filled.items_per_second, copies: session.setpoint.copies };
            session = { ...session, setpoint };
            const moved_item = heldItem(session, ticked);
            if (!sameItem(moved_item, item)) {
                item = moved_item;
                answer = await askBlueprint(session, item);
                if (answer.kind !== 'build') return { session, answer, item };
            }
        }
        if ((answer.products?.length ?? 0) > 1) {
            const suggestion = Option.toNullable(answer.suggested_target);
            const product = session.product ?? null;
            const valid = product !== null && suggestion !== null && sameItem(answer.selection?.product, product) && sameItem(suggestion.target.item, product);
            const setpoint = valid
                ? { ...session.setpoint, item: product, items_per_second: session.suggested ? targetToFill(suggestion).items_per_second : session.setpoint.items_per_second }
                : emptyRow(session.setpoint.copies);
            return { session: { ...session, product, setpoint, suggested: session.product === undefined || session.suggested, item_edited: false },
                answer, item: product };
        }
        return { session, answer, item };
    }, [askBlueprint, heldItem, emptyRow]);

    /** Reads a pasted blueprint through the import and opens the confirm dialog for it, or says why it could not */
    const startBlueprintPaste = useCallback(async (text: string, request: number): Promise<PastePrompt | null> => {
        // the profiles as the profiles dialog left them
        profile_store.reload();
        const profile_id = profile_store.startingId();
        // the row is ticked where the user's build has no setpoint; it always starts from the paste's own suggestion, and is
        // empty, as over a build with no setpoint, where the paste suggests none; the copies start from the user's build
        const ticked = current_target.item === null;
        const asked = { text, answers: {}, inserter_filters: {}, profile_id, overrides: {}, selection: [], suggested: true, item_edited: false, setpoint: emptyRow(current_target.copies) };
        const ask = ++blueprint_ask_ref.current;
        let settled: Awaited<ReturnType<typeof settle>>;
        try {
            settled = await settle(asked, ticked);
        } catch (error) {
            if (request !== paste_request_ref.current) return null;
            console.error('Blueprint paste error:', error);
            return BLUEPRINT_FAILED_PROMPT;
        }
        if (request !== paste_request_ref.current || ask !== blueprint_ask_ref.current) return null;
        const { answer } = settled;
        if (answer.kind === 'problem') return BLUEPRINT_PROMPTS[answer.problem];
        confirm_opener_ref.current = document.activeElement;
        setBlueprintAskOut(false);
        setPendingImport(pendingOf({ ...settled.session, pasted: answer, failed: false }));
        // everything there is; the setpoint only where the user's build has none
        setImportSelections({ target: ticked, machines: true, drills: true, inserters: true, belts: true, chests: true });
        return null;
    }, [settle, current_target, emptyRow, pendingOf, profile_store]);

    /** Asks the import again for a changed session (`ticked`: the setpoint row is ticked), and shows its answer once it is in */
    const askAgain = useCallback((first: BlueprintSession, first_ticked: boolean) => {
        const ask = ++blueprint_ask_ref.current;
        const request = paste_request_ref.current;
        const isCurrent = () => ask === blueprint_ask_ref.current && request === paste_request_ref.current;
        // A pick can keep the item already asked for. Use that answer without asking for its suggestion's item.
        const followSuggestion = () => {
            const live = live_blueprint_ref.current.session;
            return isCurrent() && (!live?.item_edited || (live.suggested && sameItem(live.setpoint.item, first.setpoint.item)));
        };
        setBlueprintAskOut(true);
        // Edits made while the ask was out are in the live session.
        const withTyped = (answered: BlueprintSession, live: BlueprintSession | undefined): BlueprintSession => {
            if (!live) return answered;
            if (answered.product !== undefined) {
                const rate = hasCurrentProduct(answered) && sameItem(live.product, answered.product) && !live.suggested
                    ? live.setpoint.items_per_second : answered.setpoint.items_per_second;
                return { ...answered, overrides: live.overrides, suggested: !sameItem(live.product, answered.product) || live.suggested,
                    setpoint: { ...answered.setpoint, items_per_second: rate } };
            }
            if (live.product !== undefined) return { ...answered, overrides: live.overrides };
            // the rate follows the suggestion only while the live setpoint still does
            const rate = live.suggested ? answered.setpoint.items_per_second : live.setpoint.items_per_second;
            const item = live.item_edited ? live.setpoint.item : answered.setpoint.item;
            return { ...answered, overrides: live.overrides, suggested: live.suggested, item_edited: live.item_edited,
                setpoint: { ...answered.setpoint, item, items_per_second: rate } };
        };
        const keepTyped = (answered: BlueprintSession) => (previous: PendingImport | null): PendingImport => pendingOf(withTyped(answered, previous?.blueprint));
        const run = (next: BlueprintSession, ticked: boolean) => {
            const failed = (previous: PendingImport | null): PendingImport => pendingOf({ ...(previous?.blueprint ?? next), failed: true });
            settle(next, ticked, followSuggestion).then(({ session, answer, item }) => {
                if (!isCurrent()) return;
                if (answer.kind !== 'build') {
                    setBlueprintAskOut(false);
                    setPendingImport(failed);
                    return;
                }
                const selection = answer.selection?.product === undefined ? answer.selection?.units ?? [] : session.selection;
                const answered: BlueprintSession = { ...session, selection, pasted: answer, failed: false };
                setPendingImport(keepTyped(answered));
                // an edit made while the ask was out can change the item that holds after import (a typed rate ticks the row,
                // which then holds the answer's item): the import is asked once more with that item, and Import stays off till then
                const live = live_blueprint_ref.current;
                const shown = withTyped(answered, live.session);
                if (!sameItem(heldItem(shown, live.ticked), item)) {
                    run(shown, live.ticked);
                    return;
                }
                setBlueprintAskOut(false);
            }, error => {
                if (!isCurrent()) return;
                console.error('Blueprint paste error:', error);
                setBlueprintAskOut(false);
                setPendingImport(failed);
            });
        };
        run(first, first_ticked);
    }, [pendingOf, settle, heldItem]);

    /** A change in the dialog of a pasted blueprint; the import is asked again where the change can move what it gives */
    const changeBlueprint = useCallback((change: Partial<Pick<BlueprintSession, 'answers' | 'inserter_filters' | 'profile_id' | 'setpoint' | 'item_edited' | 'overrides' | 'selection' | 'product' | 'prefer_whole_section'>>) => {
        const current = pending_import?.blueprint;
        if (!current) return;
        const fluids = current.pasted.fluid_products ?? [];
        // Switching between product units updates an auto-filled rate. A typed rate stays with the user's edit.
        const changed_target = change.setpoint;
        const follows = current.suggested && change.item_edited === true && changed_target !== undefined
            && fluids.some(entry => sameItem(entry, current.setpoint.item) || sameItem(entry, changed_target.item));
        // a setpoint the user typed is theirs: it no longer follows the suggestion, and the row is ticked for it
        const next: BlueprintSession = { ...current, ...change, ...(change.setpoint && { suggested: follows }),
            ...(change.selection !== undefined && { prefer_whole_section: false }),
            ...((change.product !== undefined || (change.selection !== undefined && current.product !== undefined)) && {
                // A shared boundary can carry a different item in the next selection.
                answers: Object.fromEntries(Object.entries(current.answers).filter(([key]) => !/^lane-(export|supply):/.test(key))),
                product: change.product, setpoint: emptyRow(current.setpoint.copies), suggested: true, item_edited: false,
            }) };
        if (change.setpoint) setImportSelections(selections => selections.target ? selections : { ...selections, target: true });
        const ticked = change.setpoint !== undefined || import_selections.target;
        const asks = change.answers !== undefined || change.inserter_filters !== undefined || change.profile_id !== undefined || change.selection !== undefined
            || change.product !== undefined
            || (change.setpoint !== undefined && change.setpoint.copies !== current.setpoint.copies)
            || !sameItem(heldItem(next, ticked), heldItem(current, import_selections.target));
        setPendingImport(pendingOf(next));
        if (asks) askAgain(next, ticked);
    }, [pending_import, pendingOf, askAgain, heldItem, emptyRow, import_selections.target]);

    /**
     * Reads a paste and opens the confirm dialog for it: a blueprint goes through the import; JSON is a build file, to open
     * with Open, or an export of the Sidecar mod, which gets its message. Returns why it could not, for the Paste from
     * Factorio dialog to say, or null once the confirm dialog or a message is open.
     */
    const startPaste = useCallback(async (text: string, request = ++paste_request_ref.current): Promise<PastePrompt | null> => {
        if (request !== paste_request_ref.current) return null;
        if (text.trim() === '') return PASTE_PROMPTS.empty;
        if (!isJsonText(text)) return startBlueprintPaste(text.trim(), request);
        // a build file of another format is refused here as when it is opened; one of this format is opened with Open
        let value: unknown;
        try {
            value = JSON.parse(text);
        } catch {
            value = undefined;
        }
        const format = isBuildFile(value) ? configFormatProblem(value) : null;
        if (format !== null) {
            setRefused(format);
            return null;
        }
        // a build file of this format is opened with Open, unless it states a retired setting, which Open refuses too: its
        // message names the field. Any other JSON is an export of the Sidecar mod, no longer read
        if (value === undefined) return PASTE_PROMPTS['not-json'];
        if (isBuildFile(value)) {
            const retired = retiredPeriodSettingsProblem(value);
            return retired === null ? PASTE_PROMPTS['build-file'] : { severity: 'warning', text: retired };
        }
        setRefused('sidecar');
        return null;
    }, [startBlueprintPaste]);

    const handleFileChange = useCallback(
        async (event: React.ChangeEvent<HTMLInputElement>) => {
            const input = event.target;
            const file = input.files?.[0];
            if (!file) return;
            closeLastError();

            try {
                const content = await file.text();
                if (!isJsonText(content)) {
                    // a blueprint saved to a file goes to the paste
                    const prompt = await startPaste(content);
                    if (prompt) {
                        showPastePrompt(prompt);
                    }
                } else if (isSidecarExportText(content)) {
                    setRefused('sidecar');
                } else {
                    await importConfigText(content, UNDO_IMPORT_MESSAGE);
                }
            } catch (error) {
                console.error('Open configuration file error:', error);
                error_id_ref.current = notify({ severity: 'error', text: openFileProblem(error) });
            }

            // Reset the input so the same file can be opened again
            input.value = '';
        },
        [closeLastError, startPaste, importConfigText, notify, showPastePrompt]
    );

    // the clipboard is read in the click itself: a browser refuses a read after an await or a timer
    const handlePasteFromFactorio = useCallback(() => {
        closeLastError();
        resetPasteFlow();
        const request = paste_request_ref.current;
        let reading: Promise<string>;
        try {
            reading = navigator.clipboard.readText();
        } catch (error) {
            // no clipboard API: a page not served over https, or an old browser
            reading = Promise.reject(error);
        }
        reading.then(
            async (text) => {
                if (request !== paste_request_ref.current) return;
                const prompt = await startPaste(text, request);
                if (request === paste_request_ref.current && prompt) showPastePrompt(prompt);
            },
            () => { if (request === paste_request_ref.current) showPastePrompt(PASTE_PROMPTS.unreadable); },
        );
    }, [closeLastError, startPaste, showPastePrompt, resetPasteFlow]);

    // a paste into the dialog's box, or Continue; one at a time
    const handlePasteSubmit = useCallback(async (text: string) => {
        if (paste_busy_ref.current) return;
        paste_busy_ref.current = true;
        const request = ++paste_request_ref.current;
        const prompt = await startPaste(text, request);
        if (request !== paste_request_ref.current) return;
        paste_busy_ref.current = false;
        if (prompt) {
            showPastePrompt(prompt);
        } else {
            setPasteDialog(null);
        }
    }, [startPaste, showPastePrompt]);

    const handleClosePasteDialog = resetPasteFlow;

    const handlePickExample = useCallback(async (example: ExampleBuild) => {
        setExamplesOpen(false);
        closeLastError();
        try {
            const response = await fetch(`/examples/${example.file}`);
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }
            await importConfigText(await response.text(), exampleUndoMessage(example, itemLabel), 'sample');
        } catch (error) {
            console.error('Example error:', error);
            error_id_ref.current = notify({ severity: 'error', text: EXAMPLE_FAILED_MESSAGE });
        }
    }, [closeLastError, importConfigText, notify, itemLabel]);

    const openExamples = useCallback(() => setExamplesOpen(true), []);
    const handleCloseExamples = useCallback(() => setExamplesOpen(false), []);

    useImperativeHandle(ref, () => ({ pasteFromFactorio: handlePasteFromFactorio, openExamples }), [handlePasteFromFactorio, openExamples]);

    // a plain function: what it applies is made anew at each render
    const handleConfirmImport = () => {
        // the one list of causes the button reads: Import applies nothing while it has any
        if (!pending_import || !selected_incoming || !selected_preview || !can_import) return;
        const next = importedForm();
        if (next === null) return;
        const parts = selected_preview.counts.filter(row => row.replacing)
            .map(row => countOf(row.incoming, row.category.slice(0, -1), row.category));
        if (selected_selections.target && selected_incoming.fill !== null) parts.unshift('Setpoint');

        resetPasteFlow();

        // one Undo for the whole paste, taken before any of it is applied; its message says what was imported
        onUndoable(describePaste(parts));
        onApplyPaste(next);
        onBuildReplaced();
    };

    const handleCancelImport = resetPasteFlow;

    // the dialog puts the focus back itself: on its opener, unless an import took that off the page (the intro card's
    // Paste button, or the paste box), then on the Target Output heading rather than the page's body
    const handleConfirmExited = useCallback(() => {
        const opener = confirm_opener_ref.current;
        confirm_opener_ref.current = null;
        if (opener instanceof HTMLElement && opener.isConnected) {
            opener.focus();
        } else {
            focusSetpointHeading();
        }
    }, []);

    const handleSelectionChange = useCallback((key: keyof ImportSelections) => {
        setPlanned(null);
        setImportSelections(prev => ({
            ...prev,
            [key]: !prev[key],
        }));
    }, []);

    /** Ticks or unticks the setpoint row of a pasted blueprint; the import is asked again where that changes the item that holds after import */
    const toggleBlueprintTarget = useCallback(() => {
        handleSelectionChange('target');
        const current = pending_import?.blueprint;
        const ticked = !import_selections.target;
        if (current && !sameItem(heldItem(current, ticked), heldItem(current, import_selections.target))) askAgain(current, ticked);
    }, [handleSelectionChange, pending_import, import_selections.target, heldItem, askAgain]);

    const handleMenuOpen = useCallback((event: React.MouseEvent<HTMLElement>) => {
        setMenuAnchorEl(event.currentTarget);
        prepareShareLink();
    }, [prepareShareLink]);

    const handleMenuClose = useCallback(() => {
        setMenuAnchorEl(null);
    }, []);

    // Also anchors the help/tool actions opened from More options.
    const menu_button_ref = useRef<HTMLButtonElement>(null);

    // the file picker and the download are only allowed from the click itself: no await or timer before them
    const handleMenuImport = useCallback(() => {
        handleMenuClose();
        handleImportClick();
    }, [handleMenuClose, handleImportClick]);

    const handleMenuExport = useCallback(() => {
        handleMenuClose();
        handleExport();
    }, [handleMenuClose, handleExport]);

    const handleMenuCopyConfiguration = useCallback(() => {
        handleMenuClose();
        handleCopyConfiguration();
    }, [handleMenuClose, handleCopyConfiguration]);

    const handleMenuShare = useCallback(() => {
        handleMenuClose();
        handleCopyShareLink();
    }, [handleMenuClose, handleCopyShareLink]);

    const handleMenuResearchProfiles = useCallback(() => {
        handleMenuClose();
        onOpenResearchProfiles?.();
    }, [handleMenuClose, onOpenResearchProfiles]);

    const handleMenuExamples = useCallback(() => {
        handleMenuClose();
        openExamples();
    }, [handleMenuClose, openExamples]);

    const handleMenuGettingStarted = useCallback(() => {
        handleMenuClose();
        onShowIntro();
    }, [handleMenuClose, onShowIntro]);

    const handleMenuReset = useCallback(() => {
        handleMenuClose();
        onUndoable(UNDO_RESET_MESSAGE);
        onReset();
        onBuildReplaced();
    }, [handleMenuClose, onReset, onBuildReplaced, onUndoable]);

    const paste_button = <>
        {/* the way in: below 600px it says only "Paste", and keeps its full name */}
        <Button
            onClick={handlePasteFromFactorio}
            variant={paste_is_next_step ? 'contained' : 'outlined'}
            color={paste_is_next_step ? 'secondary' : 'inherit'}
            size="small"
            startIcon={narrow ? undefined : <ContentPaste />}
            aria-label={narrow ? INTRO_BUTTONS.paste : undefined}
            sx={{ whiteSpace: 'nowrap', flexShrink: 0 }}
        >
            {narrow ? 'Paste' : INTRO_BUTTONS.paste}
        </Button>
    </>;
    const menu_button = <>
        {/* the tooltip stays in the header, so its text is inside the banner landmark */}
        <Tooltip title="More options" slotProps={{ popper: { disablePortal: true } }}>
            <IconButton
                ref={menu_button_ref}
                onClick={handleMenuOpen}
                size="small"
                color="inherit"
                aria-haspopup="menu"
                aria-expanded={menu_open}
            >
                <MoreVert />
            </IconButton>
        </Tooltip>
    </>;

    return (
        <>
            {renderControls ? renderControls(paste_button, menu_button) : (
                <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>{paste_button}{menu_button}</Box>
            )}
            <Menu
                anchorEl={menu_anchor_el}
                open={menu_open}
                onClose={handleMenuClose}
                anchorOrigin={{
                    vertical: 'bottom',
                    horizontal: 'right',
                }}
                transformOrigin={{
                    vertical: 'top',
                    horizontal: 'right',
                }}
                // The sticky header keeps the opener in place without locking page scrolling.
                disableScrollLock
                slotProps={{
                    paper: { role: 'region', 'aria-label': BUTTON_NAMES.moreOptions },
                    list: { 'aria-label': BUTTON_NAMES.moreOptions },
                }}
            >
                {compact_toolbar && onCheckOnly && <MenuItem disabled={check_disabled}
                    onClick={() => { handleMenuClose(); onCheckOnly(); }}>
                    <ListItemIcon><Check fontSize="small" /></ListItemIcon>
                    <ListItemText>Check only</ListItemText>
                </MenuItem>}
                {compact_toolbar && onCheckOnly && <Divider />}
                <MenuItem onClick={handleMenuImport}>
                    <ListItemIcon>
                        <Upload fontSize="small" />
                    </ListItemIcon>
                    <ListItemText>Open configuration file…</ListItemText>
                </MenuItem>
                <MenuItem onClick={handleMenuExport} disabled={!config}>
                    <ListItemIcon>
                        <Download fontSize="small" />
                    </ListItemIcon>
                    <ListItemText>Save configuration file</ListItemText>
                </MenuItem>
                <MenuItem onClick={handleMenuCopyConfiguration} disabled={!config}>
                    <ListItemIcon>
                        <ContentCopy fontSize="small" />
                    </ListItemIcon>
                    <ListItemText>Copy configuration</ListItemText>
                </MenuItem>
                <MenuItem onClick={handleMenuShare} disabled={!config}>
                    <ListItemIcon>
                        <Link fontSize="small" />
                    </ListItemIcon>
                    <ListItemText>Copy share link</ListItemText>
                </MenuItem>
                {onOpenResearchProfiles && <MenuItem onClick={handleMenuResearchProfiles}>
                    <ListItemIcon>
                        <Tune fontSize="small" />
                    </ListItemIcon>
                    <ListItemText>Research profiles…</ListItemText>
                </MenuItem>}
                <Divider />
                <MenuItem onClick={handleMenuExamples}>
                    <ListItemIcon>
                        <Science fontSize="small" />
                    </ListItemIcon>
                    <ListItemText>Try an example…</ListItemText>
                </MenuItem>
                <MenuItem onClick={handleMenuGettingStarted}>
                    <ListItemIcon>
                        <MenuBook fontSize="small" />
                    </ListItemIcon>
                    <ListItemText>Getting started</ListItemText>
                </MenuItem>
                {onInstall && <MenuItem onClick={() => { handleMenuClose(); onInstall(); }}>
                    <ListItemIcon><MenuBook fontSize="small" /></ListItemIcon>
                    <ListItemText>Install guide</ListItemText>
                </MenuItem>}
                {/* one by one, not in a Fragment: the Menu reads its children for the keyboard */}
                {tools_menu_items.map(item => (
                    <MenuItem
                        key={item.key}
                        role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                        aria-checked={item.checked}
                        onClick={() => {
                            handleMenuClose();
                            item.onClick(menu_button_ref.current);
                        }}
                    >
                        <ListItemIcon>{item.icon}</ListItemIcon>
                        <ListItemText>{item.label}</ListItemText>
                        {item.checked && <Check fontSize="small" aria-hidden sx={{ ml: 2 }} />}
                    </MenuItem>
                ))}
                <Divider />
                {THEME_CHOICES.map(choice => (
                    <MenuItem
                        key={choice.scheme}
                        role="menuitemradio"
                        aria-checked={scheme === choice.scheme}
                        onClick={() => {
                            setScheme(choice.scheme);
                            handleMenuClose();
                        }}
                    >
                        <ListItemIcon><choice.icon fontSize="small" /></ListItemIcon>
                        <ListItemText>{choice.label}</ListItemText>
                        {scheme === choice.scheme && <Check fontSize="small" aria-hidden sx={{ ml: 2 }} />}
                    </MenuItem>
                ))}
                <Divider />
                {/* in the error text red (TEXT.error), 4.5:1 on the menu when hovered or focused: it throws the build away (Undo brings it back) */}
                <MenuItem onClick={handleMenuReset} sx={{ color: 'error.light' }}>
                    <ListItemIcon sx={{ color: 'inherit' }}>
                        <RestartAlt fontSize="small" />
                    </ListItemIcon>
                    <ListItemText>Reset configuration</ListItemText>
                </MenuItem>
            </Menu>

            <input
                ref={file_input_ref}
                type="file"
                accept=".json,.txt,application/json,text/plain"
                style={{ display: 'none' }}
                onChange={handleFileChange}
            />

            {/* Import Confirmation Dialog */}
            <AppDialog open={pending_import !== null} max_width={pending_import?.blueprint ? 'lg' : blueprint_asked ? 'md' : undefined} onClose={handleCancelImport} title="Confirm Import from Factorio" disable_restore_focus onExited={handleConfirmExited}
                cancel="Cancel" actions={<>
                    {/* the first cause beside the button it keeps off: the one cause said twice */}
                    {import_causes.length > 0 && <Typography id={IMPORT_LINE_ID} variant="body2" color={import_causes[0].progress ? 'text.secondary' : 'error'}
                        role={import_causes[0].progress ? 'status' : undefined} sx={{ mr: 1 }}>
                        {import_causes[0].text}
                    </Typography>}
                    {later_progress && <Typography id={IMPORT_PROGRESS_ID} variant="body2" color="text.secondary" role="status" sx={{ mr: 1 }}>
                        {later_progress.text}
                    </Typography>}
                    <Button
                        id="confirm-factorio-import"
                        onClick={handleConfirmImport}
                        variant={force_full_import ? 'outlined' : 'contained'}
                        color={force_full_import ? 'inherit' : 'secondary'}
                        disabled={!can_import}
                        // the causes once: the progress lines and the alert's list, not the footer line where it repeats the list's first error
                        aria-describedby={import_causes.length === 0 ? undefined : [...(import_causes[0].progress ? [IMPORT_LINE_ID] : []), ...(later_progress ? [IMPORT_PROGRESS_ID] : []), ...(import_errors.length > 0 ? [IMPORT_CAUSES_ID] : [])].join(' ')}
                    >
                        {pending_import?.reduction ? 'Import simpler build' : force_full_import ? 'Force import full pasted build' : 'Import Selected'}
                    </Button>
                </>}>
                {/* why the paste stops, first: what keeps Import off, then what the clock generator refuses after import */}
                {import_errors.length > 0 && <Alert severity="error" sx={{ mb: 2 }} aria-labelledby={`${IMPORT_CAUSES_ID}-heading`}>
                    <Typography id={`${IMPORT_CAUSES_ID}-heading`} variant="subtitle2">{IMPORT_CAUSES_HEADING}</Typography>
                    <Box component="ul" id={IMPORT_CAUSES_ID} sx={{ pl: 2.5, my: 0 }}>
                        {import_errors.map(cause => <li key={cause.text}>{cause.text}</li>)}
                    </Box>
                </Alert>}
                {clock_causes.length > 0 && <Alert severity="error" sx={{ mb: 2 }} aria-labelledby={`${CLOCK_CAUSES_ID}-heading`}>
                    <Typography id={`${CLOCK_CAUSES_ID}-heading`} variant="subtitle2">{CLOCK_CAUSES_HEADING}</Typography>
                    <Box component="ul" sx={{ pl: 2.5, my: 0 }}>
                        {clock_causes.map((text, index) => <li key={index}>{text}</li>)}
                    </Box>
                </Alert>}
                {ground_inserters.length > 0 && <Alert severity="warning" sx={{ mb: 2 }} role="region" aria-labelledby={GROUND_INSERTERS_ID}>
                    <Typography id={GROUND_INSERTERS_ID} variant="subtitle2">{groundInsertersHeading(ground_inserters)}:</Typography>
                    <GroundInserterList inserters={ground_inserters} />
                    <Typography variant="body2">{groundInsertersGuidance(ground_inserters)}</Typography>
                </Alert>}
                <Typography variant="body2" sx={{ mb: 2 }}>
                    Choose what to import. Selected parts replace those in your current build; unselected parts stay as they are.
                </Typography>
                
                {pending_import?.guidance && Option.match(
                    () => null,
                    (message: string) => <Alert severity="warning" sx={{ mb: 2 }}>{message}</Alert>,
                )(pending_import.guidance)}

                {pending_import?.blueprint && plan_preview && (plan_as || structure) && <PlanAs config={plan_preview} checked={plan_as}
                    structure={structure} setpoint_prompt={setpoint_prompt} selected={selected_plan}
                    onSelect={plan => {
                        // back to Whole build, a value typed under the plan goes to that machine in every copy; any other change of the plan drops it
                        if (plan === null && pending_import.blueprint) {
                            const { overrides: current, pasted } = pending_import.blueprint;
                            const carried = selected_plan && manual_plan && Object.keys(manual_plan.overrides).length > 0
                                ? overridesInEveryCopy(selected_plan, manual_plan.overrides, pending_import.machines, machineNumbersOf(pasted)) : null;
                            if (carried || section_copies !== undefined) changeBlueprint({
                                ...(section_copies !== undefined && { prefer_whole_section: true }),
                                ...(carried && { overrides: { ...current, ...Object.fromEntries(Object.entries(carried).map(([number, values]) =>
                                    [number, { ...current[Number(number)], ...values }])) } }),
                            });
                        }
                        setPlanned(plan ? { source: pending_import, plan, overrides: {} } : null);
                    }} />}
                {default_copy_plan && complete_preview && !checking_plan && !selected_plan && <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                    {copy_fallback_reason} This section will import with all its machines.
                </Typography>}
                {pending_import && !pending_import.blueprint && <ImportSimplification config={simplification_config} applied={pending_import.reduction}
                    onRepeated={source_key => {
                        if (simplification_config && source_key === JSON.stringify(canonicalRate(simplification_config)) && pending_import.repeated_source_key !== source_key)
                            setPendingImport(current => current === pending_import ? { ...current, repeated_source_key: source_key } : current);
                    }}
                    onRestore={() => {
                        if (pending_import.original) setPendingImport(pending_import.original);
                        if (pending_import.original_selections) setImportSelections(pending_import.original_selections);
                    }}
                    onSimplify={plan => {
                        if (!simplification_config || plan.source_config_key !== JSON.stringify(canonicalRate(simplification_config))) return;
                        const candidate = plan.candidate;
                        setPendingImport({
                            ...pending_import,
                            original: pending_import,
                            original_selections: import_selections,
                            reduction: importReduction(simplification_config, candidate),
                            machines: candidate.machines,
                            inserters: candidate.inserters,
                            belts: candidate.belts,
                            chests: candidate.chests ?? [],
                            drills: candidate.drills?.configs ?? [],
                            fluid_topology: candidate.fluid_topology,
                            fill: { ...pending_import.fill!, values: candidate.setpoint },
                        });
                        // The explicit simplify action also accepts its displayed Copies change.
                        setImportSelections(current => ({ ...current, target: true }));
                    }} />}
                {pending_import?.blueprint && !pending_import.reduction && (
                    <BlueprintImportPanel pasted={pending_import.blueprint.pasted} ground_inserters={ground_inserters}
                        profiles={profile_store.entries()} profile_id={pending_import.blueprint.profile_id}
                        onProfileChange={id => { profile_store.select(id); changeBlueprint({ profile_id: id }); }}
                        answers={pending_import.blueprint.answers}
                        onAnswer={(key, value) => changeBlueprint({ answers: { ...pending_import.blueprint!.answers, [key]: value } })}
                        filter_edits={pending_import.blueprint.inserter_filters}
                        onFilterEdit={(entity, items) => changeBlueprint({ inserter_filters: { ...pending_import.blueprint!.inserter_filters, [entity]: items } })}
                        item_names={paste_item_names} mined_item_names={mined_item_names} show_layout={plan_as !== null || structure !== null} unit_outline={unit_outline}
                        onSelectUnits={product_mode && !section_product_mode ? undefined : units => changeBlueprint({ selection: units })}
                        product_scope={section_product_mode ? blueprint.selection : undefined}
                        onSelectProduct={product_mode ? product => changeBlueprint({ product }) : undefined}
                        requested_product={blueprint?.product} />
                )}
                {pending_import && !pending_import.reduction && (
                    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                        <PickupGeometrySummary build={{ inserters: selected_inserters }} backed_up={null} />
                        {(!product_mode || current_product) && (pending_import.fill || pending_import.blueprint) ? (
                            <Box>
                                {pending_import.blueprint
                                    ? <BlueprintSetpointRow setpoint={displayed_setpoint!} onSetpointChange={setpoint => {
                                        const item_changed = !sameItem(setpoint.item, displayed_setpoint!.item);
                                        changeBlueprint({
                                            ...(item_changed && { item_edited: true }),
                                            setpoint: {
                                                ...pending_import.blueprint!.setpoint,
                                                ...(item_changed && { item: setpoint.item }),
                                                ...(setpoint.items_per_second !== displayed_setpoint!.items_per_second && { items_per_second: setpoint.items_per_second }),
                                                ...(setpoint.copies !== displayed_setpoint!.copies && { copies: setpoint.copies }),
                                            },
                                        });
                                    }} item_names={paste_setpoint_items} fluid={fluid_selected}
                                        checked={selected_selections.target} locked={candidate !== undefined || product_mode}
                                        copies_locked={section_copies !== undefined && candidate !== undefined} fixed_item={product_mode} onToggle={toggleBlueprintTarget}
                                        onDraftProblem={setSetpointDraft}
                                        described_by={pending_import.fill ? (!candidate && maximumTargetNote(pending_import.fill.source) ? `${TARGET_CAPTION_ID} ${TARGET_MAXIMUM_ID}` : TARGET_CAPTION_ID) : undefined} />
                                    : pending_import.fill && <FormControlLabel
                                        control={
                                            <Checkbox
                                                checked={import_selections.target}
                                                onChange={() => handleSelectionChange('target')}
                                                slotProps={{ input: { 'aria-describedby': maximumTargetNote(pending_import.fill.source) ? `${TARGET_CAPTION_ID} ${TARGET_MAXIMUM_ID}` : TARGET_CAPTION_ID } }}
                                            />
                                        }
                                        label={targetRowLabel(pending_import.fill.values, itemLabel)}
                                    />}
                                {pending_import.fill && <>
                                    <Typography id={TARGET_CAPTION_ID} variant="body2" color="text.secondary" sx={{ ml: 4 }}>
                                        {fluid_selected ? (modeled_fluid ? MODELED_FLUID_SETPOINT_CAPTION : FLUID_SETPOINT_CAPTION) : candidate
                                            ? `Imports ${copiesText(candidate.setpoint.copies)} at ${formatRateText(candidate.setpoint.items_per_second)} total.`
                                            : targetRowCaption(pending_import.fill.source, pending_import.fill.belt_limit, pending_import.fill.build_limit)}
                                        {current_target.item !== null && ` ${candidate ? 'The chosen split replaces your current target.' : replacesTargetNote(current_target, itemLabel)}`}
                                    </Typography>
                                    {!candidate && maximumTargetNote(pending_import.fill.source) && <Typography id={TARGET_MAXIMUM_ID} variant="body2" color="text.secondary" sx={{ ml: 4 }}>
                                        {maximumTargetNote(pending_import.fill.source)}
                                    </Typography>}
                                </>}
                                {!blueprint_ask_out && (show_paste_setpoint_refusal || (!pending_import.fill && current_target.item === null)) && <Typography variant="body2" color="text.secondary" sx={{ ml: 4 }}>
                                    {show_paste_setpoint_refusal ? setpointRefusalWords(paste_setpoint_refusal, names) : NO_TARGET_NOTE}
                                </Typography>}
                            </Box>
                        ) : (
                            !product_mode && current_target.item === null && (
                                <Typography variant="body2" color="text.secondary">
                                    {NO_TARGET_NOTE}
                                </Typography>
                            )
                        )}
                        {selected_preview?.counts.map(row => {
                            const title = row.category[0].toUpperCase() + row.category.slice(1);
                            const counted = row.replacing
                                ? `${row.current} in your build → ${row.incoming} after import.`
                                : row.incoming === 0 ? row.current === 0 ? 'None in this export.' : `None in this export. Your ${row.current} stay unchanged.`
                                    : `Not selected. Keep the ${row.current} in your build.`;
                            // the chests are named by what they are: a car and an infinity chest are both "chests" here
                            const consequence = row.category === 'chests' && row.incoming > 0 ? `${chestTypesText(selected_incoming!.chests)}. ${counted}` : counted;
                            return (
                                <Box key={row.category} data-paste-category={row.category}>
                                    <FormControlLabel
                                        control={<Checkbox checked={selected_selections[row.category]}
                                            onChange={() => handleSelectionChange(row.category)} disabled={row.incoming === 0}
                                            slotProps={{ input: { 'aria-describedby': `paste-${row.category}-counts` } }} />}
                                        label={`${title} (${row.incoming})`}
                                    />
                                    <Typography id={`paste-${row.category}-counts`} variant="body2" color="text.secondary" sx={{ ml: 4 }}>
                                        {consequence}
                                    </Typography>
                                    {left_out[row.category] && <Typography variant="body2" color="text.secondary" sx={{ ml: 4 }}>{left_out[row.category]}</Typography>}
                                    {row.category === 'machines' && row.replacing && pending_import.blueprint
                                        && <>{candidate && <Typography variant="body2" color="text.secondary">Machine values after import. A change applies to that machine in every copy.</Typography>}
                                            {candidate && selected_plan && kept_of
                                                // a unit plan's value is the unit's: it stays with the plan and imports on that machine, which every copy repeats
                                                ? <BlueprintMachineValues pasted={pending_import.blueprint.pasted} machines={candidate.machines} kept={kept_of}
                                                    onOverride={(number, field, value) => setPlanned(current => {
                                                        const overrides = current?.source === pending_import && current.plan === selected_plan ? current.overrides : {};
                                                        return { source: pending_import, plan: selected_plan, overrides: { ...overrides, [number]: { ...overrides[number], [field]: value } } };
                                                    })} />
                                                : <BlueprintMachineValues pasted={pending_import.blueprint.pasted} machines={pending_import.machines}
                                                    onOverride={(number, field, value) => changeBlueprint({ overrides: { ...pending_import.blueprint!.overrides,
                                                        [number]: { ...pending_import.blueprint!.overrides[number], [field]: value } } })} />}</>}
                                </Box>
                            );
                        })}
                        {!!selected_preview?.crossings.length && (
                            <>
                                <Alert severity="warning" role="region" aria-label="Cross-category references">
                                    <Typography variant="body2">These parts will be combined using their entity numbers. A matching number can refer to a different entity.</Typography>
                                    <Box component="ul" sx={{ pl: 2.5, mb: 0 }}>
                                        {selected_preview.crossings.map(warning => (
                                            <li key={`${warning.owner_type}-${warning.owner_id}-${warning.slot}`}>
                                                {crossingText(warning)}
                                            </li>
                                        ))}
                                    </Box>
                                </Alert>
                                <FormControlLabel
                                    control={<Checkbox checked={acknowledged_current} onChange={(_, checked) => setAcknowledged(checked ? {
                                        incoming: pending_import, current: current_form, selections: import_selections,
                                    } : null)} />}
                                    label="I understand these parts will be combined using their entity numbers."
                                />
                            </>
                        )}
                        <Disclosure summary="Import details" data-import-assumptions="" sx={{ mt: 1 }}>
                            <Box sx={{ mt: 1 }}>
                                <InserterDetails inserters={selected_inserters} />
                                {selected_inserters.flatMap((inserter, i) => inserter.sink.type === 'belt' && inserter.sink.drop
                                    ? [<Typography key={`drop-${i}`} variant="body2">{entityLabel('inserter', inserter.id ?? i + 1)}: imported drop on {entityLabel('belt', inserter.sink.id)}, {inserter.sink.drop.lane === undefined ? 'either lane' : `lane ${inserter.sink.drop.lane}`}, position {inserter.sink.drop.position} (read-only).</Typography>] : [])}
                                {selected_machines.flatMap(machine => machine.fuel === undefined ? [] : [<Typography key={`fuel-${machine.id}`} variant="body2">{entityLabel('machine', machine.id)}: imported fuel <GameName id={machine.fuel} icon_size={16} in_sentence /> (read-only).</Typography>])}
                                {current_form.overrides && <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>Retained run overrides: {JSON.stringify(current_form.overrides)}.</Typography>}
                            </Box>
                        </Disclosure>
                        {requester_notes.map(note => <Typography key={note.entity_number} variant="body2">
                            Requester chest {note.entity_number} is treated as having its requested items available.
                        </Typography>)}
                        {pending_import.blueprint && <BlueprintNotes pasted={pending_import.blueprint.pasted} copies={imported_copies} shown_as_causes={notes_shown_as_causes} />}
                    </Box>
                )}
            </AppDialog>

            {paste_dialog && (
                <PasteFromFactorioDialog
                    key={paste_dialog.session}
                    prompt={paste_dialog.prompt}
                    prompt_id={paste_dialog.id}
                    onSubmit={handlePasteSubmit}
                    onClose={handleClosePasteDialog}
                />
            )}
            {examples_open && <ExamplesDialog onPick={handlePickExample} onClose={handleCloseExamples} />}
            <RefusedConfigDialog kind={refused} onPaste={handlePasteFromFactorio} onClose={closeRefused} />

            {/* the browser did not let the page copy: the link to copy by hand */}
            <AppDialog open={fallback_link !== null} onClose={() => setFallbackLink(null)} title="Share link" described_by="share-link-fallback-text" cancel="Close">
                <Typography id="share-link-fallback-text" variant="body2" sx={{ mb: 1 }}>
                    {SHARE_FALLBACK_TEXT}
                </Typography>
                <TextField
                    value={fallback_link ?? ''}
                    label="Share link"
                    fullWidth
                    autoFocus
                    onFocus={(event) => event.target.select()}
                    slotProps={{ htmlInput: { readOnly: true } }}
                />
            </AppDialog>
        </>
    );
}
