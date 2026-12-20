import { KeplerComparison } from '@/components/KeplerComparison';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { AppBar, Box, CircularProgress, Container, CssBaseline, Typography, Alert, useMediaQuery } from '@mui/material';
import { Abc, Code } from '@mui/icons-material';
import type { Config, InserterCoverageIssue, InserterFixOption } from 'clock-generator/browser';
import { type ItemRef, rateText } from 'clock-generator/light';
import { page_results } from './pageResults';
import { useSimulationWorker } from '@/features/generation';
import { useStartupTimeout } from '@/hooks/useStartupTimeout';
import { useConfigForm } from '@/hooks/useConfigForm';
import type { BeltFormData, ConfigFormData } from '@/utils/configForm/formData';
import { useOutputTransfers } from '@/hooks/useOutputTransfers';
import { useRegionOrbits } from '@/hooks/useRegionOrbits';
import { useAnnounce } from '@/hooks/useMessages';
import { useStickyHeaderHeight } from '@/hooks/useStickyHeaderHeight';
import { EditingDialogContext } from '@/controls/editingDialogs';
import { useUndo } from '@/hooks/useUndo';
import { useIntroCard } from '@/hooks/useIntroCard';
import { BuildSectionsContext } from '@/hooks/useBuildSection';
import { useBuildViewContext, type BuildContextReady } from './useBuildViewContext';
import { serializeConfig } from '@/hooks/usePersistedConfigForm';
import { selectBuildEntity } from '@/utils/buildViewContext';
import { page_local } from '@/hooks/browserStorage';
import { ConfigImportExport, type BuildEntryHandle, type ToolsMenuItem } from '@/features/imports';
import { BuildSwitcher } from '@/components/BuildSwitcher';
import { outputChestIssues } from '@/utils/outputChestIssues';
import { importedAsOneUnitText } from '@/utils/pasteText';
import type { BuildSection, BuildView } from '@/components/BuildPanel';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';
import { ItemIcon } from '@/components/ItemIcon';
import { formatNumberText } from '@/utils/numberText';
import { PreviewBanner } from '@/components/PreviewBanner';
import { MessageSlot } from '@/components/Messages';
import { ResultsWorkspace } from '@/features/results';
import { WorkflowBar, type WorkflowView } from '@/components/WorkflowBar';
import { focusProblemTarget, type FocusTarget } from '@/utils/firstProblem';
import { checkChipOf, checkKeyOf, checkStatusOf } from '@/utils/checkThenGenerate';
import { copyBlueprintLabelOf } from '@/utils/rateWarning';
import { buildChangesText } from '@/utils/buildChanges';
import { configKeyOf, isStale } from '@/utils/resultsStaleness';
import { familyCopyOf } from '@/utils/strategyNames';
import { ANNOUNCEMENTS } from '@/utils/workflowAnnouncement';
import { useLaneFacts } from '@/hooks/useLaneFacts';
import { draftLaneFactsOf, inputLaneEnds } from '@/utils/laneFacts';
import { PROGRESS_NAMES } from '@/utils/a11yLabels';
import { entityLabel } from '@/utils/entityLabel';
import { developerToolsInitial, readDeveloperTools, writeDeveloperTools } from '@/utils/developerTools';
import { itemName } from '@/utils/gameNames';
import type { LiveCoverage } from '@/worker/types';
import { isBlankBuild } from '@/utils/introCard';
import { applyInserterFix, inserterFixProblem } from '@/utils/configForm/inserterFix';

import { useAppBuildLibrary } from './useAppBuildLibrary';
import { useAppClockCopy } from './useAppClockCopy';
import { useAppUndoableActions } from './useAppUndoableActions';
import { useAppValidationAndRun } from './useAppValidationAndRun';
import { ConfigurationFocusContext, useConfigurationFocus } from '@/features/configuration';
import { AppConfigureView } from './AppConfigureView';
import { AppDialogs, AppFooter, LiveBuildCoverage, PageProviders } from './AppDialogs';

/** The page's own items in ⋮ */
const TOOLS_MENU = {
    terms: 'Terms',
    developerTools: 'Developer tools',
};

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
        clearResults, discardDroppedResults,
        cancel,
        last_stop,
        stopped_early,
        pick_gone,
        restored_id,
        restoreResultsFor,
        results_store_ready,
        clearLogs, getRecipeInfo,
        kepler, invalidateKepler,
    } = useSimulationWorker(page_results);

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
        removeEntity,
        reorderEntity,
        duplicateEntity,
        updateInserters,
        addMachine,
        updateMachine,
        patchMachine,
        addInserter,
        updateInserter,
        addBelt,
        updateBelt,
        addChest,
        updateChest,
        switchChestType,
        addDrill,
        updateDrill,
        updateOverrides,
        importConfig,
        engine_config,
        exportable_config,
        resetConfig,
    } = useConfigForm();

    const { offerUndo, withdrawUndo, registerEditor, isEditing } = useUndo(config, setConfig, is_config_loaded, library.current_id);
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
    const results_active = view === 'results';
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
    const { context: configuration_focus, onDiagramEnter, onDiagramExited } = useConfigurationFocus(
        library.current_id, replaced_count, view === 'configure' && configView === 'list' ? section : null,
    );
    const { requestFocus } = configuration_focus;
    const focusInserter = useCallback((id: number, action: 'source' | 'pickup' | 'filters') => {
        cancelRestore();
        setDiagramFullscreen(false);
        chooseSection('all');
        setView('configure');
        requestFocus(config.inserters.find(row => row.id === id)?._uuid, action);
    }, [cancelRestore, chooseSection, setView, requestFocus, config.inserters]);
    const reviewPickup = useCallback((id: number) => focusInserter(id, 'pickup'), [focusInserter]);
    const editOutputInserter = useCallback((id: number) => focusInserter(id, 'source'), [focusInserter]);
    const handleInserterFix = useCallback((issue: InserterCoverageIssue, fix: InserterFixOption) => {
        if (fixUnavailable(fix, issue)) return;
        if (fix.type === 'review_filters') return focusInserter(fix.inserter_id, 'filters');
        setDiagramFullscreen(false);
        chooseSection('all');
        const before = captureBuildMutation().form;
        const next = applyInserterFix(before, issue, fix);
        if (next === before) return;
        offerUndo(fix.type === 'fill_empty_lane' ? `Put the item on the empty lane of ${entityLabel('belt', fix.belt_id)}.` : `Added a connection for ${entityLabel('machine', issue.machine_id)}.`, { snapshot: before });
        setConfig(next);
        if (fix.type === 'fill_empty_lane') requestFocus(next.belts.find(row => row.id === fix.belt_id)?._uuid, 'belt');
        else requestFocus(next.inserters.at(-1)?._uuid, 'source');
    }, [fixUnavailable, chooseSection, captureBuildMutation, offerUndo, setConfig, requestFocus, focusInserter]);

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
    useLayoutEffect(() => invalidateKepler?.(), [context_form_key, config_key, library.current_id, replaced_count, invalidateKepler]);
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
            void restoreResultsFor(config_key_ref.current, 'load').then(outcome => {
                const current = context_identity.current;
                // On a miss the empty Results lookup below still has to settle before repairing the saved view.
                if (outcome === true && current.build_id === requested.build_id && current.form_key === requested.form_key && current.replacement_revision === requested.replacement_revision) setContextReady(requested);
                setResultsRestored(true);
            });
        }
    }, [is_config_loaded, results_store_ready, results_restored, restoreResultsFor]);
    // an empty Results shows the clocks kept for the build it now has: after an Undo of Import, Paste or Reset, a
    // build switched back to, or an edit back to a build that has them
    const results_empty = alternatives.length === 0;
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
        // Generate owns the view until success or cancellation. A failure leaves saved details intact.
        if (!is_initialized || is_running || error !== null) return;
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
        if (results_empty) {
            void restoreResultsFor(config_key, 'replace', { announce: switched === null }).then(outcome => {
                if (outcome !== 'superseded') complete(outcome);
            });
        } else {
            complete(false);
        }
    }, [config_key, context_form_key, library.current_id, is_initialized, is_running, error, results_empty, replaced_count, restoreResultsFor, announce]);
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

    const {
        selected_clock, selected_name, rate_warning, best_clock, copy_best_separately,
        copy_label, best_rate_warning, workflow_blueprint, show_disabled_best,
        checked_plan, rule_timing, manual_copy, setManualCopy,
        copy, best_copy, workflow_copy, stale_copy,
    } = useAppClockCopy({
        build_id: library.current_id, input_key: context_form_key, alternatives, selected_alternative_index, recommended_index,
        is_running, blueprint_string, generated_for, results_are_stale, stale_for, validation,
        check_status, selectAlternative,
    });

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

    const handle_build_replaced_ref = useRef<() => void>(() => {});
    const replaced_key_ref = useRef<string | null>(null);
    const offerUndoOfBuild = useCallback((message: string, options?: Parameters<typeof offerUndo>[1], source_key?: string) => {
        replaced_key_ref.current = source_key ?? config_key_ref.current;
        return offerUndo(message, { ...options, onExpire: discardDroppedResults });
    }, [offerUndo, discardDroppedResults]);
    const offerUndoOfReplace = useCallback((message: string) => offerUndoOfBuild(message), [offerUndoOfBuild]);
    const {
        target_counts, machines_max, destroyedItemNames, eligibleOutputs, fluid_setpoint,
        setpoint_reason, mined_item_names, validation_issues, problems, invalid_rate,
        refused_inserter_ids, refused, checking_for, conversion_pending, retireConversion,
        busy, checking, note, primary_action, checked_for_generate,
        focusTargetOnPage, goToTarget, fixOutputRoute, handleGoToProblem,
        handleCancel, handleCheckOnly, handleGenerate, handleSearchDeeper,
        generation_recovery, conversion_recovery, conversion_is_next_step, handleConvertRepeatedUnit,
    } = useAppValidationAndRun({
        config, engine_config, config_key, config_key_ref, mounted_ref, is_initialized, is_running,
        run_stream_logs, error, error_recovery, validation, check_status, checked_coverage, checked_plan,
        chest_issues, output_generation_issues, repeated_copies, repeated_copies_text, game_names,
        resource_names, item_names, getRecipeInfo, blank_build, built_by_hand: builtByHand, blueprint_string,
        results_are_stale, view, diagram_fullscreen, pending_diagram_target, setDiagramFullscreen,
        editOutputInserter, chooseSection, selectSection, setView, cancelRestore, withdrawUndo, isEditing,
        validate, cancel, runSimulation, updateOverrides, captureBuildMutation, commitBuildReplacement,
        offerUndoOfBuild, handle_build_replaced_ref,
    });
    const { undoable, duplicate, updateInsertersUndoable } = useAppUndoableActions({
        offerUndo, removeEntity, reorderEntity, switchChestType, updateChest, duplicateEntity, updateInserters,
    });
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
    const clearForBuildChange = useCallback((reason?: 'undo') => {
        cancelRestore();
        retireConversion();
        build_entry_ref.current?.retireEntry();
        replacement_revision_ref.current++;
        const form_key = replaced_key_ref.current ?? undefined;
        replaced_key_ref.current = null;
        clearResults(reason ?? { form_key });
        setReplacedCount((count) => count + 1);
    }, [cancelRestore, clearResults, retireConversion]);
    const handleBuildReplaced = useCallback(() => {
        resetForReplacement();
        clearForBuildChange();
    }, [resetForReplacement, clearForBuildChange]);

    useLayoutEffect(() => { handle_build_replaced_ref.current = handleBuildReplaced; }, [handleBuildReplaced]);
    // the same for a switch to another build, which says `message` once it is known whether its clocks come back
    const handleBuildSwitched = useCallback((message: string | ((restored: boolean) => void)) => {
        switch_message_ref.current = message;
        clearForBuildChange();
    }, [clearForBuildChange]);

    const {
        current_title, switcher_builds, handleDownloadRefused, switcher_ref, focusSwitcher,
        handleOpenBuild, handleNewBuild, handleDuplicateBuild,
        renaming, handleRenameBuild, closeRename, automatic_name, handleRenameSave,
        handleDeleteBuild,
        shared, shared_shown, shared_replaces_blank, sharedTitle, handleOpenShared,
    } = useAppBuildLibrary({
        library, is_initialized, blank_build, itemLabel, retireConversion, saveDeparture,
        cancelRestore, forgetBuild, withdrawUndo, afterReset, offerUndoOfBuild,
        clearForBuildChange, handleBuildReplaced, handleBuildSwitched,
    });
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
        <EditingDialogContext value={registerEditor}>
        <PageProviders game_names={game_names} search_only_recipes={search_only_recipes} no_quality_recipes={no_quality_recipes} crafting_machines={crafting_machines} rule_timing={rule_timing}>
            <LiveBuildCoverage key={output_lines_key} config={engine_config} ready={is_initialized} onCoverage={onCoverage} />
            <CssBaseline />
            <Box sx={{ display: 'flex', flexDirection: 'column', minHeight: '100vh', '--footer-height': { xs: '56px', sm: '30px' } }}>
                <PreviewBanner />
                <AppBar position="sticky" ref={header_ref}>
                    {is_initialized && (
                        <ConfigImportExport
                            profile_storage={page_local}
                            onEntryStart={conversion_pending ? retireConversion : undefined}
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

                <Container component="main" maxWidth={results_active || show_configure_side_layout ? false : 'xl'} sx={results_active ? { py: 0.75, px: { xs: 1, sm: 1.25 }, flexGrow: 1 } : { py: 1, px: { xs: 1, sm: 1.25 }, flexGrow: 1 }}>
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
                        <ConfigurationFocusContext value={configuration_focus}>
                        <AppConfigureView
                            view={view} load_notice={load_notice} dismissLoadNotice={dismissLoadNotice}
                            config={config} engine_config={engine_config} error={error}
                            generation_recovery={generation_recovery} validation={validation} check_status={check_status}
                            intro_visible={intro_visible} build_entry_ref={build_entry_ref}
                            handleBuildByHand={handleBuildByHand} dismissIntro={dismissIntro}
                            show_configure_side_layout={show_configure_side_layout} library={library}
                            target_counts={target_counts} machines_max={machines_max}
                            item_names_composite={item_names_composite} eligible_outputs={eligibleOutputs}
                            destroyed_item_names={destroyedItemNames} fluid_setpoint={fluid_setpoint}
                            setpoint_reason={setpoint_reason} updateSetpoint={updateSetpoint}
                            checked_coverage={checked_coverage} reviewPickup={reviewPickup} busy={busy}
                            input_ends={input_ends} applyResearchProfile={applyResearchProfile}
                            config_view={configView} setConfigView={setConfigView} section={section}
                            chooseSection={chooseSection} drill_configs={drill_configs} blank_build={blank_build}
                            validation_issues={validation_issues} output_transfers={output_transfers}
                            handleInserterFix={handleInserterFix} fixUnavailable={fixUnavailable}
                            undoable={undoable} goToTarget={goToTarget} editOutputInserter={editOutputInserter}
                            conversion_recovery={conversion_recovery} conversion_pending={conversion_pending}
                            handleConvertRepeatedUnit={handleConvertRepeatedUnit} getRecipeInfo={getRecipeInfo}
                            output_generation_issues={output_generation_issues}
                            output_transfers_loading={output_transfers_loading} fixOutputRoute={fixOutputRoute}
                            recipe_names={recipe_names} addMachine={addMachine} updateMachine={updateMachine}
                            patchMachine={patchMachine} duplicate={duplicate} addBelt={addBelt}
                            updateBelt={updateBelt} lane_facts={lane_facts} addChest={addChest}
                            updateChest={updateChest} refused_inserter_ids={refused_inserter_ids}
                            addInserter={addInserter} updateInserter={updateInserter}
                            updateInsertersUndoable={updateInsertersUndoable} region_orbits={region_orbits}
                            flow_diagram_props={flow_diagram_props} stale_for={stale_for}
                            selected_clock={selected_clock} entity_dialog_props={entity_dialog_props}
                            replaced_count={replaced_count} openDiagramFullscreen={openDiagramFullscreen}
                            mined_item_names={mined_item_names} addDrill={addDrill} updateDrill={updateDrill}
                            show_advanced={show_advanced} updateOverrides={updateOverrides}
                            advanced_open={advanced_open} setAdvancedOpen={setAdvancedOpen}
                            handleCheckOnly={handleCheckOnly} note={note}
                            layout_zoom_slot={layout_zoom_slot} setLayoutZoomSlot={setLayoutZoomSlot}
                        />
                        </ConfigurationFocusContext>

                        <Box data-build-view="results" data-build-anchor="results" sx={{ display: results_active ? 'block' : 'none' }}>
                            {kepler && !results_are_stale && <KeplerComparison card={kepler} />}
                            <ResultsWorkspace key={library.current_id} active={results_active}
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

                <AppFooter onOpenChangelog={() => setChangelogOpen(true)} />
            </Box>

            <AppDialogs
                changelog_open={changelog_open} setChangelogOpen={setChangelogOpen}
                renaming={renaming} library={library} automatic_name={automatic_name}
                handleRenameSave={handleRenameSave} closeRename={closeRename} focusSwitcher={focusSwitcher}
                shared={shared} shared_shown={shared_shown} sharedTitle={sharedTitle}
                itemLabel={itemLabel} shared_replaces_blank={shared_replaces_blank}
                current_title={current_title} handleOpenShared={handleOpenShared}
                build_entry_ref={build_entry_ref} terms_anchor={terms_anchor} setTermsAnchor={setTermsAnchor}
                diagram_fullscreen={diagram_fullscreen} setDiagramFullscreen={setDiagramFullscreen}
                onDiagramEnter={() => {
                    onDiagramEnter();
                    pending_diagram_target.current = null;
                    if (diagram_target_frame.current !== null) cancelAnimationFrame(diagram_target_frame.current);
                    diagram_target_frame.current = null;
                }}
                onDiagramExited={() => {
                    onDiagramExited();
                    const target = pending_diagram_target.current;
                    pending_diagram_target.current = null;
                    // Transition callbacks run inside React's commit; navigation
                    // must wait until that commit and modal cleanup have finished.
                    if (target) diagram_target_frame.current = requestAnimationFrame(() => {
                        diagram_target_frame.current = null;
                        focusTargetOnPage(target);
                    });
                }}
                validation_issues={validation_issues} config={config}
                output_transfers={output_transfers} handleInserterFix={handleInserterFix}
                fixUnavailable={fixUnavailable} undoable={undoable} goToTarget={goToTarget}
                editOutputInserter={editOutputInserter} conversion_recovery={conversion_recovery}
                conversion_pending={conversion_pending} handleConvertRepeatedUnit={handleConvertRepeatedUnit}
                target_counts={target_counts} flow_diagram_props={flow_diagram_props}
                stale_for={stale_for} stale_copy={stale_copy} stale_changes={stale_changes}
                manual_copy={manual_copy} setManualCopy={setManualCopy}
                research_profiles_open={research_profiles_open}
                setResearchProfilesOpen={setResearchProfilesOpen} recipe_names={recipe_names}
            />
        </PageProviders>
        </EditingDialogContext>
        </BuildSectionsContext>
    );
}

export default App;
