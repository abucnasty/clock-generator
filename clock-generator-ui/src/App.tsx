import { compareItems, ItemSet, RecipeMap, SHORT_PERIOD_CLOCK_ID, type RecipeRef } from "clock-generator/light";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import {
    AppBar,
    Box,
    Button,
    CircularProgress,
    Container,
    CssBaseline,
    Dialog,
    IconButton,
    Link,
    Paper,
    ThemeProvider,
    Typography,
    Alert,
    useMediaQuery,
} from '@mui/material';
import { Abc, Code, FullscreenExit, LocalCafe } from '@mui/icons-material';
import type { ChestType, Config, InserterCoverageIssue, InserterFixOption } from 'clock-generator/browser';
import { sameItem, type ItemRef, modeledFluidProducts, rateText, refusalOfPickIn, type SetpointOutput } from 'clock-generator/light';
import { minedItemNamesOf } from './utils/minedItems';
import { FLUIDS } from './utils/fluids';
import { useSimulationWorker } from './hooks/useSimulationWorker';
import { useStartupTimeout } from './hooks/useStartupTimeout';
import { useConfigForm, type BuildMutationSnapshot } from './hooks/useConfigForm';
import type { BeltFormData, InserterFormData } from './hooks/useConfigForm';
import { useInserterValidation } from './hooks/useInserterValidation';
import { useOutputTransfers } from './hooks/useOutputTransfers';
import { useRegionOrbits } from './hooks/useRegionOrbits';
import { useAnnounce, useDismissMessage, useNotify } from './hooks/useMessages';
import { useSharedBuildLink } from './hooks/useSharedBuildLink';
import { useStickyHeaderHeight } from './hooks/useStickyHeaderHeight';
import { useUndo } from './hooks/useUndo';
import { useCopyBlueprint, type BlueprintCopyFailure } from './hooks/useCopyBlueprint';
import { useIntroCard } from './hooks/useIntroCard';
import { BuildSectionsContext, useBuildViewContext, type BuildContextReady } from './hooks/useBuildViewContext';
import { serializeConfig } from './hooks/usePersistedConfigForm';
import { selectBuildEntity } from './utils/buildViewContext';
import { useMachinesMax } from './hooks/useMachineFacts';
import { useTargetRateMax } from './hooks/useTargetRateMax';
import { SetpointForm } from './components/SetpointForm';
import { BuildResearchLine } from './components/BuildResearchLine';
import { countsOf } from './utils/targetCounts';
import { rateMaxOf, resultComesBack } from './utils/targetRateLimit';
import { MachinesForm } from './components/MachinesForm';
import { InsertersForm } from './components/InsertersForm';
import { BeltsForm } from './components/BeltsForm';
import { ChestsForm } from './components/ChestsForm';
import { DrillsForm } from './components/DrillsForm';
import { OverridesForm } from './components/OverridesForm';
import { ConfigImportExport, type BuildEntryHandle, type ToolsMenuItem } from './components/ConfigImportExport';
import { ResearchProfilesDialog } from './components/ResearchProfilesDialog';
import { TermsPopover } from './components/TermsPopover';
import { IntroCard } from './components/IntroCard';
import { BuildSwitcher } from './components/BuildSwitcher';
import { RenameBuildDialog } from './components/RenameBuildDialog';
import { OpenSharedBuildDialog } from './components/OpenSharedBuildDialog';
import { RefusedConfigDialog } from './components/RefusedConfigDialog';
import { BuildValidationPanel } from './components/BuildValidationPanel';
import { outputChestIssues } from './utils/outputChestIssues';
import { buildValidationIssues, isRefused, navigateToOutputRouteRepair, refusedInserterIdsOf } from './utils/buildValidation';
import { importedAsOneUnitText } from './utils/pasteText';
import { ConfigFlowDiagram } from './components/ConfigFlowDiagram';
import { BuildPanel, type BuildSection, type BuildView } from './components/BuildPanel';
import { VISUALLY_HIDDEN } from './utils/visuallyHidden';
import { LayoutView } from './components/LayoutView';
import { ItemIcon } from './components/ItemIcon';
import { formatNumberText } from './utils/numberText';
import { advancedSetCount } from './utils/advancedSummary';
import { ChangelogDialog } from './components/ChangelogDialog';
import { PreviewBanner } from './components/PreviewBanner';
import { MessageHost, MessageSlot } from './components/Messages';
import { DisplayPreferencesProvider } from './hooks/useDisplayPreferences';
import { ResultsWorkspace } from './components/ResultsWorkspace';
import { StaleCopyDialog } from './components/StaleCopyDialog';
import { ManualBlueprintDialog } from './components/ManualBlueprintDialog';
import { CheckErrorAlert } from './components/CheckErrorAlert';
import { CheckPlanSection } from './components/CheckPlanSection';
import { WorkflowBar, type WorkflowView } from './components/WorkflowBar';
import { barNoteOf, focusBarNote, focusProblemTarget, needsListView, problemsOf, PROBLEM_TEXT, type FocusTarget, type Problem } from './utils/firstProblem';
import { afterCheck, checkChipOf, checkKeyOf, checkStatusOf, decideCheckOnly, decideGenerate, startsRun } from './utils/checkThenGenerate';
import { copyBlueprintLabelOf, rateWarningOf } from './utils/rateWarning';
import { buildChangesText } from './utils/buildChanges';
import { configKeyOf, isStale } from './utils/resultsStaleness';
import { withDeeperSearch } from './utils/deeperSearch';
import { familyCopyOf, fullClockName } from './utils/strategyNames';
import { ANNOUNCEMENTS } from './utils/workflowAnnouncement';
import { PickupGeometrySummary } from './components/PickupGeometrySummary';
import { useLaneFacts } from './hooks/useLaneFacts';
import { draftLaneFactsOf, inputLaneEnds } from './utils/laneFacts';
import { asksCopyOffset } from './utils/copyOffset';
import { PROGRESS_NAMES } from './utils/a11yLabels';
import { chestLabel, entityLabel } from './utils/entityLabel';
import { developerToolsInitial, readDeveloperTools, writeDeveloperTools } from './utils/developerTools';
import { createAppTheme } from './theme/theme';
import { useResolvedColorScheme } from './hooks/useResolvedColorScheme';
import { nextStepOf } from './utils/nextStep';
import { itemName, nameIdsInText, type GameNames } from './utils/gameNames';
import { GameNamesContext, NoQualityRecipesContext, SearchOnlyRecipesContext } from './hooks/useGameNames';
import { CraftingMachinesContext } from './hooks/useCraftingMachines';
import type { CraftingMachineData, LiveCoverage } from './worker/types';
import { RuleTimingContext } from './components/RuleTimingContext';
import { ruleTimingOf, type RuleTiming } from './utils/ruleTiming';
import type { ConfigFormData, EntityKind } from './utils/configForm/formData';
import { describeChestSwitch, removalMessage, removedDeleteLabel, reorderMessage } from './utils/undoSnapshot';
import { isBlankBuild } from './utils/introCard';
import { configToFormData, formDataToConfig } from './utils/configForm/configMapping';
import { applyRepeatedUnitConversion } from './utils/configForm/repeatedUnitConversion';
import { askEngine } from './worker/engineClient';
import { applyInserterFix, inserterFixProblem } from './utils/configForm/inserterFix';
import { hasImportedBeltDrops } from './utils/inserterMetadata';
import {
    buildTitles,
    CHANGED_ELSEWHERE_MESSAGE,
    cleanName,
    deletedBuildMessage,
    duplicatedAnnouncement,
    LOAD_OTHER_TAB_LABEL,
    LOADED_OTHER_TAB_MESSAGE,
    NEW_BUILD_ANNOUNCEMENT,
    openedBuildAnnouncement,
    itemTitle,
    renamedAnnouncement,
    renameBuild,
    UNTITLED_BUILD,
    buildFileName,
    type BuildMeta,
} from './utils/buildLibrary';
import { sharedBuildSummary, sharedOpenedMessage, sharedPlaceNote, type SharedBuild } from './utils/shareLink';

/** The page's own items in ⋮ */
const TOOLS_MENU = {
    terms: 'Terms',
    developerTools: 'Developer tools',
};

function DisplayThemeProvider({ children }: { children: ReactNode }) {
    const mode = useResolvedColorScheme();
    return <ThemeProvider theme={createAppTheme(mode)}>{children}</ThemeProvider>;
}

/** The theme, the in-game names every picker and label reads, and the timing the rule editor checks a rule against */
function PageProviders({ game_names, search_only_recipes, no_quality_recipes, crafting_machines, rule_timing, children }: { game_names: GameNames; search_only_recipes: string[]; no_quality_recipes: string[]; crafting_machines: CraftingMachineData; rule_timing: RuleTiming; children: ReactNode }) {
    return (
        <DisplayPreferencesProvider>
            <DisplayThemeProvider>
                <GameNamesContext value={game_names}>
                    <SearchOnlyRecipesContext value={search_only_recipes}>
                        <NoQualityRecipesContext value={no_quality_recipes}>
                            <CraftingMachinesContext value={crafting_machines}>
                                <RuleTimingContext value={rule_timing}>{children}</RuleTimingContext>
                            </CraftingMachinesContext>
                        </NoQualityRecipesContext>
                    </SearchOnlyRecipesContext>
                </GameNamesContext>
            </DisplayThemeProvider>
        </DisplayPreferencesProvider>
    );
}


/** The Build check starts a new coverage query when Apply changes the output section. */
function LiveBuildCoverage({ config, ready, onCoverage }: {
    config: Config;
    ready: boolean;
    onCoverage: (coverage: LiveCoverage | null) => void;
}) {
    const coverage = useInserterValidation(config, ready);
    useEffect(() => onCoverage(coverage), [coverage, onCoverage]);
    return null;
}

function App() {
    const {
        is_initialized: workers_ready,
        is_running,
        progress_store,
        recipe_names,
        no_quality_recipes,
        search_only_recipes,
        resource_names,
        item_names,
        game_names,
        crafting_machines,
        logs,
        blueprint_string,
        fuel_view,
        shift_options,
        swing_backoff_report,
        alternatives,
        selected_alternative_index,
        selectAlternative,
        recommended_index,
        pending_alternatives,
        find_previews,
        skipped_searches,
        searched_deeper,
        validation,
        validate,
        error,
        error_recovery,
        initialize,
        startup,
        runSimulation,
        generated_for,
        run_stats,
        generation_assumptions,
        clearResults,
        cancel,
        last_stop,
        stopped_early,
        pick_gone,
        restored_id,
        restoreResultsFor,
        results_store_ready,
        clearLogs,
        getRecipeInfo,
    } = useSimulationWorker();

    const {
        config,
        is_loaded: is_config_loaded,
        load_error: config_load_error,
        load_notice,
        dismissLoadNotice,
        library,
        setConfig,
        captureBuildMutation,
        commitBuildReplacement,
        updateSetpoint,
        duplicateEntity,
        updateInserters,
        addMachine,
        updateMachine,
        patchMachine,
        removeMachine,
        addInserter,
        updateInserter,
        removeInserter,
        addBelt,
        updateBelt,
        removeBelt,
        addChest,
        updateChest,
        switchChestType,
        removeChest,
        addDrill,
        updateDrill,
        removeDrill,
        updateOverrides,
        importConfig,
        engine_config,
        exportable_config,
        resetConfig,
        reorderMachines,
        reorderInserters,
        reorderBelts,
        reorderChests,
        reorderDrills,
    } = useConfigForm();

    const { offerUndo, withdrawUndo } = useUndo(config, setConfig, is_config_loaded, library.current_id);
    const fixUnavailable = useCallback((fix: InserterFixOption, issue?: InserterCoverageIssue) => inserterFixProblem({ belts: config.belts, inserters: config.inserters }, fix, issue), [config.belts, config.inserters]);

    // nothing entered yet: the intro card shows above Target Output (its ways in are the app bar's), and the bar says
    // where to start instead of counting problems
    const blank_build = isBlankBuild(config);
    const { visible: intro_visible, builtByHand, dismiss: dismissIntro, buildByHand, show: showIntro, afterReset } = useIntroCard(blank_build);
    const build_entry_ref = useRef<BuildEntryHandle>(null);
    const handleBuildByHand = useCallback(() => {
        // the card goes first: focus then moves to the recipe, which takes its place at the top
        flushSync(() => buildByHand());
        focusProblemTarget({ kind: 'target-item' });
    }, [buildByHand]);
    const handleReset = useCallback(() => {
        resetConfig();
        afterReset();
    }, [resetConfig, afterReset]);
    // the clocks kept for the build (or shown last) come back once the saved build is loaded, before the page shows
    const [results_restored, setResultsRestored] = useState(false);
    // the page waits for the workers, for the saved config, which the engine's worker checks, and for its kept clocks
    const is_initialized = workers_ready && is_config_loaded && results_restored;
    // a step that never answers fires no error: after a time limit the alert names the first one not done
    const startup_timed_out = useStartupTimeout({ ...startup, config_loaded: is_config_loaded, store_opened: results_store_ready, results_restored });
    // until the workers are ready, an error is one that stopped them starting
    const startup_error = (!workers_ready && error) || config_load_error || startup_timed_out;

    const [stream_logs, setStreamLogs] = useState(false);
    // ⋮ > Developer tools, or `?debug`: logging controls. While they are off their switches are out of sight,
    // so a generation runs without them
    const [developer_tools, setDeveloperTools] = useState(() => developerToolsInitial(window.location.search, readDeveloperTools()));
    const run_stream_logs = developer_tools && stream_logs;
    // ⋮ > Terms: the popover hangs from the ⋮ button
    const [terms_anchor, setTermsAnchor] = useState<HTMLElement | null>(null);

    const replacement_revision_ref = useRef(0);
    const [replaced_count, setReplacedCount] = useState(0);
    const [context_ready, setContextReady] = useState<BuildContextReady | null>(null);
    const context_form_key = useMemo(() => serializeConfig(config), [config]);
    const context_identity = useRef({ build_id: library.current_id, form_key: context_form_key, replacement_revision: replaced_count });
    useLayoutEffect(() => { context_identity.current = { build_id: library.current_id, form_key: context_form_key, replacement_revision: replaced_count }; }, [library.current_id, context_form_key, replaced_count]);
    const { context: build_context, patch: patchContext, cancelRestore, saveDeparture, resetForReplacement, forgetBuild } = useBuildViewContext({
        build_id: library.current_id, ready: is_initialized ? context_ready : null, form: config, form_key: context_form_key, has_results: alternatives.length > 0, has_fuel: fuel_view !== null, replacement_revision: replaced_count,
        insight_ids: alternatives.flatMap(clock => clock.insights.map(insight => insight.id)),
    });
    const { configView, view } = build_context;
    const advanced_open = build_context.sections.advanced ?? false;
    const configure_wide = useMediaQuery('(min-width: 1280px)', { noSsr: true });
    const has_layout_positions = useMemo(() => (
        config.machines.some(machine => machine.position != null)
        || config.inserters.some(inserter => inserter.position != null)
        || config.chests.some(chest => chest.position != null)
        || Boolean(config.drills?.configs.some(drill => drill.position != null))
    ), [config.machines, config.inserters, config.chests, config.drills]);
    const [layout_zoom_slot, setLayoutZoomSlot] = useState<HTMLDivElement | null>(null);
    const show_configure_side_layout = view === 'configure' && configure_wide && configView === 'list' && has_layout_positions && !blank_build;
    const [filter, setFilter] = useState<{ build: string; revision: number; section: BuildSection } | null>(null);
    const active_filter = filter?.build === library.current_id && filter.revision === replaced_count ? filter : null;
    // Keep every section visible as the user fills in a build that started blank.
    if (is_initialized && blank_build && !active_filter) {
        setFilter({ build: library.current_id, revision: replaced_count, section: 'all' });
    }
    const section = active_filter?.section ?? (blank_build || !has_layout_positions ? 'all' : 'machines');
    const show_advanced = section === 'advanced' || (!(blank_build && intro_visible)
        && (configView !== 'list' || section === 'machines' || section === 'all'));
    const selectSection = useCallback((next: BuildSection) => {
        setFilter({ build: library.current_id, revision: replaced_count, section: next });
    }, [library.current_id, replaced_count]);
    const chooseSection = useCallback((next: BuildSection) => {
        selectSection(next);
        patchContext({ configView: 'list', ...(next === 'advanced' && { sections: { ...build_context.sections, advanced: true } }) });
    }, [selectSection, patchContext, build_context.sections]);
    const setConfigView = useCallback((config_view: BuildView) => patchContext({ configView: config_view }), [patchContext]);
    const setView = useCallback((view: WorkflowView) => patchContext({ view }), [patchContext]);
    const setAdvancedOpen = useCallback((open: boolean) => patchContext({ sections: { ...build_context.sections, advanced: open } }), [patchContext, build_context.sections]);
    const section_context = useMemo(() => ({ sections: build_context.sections, onSectionChange: (key: string, open: boolean) => patchContext({ sections: { ...build_context.sections, [key]: open } }) }), [build_context.sections, patchContext]);
    const [diagram_fullscreen, setDiagramFullscreen] = useState(false);
    const pending_diagram_target = useRef<FocusTarget | null>(null);
    const diagram_target_frame = useRef<number | null>(null);
    useEffect(() => () => {
        if (diagram_target_frame.current !== null) cancelAnimationFrame(diagram_target_frame.current);
    }, []);
    const [inserter_focus_request, setInserterFocusRequest] = useState<{ id: number; filters: boolean; pickup?: boolean } | null>(null);
    const [belt_focus_request, setBeltFocusRequest] = useState<{ id: number } | null>(null);
    useEffect(() => {
        if (!belt_focus_request) return;
        const frame = requestAnimationFrame(() => {
            const row = document.getElementById(`entity-belt-${belt_focus_request.id}`);
            row?.querySelector<HTMLElement>('[role="combobox"]')?.focus();
            row?.scrollIntoView({ block: 'center' });
            setBeltFocusRequest(null);
        });
        return () => cancelAnimationFrame(frame);
    }, [belt_focus_request]);
    const finishInserterFocus = useCallback(() => setInserterFocusRequest(null), []);
    const reviewPickup = useCallback((id: number) => {
        cancelRestore();
        setDiagramFullscreen(false);
        chooseSection('all');
        setView('configure');
        setInserterFocusRequest({ id, filters: false, pickup: true });
    }, [cancelRestore, chooseSection, setView]);
    const handleInserterFix = useCallback((issue: InserterCoverageIssue, fix: InserterFixOption) => {
        if (fixUnavailable(fix, issue)) return;
        setDiagramFullscreen(false);
        chooseSection('all');
        if (fix.type === 'review_filters') {
            setInserterFocusRequest({ id: fix.inserter_id, filters: true });
            return;
        }
        const before = captureBuildMutation().form;
        const next = applyInserterFix(before, issue, fix);
        if (next === before) return;
        const id = next.inserters.at(-1)?.id;
        offerUndo(fix.type === 'fill_empty_lane' ? `Put the item on the empty lane of ${entityLabel('belt', fix.belt_id)}.` : `Added a connection for ${entityLabel('machine', issue.machine_id)}.`, { snapshot: before });
        setConfig(next);
        if (fix.type === 'fill_empty_lane') setBeltFocusRequest({ id: fix.belt_id });
        else if (id !== undefined) setInserterFocusRequest({ id, filters: false });
    }, [fixUnavailable, chooseSection, captureBuildMutation, offerUndo, setConfig]);

    // another research profile on the build, as one step that Undo takes back
    const applyResearchProfile = useCallback((next: ConfigFormData, message: string) => {
        offerUndo(message, { snapshot: captureBuildMutation().form });
        setConfig(next);
    }, [captureBuildMutation, offerUndo, setConfig]);
    const [changelog_open, setChangelogOpen] = useState(false);

    const config_key = useMemo(() => configKeyOf(engine_config), [engine_config]);
    const output_lines_key = useMemo(() => JSON.stringify(engine_config.output_lines), [engine_config.output_lines]);
    const [live_coverage, setLiveCoverage] = useState<{ key: string; value: LiveCoverage | null } | null>(null);
    const onCoverage = useCallback((value: LiveCoverage | null) => setLiveCoverage({ key: config_key, value }), [config_key]);
    const checked_coverage = live_coverage?.key === config_key ? live_coverage.value : null;
    const { transfers: output_transfers, generationIssues: output_generation_issues, updating: output_transfers_loading } = useOutputTransfers(engine_config, is_initialized);
    // asked only while the Layout view or the install dialog is open: they are the ones that tint the regions
    const [install_open, setInstallOpen] = useState(false);
    const [research_profiles_open, setResearchProfilesOpen] = useState(false);
    const region_orbits = useRegionOrbits(engine_config, is_initialized && (configView === 'layout' || install_open || show_configure_side_layout));
    // the lanes as the engine reads them: each lane's role, and the end of a lane that states none
    const { facts: lane_facts, roles: lane_roles } = useLaneFacts(engine_config, is_initialized);
    const input_ends = inputLaneEnds(lane_facts);
    // the header's height, so that what is focused and scrolled to is not left under it
    const header_ref = useRef<HTMLElement>(null);
    useStickyHeaderHeight(header_ref);
    const chest_issues = useMemo(() => outputChestIssues(config.chests, config.inserters, config.belts), [config.chests, config.inserters, config.belts]);

    // Initialize worker on mount
    useEffect(() => {
        initialize();
    }, [initialize]);

    // Extract IDs for dropdown population

    // The items, in the order of their in-game names: no resource that is not an item (a vent, a geyser), as nothing carries one
    const item_names_composite = useMemo(() => {
        const nameOf = (id: string) => itemName(game_names, id);
        return [...new Set(item_names)].sort((a, b) => nameOf(a).localeCompare(nameOf(b)) || a.localeCompare(b));
    }, [item_names, game_names]);

    // the clocks on screen are for the build as it was when Generate was pressed
    const results_are_stale = isStale(generated_for, config_key);
    const stale_for = results_are_stale ? generated_for : null;
    // what changed since the clocks on screen were made, for the stale banner and the Copy-old dialog
    const itemLabel = useCallback((id: string | ItemRef) => itemName(game_names, id), [game_names]);
    const stale_changes = useMemo(
        () => (stale_for?.config ? buildChangesText(stale_for.config, engine_config, 3, (item) => itemName(game_names, item)) : []),
        [stale_for, engine_config, game_names],
    );
    // the key of the form as last rendered: a build replaced as a whole still has it when its replacement is handled
    const config_key_ref = useRef(config_key);
    useEffect(() => {
        config_key_ref.current = config_key;
    }, [config_key]);

    // on load: the clocks kept for the saved build, else the ones shown last (out of date, as they were on screen)
    useEffect(() => {
        if (is_config_loaded && results_store_ready && !results_restored) {
            const requested = context_identity.current;
            void restoreResultsFor(config_key_ref.current, 'load').finally(() => {
                const current = context_identity.current;
                if (current.build_id === requested.build_id && current.form_key === requested.form_key && current.replacement_revision === requested.replacement_revision) setContextReady(requested);
                setResultsRestored(true);
            });
        }
    }, [is_config_loaded, results_store_ready, results_restored, restoreResultsFor]);
    // an empty Results shows the clocks kept for the build it now has: after an Undo of Import, Paste or Reset, a
    // build switched back to, or an edit back to a build that has them
    const results_empty = alternatives.length === 0 && !is_running && error === null;
    // set by a switch to another build (Open, New, Duplicate) to what it says ("Opened build: …"): said once the restore
    // is known, with "Its clocks are back." when they are, so one message says both. Good for the render right after the
    // switch only
    const announce = useAnnounce();
    const switch_message_ref = useRef<string | ((restored: boolean) => void) | null>(null);
    const mounted_ref = useRef(false);
    useEffect(() => {
        mounted_ref.current = true;
        return () => { mounted_ref.current = false; };
    }, []);
    // bumped by every replace of the build, which drops a restore still on its way: the one for the build that is now
    // in the form starts again, even when the form already had it (a switch that set the form before it was handled)
    useEffect(() => {
        const requested = context_identity.current;
        const switched = switch_message_ref.current;
        const revision = replacement_revision_ref.current;
        const complete = (back: boolean) => {
            // The cache's own render does not cancel its completion. A newer replacement, edit or unmount does.
            if (!mounted_ref.current || revision !== replacement_revision_ref.current || config_key !== config_key_ref.current) return;
            const current = context_identity.current;
            if (current.build_id !== requested.build_id || current.form_key !== requested.form_key || current.replacement_revision !== requested.replacement_revision) return;
            setContextReady(previous => previous?.build_id === requested.build_id && previous.form_key === requested.form_key && previous.replacement_revision === requested.replacement_revision ? previous : requested);
            if (typeof switched === 'function') switched(back);
            else if (switched !== null) announce(back ? `${switched} ${ANNOUNCEMENTS.itsClocksBack}` : switched);
        };
        const navigation_needs_cache = context_ready?.build_id !== requested.build_id || context_ready.replacement_revision !== requested.replacement_revision;
        if (is_initialized && (results_empty || navigation_needs_cache)) {
            void restoreResultsFor(config_key, 'replace', { announce: switched === null }).then(complete, () => complete(false));
        } else if (switched !== null) {
            complete(false);
        }
    }, [config_key, context_form_key, library.current_id, context_ready, is_initialized, results_empty, replaced_count, restoreResultsFor, announce]);
    useEffect(() => {
        switch_message_ref.current = null;
    });
    // likewise a check, except that the switches only the clock search reads leave it current
    const check_key = useMemo(() => checkKeyOf(engine_config), [engine_config]);
    const check_status = checkStatusOf(validation, check_key);
    // a build of several identical copies, which Check clocks as given: the Build check note, with one copy where it can be offered
    const repeated_copies = validation.status === 'valid' && check_status === 'valid' && validation.recovery?.sourceConfigKey === config_key
        ? validation.recovery : undefined;
    const repeated_copies_text = useMemo(() => {
        if (repeated_copies === undefined) return null;
        const conversion = repeated_copies.conversion;
        if (conversion.kind === 'available') return `This build holds ${conversion.multiplicity} identical copies.`;
        const text = importedAsOneUnitText({ stage: conversion.stage, reason: { code: conversion.code, message: conversion.message },
            repeatedGroups: repeated_copies.detectedCopies }, engine_config);
        return `${text.what} ${text.next}`;
    }, [repeated_copies, engine_config]);

    // the selected clock as the bar, the card and the announcements name it
    const selected_clock = alternatives[selected_alternative_index];
    const selected_name = selected_clock ? fullClockName(selected_clock) : null;
    const rate_warning = rateWarningOf(selected_clock);
    const best_index = recommended_index ?? -1;
    const best_clock = alternatives[best_index];
    const copy_best_separately = is_running && best_index !== selected_alternative_index;
    const copy_selected_while_running = is_running && !copy_best_separately;
    const copy_label = copyBlueprintLabelOf(selected_clock, results_are_stale, copy_selected_while_running);
    const best_blueprint = best_clock?.ranking.no_enable_windows === true ? null : best_clock?.blueprintString ?? null;
    const best_rate_warning = rateWarningOf(best_clock);
    const workflow_blueprint = copy_best_separately ? best_blueprint : blueprint_string;
    const show_disabled_best = is_running && workflow_blueprint === null && alternatives.some(clock => clock.id === SHORT_PERIOD_CLOCK_ID);

    // what the rule editor checks a rule against: the selected clock while it is for this build, else the last check
    const timing_clock = generated_for !== null && !results_are_stale ? selected_clock ?? null : null;
    const checked_plan = validation.status === 'valid' && check_status === 'valid' ? validation.validation : null;
    const checked_cycle = checked_plan?.cycle_ticks ?? null;
    const checked_window_cycle = checked_plan?.window_cycle_ticks ?? null;
    const rule_timing = useMemo(
        () => ruleTimingOf({
            results: timing_clock
                ? { cycle_ticks: timing_clock.cycleTicks, window_cycle_ticks: timing_clock.simulationDurationTicks, windows: timing_clock.clockWindows }
                : null,
            check: checked_cycle !== null && checked_window_cycle !== null ? { cycle_ticks: checked_cycle, window_cycle_ticks: checked_window_cycle } : null,
        }),
        [timing_clock, checked_cycle, checked_window_cycle],
    );

    const notify = useNotify();
    const dismiss = useDismissMessage();
    const [manual_copy, setManualCopy] = useState<BlueprintCopyFailure | null>(null);
    const copy_failure_message = useRef<number | null>(null);
    const retireCopyFailure = useCallback(() => {
        if (copy_failure_message.current !== null) dismiss(copy_failure_message.current);
        copy_failure_message.current = null;
        setManualCopy(null);
    }, [dismiss, setManualCopy]);
    const handleCopyFailed = useCallback((failure: BlueprintCopyFailure) => {
        copy_failure_message.current = notify({
            severity: 'error',
            text: 'Could not copy the blueprint. Select the string to copy it yourself.',
            action: { label: 'Select blueprint string', onClick: () => setManualCopy(failure) },
        });
    }, [notify, setManualCopy]);
    const copy_identity = useMemo(() => ({ build: library.current_id, generatedFor: generated_for, clock: selected_clock?.id, blueprintString: blueprint_string, staleFor: stale_for }),
        [library.current_id, generated_for, selected_clock?.id, blueprint_string, stale_for]);
    const best_copy_identity = useMemo(() => ({ build: library.current_id, generatedFor: generated_for, clock: best_clock?.id, blueprintString: best_blueprint, staleFor: stale_for }),
        [library.current_id, generated_for, best_clock?.id, best_blueprint, stale_for]);
    const handleCopied = useCallback((warning: string | null, while_running: boolean, name: string | null) => {
        // the best clock so far stays selected: said, with its name
        const copied = while_running && name ? ANNOUNCEMENTS.copiedCurrentBest(name) : null;
        if (warning !== null) {
            // the warning's own message says that it was copied
            notify({ severity: 'warning', text: `${copied ?? 'Copied.'} ${warning}` });
        } else {
            announce(copied ?? ANNOUNCEMENTS.copied);
        }
    }, [notify, announce]);
    // copying the best clock so far picks it, as a click on its row does
    const pinSelected = useCallback(() => selectAlternative(selected_alternative_index), [selectAlternative, selected_alternative_index]);
    const copy = useCopyBlueprint({ blueprint_string, rate_warning, stale_for, running: copy_selected_while_running, copy_identity,
        onCopied: (warning, running) => handleCopied(warning, running, selected_name),
        onPinned: pinSelected, onCopyFailed: handleCopyFailed, onCopyAttempt: retireCopyFailure });
    const best_copy = useCopyBlueprint({ blueprint_string: is_running ? best_blueprint : null, rate_warning: best_rate_warning,
        stale_for, running: is_running, copy_identity: is_running ? best_copy_identity : null,
        onCopied: (warning, running) => handleCopied(warning, running, best_clock ? fullClockName(best_clock) : null),
        onPinned: () => selectAlternative(best_index), onCopyFailed: handleCopyFailed, onCopyAttempt: retireCopyFailure });
    const workflow_copy = copy_best_separately ? best_copy : copy;
    const stale_copy = best_copy.confirming_stale ? best_copy : copy;

    // ⋮ > Terms and ⋮ > Developer tools; the setting is kept for the next visit, and said, as the section it adds is at
    // the end of Results
    const toggleDeveloperTools = useCallback(() => {
        const next = !developer_tools;
        setDeveloperTools(next);
        writeDeveloperTools(next);
        announce(next ? ANNOUNCEMENTS.developerToolsOn : ANNOUNCEMENTS.developerToolsOff);
    }, [developer_tools, announce]);
    const tools_menu_items = useMemo<ToolsMenuItem[]>(() => [
        { key: 'terms', label: TOOLS_MENU.terms, icon: <Abc fontSize="small" />, onClick: setTermsAnchor },
        {
            key: 'developer-tools',
            label: TOOLS_MENU.developerTools,
            icon: <Code fontSize="small" />,
            checked: developer_tools,
            onClick: toggleDeveloperTools,
        },
    ], [developer_tools, toggleDeveloperTools]);

    // the most the machines making the target recipe can make (or destroy, for a target that counts the item destroyed): a target above it is a problem
    const target_counts = countsOf(config.setpoint);
    const machines_with_return = useMemo(() => config.machines.map(machine => ({ ...machine,
        comesBack: resultComesBack(machine, config.inserters, config.setpoint.item) })), [config.machines, config.inserters, config.setpoint.item]);
    const machines_only_max = useMachinesMax(config.setpoint.item, machines_with_return, target_counts);
    // the engine's own limit, which counts the inserters and belts too, as the check that refuses a target above it does
    const feasible_max = useTargetRateMax(engine_config, is_initialized);
    const machines_max = useMemo(() => rateMaxOf(machines_only_max, feasible_max, config.setpoint.items_per_second), [machines_only_max, feasible_max, config.setpoint.items_per_second]);
    const { destroyedItemNames, eligibleOutputs, configuredOutputs, machineRecipes } = useMemo(() => {
        const inputs = new ItemSet();
        const eligible = new ItemSet();
        const outputs = new RecipeMap<SetpointOutput | null>();
        for (const machine of config.machines) {
            if (!machine.recipe) continue;
            const info = getRecipeInfo(machine.recipe);
            info?.ingredients.forEach(item => inputs.add(item));
            const output = info?.output ?? null;
            const previous = outputs.get(machine.recipe);
            if (previous?.kind !== 'output') outputs.set(machine.recipe, output);
            if (output?.kind !== 'output') continue;

            // A setpoint can count the machine's primary result or its supported fluid choice.
            eligible.add(output.item);
            if (output.fluid_choice !== undefined) eligible.add(output.fluid_choice);
            if (previous?.kind === 'output' && !sameItem(previous.item, output.item)) {
                outputs.set(machine.recipe, {
                    ...previous,
                    choices: [...new ItemSet([...previous.choices, previous.item, ...output.choices, output.item])],
                });
            }
        }
        return {
            destroyedItemNames: [...inputs].sort(compareItems), eligibleOutputs: [...eligible],
            configuredOutputs: outputs, machineRecipes: [...outputs.keys()],
        };
    }, [config.machines, getRecipeInfo]);
    const recipeOutputOf = useCallback((recipe: RecipeRef) => configuredOutputs.get(recipe) ?? null, [configuredOutputs]);
    // The unit belongs to the product, even before a machine making it has been added.
    const fluid_setpoint = target_counts === 'made' && config.setpoint.item !== null && FLUIDS.has(config.setpoint.item.name);
    // a setpoint item the machines make, but not as the output the engine counts, is refused with the one it counts
    const setpoint_reason = target_counts === 'made' && config.setpoint.item !== null ? refusalOfPickIn(config.setpoint.item, machineRecipes, recipeOutputOf) : null;
    // what a drill can mine: the resources that are items
    const mined_item_names = useMemo(() => minedItemNamesOf(resource_names, item_names), [resource_names, item_names]);
    // what keeps the build from being clocked, and so where Generate goes instead
    const validation_issues = useMemo(() => buildValidationIssues({
        field_problems: problemsOf({
            setpoint: config.setpoint,
            machines: config.machines,
            machines_max,
            fluid: fluid_setpoint,
        }).concat(output_generation_issues.map(issue => ({ text: issue.message,
                    target: { kind: 'machine-result-target', machine_id: issue.machine_id } as FocusTarget }))),
        coverage: checked_coverage?.issues ?? [], scope_refusal: checked_coverage?.refusal, scope_refusal_inserters: checked_coverage?.refusal_inserters, pickups_not_tested: checked_coverage?.pickupsNotTested,
        lane_shared_by_copies: checked_coverage?.laneSharedByCopies, lane_shared_by_copies_inserters: checked_coverage?.laneSharedByCopiesInserters, side_loaded_drops: checked_coverage?.sideLoadedDrops,
        output_line_fallbacks: checked_coverage?.outputLineFallbacks,
        splitter_route_note: checked_plan?.splitter_route_note,
        ground_inserters: config._ground_inserters,
        lanes_exactly_full: checked_coverage?.lanesExactlyFull, lanes_exactly_full_inserters: checked_coverage?.lanesExactlyFullInserters, copy_gap_needed: checked_coverage?.copyGapNeeded,
        machine_prototypes: checked_coverage?.machinePrototypes?.map(issue => ({ ...issue, message: nameIdsInText(game_names, issue.message) })), repeated_copies: repeated_copies_text, chests: config.chests, inserters: config.inserters, machines: config.machines, belts: config.belts, chest_issues,
        names: game_names,
        coverageText: issue => (issue.kind === 'missing_input_inserter' ? PROBLEM_TEXT.missingInput : PROBLEM_TEXT.missingOutput)(
            issue.machine_id, issue.item_name, id => itemName(game_names, id)),
        failure: validation.status === 'invalid' && check_status === 'invalid' && !validation.crashed
            ? { message: validation.message, diagnostics: validation.diagnostics }
            : error && error_recovery?.sourceConfigKey === config_key ? { message: error } : undefined,
    }).map(issue => ({
        ...issue,
        text: nameIdsInText(game_names, issue.text),
        lead: issue.lead === undefined ? undefined : nameIdsInText(game_names, issue.lead),
    })), [config.setpoint, config.machines, config.chests, config.inserters, config.belts, config._ground_inserters, checked_coverage, checked_plan, chest_issues, machines_max, fluid_setpoint, game_names, validation, check_status, error, error_recovery, config_key, output_generation_issues, repeated_copies_text]);
    const problems = useMemo(() => validation_issues.filter(issue => issue.blocks_generation), [validation_issues]);
    const invalid_rate = problems.some(problem => problem.field_target?.kind === 'target-rate');
    // the inserters the engine's refusal names, live or from the last check: their rows are outlined while it stands
    const refused_inserter_ids = useMemo(() => refusedInserterIdsOf(problems), [problems]);
    // the engine's refusal is for the build as the last check saw it: any change to the build takes it away
    const refused = isRefused(problems);

    // set while a check Generate started runs, which goes on to generate
    const [checking_for, setCheckingFor] = useState<'generate' | null>(null);
    const [conversion_pending, setConversionPending] = useState(false);
    const conversion_token_ref = useRef(0);
    const conversion_pending_ref = useRef(false);
    const conversion_recheck_ref = useRef<{
        token: number; owner: BuildMutationSnapshot; key: string; complete?: (suffix?: string) => void;
    } | null>(null);
    const retireConversion = useCallback(() => {
        conversion_token_ref.current++;
        conversion_pending_ref.current = false;
        conversion_recheck_ref.current = null;
        setConversionPending(false);
    }, []);
    useEffect(() => () => { conversion_token_ref.current++; }, []);
    // both buttons are off while a check or a generation runs
    const busy = is_running || validation.status === 'running' || checking_for !== null || conversion_pending;
    // a running check that Generate did not start shows on Check only
    const checking = conversion_pending ? 'generate' : validation.status === 'running' ? (checking_for ?? 'check-only') : null;
    const note = blank_build ? barNoteOf({ problems, busy, check_status, blank: true, entry_route: builtByHand ? 'manual' : 'routes' }) : null;
    // the one filled button of the bar and the card: Generate, or the Copy of the clocks it made
    const primary_action = nextStepOf({
        problem_count: problems.length,
        // a generation, with the check Generate starts first; Check only alone leaves fresh clocks the next step
        is_running: is_running || checking_for !== null,
        has_blueprint: blueprint_string !== null,
        stale: results_are_stale,
        view,
        // Copy stays in the sticky toolbar on both Configure and Results.
        page_has_copy: false,
    });
    // who started the running or last check, for the announcements: Generate leads on by itself
    const [checked_for_generate, setCheckedForGenerate] = useState(false);

    // to where the problem is fixed: the Configure view, the List for the machines' fields, and the field itself
    const focusTargetOnPage = useCallback((target: FocusTarget) => {
        // shown before the focus moves: a hidden element takes no focus
        flushSync(() => {
            if (needsListView(target)) chooseSection('all');
            else selectSection('all');
            setView('configure');
        });
        focusProblemTarget(target);
    }, [chooseSection, selectSection, setView]);
    const goToTarget = useCallback((target: FocusTarget) => {
        cancelRestore();
        // The entity editor may have exited, while its enclosing fullscreen dialog
        // still owns focus. Wait for that modal to release the page as well.
        if (diagram_fullscreen) {
            pending_diagram_target.current = target;
            setDiagramFullscreen(false);
            return;
        }
        focusTargetOnPage(target);
    }, [cancelRestore, diagram_fullscreen, focusTargetOnPage]);
    const fixOutputRoute = useCallback((machine_id: number, item: ItemRef) => {
        if (!checked_coverage?.refusal) {
            // The panel's output facts may settle before coverage. Resolve the
            // requested item against diagnostics already rendered on the page.
            if (navigateToOutputRouteRepair({ kind: 'missing_output_inserter', machine_id, item_name: item },
                validation_issues, chest_issues, config.inserters, setDiagramFullscreen, goToTarget)) return;
        }
        const connected = config.inserters.find(inserter => inserter.source.type === 'machine' && inserter.source.id === machine_id);
        if (connected) {
            cancelRestore();
            setDiagramFullscreen(false);
            chooseSection('all');
            setView('configure');
            setInserterFocusRequest({ id: connected.id, filters: false });
            return;
        }
        goToTarget({ kind: 'add-inserter' });
    }, [checked_coverage, validation_issues, chest_issues, config.inserters, cancelRestore, chooseSection, setDiagramFullscreen, setView, goToTarget]);
    const editOutputInserter = useCallback((id: number) => {
        cancelRestore();
        setDiagramFullscreen(false);
        chooseSection('all');
        setView('configure');
        setInserterFocusRequest({ id, filters: false });
    }, [cancelRestore, chooseSection, setView]);
    const handleGoToProblem = useCallback((problem: Problem) => {
        if (problem.target) {
            goToTarget(problem.target);
        }
    }, [goToTarget]);

    // after a check, its alert is focused once it is on the page; a new object each time, so the same target again
    // still moves the focus
    const [focus_request, setFocusRequest] = useState<{ target: FocusTarget } | null>(null);
    useEffect(() => {
        if (focus_request) {
            if (!focusProblemTarget(focus_request.target) && focus_request.target.kind === 'validation-panel')
                focusProblemTarget({ kind: 'validation-error' });
        }
    }, [focus_request]);
    const goToCheckError = useCallback(() => {
        cancelRestore();
        setView('configure');
        setFocusRequest({ target: { kind: 'validation-panel' } });
    }, [cancelRestore, setView]);

    /**
     * What Generate and Search deeper share: go to the first problem, or to the reason the last check failed; or check
     * the build first; then `start` the generation for the build as it was checked
     */
    const runChecked = useCallback((start: (config: Config) => void) => {
        cancelRestore();
        const config = engine_config;
        // a check whose worker crashed did not judge the build: Generate checks again instead of going to its error
        const last_check_crashed = validation.status === 'invalid' && validation.crashed === true;
        const decision = decideGenerate({ initialized: is_initialized, generating: is_running || checking_for !== null || conversion_pending_ref.current, check_status, problems, last_check_crashed });
        // running the build accepts it: an Undo offered before this press ends here, once (not when the check's own
        // generation starts later)
        if (startsRun(decision)) withdrawUndo();
        switch (decision.kind) {
            case 'wait':
                return;
            case 'go-to-problem':
                if (decision.problem.target) {
                    goToTarget(decision.problem.target);
                }
                return;
            case 'go-to-check-error':
                goToCheckError();
                return;
            case 'generate':
                start(config);
                return;
            case 'check-first':
                setCheckingFor('generate');
                setCheckedForGenerate(true);
                validate(config).then((outcome) => {
                    setCheckingFor(null);
                    const next = afterCheck(outcome);
                    if (next === 'generate' && configKeyOf(config) === config_key_ref.current) {
                        start(config);
                    } else if (next === 'go-to-check-error') {
                        goToCheckError();
                    }
                });
                return;
        }
    }, [cancelRestore, engine_config, is_initialized, is_running, checking_for, check_status, validation, problems, withdrawUndo, goToTarget, goToCheckError, validate, setCheckingFor]);

    // stops the generation, or the check Generate started (whose Generate then does not start)
    const handleCancel = useCallback(() => {
        retireConversion();
        cancel();
        setCheckingFor(null);
    }, [cancel, setCheckingFor, retireConversion]);

    // checks without moving the page: the result shows as the chip, the alert and the swing plan
    const handleCheckOnly = useCallback(() => {
        cancelRestore();
        const live_problems = problems.filter(issue => issue.source !== 'engine');
        const decision = decideCheckOnly({ initialized: is_initialized, generating: is_running || checking_for !== null || conversion_pending_ref.current, check_status, problems: live_problems });
        if (startsRun(decision)) withdrawUndo();
        if (decision.kind === 'show-problems') {
            if (blank_build) focusBarNote();
            else if (live_problems[0]?.target) goToTarget(live_problems[0].target);
        } else if (decision.kind === 'check') {
            setCheckedForGenerate(false);
            validate(engine_config);
        }
    }, [cancelRestore, is_initialized, is_running, checking_for, check_status, problems, withdrawUndo, validate, engine_config, blank_build, goToTarget]);

    // excluding an ingredient from the LCM is done inside the validated plan, so it refreshes that plan itself
    const revalidate_on_change_ref = useRef(false);
    useEffect(() => {
        const conversion = conversion_recheck_ref.current;
        if (conversion) {
            conversion_recheck_ref.current = null;
            const current = captureBuildMutation();
            if (conversion.token !== conversion_token_ref.current || current.build_id !== conversion.owner.build_id
                || current.revision !== conversion.owner.revision || current.form !== conversion.owner.form
                || configKeyOf(engine_config) !== conversion.key) return;
            setCheckedForGenerate(true); // D10 owns the single deferred announcement and focus.
            // The accepted action has disappeared; move focus only while this committed owner is current.
            cancelRestore();
            focusProblemTarget({ kind: 'target-rate' });
            // Internal Check intentionally retains whole-build Undo; it never starts Generate.
            void validate(formDataToConfig(current.form)).then(outcome => {
                const owner = captureBuildMutation();
                if (!mounted_ref.current || conversion.token !== conversion_token_ref.current || outcome.kind === 'dropped'
                    || owner.build_id !== current.build_id || owner.revision !== current.revision || owner.form !== current.form) return;
                conversion.complete?.(outcome.kind === 'valid' ? 'Check passed.' : 'The check failed. Review the reason in Configure.');
                if (outcome.kind === 'invalid') goToCheckError();
            });
            return;
        }
        if (revalidate_on_change_ref.current) {
            revalidate_on_change_ref.current = false;
            validate(engine_config);
        }
    }, [cancelRestore, engine_config, validate, captureBuildMutation, goToCheckError]);

    const handleGenerate = useCallback(() => runChecked((config) => {
        runSimulation(config, run_stream_logs);
        // progress and the clocks arrive there
        setView('results');
    }), [runChecked, runSimulation, run_stream_logs, setView]);


    // the actions that throw part of the build away offer Undo, just before they are applied
    const undoable = useMemo(() => {
        // a delete offers Undo, which brings the deleted row's delete button back for focus to go to
        const removal = (kind: EntityKind, remove: (index: number) => void) => (index: number) => {
            offerUndo((form) => removalMessage(form, kind, index), { restoredLabel: (form) => removedDeleteLabel(form, kind, index) });
            remove(index);
        };
        const reorder = (kind: EntityKind, run: (from: number, to: number) => void) => (from: number, to: number) => {
            if (from === to) return;
            offerUndo(form => reorderMessage(form, kind, from, to));
            run(from, to);
        };
        return {
            reorderMachines: reorder('machines', reorderMachines),
            reorderInserters: reorder('inserters', reorderInserters),
            reorderBelts: reorder('belts', reorderBelts),
            reorderChests: reorder('chests', reorderChests),
            reorderDrills: reorder('drills', reorderDrills),
            removeMachine: removal('machines', removeMachine),
            removeInserter: removal('inserters', removeInserter),
            removeBelt: removal('belts', removeBelt),
            removeChest: removal('chests', removeChest),
            removeDrill: removal('drills', removeDrill),
            switchChestType: (index: number, type: ChestType, disposal = false) => { offerUndo((form) => describeChestSwitch(form, index, type)); switchChestType(index, type, disposal); },
            enableChestRemoval: (index: number) => {
                offerUndo(form => `Enabled output removal for ${chestLabel(form.chests[index])}.`);
                updateChest(index, { remove_unfiltered_items: true });
            },
        };
    }, [offerUndo, removeMachine, removeInserter, removeBelt, removeChest, removeDrill, switchChestType, updateChest, reorderMachines, reorderInserters, reorderBelts, reorderChests, reorderDrills]);
    const duplicate = useMemo(() => ({
        machines: (index: number) => duplicateEntity('machines', index),
        inserters: (index: number) => duplicateEntity('inserters', index),
        belts: (index: number) => duplicateEntity('belts', index),
        chests: (index: number) => duplicateEntity('chests', index),
        drills: (index: number) => duplicateEntity('drills', index),
    }), [duplicateEntity]);
    const updateInsertersUndoable = useCallback((uuids: string[], updates: Partial<InserterFormData>, message: string) => {
        offerUndo(message);
        updateInserters(uuids, updates);
    }, [offerUndo, updateInserters]);
    // the key of the build an action with Undo is about to replace as a whole (Import, Paste, Reset, an example, Delete
    // build, a share link, another tab's version): its clocks are set aside under it, and its Undo brings them back
    const replaced_key_ref = useRef<string | null>(null);
    const offerUndoOfBuild = useCallback((message: string, options?: Parameters<typeof offerUndo>[1], source_key?: string) => {
        replaced_key_ref.current = source_key ?? config_key_ref.current;
        return offerUndo(message, options);
    }, [offerUndo]);
    const offerUndoOfReplace = useCallback((message: string) => offerUndoOfBuild(message), [offerUndoOfBuild]);

    const drill_configs = useMemo(() => config.drills?.configs ?? [], [config.drills]);
    // the build as the install dialog draws it, a small picture beside each row of its wiring reference
    const install_build = useMemo(() => ({ machines: config.machines, drills: drill_configs, inserters: config.inserters, belts: config.belts, chests: config.chests }),
        [config.machines, drill_configs, config.inserters, config.belts, config.chests]);
    const openDiagramFullscreen = useCallback(() => setDiagramFullscreen(true), []);

    // The edit dialog of an entity, which the diagrams and the Layout view open
    const entity_dialog_props = {
        machines: config.machines,
        inserters: config.inserters,
        belts: config.belts,
        chests: config.chests,
        drills: drill_configs,
        output_transfers,
        output_generation_issues,
        output_transfers_loading,
        onFixOutput: fixOutputRoute,
        onEditInserter: editOutputInserter,
        recipe_names,
        item_names: item_names_composite,
        mined_item_names,
        getRecipeInfo,
        onPatchMachine: patchMachine,
        onUpdateInserter: updateInserter,
        onUpdateBelt: updateBelt,
        onUpdateChest: updateChest,
        onSwitchChestType: undoable.switchChestType,
        onUpdateDrill: updateDrill,
        onDeleteMachine: undoable.removeMachine,
        onDeleteInserter: undoable.removeInserter,
        onDeleteBelt: undoable.removeBelt,
        onDeleteChest: undoable.removeChest,
        onDeleteDrill: undoable.removeDrill,
        // the dialog's belt shows the Lanes fields of the Belts section, with the engine's facts of the belt it edits
        laneFactsOf: (draft: BeltFormData) => draftLaneFactsOf(draft, config.belts, lane_roles, config.overrides),
        copies: config.setpoint.copies,
    };
    // Shared by the inline and fullscreen diagrams
    const flow_diagram_props = {
        selection: build_context.entity,
        onSelectionChange: (selection: Parameters<typeof selectBuildEntity>[1]) => patchContext({ entity: selectBuildEntity(config, selection), entityConfigKey: context_form_key }),
        detailed_mode: build_context.diagramDetailed,
        onDetailedModeChange: (diagram_detailed: boolean) => patchContext({ diagramDetailed: diagram_detailed }),
        ...entity_dialog_props,
        onAddMachine: addMachine,
        onAddInserter: addInserter,
        onAddBelt: addBelt,
        onAddChest: addChest,
        onAddDrill: addDrill,
    };
    const handleImportConfig = useCallback((imported: Config, prototype_source?: 'sample') => {
        importConfig(imported, prototype_source);
    }, [importConfig]);

    // Import, a Paste that replaced something, and Reset land on Configure, where the build's problems are shown. The
    // clocks are set aside for the Undo offered just before, if any
    const clearForBuildChange = useCallback(() => {
        cancelRestore();
        retireConversion();
        replacement_revision_ref.current++;
        const form_key = replaced_key_ref.current ?? undefined;
        replaced_key_ref.current = null;
        clearResults({ form_key });
        setReplacedCount((count) => count + 1);
    }, [cancelRestore, clearResults, retireConversion]);
    const handleBuildReplaced = useCallback(() => {
        resetForReplacement();
        clearForBuildChange();
    }, [resetForReplacement, clearForBuildChange]);

    // A conversion capability belongs to the complete current input, including generation-only settings.
    const check_recovery = validation.status === 'invalid' && check_status === 'invalid' && !validation.crashed
        && validation.recovery?.sourceConfigKey === config_key ? validation.recovery : undefined;
    const generation_recovery = error_recovery?.sourceConfigKey === config_key ? error_recovery : undefined;
    const conversion_recovery = check_recovery ?? generation_recovery ?? repeated_copies;
    // only a build that cannot be clocked as it is has the conversion as its next step: one of copies is clocked as given
    const conversion_is_next_step = view === 'configure' && !busy && (check_recovery ?? generation_recovery)?.conversion.kind === 'available'
        && !(validation.status === 'invalid' && validation.crashed === true);
    const handleConvertRepeatedUnit = useCallback(async () => {
        if (!is_initialized || busy || conversion_pending_ref.current || conversion_recovery?.conversion.kind !== 'available'
            || document.querySelector('[data-edits-build]')) return;
        const snapshot = captureBuildMutation();
        const captured_config = formDataToConfig(snapshot.form), old_key = configKeyOf(captured_config);
        if (old_key !== conversion_recovery.sourceConfigKey) return;
        const token = ++conversion_token_ref.current;
        conversion_pending_ref.current = true;
        setConversionPending(true);
        try {
            const checked = await askEngine({ kind: 'repeated-unit-conversion', config: captured_config });
            if (!mounted_ref.current || token !== conversion_token_ref.current) return;
            const current = captureBuildMutation();
            if (current.build_id !== snapshot.build_id || current.revision !== snapshot.revision || current.form !== snapshot.form
                || document.querySelector('[data-edits-build]')) return;
            if (checked.kind === 'unavailable') {
                notify({ severity: 'warning', text: checked.stage === 'check'
                    ? `One complete copy was identified, but its check failed: ${checked.reason.message} Your build has not changed.`
                    : `${checked.reason.message} Your build has not changed. Select one complete copy in Factorio and paste it again. Keep Items per Second as the total rate.` });
                return;
            }
            if (checked.plan.source_config_key !== old_key) throw new Error('The conversion answer does not match this build.');
            const next = applyRepeatedUnitConversion(snapshot.form, checked.plan);
            if (!next) throw new Error('The conversion answer could not be applied completely.');
            let complete: ((suffix?: string) => void) | undefined;
            const committed = commitBuildReplacement(snapshot, next, () => {
                complete = offerUndoOfBuild(`Using one complete modeled copy with ${checked.plan.copies} copies. Items per Second is still the total.`,
                    { defer_announcement: true, snapshot: snapshot.form }, old_key);
            });
            if (!committed) return;
            handleBuildReplaced();
            const committed_token = conversion_token_ref.current;
            conversion_recheck_ref.current = { token: committed_token, owner: captureBuildMutation(), key: configKeyOf(formDataToConfig(next)), complete };
        } catch (failure) {
            const current = captureBuildMutation();
            if (mounted_ref.current && token === conversion_token_ref.current && current.build_id === snapshot.build_id
                && current.revision === snapshot.revision && current.form === snapshot.form) {
                notify({ severity: 'error', text: `Could not check the conversion: ${failure instanceof Error ? failure.message : 'The engine did not answer.'} Your build has not changed. Try again, or select one complete copy in Factorio and paste it again. Keep Items per Second as the total rate.` });
            }
        } finally {
            if (mounted_ref.current && token === conversion_token_ref.current) {
                conversion_pending_ref.current = false;
                setConversionPending(false);
            }
        }
    }, [is_initialized, busy, conversion_recovery, captureBuildMutation, commitBuildReplacement, offerUndoOfBuild, handleBuildReplaced, notify]);
    // the same for a switch to another build, which says `message` once it is known whether its clocks come back
    const handleBuildSwitched = useCallback((message: string | ((restored: boolean) => void)) => {
        switch_message_ref.current = message;
        clearForBuildChange();
    }, [clearForBuildChange]);

    // ---- Your builds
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
        const url = URL.createObjectURL(new Blob([refused.text], { type: 'application/json' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = buildFileName(titles.get(id) ?? UNTITLED_BUILD);
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }, [library.refused, titles]);
    const switcher_ref = useRef<HTMLButtonElement>(null);
    const focusSwitcher = useCallback(() => switcher_ref.current?.focus(), []);

    // opening another build ends any Undo offer (the form is replaced, as by an edit), and its clocks go
    const handleOpenBuild = useCallback(async (id: string) => {
        retireConversion();
        saveDeparture();
        cancelRestore();
        if (await library.openBuild(id)) {
            withdrawUndo();
            handleBuildSwitched(openedBuildAnnouncement(titleOf(id)));
        }
    }, [retireConversion, saveDeparture, cancelRestore, library, withdrawUndo, handleBuildSwitched, titleOf]);
    const handleNewBuild = useCallback(() => {
        saveDeparture();
        const added = library.newBuild();
        forgetBuild(added.id);
        withdrawUndo();
        handleBuildSwitched(NEW_BUILD_ANNOUNCEMENT);
        // blank: the intro card shows again, unless it was closed
        afterReset();
    }, [saveDeparture, forgetBuild, library, withdrawUndo, handleBuildSwitched, afterReset]);
    const handleDuplicateBuild = useCallback(() => {
        saveDeparture();
        const copy = library.duplicateBuild();
        forgetBuild(copy.id);
        withdrawUndo();
        handleBuildSwitched(duplicatedAnnouncement(titleOf(copy.id, copy)));
    }, [saveDeparture, forgetBuild, library, withdrawUndo, handleBuildSwitched, titleOf]);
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
        library.renameBuild(name);
        closeRename();
        const renamed = renameBuild({ version: 1, builds: [library.current_meta] }, id, name).builds[0];
        announce(renamedAnnouncement(titleOf(id, renamed)));
    }, [library, automatic_name, closeRename, announce, titleOf]);
    // Delete offers Undo, which brings the build back and opens it
    const handleDeleteBuild = useCallback(async () => {
        retireConversion();
        saveDeparture();
        cancelRestore();
        const deleted = library.current_meta;
        // Only offer Undo and clear this build's results if the checked deletion is still current.
        let deleting: ReturnType<typeof library.deleteBuild> | null = null;
        deleting = library.deleteBuild(() => {
            offerUndoOfBuild(deletedBuildMessage(current_title), {
                revert: (form) => {
                    void deleting?.then(result => {
                        if (result) library.restore({ meta: deleted, form, remove_id: result.made_id ?? undefined });
                    });
                },
            });
            forgetBuild(deleted.id);
            clearForBuildChange();
        });
        await deleting;
    }, [retireConversion, saveDeparture, cancelRestore, forgetBuild, library, current_title, offerUndoOfBuild, clearForBuildChange]);

    // another tab saved this build: one warning per episode, whose action loads that tab's version (with Undo)
    const conflict_status = library.conflict.status;
    const { loadOtherTabVersion, closeConflict } = library;
    const conflict_message_ref = useRef<number | null>(null);
    useEffect(() => {
        if (conflict_status === 'raised' && conflict_message_ref.current === null) {
            conflict_message_ref.current = notify({
                severity: 'warning',
                duration_ms: null,
                text: CHANGED_ELSEWHERE_MESSAGE,
                action: {
                    label: LOAD_OTHER_TAB_LABEL,
                    onClick: () => {
                        loadOtherTabVersion(() => offerUndoOfBuild(LOADED_OTHER_TAB_MESSAGE)).then((loaded) => {
                            if (loaded) {
                                handleBuildReplaced();
                                // the message and its button are gone: focus goes to the switcher
                                focusSwitcher();
                            }
                        });
                    },
                },
                onClose: closeConflict,
            });
        } else if (conflict_status === 'none' && conflict_message_ref.current !== null) {
            // ended here (an edit, another build): the warning goes, as its action would now throw that away
            dismiss(conflict_message_ref.current);
            conflict_message_ref.current = null;
        }
    }, [conflict_status, notify, dismiss, loadOtherTabVersion, closeConflict, offerUndoOfBuild, handleBuildReplaced, focusSwitcher]);

    // a share link: asked first, then added as a new build (or in the place of an empty one), with Undo
    const shared = useSharedBuildLink(is_initialized);
    // kept while the dialog closes, so its text does not go blank
    const [shared_shown, setSharedShown] = useState<SharedBuild | null>(null);
    if (shared.pending !== null && shared.pending !== shared_shown) {
        setSharedShown(shared.pending);
    }
    const shared_replaces_blank = blank_build && library.current_meta.name === null;
    const sharedTitle = (build: SharedBuild) => build.name
        ?? (build.config.setpoint.item === null ? UNTITLED_BUILD : itemTitle(build.config.setpoint.item, itemLabel));
    const handleOpenShared = useCallback(() => {
        const build = shared.accept();
        if (!build) return;
        saveDeparture();
        const previous = library.current_meta;
        const replace_id = shared_replaces_blank ? previous.id : undefined;
        const title = build.name
            ?? (build.config.setpoint.item === null ? UNTITLED_BUILD : itemTitle(build.config.setpoint.item, itemLabel));
        // the build the link added, which its Undo takes out again (none when it took the empty build's place)
        const added: { id?: string } = {};
        const complete = offerUndoOfBuild(sharedOpenedMessage(title), {
            defer_announcement: true,
            revert: (form) => library.restore({ meta: previous, form, remove_id: replace_id === undefined ? added.id : undefined }),
        });
        added.id = library.addBuild(configToFormData(build.config), build.name, { replace_id }).id;
        forgetBuild(added.id);
        handleBuildSwitched((back) => complete?.(back ? ANNOUNCEMENTS.itsClocksBack : undefined));
    }, [saveDeparture, forgetBuild, shared, library, shared_replaces_blank, itemLabel, offerUndoOfBuild, handleBuildSwitched]);

    // Generate with the slower searches, checked first as Generate is: for this run only, or, kept on, by turning the
    // switch on in the form (one the check does not read, so it stays current)
    const handleSearchDeeper = useCallback((keep_on: boolean) => runChecked((config) => {
        if (keep_on) {
            // the form's key once the switch is on, so the results are not taken for out of date
            const kept = withDeeperSearch(config);
            updateOverrides('search_for_fewer_wake_ups', true);
            runSimulation(kept, run_stream_logs);
        } else {
            runSimulation(config, run_stream_logs, true);
        }
        setView('results');
    }), [runChecked, updateOverrides, runSimulation, run_stream_logs, setView]);

    const target_rate = typeof config.setpoint.items_per_second === 'number'
        ? formatNumberText(config.setpoint.items_per_second)
        : rateText(config.setpoint.items_per_second);
    const setpoint_summary = config.setpoint.item ? <>
        <ItemIcon item={config.setpoint.item} size={16} alt="" titled />
        <Box component="span" sx={VISUALLY_HIDDEN}>{itemName(game_names, config.setpoint.item)} </Box>
        <Typography component="span" sx={{ fontSize: 12.5, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: 'var(--studio-title)' }}>
            {target_rate}{fluid_setpoint ? ' fluid/s' : '/s'}
        </Typography>
        <Typography component="span" sx={{ fontSize: 12, color: 'var(--studio-quiet)' }}>
            · {config.setpoint.copies} {config.setpoint.copies === 1 ? 'copy' : 'copies'}
        </Typography>
    </> : null;

    return (
        <BuildSectionsContext value={section_context}>
        <PageProviders game_names={game_names} search_only_recipes={search_only_recipes} no_quality_recipes={no_quality_recipes} crafting_machines={crafting_machines} rule_timing={rule_timing}>
            <LiveBuildCoverage key={output_lines_key} config={engine_config} ready={is_initialized} onCoverage={onCoverage} />
            <CssBaseline />
            <Box sx={{ display: 'flex', flexDirection: 'column', minHeight: '100vh', '--footer-height': { xs: '56px', sm: '30px' } }}>
                <PreviewBanner />
                <AppBar position="sticky" ref={header_ref}>
                    {is_initialized && (
                        <ConfigImportExport
                            current_form={config}
                            ref={build_entry_ref}
                            config={exportable_config}
                            target={config.setpoint}
                            onImport={handleImportConfig}
                            onApplyPaste={setConfig}
                            onReset={handleReset}
                            onBuildReplaced={handleBuildReplaced}
                            onUndoable={offerUndoOfReplace}
                            onShowIntro={showIntro}
                            paste_is_next_step={blank_build && !intro_visible}
                            build_name={library.current_meta.name}
                            build_title={current_title}
                            tools_menu_items={tools_menu_items}
                            onInstall={blueprint_string ? () => setInstallOpen(true) : undefined}
                            onCheckOnly={handleCheckOnly}
                            check_disabled={busy || invalid_rate}
                            onOpenResearchProfiles={() => setResearchProfilesOpen(true)}
                            item_names={item_names_composite}
                            mined_item_names={mined_item_names}
                            renderControls={(paste, menu) => (
                                <WorkflowBar
                                    entry_action={paste}
                                    menu={menu}
                                    setpoint_summary={setpoint_summary}
                                    hide_start_note={intro_visible}
                                    identity={
                                        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, alignItems: 'center', minWidth: 0 }}>
                                            <Typography variant="subtitle1" component="h1" sx={{ minWidth: 0, fontWeight: 600 }}>
                                                Clock Generator
                                            </Typography>
                                            <BuildSwitcher
                                                ref={switcher_ref}
                                                builds={switcher_builds}
                                                current_id={library.current_id}
                                                current_title={current_title}
                                                onOpen={handleOpenBuild}
                                                onNew={handleNewBuild}
                                                onDuplicate={handleDuplicateBuild}
                                                onRename={handleRenameBuild}
                                                onDelete={handleDeleteBuild}
                                                onDownloadRefused={handleDownloadRefused}
                                                onRemoveRefused={library.removeRefused}
                                                read_only={!library.writable}
                                            />
                                        </Box>
                                    }
                                    view={view}
                                    onViewChange={setView}
                                    is_loading={is_running}
                                    generation_failed={error !== null}
                                    progress_store={progress_store}
                                    onGenerate={handleGenerate}
                                    onCheckOnly={handleCheckOnly}
                                    primary_action={conversion_is_next_step ? null : primary_action}
                                    invalid_rate={invalid_rate}
                                    busy={busy}
                                    checking={checking}
                                    check_status={check_status}
                                    checked_for_generate={checked_for_generate}
                                    chip={checkChipOf({ check_status, clocks_are_for_this_build: generated_for !== null && !results_are_stale })}
                                    blueprint_string={workflow_blueprint}
                                    copy_disabled={show_disabled_best}
                                    selected_label={selected_name}
                                    selected_line={selected_clock ? familyCopyOf(selected_clock)?.line ?? null : null}
                                    selected_id={selected_clock?.id ?? null}
                                    selection_quiet={false}
                                    rate_warning={copy_best_separately ? best_rate_warning : rate_warning}
                                    copy_label={copy_best_separately || show_disabled_best ? copyBlueprintLabelOf(best_clock, results_are_stale, true) : copy_label}
                                    stale_for={stale_for}
                                    copied={workflow_copy.copied || !copy_best_separately && best_copy.copied}
                                    onCopy={() => { cancelRestore(); workflow_copy.request(); }}
                                    problems={problems}
                                    refused={refused}
                                    note={note}
                                    start_here={blank_build && problems.length > 0}
                                    onGoToProblem={handleGoToProblem}
                                    running={is_running || checking_for !== null || conversion_pending}
                                    onCancel={handleCancel}
                                    last_stop={last_stop}
                                    restored_id={restored_id}
                                    pick_gone={pick_gone?.label ?? null}
                                />
                            )}
                        />
                    )}
                    {!is_initialized && <Box sx={{ px: 2, py: 1, display: 'flex', alignItems: 'center', gap: 1 }}>
                        <Typography component="h1" variant="subtitle1">Clock Generator</Typography>
                    </Box>}
                    {/* outside the condition: a message can come before the workflow bar is there */}
                    <MessageSlot active={!diagram_fullscreen} />
                </AppBar>

                <Container component="main" maxWidth={view === 'results' || show_configure_side_layout ? false : 'xl'} sx={view === 'results' ? { py: 0.75, px: { xs: 1, sm: 1.25 }, flexGrow: 1 } : { py: 1, px: { xs: 1, sm: 1.25 }, flexGrow: 1 }}>
                    {startup_error ? (
                        <Alert severity="error" sx={{ mb: 2 }}>
                            The page could not start: {startup_error}. Reload the page to try again.
                        </Alert>
                    ) : !is_initialized ? (
                        <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', py: 8 }}>
                            <CircularProgress aria-label={PROGRESS_NAMES.loadingData} />
                            <Typography sx={{ ml: 2 }}>Loading Factorio data...</Typography>
                        </Box>
                    ) : (
                        <>
                        {/* both views stay mounted so switching keeps what was expanded, filtered or scrolled */}
                        <Box data-build-view="configure" data-build-anchor="configure" sx={{ display: view === 'configure' ? 'block' : 'none' }}>
                            {load_notice && (
                                <Alert severity="warning" sx={{ mb: 2 }} onClose={dismissLoadNotice}>
                                    {load_notice}
                                </Alert>
                            )}
                            {config.fluid_topology !== undefined && engine_config.fluid_topology === undefined && (
                                <Alert severity="warning" sx={{ mb: 2 }}>
                                    Dropped the imported fluid connections and storage because the machines changed.
                                </Alert>
                            )}
                            {error && !generation_recovery && (
                                <Alert severity="error" sx={{ mb: 2 }}>
                                    {error}
                                </Alert>
                            )}
                            <CheckErrorAlert message={validation.status === 'invalid' && check_status === 'invalid' && validation.crashed ? validation.message : null} crashed internal={validation.status === 'invalid' ? validation.internal : undefined} />

                            {intro_visible && (
                                <IntroCard
                                    onPaste={() => build_entry_ref.current?.pasteFromFactorio()}
                                    onTryExample={() => build_entry_ref.current?.openExamples()}
                                    onBuildByHand={handleBuildByHand}
                                    onDismiss={dismissIntro}
                                />
                            )}

                            <Box sx={{
                                display: show_configure_side_layout ? 'grid' : 'block',
                                gridTemplateColumns: show_configure_side_layout ? 'minmax(0, 1fr) clamp(340px, 31vw, 520px)' : undefined,
                                gap: show_configure_side_layout ? 1.25 : undefined,
                                alignItems: 'start',
                            }}>
                            <Box sx={{ minWidth: 0 }}>
                            <SetpointForm key={library.current_id}
                                item={config.setpoint.item}
                                items_per_second={config.setpoint.items_per_second}
                                copies={config.setpoint.copies}
                                counts={target_counts}
                                machines_max={machines_max}
                                item_names={item_names_composite}
                                made_items={eligibleOutputs}
                                used_items={destroyedItemNames}
                                fluid={fluid_setpoint}
                                reason={setpoint_reason}
                                modeled_fluid={modeledFluidProducts(engine_config.fluid_topology).some(fluid => sameItem(fluid, engine_config.setpoint.item))}
                                onItemChange={(item) => updateSetpoint('item', item)}
                                onItemsPerSecondChange={(value) => updateSetpoint('items_per_second', value)}
                                onCountsChange={(counts) => {
                                    updateSetpoint('counts', counts === 'made' ? undefined : counts);
                                    // an item destroyed is never a fluid: the field asks for an item again
                                    if (counts === 'destroyed' && config.setpoint.item !== null && FLUIDS.has(config.setpoint.item.name)) updateSetpoint('item', null);
                                }}
                                onCopiesChange={(value) => updateSetpoint('copies', value)}
                                copy_offset={config.setpoint.copy_offset}
                                show_copy_offset={asksCopyOffset(config.setpoint)}
                                onCopyOffsetChange={(value) => updateSetpoint('copy_offset', value)}
                                copy_offset_note={checked_coverage?.dropRoom}
                                research_slot={<>
                                    <PickupGeometrySummary compact build={config} onEdit={reviewPickup} busy={busy}
                                        backed_up={input_ends === null ? null : input_ends.infinite + input_ends.unknown === 0 && input_ends.dead_end > 0} />
                                    <BuildResearchLine form={config} onApply={applyResearchProfile} compact />
                                </>}
                            />

                            <BuildPanel view={configView} onViewChange={setConfigView}
                                section={section} onSectionChange={chooseSection} docked={show_configure_side_layout}
                                counts={{ machines: config.machines.length, storage: config.belts.length + config.chests.length,
                                    inserters: config.inserters.length, drills: drill_configs.length }}>
                                {!(intro_visible && blank_build) && <BuildValidationPanel issues={validation_issues} machines={config.machines} belts={config.belts} chests={config.chests} inserters={config.inserters} output_transfers={output_transfers}
                                    onApplyFix={handleInserterFix} fixUnavailable={fixUnavailable} onSwitchType={undoable.switchChestType} onEnableRemoval={undoable.enableChestRemoval}
                                    onReview={goToTarget} onReviewInserter={editOutputInserter} recovery={conversion_recovery} conversion_pending={conversion_pending} onConvert={handleConvertRepeatedUnit} counts={target_counts} />}
                                {/* in the order a row's sources are made in: an inserter's machines, belts and chests are above it */}
                                {configView === 'list' ? (
                                    <>
                                        <Box data-section="machines" hidden={section !== 'all' && section !== 'machines'}>
                                        <MachinesForm
                                            engine_config={engine_config}
                                            machines={config.machines}
                                            belts={config.belts}
                                            chests={config.chests}
                                            inserters={config.inserters}
                                            drills={drill_configs}
                                            getRecipeInfo={getRecipeInfo}
                                            output_transfers={output_transfers}
                                            output_generation_issues={output_generation_issues}
                                            output_transfers_loading={output_transfers_loading}
                                            onFixOutput={fixOutputRoute}
                                            onEditInserter={editOutputInserter}
                                            recipe_names={recipe_names}
                                            onAdd={addMachine}
                                            onUpdate={updateMachine}
                                            onPatch={patchMachine}
                                            onRemove={undoable.removeMachine}
                                            onReorder={undoable.reorderMachines}
                                            onDuplicate={duplicate.machines}
                                        />
                                        </Box>

                                        <Box data-section="belts-chests" hidden={section !== 'all' && section !== 'belts-chests'}>
                                            <BeltsForm
                                                geometry_belt_ids={config.belts.filter(belt => hasImportedBeltDrops(config.inserters, belt.id)).map(belt => belt.id)}
                                                belts={config.belts}
                                                item_names={item_names_composite}
                                                onAdd={addBelt}
                                                onUpdate={updateBelt}
                                                onRemove={undoable.removeBelt}
                                                onReorder={undoable.reorderBelts}
                                                onDuplicate={duplicate.belts}
                                                lane_facts={lane_facts}
                                                copies={config.setpoint.copies}
                                                output_belt={config.output_belt}
                                            />
                                            <ChestsForm
                                                chests={config.chests}
                                                item_names={item_names_composite}
                                                onAdd={addChest}
                                                onUpdate={updateChest}
                                                onSwitchType={undoable.switchChestType}
                                                onRemove={undoable.removeChest}
                                                onReorder={undoable.reorderChests}
                                                onDuplicate={duplicate.chests}
                                            />
                                        </Box>

                                        <Box data-section="inserters" hidden={section !== 'all' && section !== 'inserters'}>
                                        <InsertersForm
                                            key={library.current_id}
                                            focus_request={inserter_focus_request}
                                            onFocusHandled={finishInserterFocus}
                                            refused_ids={refused_inserter_ids}
                                            inserters={config.inserters}
                                            machines={config.machines}
                                            belts={config.belts}
                                            chests={config.chests}
                                            drills={drill_configs}
                                            item_names={item_names_composite}
                                            getRecipeInfo={getRecipeInfo}
                                            onAdd={addInserter}
                                            onUpdate={updateInserter}
                                            onRemove={undoable.removeInserter}
                                            onReorder={undoable.reorderInserters}
                                            onDuplicate={duplicate.inserters}
                                            onBulkUpdate={updateInsertersUndoable}
                                        />
                                        </Box>
                                    </>
                                ) : configView === 'layout' ? (
                                    <LayoutView
                                        machines={config.machines}
                                        inserters={config.inserters}
                                        belts={config.belts}
                                        chests={config.chests}
                                        drills={drill_configs}
                                        ground_inserters={config._ground_inserters}
                                        orbits={region_orbits}
                                        selection={flow_diagram_props.selection}
                                        onSelectionChange={flow_diagram_props.onSelectionChange}
                                        install={stale_for === null ? selected_clock?.install ?? null : null}
                                        edit={entity_dialog_props}
                                    />
                                ) : (
                                    <Box sx={{ mb: 3 }}>
                                        <ConfigFlowDiagram
                                            key={`${library.current_id}:${replaced_count}`}
                                            {...flow_diagram_props}
                                            onRequestFullscreen={openDiagramFullscreen}
                                        />
                                    </Box>
                                )}

                                {/* outside the toggle: the diagram does not show the drills' settings */}
                                <Box data-section="drills" hidden={configView === 'list' && section !== 'all' && section !== 'machines'}>
                                <DrillsForm
                                    drills={drill_configs}
                                    mined_item_names={mined_item_names}
                                    machines={config.machines}
                                    belts={config.belts}
                                    chests={config.chests}
                                    inserters={config.inserters}
                                    getRecipeInfo={getRecipeInfo}
                                    output_transfers={output_transfers}
                                    output_transfers_loading={output_transfers_loading}
                                    onAdd={addDrill}
                                    onUpdate={updateDrill}
                                    onRemove={undoable.removeDrill}
                                    onReorder={undoable.reorderDrills}
                                    onDuplicate={duplicate.drills}
                                />
                                </Box>
                            </BuildPanel>

                            <Box data-build-anchor="advanced" hidden={!show_advanced}
                                sx={{ mt: 0.75, scrollMarginTop: 64 }}>
                                <OverridesForm
                                    imported_checks={config.overrides}
                                    terminal_swing_count={config.overrides?.terminal_swing_count}
                                    counts={target_counts}
                                    search_for_fewer_wake_ups={config.overrides?.search_for_fewer_wake_ups}
                                    judged_start={config.overrides?.judged_start}
                                    onUpdate={updateOverrides}
                                    expanded={advanced_open || section === 'advanced'}
                                    onExpandedChange={open => {
                                        setAdvancedOpen(open);
                                        if (!open && section === 'advanced') chooseSection('machines');
                                    }}
                                    set_count={advancedSetCount(config.overrides)}
                                    plan_slot={(
                                        <CheckPlanSection
                                            validation={validation}
                                            check_status={check_status}
                                            busy={busy}
                                            onCheckOnly={handleCheckOnly}
                                            note={note}
                                        />
                                    )}
                                />
                            </Box>
                            </Box>

                            {show_configure_side_layout && (
                                <Paper
                                    component="aside"
                                    aria-label="Build layout preview"
                                    variant="outlined"
                                    data-configure-layout-dock=""
                                    sx={{
                                        position: 'sticky',
                                        top: 'calc(var(--app-header-height, 54px) + 8px)',
                                        p: 1.25,
                                        borderColor: 'var(--studio-frame)',
                                        borderTop: '3px solid var(--studio-pulse)',
                                        bgcolor: 'var(--studio-panel)',
                                        maxHeight: 'calc(100dvh - var(--app-header-height, 54px) - var(--footer-height) - 20px)',
                                        overflowY: 'auto',
                                    }}
                                >
                                    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1 }}>
                                        <Typography variant="subtitle2" sx={{ fontWeight: 700, color: 'var(--studio-title)' }}>Build layout</Typography>
                                        <Typography variant="caption" color="text.secondary">Click an entity to edit</Typography>
                                        <div ref={setLayoutZoomSlot} />
                                    </Box>
                                    <LayoutView
                                        machines={config.machines}
                                        inserters={config.inserters}
                                        belts={config.belts}
                                        chests={config.chests}
                                        drills={drill_configs}
                                        ground_inserters={config._ground_inserters}
                                        orbits={region_orbits}
                                        selection={flow_diagram_props.selection}
                                        onSelectionChange={flow_diagram_props.onSelectionChange}
                                        install={stale_for === null ? selected_clock?.install ?? null : null}
                                        edit={entity_dialog_props}
                                        zoom_slot={layout_zoom_slot}
                                        height={500}
                                    />
                                </Paper>
                            )}
                            </Box>

                        </Box>

                        <Box data-build-view="results" data-build-anchor="results" sx={{ display: view === 'results' ? 'block' : 'none' }}>
                            <ResultsWorkspace key={library.current_id}
                                install_open={install_open}
                                install_build={install_build}
                                install_orbits={region_orbits}
                                onInstallClose={() => setInstallOpen(false)}
                                onInstall={() => setInstallOpen(true)}
                                copy_label={copy_label}
                                generated_for={generated_for}
                                run_stats={run_stats}
                                generation_assumptions={generation_assumptions}
                                is_running={is_running}
                                error={error}
                                alternatives={alternatives}
                                selected_index={selected_alternative_index}
                                onSelect={selectAlternative}
                                recommended_index={recommended_index}
                                pending={pending_alternatives}
                                find_previews={find_previews}
                                skipped_searches={skipped_searches}
                                searched_deeper={searched_deeper}
                                kept_on={config.overrides?.search_for_fewer_wake_ups === true}
                                can_search_deeper={!busy}
                                search_deeper_blocked_by={note}
                                onSearchDeeper={handleSearchDeeper}
                                blueprint_string={blueprint_string}
                                fuel_view={fuel_view}
                                shift_options={shift_options}
                                swing_backoff_report={swing_backoff_report}
                                onReviewInserter={editOutputInserter}
                                developer_tools={developer_tools}
                                logs={logs}
                                stream_logs={stream_logs}
                                onStreamLogsChange={setStreamLogs}
                                onClearLogs={clearLogs}
                                stale_for={stale_for}
                                changes={stale_changes}
                                onGenerate={handleGenerate}
                                can_generate={!busy && !invalid_rate}
                                stopped_early={stopped_early}
                                pick_gone={pick_gone}
                                copied={copy.copied || !copy_best_separately && best_copy.copied}
                                onCopy={() => { cancelRestore(); copy.request(); }}
                            />
                        </Box>
                        </>
                    )}
                </Container>

                <Box
                    component="footer"
                    sx={{
                        position: 'sticky', bottom: 0, zIndex: theme => theme.zIndex.appBar - 1,
                        minHeight: 'var(--footer-height)', flexShrink: 0, px: 1, display: 'flex', flexWrap: 'wrap',
                        justifyContent: 'center', alignItems: 'center', columnGap: 2,
                        bgcolor: 'var(--studio-bar)', color: 'var(--studio-label)', borderTop: '1px solid var(--studio-frame)',
                        '& .MuiButton-root': { textTransform: 'none', py: 0, px: 1, minHeight: 24, fontSize: 12.5, borderColor: 'var(--studio-control)' },
                    }}
                >
                    <Button variant="outlined" size="small" color="inherit" onClick={() => setChangelogOpen(true)} title="View changelog"
                        sx={{ color: 'var(--studio-pulse)' }}>v{APP_VERSION} · Changelog</Button>
                    <Typography sx={{ fontSize: 13 }}>
                        Created by <Link href="https://www.youtube.com/@abucnasty" target="_blank" rel="noopener noreferrer"
                            color="inherit" underline="always">abucnasty</Link>
                    </Typography>
                    <Button
                        href="https://ko-fi.com/J6D4284EZ5"
                        target="_blank"
                        rel="noopener noreferrer"
                        variant="outlined"
                        color="inherit"
                        size="small"
                        startIcon={<LocalCafe />}
                        title="Support me on ko-fi.com"
                        sx={{ textTransform: 'none', borderRadius: 1 }}
                    >
                        Support me on Ko-fi
                    </Button>
                </Box>
            </Box>

            <ChangelogDialog open={changelog_open} onClose={() => setChangelogOpen(false)} />
            <RenameBuildDialog
                key={renaming.key}
                open={renaming.open}
                initial_name={library.current_meta.name ?? automatic_name}
                onSave={handleRenameSave}
                onClose={closeRename}
                onExited={focusSwitcher}
            />
            <OpenSharedBuildDialog
                open={shared.pending !== null}
                title={shared_shown ? sharedTitle(shared_shown) : ''}
                summary={shared_shown ? sharedBuildSummary(shared_shown.config, itemLabel, { withItem: shared_shown.name !== null }) : ''}
                place_note={sharedPlaceNote(shared_replaces_blank, current_title)}
                onOpen={handleOpenShared}
                onCancel={shared.cancel}
                onExited={focusSwitcher}
            />
            <RefusedConfigDialog kind={shared.refused} onPaste={() => build_entry_ref.current?.pasteFromFactorio()} onClose={shared.closeRefused} />
            <TermsPopover anchor_el={terms_anchor} onClose={() => setTermsAnchor(null)} />

            {/* Fullscreen diagram dialog */}
            <Dialog
                fullScreen
                aria-labelledby="diagram-fullscreen-title"
                open={diagram_fullscreen}
                onClose={() => setDiagramFullscreen(false)}
                slotProps={{ transition: {
                    onEnter: () => {
                        pending_diagram_target.current = null;
                        if (diagram_target_frame.current !== null) cancelAnimationFrame(diagram_target_frame.current);
                        diagram_target_frame.current = null;
                    },
                    onExited: () => {
                        const target = pending_diagram_target.current;
                        pending_diagram_target.current = null;
                        // Transition callbacks run inside React's commit; navigation
                        // must wait until that commit and modal cleanup have finished.
                        if (target) diagram_target_frame.current = requestAnimationFrame(() => {
                            diagram_target_frame.current = null;
                            focusTargetOnPage(target);
                        });
                    },
                } }}
                PaperProps={{ sx: { bgcolor: 'background.default' } }}
                // a view of the build, not an edit of one entity: Ctrl/Cmd+Z undoes in it as on the page
                data-fullscreen-diagram=""
            >
                <Box sx={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
                    <Box
                        sx={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            columnGap: 1,
                            alignItems: 'center',
                            px: 2,
                            py: 1,
                            flexShrink: 0,
                            bgcolor: 'background.paper',
                            borderBottom: 1,
                            borderColor: 'divider',
                        }}
                    >
                        <Typography id="diagram-fullscreen-title" variant="h6" component="h2" sx={{ flex: 1 }}>Flow Diagram</Typography>
                        {/* the page's header is behind this dialog, so its message shows here */}
                        <MessageSlot active={diagram_fullscreen} in_bar />
                        <IconButton onClick={() => setDiagramFullscreen(false)} size="small" aria-label="Exit fullscreen">
                            <FullscreenExit />
                        </IconButton>
                    </Box>
                    <Box sx={{ px: 2, pt: 1, flexShrink: 0 }}>
                        <BuildValidationPanel issues={validation_issues} machines={config.machines} belts={config.belts} chests={config.chests} inserters={config.inserters} output_transfers={output_transfers}
                            onApplyFix={handleInserterFix} fixUnavailable={fixUnavailable} onSwitchType={undoable.switchChestType} onEnableRemoval={undoable.enableChestRemoval}
                            onReview={target => { setDiagramFullscreen(false); goToTarget(target); }} onReviewInserter={editOutputInserter} recovery={conversion_recovery} conversion_pending={conversion_pending} onConvert={handleConvertRepeatedUnit} counts={target_counts} focus_targets={false} />
                    </Box>
                    <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                        <ConfigFlowDiagram
                            {...flow_diagram_props}
                            height="100%"
                        />
                    </Box>
                </Box>
            </Dialog>

            {stale_for && (
                <StaleCopyDialog
                    open={stale_copy.confirming_stale}
                    generated_for={stale_for}
                    changes={stale_changes}
                    onCancel={stale_copy.cancel}
                    onConfirm={stale_copy.confirm}
                />
            )}

            {manual_copy && <ManualBlueprintDialog failure={manual_copy} onClose={() => setManualCopy(null)} />}

            <ResearchProfilesDialog open={research_profiles_open} onClose={() => setResearchProfilesOpen(false)} recipe_options={recipe_names} />

            <MessageHost />
        </PageProviders>
        </BuildSectionsContext>
    );
}

export default App;
