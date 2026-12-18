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
import { pageStorage, researchChoiceOf } from '../utils/researchLine';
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
    inserterFilters: NonNullable<ImportInputs['inserterFilters']>;
    profileId: string;
    setpoint: TargetValues;
    overrides: MachineOverrides;
    /** The manual scope, before any product narrows it; none is the whole paste. */
    selection: readonly number[];
    /** Undefined for ordinary selection, null while waiting for a terminal product. */
    product?: ItemRef | null;
    /** The setpoint is the import's suggestion, which follows each answer, until the user types one */
    suggested: boolean;
    /** The user chose or cleared the item itself */
    itemEdited: boolean;
    /** The user chose to keep this copy section as drawn. */
    preferWholeSection?: boolean;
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
function withUnitOverrides(candidate: Config, keptOf: ReadonlyMap<number, number>, numberOf: ReadonlyMap<number, number>, overrides: MachineOverrides): Config {
    if (Object.keys(overrides).length === 0) return candidate;
    return { ...candidate, machines: candidate.machines.map(machine => {
        const source = keptOf.get(machine.id);
        const typed = source === undefined ? undefined : overrides[numberOf.get(source) ?? -1];
        return typed ? { ...machine, ...typed } : machine;
    }) };
}

/**
 * The values typed under a unit plan, for the whole paste: each on the same machine of every unit like its kept one (the
 * same recipes in the same order), by entity number
 */
function overridesInEveryCopy(plan: RepeatedUnitConversionPlan, typed: MachineOverrides, machines: readonly { id: number; recipe: MachineFormData['recipe'] }[],
    numberOf: ReadonlyMap<number, number>): Record<number, MachineOverrides[number]> {
    const recipeOf = new Map(machines.map(machine => [machine.id, machine.recipe]));
    const idOf = new Map([...numberOf].map(([id, number]) => [number, id]));
    const kindOf = (unit: { machines: number[] }) => JSON.stringify(unit.machines.map(id => recipeOf.get(id) ?? null));
    const out: Record<number, MachineOverrides[number]> = {};
    for (const [number, values] of Object.entries(typed)) {
        const id = idOf.get(Number(number));
        const unit = plan.units.find(candidate => id !== undefined && candidate.machines.includes(id));
        if (id === undefined || unit === undefined) continue;
        const place = unit.machines.indexOf(id);
        for (const twin of plan.units.filter(other => kindOf(other) === kindOf(unit))) {
            const twinNumber = numberOf.get(twin.machines[place]);
            if (twinNumber !== undefined) out[twinNumber] = { ...out[twinNumber], ...values };
        }
    }
    return out;
}

/** Describe the destination of this exact preview without suggesting a silent rebind or renumber. */
function crossingText(warning: PasteReferenceWarning): string {
    const imported = warning.direction === 'incoming-to-retained';
    return `${imported ? 'Imported' : 'Retained'} ${entityLabel(warning.ownerType, warning.ownerId)} ${warning.slot}`
        + ` → ${imported ? 'retained' : 'imported'} ${entityLabel(warning.endpointType, warning.endpointId)}`
        + (warning.destinationExists ? '.' : ' (missing from the resulting build).');
}

interface PendingImport extends PastedEntities {
    /** Set for a pasted blueprint */
    blueprint?: BlueprintSession;
    original?: PendingImport;
    reduction?: ImportReduction;
    repeatedSourceKey?: string;
    originalSelections?: ImportSelections;
    /** The Target Output the paste can fill in, and where it came from; null when it could not tell */
    fill: { values: TargetValues<SetpointRate, ItemRef>; source: SuggestedTarget['source']; beltLimit?: SuggestedTarget['belt_limit'];
        buildLimit?: SuggestedTarget['build_limit'] } | null;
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
    currentForm: ConfigFormData;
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
    pasteIsNextStep: boolean;
    /** The open build's own name, which a share link carries; null when it is named after its target recipe */
    buildName: string | null;
    /** The open build's title, which Save build file names the file after */
    buildTitle: string;
    /**
     * Items of the page's own put in ⋮ after Getting started (Terms, Developer tools): this menu shows them and calls
     * them with the ⋮ button, which a popover they open can hang from. One with `checked` is a check item.
     */
    toolsMenuItems?: ToolsMenuItem[];
    /** Place the entry action and global menu in separate toolbar groups. */
    renderControls?: (paste: ReactNode, menu: ReactNode) => ReactNode;
    onInstall?: () => void;
    onCheckOnly?: () => void;
    checkDisabled?: boolean;
    /** Opens the research profiles; the menu shows its item only when this is given */
    onOpenResearchProfiles?: () => void;
    /** The items a question of a pasted blueprint and its setpoint can name */
    itemNames?: string[];
    /** What a drill can mine, for the question of what a pasted drill mines */
    minedItemNames?: readonly string[];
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
    currentForm,
    target: currentTarget,
    onImport,
    onApplyPaste,
    onReset,
    onBuildReplaced,
    onUndoable,
    onShowIntro,
    pasteIsNextStep,
    buildName,
    buildTitle,
    toolsMenuItems = [],
    renderControls, onInstall, onCheckOnly, checkDisabled, onOpenResearchProfiles, itemNames = [], minedItemNames,
}: ConfigImportExportProps) {
    const fileInputRef = useRef<HTMLInputElement>(null);
    // below 600px the app bar's Paste button says only "Paste", so the title keeps its room
    const theme = useTheme();
    const narrow = useMediaQuery(theme.breakpoints.down('sm'));
    const compactToolbar = useMediaQuery(theme.breakpoints.down('lg'));
    const notify = useNotify();
    const { itemLabel, names } = useGameNames();
    const { scheme, setScheme } = useDisplayPreferences();
    const dismiss = useDismissMessage();
    // the last error of opening a build file or loading an example, which goes as soon as the player tries again
    const errorIdRef = useRef<number | null>(null);
    const closeLastError = useCallback(() => {
        if (errorIdRef.current !== null) {
            dismiss(errorIdRef.current);
            errorIdRef.current = null;
        }
    }, [dismiss]);

    // State for the hamburger menu
    const [menuAnchorEl, setMenuAnchorEl] = useState<null | HTMLElement>(null);
    const menuOpen = Boolean(menuAnchorEl);

    // State for the import confirmation modal
    const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
    const [importSelections, setImportSelections] = useState<ImportSelections>(freshImportSelections);
    // the paste setpoint row's field that holds a bad entry; Import stays off while it does
    const [setpointDraft, setSetpointDraft] = useState<'rate' | 'copies' | null>(null);
    // the unit plan chosen for this exact preview, and the values typed over its machines, by the entity number of the pasted machine each keeps
    const [planned, setPlanned] = useState<{ source: PendingImport; plan: RepeatedUnitConversionPlan; overrides: MachineOverrides } | null>(null);

    // Consent belongs to this exact preview. Identity checks invalidate it in the same render as any change.
    const [acknowledged, setAcknowledged] = useState<{
        incoming: PendingImport; current: ConfigFormData; selections: ImportSelections;
    } | null>(null);
    const preview = pendingImport ? pastePreview(currentForm, pendingImport, importSelections) : null;
    const blueprint = pendingImport?.blueprint;
    const productMode = blueprint?.product !== undefined;
    const sectionProductMode = productMode && blueprint.selection.length > 0;
    const currentProduct = blueprint !== undefined && hasCurrentProduct(blueprint);
    const writesTarget = currentProduct || importSelections.target;
    const prospectiveInserters = pendingImport && preview?.counts.find(row => row.category === 'inserters')?.replacing ? pendingImport.inserters : currentForm.inserters;
    const prospectiveMachines = pendingImport && preview?.counts.find(row => row.category === 'machines')?.replacing ? pendingImport.machines : currentForm.machines;
    const prospectiveTarget = writesTarget && pendingImport?.fill ? pendingImport.fill.values : currentTarget;
    const acknowledgedCurrent = acknowledged?.incoming === pendingImport && acknowledged?.current === currentForm
        && acknowledged?.selections === importSelections;
    if (acknowledged && !acknowledgedCurrent) setAcknowledged(null);
    // the last ask of a pasted blueprint is out: the preview still holds the answer of the ask before it
    const [blueprintAskOut, setBlueprintAskOut] = useState(false);
    // the dialog's session and setpoint tick as they are now, for an answer that comes in after the user changed them
    const liveBlueprintRef = useRef<{ session: BlueprintSession | undefined; ticked: boolean }>({ session: undefined, ticked: false });
    useEffect(() => {
        liveBlueprintRef.current = { session: pendingImport?.blueprint, ticked: importSelections.target };
    }, [pendingImport, importSelections.target]);
    // the panel of a pasted blueprint shows the layout once a question was asked, so the dialog is wider then
    const blueprintAsked = pendingImport?.blueprint !== undefined && !pendingImport.reduction
        && (pendingImport.blueprint.pasted.questions.length > 0 || Object.keys(pendingImport.blueprint.answers).length > 0);
    // a pasted blueprint imports nothing while a blocking question is open, after its last ask failed, or while its last ask is out
    const blueprintState: PasteState['blueprint'] = pendingImport?.blueprint
        ? { questions: pendingImport.blueprint.pasted.questions.filter(isBlockingQuestion).length, failed: pendingImport.blueprint.failed, asking: blueprintAskOut,
            missingCircuitRecipes: pendingImport.blueprint.pasted.missing_circuit_recipes,
            requesterBlockers: pendingImport.blueprint.pasted.requester_blockers,
            choosingProduct: productMode && !currentProduct ? (sectionProductMode ? 'section' : 'blueprint') : undefined } : null;
    // the paste's own causes, with no split: the split's candidate rests on these, so it cannot read its own
    const pasteCauses = pendingImport && preview ? pasteBlockers({ preview, writesSetpoint: writesTarget && pendingImport.fill != null,
        blueprint: blueprintState, itemLabel, acknowledged: acknowledgedCurrent }) : [];

    // Simplification can replace a complete import, never a category the user chose to retain.
    const completePreview = pendingImport && !pendingImport.reduction && pasteCauses.length === 0
        && preview?.counts.every(row => (row.incoming === 0 || row.replacing) && (row.current === 0 || row.replacing));
    const pastedBlueprint = pendingImport?.blueprint;
    const pickedUnits = pastedBlueprint?.pasted.selection?.units;
    const sectionCopies = pickedUnits?.length ? pastedBlueprint?.pasted.parts.find(part => part.copies !== undefined
        && part.units.length === pickedUnits.length && part.units.every(key => pickedUnits.includes(key)))?.copies : undefined;
    const noSuggestion = pastedBlueprint !== undefined && Option.isNone(pastedBlueprint.pasted.suggested_target);
    let structureSource: RepeatedUnitSource | null = null;
    let simplificationConfig: Config | null = null;
    if (completePreview && pendingImport) {
        const rows = {
            machines: pendingImport.machines,
            inserters: pendingImport.inserters,
            belts: pendingImport.belts,
            chests: pendingImport.chests,
            ...(pendingImport.drills.length > 0 && { drills: { configs: pendingImport.drills } }),
        };
        if (noSuggestion) {
            if (rows.machines.length > 0) {
                const settings = currentForm.overrides === undefined ? {} : { overrides: currentForm.overrides };
                structureSource = { ...rows, ...settings,
                    ...(pendingImport.output_lines != null && { output_lines: pendingImport.output_lines }) };
                if (writesTarget && pendingImport.fill && prospectiveTarget.item !== null) {
                    simplificationConfig = { ...rows, ...settings, setpoint: { ...prospectiveTarget, item: prospectiveTarget.item } };
                }
            }
        } else if (pendingImport.fill && prospectiveTarget.item !== null) {
            simplificationConfig = { ...formDataToConfig(currentForm), ...rows, setpoint: { ...prospectiveTarget, item: prospectiveTarget.item } };
        }
        if (simplificationConfig) {
            // Prove the split with the output lines of these pasted rows and the setpoint it will use.
            const lines = pendingImport.output_lines;
            const outputLines = lines == null ? null
                : outputLinesAtSetpoint(lines, pendingImport.output_lines_item ?? null, simplificationConfig.setpoint);
            if (outputLines === null) delete simplificationConfig.output_lines;
            else simplificationConfig.output_lines = outputLines;
            delete simplificationConfig.output_belt;
            if (sectionCopies !== undefined) simplificationConfig.fluid_topology = pendingImport.fluid_topology;
        }
    }

    const structure = usePlanStructure(structureSource);
    const { answer: planAs, pending: checkingPlan } = usePlanAs(pastedBlueprint ? simplificationConfig : null, noSuggestion ? pastedBlueprint : undefined);
    const planPreview = !simplificationConfig && structureSource && pastedBlueprint
        ? { ...structureSource, setpoint: prospectiveTarget } : simplificationConfig;
    const setpointPrompt = !noSuggestion ? undefined : pendingImport?.fill == null ? 'Set a setpoint to check these splits.'
        : !writesTarget ? 'Select the Setpoint box to check these splits.' : undefined;
    const manualPlan = planned?.source === pendingImport ? planned : null;
    const defaultCopyPlan = sectionCopies !== undefined && !pastedBlueprint?.preferWholeSection;
    const sourceKey = simplificationConfig ? JSON.stringify(canonicalRate(simplificationConfig)) : null;
    const chosenSplit = planAs?.kind === 'available' ? planAs.splits.find(choice => choice.kind === 'available'
        && choice.plan.sourceConfigKey === sourceKey && (manualPlan ? choice.plan === manualPlan.plan
            : defaultCopyPlan && choice.split === sectionCopies)) : undefined;
    const selectedPlan = chosenSplit?.kind === 'available' ? chosenSplit.plan : null;
    const copyFallbackReason = simplificationConfig ? 'The copies split did not pass Check.'
        : pendingImport?.fill ? 'Select the Setpoint box to check the copies split.' : 'Set a setpoint to check the copies split.';
    // a unit plan lists its kept machines, numbered as imported: each keeps a pasted machine, whose row in the paste it reads
    const keptOf = selectedPlan && pendingImport ? new Map(selectedPlan.retained.machines.flatMap(it => {
        const source = it.sourceId ?? pendingImport.machines[it.sourceIndex]?.id;
        return source === undefined ? [] : [[it.resultId, source] as const];
    })) : null;
    const candidate = selectedPlan && pendingImport?.blueprint && manualPlan ? withUnitOverrides(selectedPlan.candidate, keptOf!, machineNumbersOf(pendingImport.blueprint.pasted), manualPlan.overrides)
        : selectedPlan?.candidate;
    // what Import applies: a repeated-unit candidate replaces the original rows, with its own output lines, never the original paste's
    const selectedIncoming = selectedPlan && candidate && pendingImport ? { ...pendingImport, machines: candidate.machines, inserters: candidate.inserters,
        belts: candidate.belts, chests: candidate.chests ?? [], drills: candidate.drills?.configs ?? [],
        fluid_topology: candidate.fluid_topology,
        ground_inserters: remapGroundInserters(pendingImport.ground_inserters, (list, id) =>
            selectedPlan.retained[list].find(row => (row.sourceId ?? row.sourceIndex + 1) === id)?.resultId),
        output_lines: candidate.output_lines ?? null, output_lines_item: candidate.output_lines === undefined ? null : candidate.setpoint.item,
        fill: { ...pendingImport.fill!, values: candidate.setpoint } } : pendingImport;
    const selectedSelections = candidate || currentProduct ? { ...importSelections, target: true } : importSelections;
    const selectedPolicy = candidate ? 'complete-candidate' : 'selected-parts';
    const selectedPreview = selectedIncoming ? pastePreview(currentForm, selectedIncoming, selectedSelections, selectedPolicy) : null;
    const selectedBlueprintState = blueprintState && pastedBlueprint && pendingImport && selectedIncoming
        ? { ...blueprintState, pasteCauses: selectedPasteCauses(pastedBlueprint.pasted,
            selectedPlan === null ? null : { plan: selectedPlan, source: pendingImport, result: selectedIncoming }) }
        : blueprintState;
    // the setpoint Import writes: the chosen split's, the fallback's or the whole build's, as Import would apply it. Its rate
    // is checked for the exact precision at its own Copies, never at those of a plan Import will not use; while a copy
    // section's split is being checked, which plan Import uses is not known yet
    const writtenSetpoint = selectedSelections.target ? selectedIncoming?.fill?.values : undefined;
    const setpointPrecision = writtenSetpoint && !(defaultCopyPlan && checkingPlan)
        ? ratePrecisionProblem(writtenSetpoint.items_per_second, writtenSetpoint.copies) : null;
    // why Import is off: the causes of what Import would apply, the candidate's where a split is picked
    const importCauses = selectedIncoming && selectedPreview ? pasteBlockers({ preview: selectedPreview,
        writesSetpoint: selectedSelections.target && selectedIncoming.fill != null, blueprint: selectedBlueprintState, itemLabel, acknowledged: acknowledgedCurrent,
        setpointDraft, setpointPrecision }) : [];
    if (defaultCopyPlan && checkingPlan) importCauses.push({ code: 'asking', text: 'Checking this section for import as copies…', progress: true });
    const canImport = pendingImport !== null && importCauses.length === 0;
    // the build after import, as Import makes it: the paste's rows where they replace, the current build's where they do not
    const importedForm = (): ConfigFormData | null => {
        if (!pendingImport || !selectedIncoming) return null;
        const fill = selectedSelections.target ? selectedIncoming.fill : null;
        const blueprint = pendingImport.blueprint;
        return applyPaste(currentForm, selectedIncoming, selectedSelections, fill?.values,
            blueprint ? { research: selectedPlan ? researchForPlan(blueprint.pasted.research, selectedPlan) : blueprint.pasted.research,
                copy_offset: candidate ? candidate.setpoint.copy_offset ?? null : blueprint.pasted.copy_offset } : undefined, selectedPolicy);
    };
    // the clock generator's refusals of the inserters of the build after import, asked again whenever that build changes
    const refusalConfig = (() => {
        if (!pendingImport || importCauses.some(cause => cause.code === 'nothing' || cause.code === 'product')) return null;
        const form = importedForm();
        return form === null ? null : formDataToConfig(form);
    })();
    const refusalSnapshot = useConfigSnapshot(refusalConfig);
    const refusalKey = refusalSnapshot?.key ?? null;
    const [clockRefusals, setClockRefusals] = useState<{ key: string; refusals: readonly PasteRefusal[] } | null>(null);
    useEffect(() => {
        if (refusalSnapshot === null) return;
        const { key: refusalKey, config } = refusalSnapshot;
        let live = true;
        // an answer that is no list (none, or a failed ask) shows no refusal: Check still refuses the build after import
        askEngine({ kind: 'paste-refusals', config }).then(
            refusals => { if (live) setClockRefusals({ key: refusalKey, refusals: Array.isArray(refusals) ? refusals : [] }); },
            () => { if (live) setClockRefusals({ key: refusalKey, refusals: [] }); });
        return () => { live = false; };
    }, [refusalSnapshot]);
    const refusals = clockRefusals !== null && clockRefusals.key === refusalKey ? clockRefusals.refusals : [];
    // a refused capture of an inserter imported with its pasted id is said in its note's words, and that note leaves Notes
    const pastedInserters = pendingImport?.blueprint && !candidate && selectedPreview?.counts.find(row => row.category === 'inserters')?.replacing === true
        ? pendingImport.blueprint.pasted : null;
    const notesShownAsCauses = new Set<ImportNote>();
    const groundInserters = selectedIncoming?.ground_inserters ?? [];
    if (groundInserters.length > 0) {
        for (const note of pastedBlueprint?.pasted.notes ?? []) {
            if (note.code.startsWith('inserter-left-out:ground-')) notesShownAsCauses.add(note);
        }
    }
    const requesterNotes = pendingImport?.blueprint?.pasted.notes.filter(note => note.code === 'chest:requester-stock') ?? [];
    for (const note of requesterNotes) notesShownAsCauses.add(note);
    const clockCauses = refusals.map(refusal => {
        if (refusal.kind !== 'capture') return refusal.text;
        const id = refusal.inserter_ids[0];
        const entity = pastedInserters?.entities.find(it => it.row?.list === 'inserters' && it.row.id === id);
        const note = entity && pastedInserters!.notes.find(it => it.entity_number === entity.entity_number && it.code.startsWith('pickup:'));
        if (note) notesShownAsCauses.add(note);
        return `${entityLabel('inserter', id)}: ${note ? noteText(note) : refusal.text}`;
    });
    const importErrors = importCauses.filter(cause => !cause.progress);
    // a wait that is not the first cause stands in a line of its own, so the line of the first cause does not hide it
    const laterProgress = importCauses.slice(1).find(cause => cause.progress);
    // what each category row does not import of what the paste read, by reason: of the import's own answer, never of a split or a selection
    const leftOut: Partial<Record<PasteCategory, string | null>> = pendingImport?.blueprint && !pendingImport.reduction
        ? Object.fromEntries(PASTE_CATEGORIES.map(category => [category, leftOutLine(category, pendingImport.blueprint!.pasted)])) : {};
    const displayedSetpoint = candidate?.setpoint ?? pendingImport?.blueprint?.setpoint;
    const importedCopies = (selectedSelections.target ? selectedIncoming?.fill?.values.copies : undefined) ?? currentTarget.copies;
    const fluidProducts = pendingImport?.blueprint?.pasted.fluid_products ?? [];
    const pasted = pendingImport?.blueprint?.pasted;
    const pasteSetpointRefusal = pasted?.setpoint_refusal;
    const showPasteSetpointRefusal = pasteSetpointRefusal !== undefined && (
        !pendingImport?.fill || pasteSetpointRefusal.code !== 'unsupported-fluid-recipe'
        || pasted?.machines.some(machine => machine.recipe.name !== pasteSetpointRefusal.recipe)
    );
    // the items the paste names, each once: their qualities are picked in the item picker's quality row
    const fileItems = [
        ...(pasted?.questions.flatMap(question => question.candidates) ?? []),
        ...(pasted?.belts.flatMap(belt => belt.lanes.map(lane => lane.ingredient)) ?? []),
        ...(pasted?.inserters.flatMap(inserter => inserter.filters ?? []) ?? []),
        ...(pasted?.products?.map(product => product.item) ?? []),
        ...(pasted?.suggested_target._tag === 'Some' ? [pasted.suggested_target.value.target.item] : []),
    ].filter(isItemRef);
    const pasteItemNames = [...new Set([...itemNames, ...fileItems.map(item => item.name)])];
    const pasteSetpointItems = [...new Set([...pasteItemNames, ...fluidProducts.map(item => item.name)])];
    // the unit is the product's own: a fluid's, whether or not a pasted machine makes it
    const fluidSelected = displayedSetpoint !== undefined && displayedSetpoint.item !== null && FLUIDS.has(displayedSetpoint.item.name);
    const modeledFluid = displayedSetpoint !== undefined && modeledFluidProducts(candidate?.fluid_topology
        ?? pendingImport?.blueprint?.pasted.fluid_topology).some(entry => sameItem(entry, displayedSetpoint.item));
    const selectedInserters = candidate?.inserters ?? prospectiveInserters;
    const selectedMachines = candidate?.machines ?? prospectiveMachines;
    const unitOutline = planUnitOutline(planAs, selectedPlan, structure);
    const forceFullImport = !pendingImport?.blueprint && simplificationConfig !== null && pendingImport?.repeatedSourceKey === JSON.stringify(canonicalRate(simplificationConfig));

    // the Paste from Factorio dialog, open when the clipboard could not be used, with why
    const [pasteDialog, setPasteDialog] = useState<{ prompt: PastePrompt | null; id: number; session: number } | null>(null);
    const pasteRequestRef = useRef(0);
    const pasteBusyRef = useRef(false);
    const promptCountRef = useRef(0);
    const showPastePrompt = useCallback((prompt: PastePrompt) => {
        const id = ++promptCountRef.current;
        const session = pasteRequestRef.current;
        setPasteDialog(current => ({ prompt, id, session: current?.session ?? session }));
    }, []);
    const resetPasteFlow = useCallback(() => {
        // A closed or replaced paste must not be reopened by an older clipboard read or engine response.
        pasteRequestRef.current++;
        pasteBusyRef.current = false;
        setPendingImport(null);
        setPlanned(null);
        setBlueprintAskOut(false);
        setPasteDialog(null);
        setAcknowledged(null);
        setImportSelections(freshImportSelections());
    }, []);
    // what had the focus when the confirm dialog opened, for it to go back to; see handleConfirmExited
    const confirmOpenerRef = useRef<Element | null>(null);
    const [examplesOpen, setExamplesOpen] = useState(false);

    const handleExport = useCallback(() => {
        if (!config) return;
        const jsonString = configurationFileText(config);
        const blob = new Blob([jsonString], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = buildFileName(buildTitle);
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        notify({ severity: 'success', text: SAVED_MESSAGE });
    }, [config, buildTitle, notify]);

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
    const preparedLinkRef = useRef<PreparedLink | null>(null);
    const [fallbackLink, setFallbackLink] = useState<string | null>(null);
    const prepareShareLink = useCallback((): PreparedLink | null => {
        if (!config || !canShare()) return null;
        const tag = `${configKeyOf(config)}\n${buildName ?? ''}`;
        if (preparedLinkRef.current?.tag === tag) return preparedLinkRef.current;
        const prepared: PreparedLink = {
            tag,
            promise: encodeShareLink({ name: buildName, config }, window.location.origin + window.location.pathname),
            link: null,
        };
        prepared.promise.then((link) => { prepared.link = link; }, () => {});
        preparedLinkRef.current = prepared;
        return prepared;
    }, [config, buildName]);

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
        fileInputRef.current?.click();
    }, []);

    // a file, paste or example whose configuration the site does not read: the message, with Paste a blueprint
    const [refused, setRefused] = useState<RefusedKind | null>(null);
    const closeRefused = useCallback(() => setRefused(null), []);

    /** Replaces the build with the one a build file holds; throws when the text is not one; refuses one of another format */
    const importConfigText = useCallback(async (text: string, undoMessage: string, prototypeSource?: 'sample') => {
        // values out of bounds are kept, for the form to show; only a broken file is rejected
        let parsedConfig: Config;
        try {
            parsedConfig = await askEngine({ kind: 'config-file', config: readConfigFile(text) });
        } catch (error) {
            const refusal = refusedConfigOf(error);
            if (refusal === null) throw error;
            setRefused(refusal);
            return;
        }
        // its Undo message says what replaced the build
        onUndoable(undoMessage);
        onImport(parsedConfig, prototypeSource);
        onBuildReplaced();
    }, [onImport, onBuildReplaced, onUndoable]);

    // the research profiles, for the chooser of a pasted blueprint; the choice is remembered
    const [profileStore] = useState(() => openProfileStore(pageStorage));
    const blueprintAskRef = useRef(0);
    /** Asks the import for the session, with `item`: the item of the setpoint that holds after import */
    const askBlueprint = useCallback((session: Pick<BlueprintSession, 'text' | 'answers' | 'inserterFilters' | 'profileId' | 'setpoint' | 'selection' | 'product'>, item: ItemRef | null) => {
        const entry = profileStore.find(session.profileId) ?? profileStore.find(STARTING_TEMPLATE_ID)!;
        const research: ImportInputs['research'] = researchChoiceOf(entry);
        return askEngine({ kind: 'pasted-blueprint', text: session.text, inputs: {
            research, answers: session.answers, setpoint: {
                ...(item !== null && !(session.selection.length > 0 && session.product !== undefined) && { item }),
                copies: session.setpoint.copies,
            },
            ...(Object.keys(session.inserterFilters).length > 0 && { inserterFilters: session.inserterFilters }),
            ...(session.selection.length > 0 && { selection: session.selection }),
            ...(isItemRef(session.product) && (session.selection.length > 0
                ? { sectionProduct: session.product } : { product: session.product })),
        } });
    }, [profileStore]);

    /** What the confirm dialog shows of a pasted blueprint: its lists, with the values the user typed over */
    const pendingOf = useCallback((session: BlueprintSession): PendingImport => {
        const { pasted } = session;
        const numberOf = machineNumbersOf(pasted);
        const machines = pasted.machines.map(machine => {
            const typed = session.overrides[numberOf.get(machine.id) ?? -1];
            return typed ? { ...machine, ...typed } : machine;
        });
        const suggestion = Option.toNullable(pasted.suggested_target);
        const values = { ...session.setpoint, ...(pasted.copy_offset !== null && { copy_offset: { ...pasted.copy_offset } }) };
        return {
            ...pasted, machines, blueprint: session,
            fill: values.item === null ? null : { values: { ...values, item: values.item }, source: suggestion?.source ?? 'inferred',
                ...(suggestion?.belt_limit !== undefined && { beltLimit: suggestion.belt_limit }),
                ...(suggestion?.build_limit !== undefined && { buildLimit: suggestion.build_limit }) },
        };
    }, []);

    /**
     * The item of the setpoint that holds after import: the row's where it is ticked and has an item (Apply writes a row
     * with no item nowhere), or where the user's build has none; else the user's build's, which the import keeps
     */
    const heldItem = useCallback((session: Pick<BlueprintSession, 'setpoint' | 'product'>, ticked: boolean) => {
        if (session.product !== undefined) return session.product;
        return (ticked && session.setpoint.item !== null) || currentTarget.item === null ? session.setpoint.item : currentTarget.item;
    }, [currentTarget.item]);

    /**
     * The row where the paste suggests no setpoint: empty, as over a build with no setpoint, never the user's build's setpoint;
     * the copies are kept
     */
    const emptyRow = useCallback((copies: number): BlueprintSession['setpoint'] => {
        const empty = currentTarget.item === null ? currentTarget : createDefaultConfig().setpoint;
        return { item: empty.item, items_per_second: empty.items_per_second, copies };
    }, [currentTarget]);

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
            const hadProduct = session.product !== null;
            session = { ...session, product: undefined, suggested: true, itemEdited: false,
                setpoint: emptyRow(session.setpoint.copies) };
            if (hadProduct) {
                // An explicit product request can still return a cut when only one product remains.
                item = heldItem(session, ticked);
                answer = await askBlueprint(session, item);
                if (answer.kind !== 'build') return { session, answer, item };
            }
        }
        if ((answer.products?.length ?? 0) <= 1 && session.suggested && followSuggestion()) {
            const suggestion = Option.toNullable(answer.suggested_target);
            if (session.itemEdited && !sameItem(suggestion?.target.item, item)) return { session, answer, item };
            const filled = suggestion === null ? null : targetToFill(suggestion);
            const setpoint = filled === null ? emptyRow(session.setpoint.copies)
                : { item: filled.item, items_per_second: filled.items_per_second, copies: session.setpoint.copies };
            session = { ...session, setpoint };
            const movedItem = heldItem(session, ticked);
            if (!sameItem(movedItem, item)) {
                item = movedItem;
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
            return { session: { ...session, product, setpoint, suggested: session.product === undefined || session.suggested, itemEdited: false },
                answer, item: product };
        }
        return { session, answer, item };
    }, [askBlueprint, heldItem, emptyRow]);

    /** Reads a pasted blueprint through the import and opens the confirm dialog for it, or says why it could not */
    const startBlueprintPaste = useCallback(async (text: string, request: number): Promise<PastePrompt | null> => {
        // the profiles as the profiles dialog left them
        profileStore.reload();
        const profileId = profileStore.startingId();
        // the row is ticked where the user's build has no setpoint; it always starts from the paste's own suggestion, and is
        // empty, as over a build with no setpoint, where the paste suggests none; the copies start from the user's build
        const ticked = currentTarget.item === null;
        const asked = { text, answers: {}, inserterFilters: {}, profileId, overrides: {}, selection: [], suggested: true, itemEdited: false, setpoint: emptyRow(currentTarget.copies) };
        const ask = ++blueprintAskRef.current;
        let settled: Awaited<ReturnType<typeof settle>>;
        try {
            settled = await settle(asked, ticked);
        } catch (error) {
            if (request !== pasteRequestRef.current) return null;
            console.error('Blueprint paste error:', error);
            return BLUEPRINT_FAILED_PROMPT;
        }
        if (request !== pasteRequestRef.current || ask !== blueprintAskRef.current) return null;
        const { answer } = settled;
        if (answer.kind === 'problem') return BLUEPRINT_PROMPTS[answer.problem];
        confirmOpenerRef.current = document.activeElement;
        setBlueprintAskOut(false);
        setPendingImport(pendingOf({ ...settled.session, pasted: answer, failed: false }));
        // everything there is; the setpoint only where the user's build has none
        setImportSelections({ target: ticked, machines: true, drills: true, inserters: true, belts: true, chests: true });
        return null;
    }, [settle, currentTarget, emptyRow, pendingOf, profileStore]);

    /** Asks the import again for a changed session (`ticked`: the setpoint row is ticked), and shows its answer once it is in */
    const askAgain = useCallback((first: BlueprintSession, firstTicked: boolean) => {
        const ask = ++blueprintAskRef.current;
        const request = pasteRequestRef.current;
        const isCurrent = () => ask === blueprintAskRef.current && request === pasteRequestRef.current;
        // A pick can keep the item already asked for. Use that answer without asking for its suggestion's item.
        const followSuggestion = () => {
            const live = liveBlueprintRef.current.session;
            return isCurrent() && (!live?.itemEdited || (live.suggested && sameItem(live.setpoint.item, first.setpoint.item)));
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
            const item = live.itemEdited ? live.setpoint.item : answered.setpoint.item;
            return { ...answered, overrides: live.overrides, suggested: live.suggested, itemEdited: live.itemEdited,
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
                const live = liveBlueprintRef.current;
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
        run(first, firstTicked);
    }, [pendingOf, settle, heldItem]);

    /** A change in the dialog of a pasted blueprint; the import is asked again where the change can move what it gives */
    const changeBlueprint = useCallback((change: Partial<Pick<BlueprintSession, 'answers' | 'inserterFilters' | 'profileId' | 'setpoint' | 'itemEdited' | 'overrides' | 'selection' | 'product' | 'preferWholeSection'>>) => {
        const current = pendingImport?.blueprint;
        if (!current) return;
        const fluids = current.pasted.fluid_products ?? [];
        // Switching between product units updates an auto-filled rate. A typed rate stays with the user's edit.
        const changedTarget = change.setpoint;
        const follows = current.suggested && change.itemEdited === true && changedTarget !== undefined
            && fluids.some(entry => sameItem(entry, current.setpoint.item) || sameItem(entry, changedTarget.item));
        // a setpoint the user typed is theirs: it no longer follows the suggestion, and the row is ticked for it
        const next: BlueprintSession = { ...current, ...change, ...(change.setpoint && { suggested: follows }),
            ...(change.selection !== undefined && { preferWholeSection: false }),
            ...((change.product !== undefined || (change.selection !== undefined && current.product !== undefined)) && {
                // A shared boundary can carry a different item in the next selection.
                answers: Object.fromEntries(Object.entries(current.answers).filter(([key]) => !/^lane-(export|supply):/.test(key))),
                product: change.product, setpoint: emptyRow(current.setpoint.copies), suggested: true, itemEdited: false,
            }) };
        if (change.setpoint) setImportSelections(selections => selections.target ? selections : { ...selections, target: true });
        const ticked = change.setpoint !== undefined || importSelections.target;
        const asks = change.answers !== undefined || change.inserterFilters !== undefined || change.profileId !== undefined || change.selection !== undefined
            || change.product !== undefined
            || (change.setpoint !== undefined && change.setpoint.copies !== current.setpoint.copies)
            || !sameItem(heldItem(next, ticked), heldItem(current, importSelections.target));
        setPendingImport(pendingOf(next));
        if (asks) askAgain(next, ticked);
    }, [pendingImport, pendingOf, askAgain, heldItem, emptyRow, importSelections.target]);

    /**
     * Reads a paste and opens the confirm dialog for it: a blueprint goes through the import; JSON is a build file, to open
     * with Open, or an export of the Sidecar mod, which gets its message. Returns why it could not, for the Paste from
     * Factorio dialog to say, or null once the confirm dialog or a message is open.
     */
    const startPaste = useCallback(async (text: string, request = ++pasteRequestRef.current): Promise<PastePrompt | null> => {
        if (request !== pasteRequestRef.current) return null;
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
                errorIdRef.current = notify({ severity: 'error', text: openFileProblem(error) });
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
        const request = pasteRequestRef.current;
        let reading: Promise<string>;
        try {
            reading = navigator.clipboard.readText();
        } catch (error) {
            // no clipboard API: a page not served over https, or an old browser
            reading = Promise.reject(error);
        }
        reading.then(
            async (text) => {
                if (request !== pasteRequestRef.current) return;
                const prompt = await startPaste(text, request);
                if (request === pasteRequestRef.current && prompt) showPastePrompt(prompt);
            },
            () => { if (request === pasteRequestRef.current) showPastePrompt(PASTE_PROMPTS.unreadable); },
        );
    }, [closeLastError, startPaste, showPastePrompt, resetPasteFlow]);

    // a paste into the dialog's box, or Continue; one at a time
    const handlePasteSubmit = useCallback(async (text: string) => {
        if (pasteBusyRef.current) return;
        pasteBusyRef.current = true;
        const request = ++pasteRequestRef.current;
        const prompt = await startPaste(text, request);
        if (request !== pasteRequestRef.current) return;
        pasteBusyRef.current = false;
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
            errorIdRef.current = notify({ severity: 'error', text: EXAMPLE_FAILED_MESSAGE });
        }
    }, [closeLastError, importConfigText, notify, itemLabel]);

    const openExamples = useCallback(() => setExamplesOpen(true), []);
    const handleCloseExamples = useCallback(() => setExamplesOpen(false), []);

    useImperativeHandle(ref, () => ({ pasteFromFactorio: handlePasteFromFactorio, openExamples }), [handlePasteFromFactorio, openExamples]);

    // a plain function: what it applies is made anew at each render
    const handleConfirmImport = () => {
        // the one list of causes the button reads: Import applies nothing while it has any
        if (!pendingImport || !selectedIncoming || !selectedPreview || !canImport) return;
        const next = importedForm();
        if (next === null) return;
        const parts = selectedPreview.counts.filter(row => row.replacing)
            .map(row => countOf(row.incoming, row.category.slice(0, -1), row.category));
        if (selectedSelections.target && selectedIncoming.fill !== null) parts.unshift('Setpoint');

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
        const opener = confirmOpenerRef.current;
        confirmOpenerRef.current = null;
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
        const current = pendingImport?.blueprint;
        const ticked = !importSelections.target;
        if (current && !sameItem(heldItem(current, ticked), heldItem(current, importSelections.target))) askAgain(current, ticked);
    }, [handleSelectionChange, pendingImport, importSelections.target, heldItem, askAgain]);

    const handleMenuOpen = useCallback((event: React.MouseEvent<HTMLElement>) => {
        setMenuAnchorEl(event.currentTarget);
        prepareShareLink();
    }, [prepareShareLink]);

    const handleMenuClose = useCallback(() => {
        setMenuAnchorEl(null);
    }, []);

    // Also anchors the help/tool actions opened from More options.
    const menuButtonRef = useRef<HTMLButtonElement>(null);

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

    const pasteButton = <>
        {/* the way in: below 600px it says only "Paste", and keeps its full name */}
        <Button
            onClick={handlePasteFromFactorio}
            variant={pasteIsNextStep ? 'contained' : 'outlined'}
            color={pasteIsNextStep ? 'secondary' : 'inherit'}
            size="small"
            startIcon={narrow ? undefined : <ContentPaste />}
            aria-label={narrow ? INTRO_BUTTONS.paste : undefined}
            sx={{ whiteSpace: 'nowrap', flexShrink: 0 }}
        >
            {narrow ? 'Paste' : INTRO_BUTTONS.paste}
        </Button>
    </>;
    const menuButton = <>
        {/* the tooltip stays in the header, so its text is inside the banner landmark */}
        <Tooltip title="More options" slotProps={{ popper: { disablePortal: true } }}>
            <IconButton
                ref={menuButtonRef}
                onClick={handleMenuOpen}
                size="small"
                color="inherit"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
            >
                <MoreVert />
            </IconButton>
        </Tooltip>
    </>;

    return (
        <>
            {renderControls ? renderControls(pasteButton, menuButton) : (
                <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>{pasteButton}{menuButton}</Box>
            )}
            <Menu
                anchorEl={menuAnchorEl}
                open={menuOpen}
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
                {compactToolbar && onCheckOnly && <MenuItem disabled={checkDisabled}
                    onClick={() => { handleMenuClose(); onCheckOnly(); }}>
                    <ListItemIcon><Check fontSize="small" /></ListItemIcon>
                    <ListItemText>Check only</ListItemText>
                </MenuItem>}
                {compactToolbar && onCheckOnly && <Divider />}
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
                {toolsMenuItems.map(item => (
                    <MenuItem
                        key={item.key}
                        role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                        aria-checked={item.checked}
                        onClick={() => {
                            handleMenuClose();
                            item.onClick(menuButtonRef.current);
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
                ref={fileInputRef}
                type="file"
                accept=".json,.txt,application/json,text/plain"
                style={{ display: 'none' }}
                onChange={handleFileChange}
            />

            {/* Import Confirmation Dialog */}
            <AppDialog open={pendingImport !== null} maxWidth={pendingImport?.blueprint ? 'lg' : blueprintAsked ? 'md' : undefined} onClose={handleCancelImport} title="Confirm Import from Factorio" disableRestoreFocus onExited={handleConfirmExited}
                cancel="Cancel" actions={<>
                    {/* the first cause beside the button it keeps off: the one cause said twice */}
                    {importCauses.length > 0 && <Typography id={IMPORT_LINE_ID} variant="body2" color={importCauses[0].progress ? 'text.secondary' : 'error'}
                        role={importCauses[0].progress ? 'status' : undefined} sx={{ mr: 1 }}>
                        {importCauses[0].text}
                    </Typography>}
                    {laterProgress && <Typography id={IMPORT_PROGRESS_ID} variant="body2" color="text.secondary" role="status" sx={{ mr: 1 }}>
                        {laterProgress.text}
                    </Typography>}
                    <Button
                        id="confirm-factorio-import"
                        onClick={handleConfirmImport}
                        variant={forceFullImport ? 'outlined' : 'contained'}
                        color={forceFullImport ? 'inherit' : 'secondary'}
                        disabled={!canImport}
                        // the causes once: the progress lines and the alert's list, not the footer line where it repeats the list's first error
                        aria-describedby={importCauses.length === 0 ? undefined : [...(importCauses[0].progress ? [IMPORT_LINE_ID] : []), ...(laterProgress ? [IMPORT_PROGRESS_ID] : []), ...(importErrors.length > 0 ? [IMPORT_CAUSES_ID] : [])].join(' ')}
                    >
                        {pendingImport?.reduction ? 'Import simpler build' : forceFullImport ? 'Force import full pasted build' : 'Import Selected'}
                    </Button>
                </>}>
                {/* why the paste stops, first: what keeps Import off, then what the clock generator refuses after import */}
                {importErrors.length > 0 && <Alert severity="error" sx={{ mb: 2 }} aria-labelledby={`${IMPORT_CAUSES_ID}-heading`}>
                    <Typography id={`${IMPORT_CAUSES_ID}-heading`} variant="subtitle2">{IMPORT_CAUSES_HEADING}</Typography>
                    <Box component="ul" id={IMPORT_CAUSES_ID} sx={{ pl: 2.5, my: 0 }}>
                        {importErrors.map(cause => <li key={cause.text}>{cause.text}</li>)}
                    </Box>
                </Alert>}
                {clockCauses.length > 0 && <Alert severity="error" sx={{ mb: 2 }} aria-labelledby={`${CLOCK_CAUSES_ID}-heading`}>
                    <Typography id={`${CLOCK_CAUSES_ID}-heading`} variant="subtitle2">{CLOCK_CAUSES_HEADING}</Typography>
                    <Box component="ul" sx={{ pl: 2.5, my: 0 }}>
                        {clockCauses.map((text, index) => <li key={index}>{text}</li>)}
                    </Box>
                </Alert>}
                {groundInserters.length > 0 && <Alert severity="warning" sx={{ mb: 2 }} role="region" aria-labelledby={GROUND_INSERTERS_ID}>
                    <Typography id={GROUND_INSERTERS_ID} variant="subtitle2">{groundInsertersHeading(groundInserters)}:</Typography>
                    <GroundInserterList inserters={groundInserters} />
                    <Typography variant="body2">{groundInsertersGuidance(groundInserters)}</Typography>
                </Alert>}
                <Typography variant="body2" sx={{ mb: 2 }}>
                    Choose what to import. Selected parts replace those in your current build; unselected parts stay as they are.
                </Typography>
                
                {pendingImport?.guidance && Option.match(
                    () => null,
                    (message: string) => <Alert severity="warning" sx={{ mb: 2 }}>{message}</Alert>,
                )(pendingImport.guidance)}

                {pendingImport?.blueprint && planPreview && (planAs || structure) && <PlanAs config={planPreview} checked={planAs}
                    structure={structure} setpointPrompt={setpointPrompt} selected={selectedPlan}
                    onSelect={plan => {
                        // back to Whole build, a value typed under the plan goes to that machine in every copy; any other change of the plan drops it
                        if (plan === null && pendingImport.blueprint) {
                            const { overrides: current, pasted } = pendingImport.blueprint;
                            const carried = selectedPlan && manualPlan && Object.keys(manualPlan.overrides).length > 0
                                ? overridesInEveryCopy(selectedPlan, manualPlan.overrides, pendingImport.machines, machineNumbersOf(pasted)) : null;
                            if (carried || sectionCopies !== undefined) changeBlueprint({
                                ...(sectionCopies !== undefined && { preferWholeSection: true }),
                                ...(carried && { overrides: { ...current, ...Object.fromEntries(Object.entries(carried).map(([number, values]) =>
                                    [number, { ...current[Number(number)], ...values }])) } }),
                            });
                        }
                        setPlanned(plan ? { source: pendingImport, plan, overrides: {} } : null);
                    }} />}
                {defaultCopyPlan && completePreview && !checkingPlan && !selectedPlan && <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                    {copyFallbackReason} This section will import with all its machines.
                </Typography>}
                {pendingImport && !pendingImport.blueprint && <ImportSimplification config={simplificationConfig} applied={pendingImport.reduction}
                    onRepeated={sourceKey => {
                        if (simplificationConfig && sourceKey === JSON.stringify(canonicalRate(simplificationConfig)) && pendingImport.repeatedSourceKey !== sourceKey)
                            setPendingImport(current => current === pendingImport ? { ...current, repeatedSourceKey: sourceKey } : current);
                    }}
                    onRestore={() => {
                        if (pendingImport.original) setPendingImport(pendingImport.original);
                        if (pendingImport.originalSelections) setImportSelections(pendingImport.originalSelections);
                    }}
                    onSimplify={plan => {
                        if (!simplificationConfig || plan.sourceConfigKey !== JSON.stringify(canonicalRate(simplificationConfig))) return;
                        const candidate = plan.candidate;
                        setPendingImport({
                            ...pendingImport,
                            original: pendingImport,
                            originalSelections: importSelections,
                            reduction: importReduction(simplificationConfig, candidate),
                            machines: candidate.machines,
                            inserters: candidate.inserters,
                            belts: candidate.belts,
                            chests: candidate.chests ?? [],
                            drills: candidate.drills?.configs ?? [],
                            fluid_topology: candidate.fluid_topology,
                            fill: { ...pendingImport.fill!, values: candidate.setpoint },
                        });
                        // The explicit simplify action also accepts its displayed Copies change.
                        setImportSelections(current => ({ ...current, target: true }));
                    }} />}
                {pendingImport?.blueprint && !pendingImport.reduction && (
                    <BlueprintImportPanel pasted={pendingImport.blueprint.pasted} groundInserters={groundInserters}
                        profiles={profileStore.entries()} profileId={pendingImport.blueprint.profileId}
                        onProfileChange={id => { profileStore.select(id); changeBlueprint({ profileId: id }); }}
                        answers={pendingImport.blueprint.answers}
                        onAnswer={(key, value) => changeBlueprint({ answers: { ...pendingImport.blueprint!.answers, [key]: value } })}
                        filterEdits={pendingImport.blueprint.inserterFilters}
                        onFilterEdit={(entity, items) => changeBlueprint({ inserterFilters: { ...pendingImport.blueprint!.inserterFilters, [entity]: items } })}
                        itemNames={pasteItemNames} minedItemNames={minedItemNames} showLayout={planAs !== null || structure !== null} unitOutline={unitOutline}
                        onSelectUnits={productMode && !sectionProductMode ? undefined : units => changeBlueprint({ selection: units })}
                        productScope={sectionProductMode ? blueprint.selection : undefined}
                        onSelectProduct={productMode ? product => changeBlueprint({ product }) : undefined}
                        requestedProduct={blueprint?.product} />
                )}
                {pendingImport && !pendingImport.reduction && (
                    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                        <PickupGeometrySummary build={{ inserters: selectedInserters }} backedUp={null} />
                        {(!productMode || currentProduct) && (pendingImport.fill || pendingImport.blueprint) ? (
                            <Box>
                                {pendingImport.blueprint
                                    ? <BlueprintSetpointRow setpoint={displayedSetpoint!} onSetpointChange={setpoint => {
                                        const itemChanged = !sameItem(setpoint.item, displayedSetpoint!.item);
                                        changeBlueprint({
                                            ...(itemChanged && { itemEdited: true }),
                                            setpoint: {
                                                ...pendingImport.blueprint!.setpoint,
                                                ...(itemChanged && { item: setpoint.item }),
                                                ...(setpoint.items_per_second !== displayedSetpoint!.items_per_second && { items_per_second: setpoint.items_per_second }),
                                                ...(setpoint.copies !== displayedSetpoint!.copies && { copies: setpoint.copies }),
                                            },
                                        });
                                    }} itemNames={pasteSetpointItems} fluid={fluidSelected}
                                        checked={selectedSelections.target} locked={candidate !== undefined || productMode}
                                        copiesLocked={sectionCopies !== undefined && candidate !== undefined} fixedItem={productMode} onToggle={toggleBlueprintTarget}
                                        onDraftProblem={setSetpointDraft}
                                        describedBy={pendingImport.fill ? (!candidate && maximumTargetNote(pendingImport.fill.source) ? `${TARGET_CAPTION_ID} ${TARGET_MAXIMUM_ID}` : TARGET_CAPTION_ID) : undefined} />
                                    : pendingImport.fill && <FormControlLabel
                                        control={
                                            <Checkbox
                                                checked={importSelections.target}
                                                onChange={() => handleSelectionChange('target')}
                                                slotProps={{ input: { 'aria-describedby': maximumTargetNote(pendingImport.fill.source) ? `${TARGET_CAPTION_ID} ${TARGET_MAXIMUM_ID}` : TARGET_CAPTION_ID } }}
                                            />
                                        }
                                        label={targetRowLabel(pendingImport.fill.values, itemLabel)}
                                    />}
                                {pendingImport.fill && <>
                                    <Typography id={TARGET_CAPTION_ID} variant="body2" color="text.secondary" sx={{ ml: 4 }}>
                                        {fluidSelected ? (modeledFluid ? MODELED_FLUID_SETPOINT_CAPTION : FLUID_SETPOINT_CAPTION) : candidate
                                            ? `Imports ${copiesText(candidate.setpoint.copies)} at ${formatRateText(candidate.setpoint.items_per_second)} total.`
                                            : targetRowCaption(pendingImport.fill.source, pendingImport.fill.beltLimit, pendingImport.fill.buildLimit)}
                                        {currentTarget.item !== null && ` ${candidate ? 'The chosen split replaces your current target.' : replacesTargetNote(currentTarget, itemLabel)}`}
                                    </Typography>
                                    {!candidate && maximumTargetNote(pendingImport.fill.source) && <Typography id={TARGET_MAXIMUM_ID} variant="body2" color="text.secondary" sx={{ ml: 4 }}>
                                        {maximumTargetNote(pendingImport.fill.source)}
                                    </Typography>}
                                </>}
                                {!blueprintAskOut && (showPasteSetpointRefusal || (!pendingImport.fill && currentTarget.item === null)) && <Typography variant="body2" color="text.secondary" sx={{ ml: 4 }}>
                                    {showPasteSetpointRefusal ? setpointRefusalWords(pasteSetpointRefusal, names) : NO_TARGET_NOTE}
                                </Typography>}
                            </Box>
                        ) : (
                            !productMode && currentTarget.item === null && (
                                <Typography variant="body2" color="text.secondary">
                                    {NO_TARGET_NOTE}
                                </Typography>
                            )
                        )}
                        {selectedPreview?.counts.map(row => {
                            const title = row.category[0].toUpperCase() + row.category.slice(1);
                            const counted = row.replacing
                                ? `${row.current} in your build → ${row.incoming} after import.`
                                : row.incoming === 0 ? row.current === 0 ? 'None in this export.' : `None in this export. Your ${row.current} stay unchanged.`
                                    : `Not selected. Keep the ${row.current} in your build.`;
                            // the chests are named by what they are: a car and an infinity chest are both "chests" here
                            const consequence = row.category === 'chests' && row.incoming > 0 ? `${chestTypesText(selectedIncoming!.chests)}. ${counted}` : counted;
                            return (
                                <Box key={row.category} data-paste-category={row.category}>
                                    <FormControlLabel
                                        control={<Checkbox checked={selectedSelections[row.category]}
                                            onChange={() => handleSelectionChange(row.category)} disabled={row.incoming === 0}
                                            slotProps={{ input: { 'aria-describedby': `paste-${row.category}-counts` } }} />}
                                        label={`${title} (${row.incoming})`}
                                    />
                                    <Typography id={`paste-${row.category}-counts`} variant="body2" color="text.secondary" sx={{ ml: 4 }}>
                                        {consequence}
                                    </Typography>
                                    {leftOut[row.category] && <Typography variant="body2" color="text.secondary" sx={{ ml: 4 }}>{leftOut[row.category]}</Typography>}
                                    {row.category === 'machines' && row.replacing && pendingImport.blueprint
                                        && <>{candidate && <Typography variant="body2" color="text.secondary">Machine values after import. A change applies to that machine in every copy.</Typography>}
                                            {candidate && selectedPlan && keptOf
                                                // a unit plan's value is the unit's: it stays with the plan and imports on that machine, which every copy repeats
                                                ? <BlueprintMachineValues pasted={pendingImport.blueprint.pasted} machines={candidate.machines} kept={keptOf}
                                                    onOverride={(number, field, value) => setPlanned(current => {
                                                        const overrides = current?.source === pendingImport && current.plan === selectedPlan ? current.overrides : {};
                                                        return { source: pendingImport, plan: selectedPlan, overrides: { ...overrides, [number]: { ...overrides[number], [field]: value } } };
                                                    })} />
                                                : <BlueprintMachineValues pasted={pendingImport.blueprint.pasted} machines={pendingImport.machines}
                                                    onOverride={(number, field, value) => changeBlueprint({ overrides: { ...pendingImport.blueprint!.overrides,
                                                        [number]: { ...pendingImport.blueprint!.overrides[number], [field]: value } } })} />}</>}
                                </Box>
                            );
                        })}
                        {!!selectedPreview?.crossings.length && (
                            <>
                                <Alert severity="warning" role="region" aria-label="Cross-category references">
                                    <Typography variant="body2">These parts will be combined using their entity numbers. A matching number can refer to a different entity.</Typography>
                                    <Box component="ul" sx={{ pl: 2.5, mb: 0 }}>
                                        {selectedPreview.crossings.map(warning => (
                                            <li key={`${warning.ownerType}-${warning.ownerId}-${warning.slot}`}>
                                                {crossingText(warning)}
                                            </li>
                                        ))}
                                    </Box>
                                </Alert>
                                <FormControlLabel
                                    control={<Checkbox checked={acknowledgedCurrent} onChange={(_, checked) => setAcknowledged(checked ? {
                                        incoming: pendingImport, current: currentForm, selections: importSelections,
                                    } : null)} />}
                                    label="I understand these parts will be combined using their entity numbers."
                                />
                            </>
                        )}
                        <Disclosure summary="Import details" data-import-assumptions="" sx={{ mt: 1 }}>
                            <Box sx={{ mt: 1 }}>
                                <InserterDetails inserters={selectedInserters} />
                                {selectedInserters.flatMap((inserter, i) => inserter.sink.type === 'belt' && inserter.sink.drop
                                    ? [<Typography key={`drop-${i}`} variant="body2">{entityLabel('inserter', inserter.id ?? i + 1)}: imported drop on {entityLabel('belt', inserter.sink.id)}, {inserter.sink.drop.lane === undefined ? 'either lane' : `lane ${inserter.sink.drop.lane}`}, position {inserter.sink.drop.position} (read-only).</Typography>] : [])}
                                {selectedMachines.flatMap(machine => machine.fuel === undefined ? [] : [<Typography key={`fuel-${machine.id}`} variant="body2">{entityLabel('machine', machine.id)}: imported fuel <GameName id={machine.fuel} iconSize={16} inSentence /> (read-only).</Typography>])}
                                {currentForm.overrides && <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>Retained run overrides: {JSON.stringify(currentForm.overrides)}.</Typography>}
                            </Box>
                        </Disclosure>
                        {requesterNotes.map(note => <Typography key={note.entity_number} variant="body2">
                            Requester chest {note.entity_number} is treated as having its requested items available.
                        </Typography>)}
                        {pendingImport.blueprint && <BlueprintNotes pasted={pendingImport.blueprint.pasted} copies={importedCopies} shownAsCauses={notesShownAsCauses} />}
                    </Box>
                )}
            </AppDialog>

            {pasteDialog && (
                <PasteFromFactorioDialog
                    key={pasteDialog.session}
                    prompt={pasteDialog.prompt}
                    promptId={pasteDialog.id}
                    onSubmit={handlePasteSubmit}
                    onClose={handleClosePasteDialog}
                />
            )}
            {examplesOpen && <ExamplesDialog onPick={handlePickExample} onClose={handleCloseExamples} />}
            <RefusedConfigDialog kind={refused} onPaste={handlePasteFromFactorio} onClose={closeRefused} />

            {/* the browser did not let the page copy: the link to copy by hand */}
            <AppDialog open={fallbackLink !== null} onClose={() => setFallbackLink(null)} title="Share link" describedBy="share-link-fallback-text" cancel="Close">
                <Typography id="share-link-fallback-text" variant="body2" sx={{ mb: 1 }}>
                    {SHARE_FALLBACK_TEXT}
                </Typography>
                <TextField
                    value={fallbackLink ?? ''}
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
