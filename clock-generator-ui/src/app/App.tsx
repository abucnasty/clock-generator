import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { AppBar, Box, CircularProgress, Container, CssBaseline, Typography, Alert, useMediaQuery } from '@mui/material';
import Abc from '@mui/icons-material/Abc';
import Code from '@mui/icons-material/Code';
import type { InserterCoverageIssue, InserterFixOption } from 'clock-generator/browser';
import { type ItemRef, rateText, entityLabel } from 'clock-generator/light';
import { GenerationProvider, useCheckAndRun, useSimulationWorker } from '@/features/generation';
import type { BeltFormData, ConfigFormData } from '@/utils/configForm/formData';
import { emptyLayoutForm, NO_ROWS_KEY, rowsWaitOf } from '@/utils/configForm/layoutForm';
import { useOutputTransfers } from '@/hooks/useOutputTransfers';
import { useRegionOrbits } from '@/hooks/useRegionOrbits';
import { useAnnounce, useNotify } from '@/hooks/useMessages';
import { EditingDialogContext } from '@/controls/editingDialogs';
import { useUndo } from '@/hooks/useUndo';
import { useIncomingBuildLoad } from '@/hooks/useIncomingBuildLoad';
import { OPENED_BESIDE_MESSAGE } from '@/utils/buildLibrary';
import { UNDO_EMPTY_LAYOUT_MESSAGE } from '@/utils/undoSnapshot';
import { BuildSectionsContext } from '@/hooks/useBuildSection';
import { isEmptyLayout, isUntouchedForm, serializeConfig } from '@/features/configuration/build/savedBuild';
import { page_local } from '@/hooks/browserStorage';
import { ConfigImportExport, type BuildEntryHandle, type IncomingBuild, type ToolsMenuItem } from '@/features/import';
import { outputChestIssues } from '@/utils/outputChestIssues';
import type { BuildSection, BuildView } from '@/components/BuildPanel';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';
import { ItemIcon } from '@/controls/FactorioIcon';
import { TouchTargets } from '@/controls/TouchTargets';
import { formatNumberText } from '@/utils/numberText';
import { PREVIEW_BAR_LINE, PreviewBanner } from '@/components/PreviewBanner';
import { MessageSlot } from '@/components/Messages';
import { ResultsProvider, ResultsWorkspace, useClockCopy } from '@/features/results';
import { WorkflowBar, type WorkflowView } from '@/components/WorkflowBar';
import { focusProblemTarget, needsListView, type FocusTarget, type Problem } from '@/utils/firstProblem';
import { advisoriesOfError, navigateToOutputRouteRepair } from '@/utils/buildValidation';
import { checkChipOf, checkKeyOf, checkStatusOf } from '@/utils/checkThenGenerate';
import { buildChangesText } from '@/utils/buildChanges';
import { configKeyOf, isStale } from '@/utils/resultsStaleness';
import { familyCopyOf } from '@/utils/strategyNames';
import { ANNOUNCEMENTS } from '@/utils/workflowAnnouncement';
import { useLaneFacts } from '@/hooks/useLaneFacts';
import { QUERY_LIMIT_MS } from '@/hooks/useDelayedEngineQuery';
import { draftLaneFactsOf, inputLaneEnds } from '@/utils/laneFacts';
import { PROGRESS_NAMES } from '@/utils/a11yLabels';
import { itemName } from '@/utils/gameNames';
import type { LiveCoverage } from '@/worker/types';
import { isBlankBuild } from '@/utils/introCard';
import { IS_PREVIEW_BUILD } from '@/utils/previewBuild';
import { inserterFixProblem } from '@/utils/configForm/inserterFix';
import { BuildSwitcher, ConfigurationFocusContext, ConfigurationProvider, useBuildLibrary, useConfigForm, useUndoableActions, useConfigurationFocus, type ConfigurationActions, type ConfigurationState, type LayoutEditorHandle } from '@/features/configuration';
import { BuildStateButton, LayoutViewSwitch } from '@/features/layout-editor';
import { AppConfigureView } from './AppConfigureView';
import { AppDialogs, AppFooter, LiveBuildCoverage, PageProviders } from './AppDialogs';
import { selectBuildEntity } from './buildViewContext';
import { developerToolsInitial, readDeveloperTools, writeDeveloperTools } from './developerTools';
import { page_builds } from './pageBuilds';
import { page_results } from './pageResults';
import { sameBuildOpening, useBuildViewContext, type BuildContextReady } from './useBuildViewContext';
import { startingResearch } from './startingResearch';
import { useIntroCard } from './useIntroCard';
import { useStartupTimeout } from './useStartupTimeout';
import { useStickyHeaderHeight } from './useStickyHeaderHeight';

/** The page's own items in ⋮ */
const TOOLS_MENU = {
    terms: 'Terms',
    developerTools: 'Developer tools',
};

function App() {
    const simulation = useSimulationWorker(page_results);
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
        item_stack_sizes,
        blueprint_string,
        fuel_view,
        alternatives,
        selected_alternative_index,
        selectAlternative,
        recommended_index,
        validation,
        validate,
        error,
        error_recovery,
        initialize,
        startup,
        runSimulation,
        generated_for,
        clearResults, discardDroppedResults,
        cancel,
        last_stop,
        pick_gone,
        restored_id,
        restoreResultsFor,
        results_store_ready,
        getRecipeInfo,
    } = simulation;

    const {
        config,
        is_loaded: is_config_loaded,
        load_error: config_load_error,
        load_notice,
        dismissLoadNotice,
        library,
        replaceConfig,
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
        enableChestRemoval,
        switchChestType,
        addDrill,
        updateDrill,
        updateOverrides,
        applyResearch,
        applyInserterFix,
        importConfig,
        engine_config,
        exportable_config,
        exportable_layout,
        layout,
        resetConfig,
    } = useConfigForm(page_builds);

    const build_entry_ref = useRef<BuildEntryHandle>(null);
    const retire_library_load_ref = useRef<() => void>(() => {});
    const retirePendingEntry = useCallback(() => { retire_library_load_ref.current(); build_entry_ref.current?.retireEntry(); }, []);
    const { offerUndo, withdrawUndo, registerEditor, isEditing } = useUndo(config, replaceConfig, is_config_loaded, library.current_id, retirePendingEntry);
    const incoming_load = useIncomingBuildLoad();
    const fixUnavailable = useCallback((fix: InserterFixOption, issue?: InserterCoverageIssue) => inserterFixProblem({ belts: config.belts, inserters: config.inserters }, fix, issue), [config.belts, config.inserters]);

    const emptyLayout = useCallback(() => emptyLayoutForm(startingResearch()), []);
    // nothing entered yet: the intro card shows above Target Output (its ways in are the app bar's), and the bar says
    // where to start instead of counting problems
    const blank_build = layout === null && isBlankBuild(config);
    // a build that is still being read is not known yet, so it is not one to write over; renamed or non-empty builds stay
    const isUntouchedNow = useCallback(
        () => is_config_loaded && library.current_meta.name === null && (layout === null
            ? blank_build && isUntouchedForm(config)
            : isEmptyLayout(config)),
        [is_config_loaded, library.current_meta.name, layout, blank_build, config],
    );
    const is_untouched = isUntouchedNow();
    const { visible: intro_visible, builtByHand, dismiss: dismissIntro, buildByHand, close: closeIntro, show: showIntro, afterReset } = useIntroCard(blank_build);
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
    const terms = useState<HTMLElement | null>(null);
    const [, setTermsAnchor] = terms;

    const replacement_revision_ref = useRef(0);
    const [replaced_count, setReplacedCount] = useState(0);
    const [context_ready, setContextReady] = useState<BuildContextReady | null>(null);
    const context_form_key = useMemo(() => serializeConfig(config), [config]);
    const context_identity = useRef<BuildContextReady>({ build_id: library.current_id, form_key: context_form_key, replacement_revision: replaced_count });
    useLayoutEffect(() => { context_identity.current = { build_id: library.current_id, form_key: context_form_key, replacement_revision: replaced_count }; }, [library.current_id, context_form_key, replaced_count]);
    const { context: build_context, patch: patchContext, sections: section_context, cancelRestore, saveDeparture, resetForReplacement, forgetBuild } = useBuildViewContext({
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
        patchContext({ configView: 'list', ...(next === 'advanced' && { sections: { advanced: true } }) });
    }, [selectSection, patchContext]);
    const setConfigView = useCallback((config_view: BuildView) => patchContext({ configView: config_view }), [patchContext]);
    const setView = useCallback((view: WorkflowView) => patchContext({ view }), [patchContext]);
    const showResults = useCallback(() => patchContext({ view: 'results' }), [patchContext]);
    const setAdvancedOpen = useCallback((open: boolean) => {
        const leave_advanced = !open && section === 'advanced';
        if (leave_advanced) selectSection('machines');
        patchContext({ ...(leave_advanced && { configView: 'list' }), sections: { advanced: open } });
    }, [section, selectSection, patchContext]);
    const [diagram_fullscreen, setDiagramFullscreen] = useState(false);
    const openDiagramFullscreen = useCallback(() => setDiagramFullscreen(true), []);
    const closeDiagramFullscreen = useCallback(() => setDiagramFullscreen(false), []);
    const pending_diagram_target = useRef<FocusTarget | null>(null);
    const diagram_target_frame = useRef<number | null>(null);
    useEffect(() => () => {
        if (diagram_target_frame.current !== null) cancelAnimationFrame(diagram_target_frame.current);
    }, []);
    const { context: configuration_focus, onDiagramEnter, onDiagramExited } = useConfigurationFocus(
        library.current_id, replaced_count, view === 'configure' && configView === 'list' ? section : null,
    );
    const { requestFocus } = configuration_focus;
    // to where the problem is fixed: the Configure view, the List for the machines' fields, and the field itself
    const layout_editor_ref = useRef<LayoutEditorHandle>(null);
    const validation_issues_ref = useRef<readonly { id: string; field_target?: FocusTarget; blocks_generation: boolean; target: FocusTarget | null }[]>([]);
    const is_layout_build = layout !== null;
    const focusTargetOnPage = useCallback((target: FocusTarget) => {
        if (is_layout_build) {
            const dest = target.kind === 'validation-issue'
                ? validation_issues_ref.current.find(({ id }) => id === target.id)?.field_target ?? target
                : target;
            // the List has no field of the setpoint, the Diagram none of an entity
            flushSync(() => patchContext({ view: 'configure', ...((configView === 'diagram' || (configView === 'list' && dest.kind.startsWith('target-'))) && { configView: 'layout' }) }));
            layout_editor_ref.current?.show(target);
            return;
        }
        // shown before the focus moves: a hidden element takes no focus
        flushSync(() => {
            selectSection('all');
            patchContext({ view: 'configure', ...(needsListView(target) && { configView: 'list' }) });
        });
        focusProblemTarget(target);
    }, [is_layout_build, configView, selectSection, patchContext]);
    const goToTarget = useCallback((target: FocusTarget) => {
        // The entity editor may have exited, while its enclosing fullscreen dialog
        // still owns focus. Wait for that modal to release the page as well.
        if (diagram_fullscreen) {
            cancelRestore();
            pending_diagram_target.current = target;
            closeDiagramFullscreen();
            return;
        }
        focusTargetOnPage(target);
    }, [cancelRestore, closeDiagramFullscreen, diagram_fullscreen, focusTargetOnPage]);
    const goToProblem = useCallback((problem: Problem) => {
        if (problem.target) goToTarget(problem.target);
    }, [goToTarget]);
    // after a check, its alert is focused once it is on the page; each bump moves focus even for a repeated check
    const [check_error_focus, setCheckErrorFocus] = useState(0);
    useEffect(() => {
        if (check_error_focus && !focusProblemTarget({ kind: 'validation-panel' }))
            focusProblemTarget({ kind: 'validation-error' });
    }, [check_error_focus]);
    const goToCheckError = useCallback(() => {
        if (is_layout_build) {
            const first = validation_issues_ref.current.find(issue => issue.blocks_generation);
            goToTarget(first?.target ?? { kind: 'layout-issues' });
            return;
        }
        setView('configure');
        setCheckErrorFocus(count => count + 1);
    }, [is_layout_build, goToTarget, setView]);
    const focusInserter = useCallback((id: number, action: 'source' | 'pickup' | 'filters') => {
        if (is_layout_build) return goToTarget({ kind: 'layout-row', type: 'inserter', id });
        closeDiagramFullscreen();
        selectSection('all');
        patchContext({ view: 'configure', configView: 'list' });
        requestFocus(config.inserters.find(row => row.id === id)?._uuid, action);
    }, [is_layout_build, goToTarget, closeDiagramFullscreen, selectSection, patchContext, requestFocus, config.inserters]);
    const reviewPickup = useCallback((id: number) => focusInserter(id, 'pickup'), [focusInserter]);
    const editOutputInserter = useCallback((id: number) => focusInserter(id, 'source'), [focusInserter]);
    const handleInserterFix = useCallback((issue: InserterCoverageIssue, fix: InserterFixOption) => {
        if (fixUnavailable(fix, issue)) return;
        if (fix.type === 'review_filters') return focusInserter(fix.inserter_id, 'filters');
        closeDiagramFullscreen();
        chooseSection('all');
        const before = captureBuildMutation().form;
        applyInserterFix(issue, fix);
        const next = captureBuildMutation().form;
        if (next === before) return;
        offerUndo(fix.type === 'fill_empty_lane' ? `Put the item on the empty lane of ${entityLabel('belt', fix.belt_id)}.` : `Added a connection for ${entityLabel('machine', issue.machine_id)}.`, { snapshot: before });
        if (fix.type === 'fill_empty_lane') requestFocus(next.belts.find(row => row.id === fix.belt_id)?._uuid, 'belt');
        else requestFocus(next.inserters.at(-1)?._uuid, 'source');
    }, [fixUnavailable, closeDiagramFullscreen, chooseSection, captureBuildMutation, offerUndo, applyInserterFix, requestFocus, focusInserter]);

    // another research profile on the build, as one step that Undo takes back; not on a form other than the one it was asked
    // for, also when the page does not show the newer one yet
    const applyResearchProfile = useCallback((next: ConfigFormData, message: string, asked: ConfigFormData) => {
        if (captureBuildMutation().form !== asked) return;
        offerUndo(message, { snapshot: asked });
        applyResearch(next);
    }, [captureBuildMutation, offerUndo, applyResearch]);
    const changelog = useState(false);
    const readRowsAgain = useCallback(() => layout?.readAgain(), [layout]);
    const layout_file = useMemo(() => exportable_layout && { build: exportable_layout, name: library.current_meta.name }, [exportable_layout, library.current_meta.name]);

    // while the rows are not those of the build as it is now, no clock and no check is of it
    const rows_wait = rowsWaitOf(config);
    const config_key = useMemo(() => rows_wait === null ? configKeyOf(engine_config) : NO_ROWS_KEY, [engine_config, rows_wait]);
    const output_lines_key = useMemo(() => JSON.stringify(engine_config.output_lines), [engine_config.output_lines]);
    const [query_retry, setQueryRetry] = useState<{ key: string; coverage: number; rate: number; wait: number }>({ key: '', coverage: 0, rate: 0, wait: 0 });
    const retry_state = query_retry.key === config_key ? query_retry : { key: config_key, coverage: 0, rate: 0, wait: 0 };
    const retryQueries = useCallback((failures: readonly { kind: 'coverage' | 'rate-limit'; late?: boolean }[]) => {
        setQueryRetry(prev => {
            const base = prev.key === config_key ? prev : { key: config_key, coverage: 0, rate: 0, wait: 0 };
            const coverage_err = failures.some(f => f.kind === 'coverage' && !f.late);
            const rate_err = failures.some(f => f.kind === 'rate-limit' && !f.late);
            const any_late = failures.some(f => f.late === true);
            return {
                key: config_key,
                coverage: base.coverage + (coverage_err ? 1 : 0),
                rate: base.rate + (rate_err ? 1 : 0),
                wait: base.wait + (any_late ? 1 : 0),
            };
        });
    }, [config_key]);
    const [live_coverage, setLiveCoverage] = useState<{ key: string; attempt: number; value: LiveCoverage | null; settled: boolean; failed: boolean; late: boolean; error: unknown } | null>(null);
    const onCoverage = useCallback((value: LiveCoverage | null, settled: boolean, failed: boolean, late: boolean, error: unknown) =>
        setLiveCoverage({ key: config_key, attempt: retry_state.coverage, value, settled, failed, late, error }), [config_key, retry_state.coverage]);
    const coverage_current = live_coverage?.key === config_key && live_coverage.attempt === retry_state.coverage;
    const checked_coverage = coverage_current ? live_coverage.value : null;
    const coverage_query = useMemo(
        () => coverage_current
            ? { settled: live_coverage.settled, failed: live_coverage.failed, late: live_coverage.late, error: live_coverage.error }
            : { settled: false, failed: false, late: false, error: null },
        [coverage_current, live_coverage],
    );
    const { transfers: output_transfers, generationIssues: output_generation_issues, updating: output_transfers_loading } = useOutputTransfers(engine_config, is_initialized);
    // asked only while the Layout view or the install dialog is open: they are the ones that tint the regions
    const [install_open, setInstallOpen] = useState(false);
    const research = useState(false);
    const region_orbits = useRegionOrbits(engine_config, is_initialized && (configView === 'layout' || install_open || show_configure_side_layout));
    // the lanes as the engine reads them: each lane's role, and the end of a lane that states none
    const { facts: lane_facts, roles: lane_roles } = useLaneFacts(engine_config, is_initialized);
    const input_ends = inputLaneEnds(lane_facts);
    // the header's height, so that what is focused and scrolled to is not left under it
    const header_ref = useRef<HTMLElement>(null);
    useStickyHeaderHeight(header_ref);
    const chest_issues = useMemo(() => outputChestIssues(config.chests, config.inserters, config.belts, { ...config, drills: config.drills?.configs ?? [], getRecipeInfo }),
        [config, getRecipeInfo]);

    // Initialize worker on mount
    useEffect(() => {
        initialize();
    }, [initialize]);

    const itemLabel = useCallback((id: string | ItemRef) => itemName(game_names, id), [game_names]);
    // The items, in the order of their in-game names: no resource that is not an item (a vent, a geyser), as nothing carries one
    const item_names_composite = useMemo(
        () => [...new Set(item_names)].sort((a, b) => itemLabel(a).localeCompare(itemLabel(b)) || a.localeCompare(b)),
        [item_names, itemLabel],
    );

    // the clocks on screen are for the build as it was when Generate was pressed
    const results_are_stale = isStale(generated_for, config_key);
    const stale_for = results_are_stale ? generated_for : null;
    // what changed since the clocks on screen were made, for the stale banner and the Copy-old dialog
    const stale_changes = useMemo(
        () => (stale_for?.config ? buildChangesText(stale_for.config, engine_config, 3, itemLabel) : []),
        [stale_for, engine_config, itemLabel],
    );
    // the key of the form as last rendered: a build replaced as a whole still has it when its replacement is handled
    const config_key_ref = useRef(config_key);
    useLayoutEffect(() => {
        config_key_ref.current = config_key;
    }, [config_key]);

    // on load: the clocks kept for the saved build, else the ones shown last (out of date, as they were on screen)
    useEffect(() => {
        if (is_config_loaded && results_store_ready && !results_restored) {
            const requested = context_identity.current;
            void restoreResultsFor(config_key_ref.current, 'load').then(outcome => {
                // On a miss the empty Results lookup below still has to settle before repairing the saved view.
                if (outcome === true && sameBuildOpening(context_identity.current, requested)) setContextReady(requested);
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
    const notify = useNotify();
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
            if (!sameBuildOpening(context_identity.current, requested)) return;
            setContextReady(previous => sameBuildOpening(previous, requested) ? previous : requested);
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
    const check_key = useMemo(() => rows_wait === null ? checkKeyOf(engine_config) : NO_ROWS_KEY, [engine_config, rows_wait]);
    const check_status = checkStatusOf(validation, check_key);

    const clock_copy = useClockCopy({
        build_id: library.current_id, input_key: context_form_key, alternatives, selected_alternative_index, recommended_index,
        is_running, blueprint_string, generated_for, stale_for, validation, check_status, selectAlternative,
    });
    const { clocks_are_for_this_build, layout_install, selected_clock, selected_name, copy_label, copied, workflow_blueprint, workflow_rate_warning,
        workflow_label, workflow_copied, checked_plan, rule_timing, copy, workflow_copy } = clock_copy;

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
    ], [developer_tools, toggleDeveloperTools, setTermsAnchor]);

    const retire_conversion_ref = useRef<() => void>(() => {});
    const replaced_key_ref = useRef<string | null>(null);
    const clearForBuildChange = useCallback((reason?: 'undo') => {
        cancelRestore();
        retire_conversion_ref.current();
        retire_library_load_ref.current();
        build_entry_ref.current?.retireEntry();
        replacement_revision_ref.current++;
        const form_key = replaced_key_ref.current ?? undefined;
        replaced_key_ref.current = null;
        clearResults(reason ?? { form_key });
        setReplacedCount((count) => count + 1);
    }, [cancelRestore, clearResults]);
    const offerUndoOfBuild = useCallback((message: string, options?: Parameters<typeof offerUndo>[1], source_key?: string) => {
        const key = source_key ?? config_key_ref.current;
        replaced_key_ref.current = key === NO_ROWS_KEY ? null : key;
        const view_before = configView;
        return offerUndo(message, {
            ...options,
            revert: options?.revert ?? (before => replaceConfig(before)),
            onUndo: () => {
                resetForReplacement({ configView: view_before });
                clearForBuildChange('undo');
            },
            onExpire: discardDroppedResults,
        });
    }, [offerUndo, clearForBuildChange, discardDroppedResults, replaceConfig, resetForReplacement, configView]);
    const handleBuildReplaced = useCallback((config_view?: BuildView) => {
        resetForReplacement(config_view && { configView: config_view });
        clearForBuildChange();
    }, [resetForReplacement, clearForBuildChange]);
    // whether the build was edited or renamed since; a file that is still being read does not go over such an edit
    const watchEdits = useCallback(() => {
        const { build_id, revision, form, name } = captureBuildMutation();
        return { is_layout: form._layout !== undefined, wasEdited: () => {
            const now = captureBuildMutation();
            return now.build_id !== build_id || now.revision !== revision || now.name !== name;
        } };
    }, [captureBuildMutation]);
    // the same for a switch to another build, which says `message` once it is known whether its clocks come back
    const handleBuildSwitched = useCallback((message: string | ((restored: boolean) => void)) => {
        switch_message_ref.current = message;
        clearForBuildChange();
    }, [clearForBuildChange]);

    const {
        target_counts, machines_max, destroyedItemNames, eligibleOutputs, fluid_setpoint,
        setpoint_reason, mined_item_names, validation_issues, problems, invalid_rate,
        refused_inserter_ids, refused, layout_wait, layout_blocked_reason, layout_read_failed, checking_for, conversion_pending, retireConversion,
        busy, checking, note, primary_action, checked_for_generate,
        handleCancel, handleCheckOnly, handleGenerate, handleSearchDeeper,
        generation_recovery, conversion_recovery, conversion_is_next_step, handleConvertRepeatedUnit,
    } = useCheckAndRun({
        config, engine_config, config_key, rows_wait, readRowsAgain, is_initialized, is_running,
        incoming_loading: incoming_load.loading, incoming_loading_visible: incoming_load.visible, isIncomingLoading: incoming_load.isLoading,
        run_stream_logs, error, error_recovery, validation, check_status, checked_coverage, coverage_query, coverage_attempt: retry_state.coverage, rate_attempt: retry_state.rate, wait_again: retry_state.wait, retryQueries, checked_plan,
        chest_issues, output_generation_issues, game_names,
        resource_names, item_names, getRecipeInfo, crafting_machines, blank_build, built_by_hand: builtByHand, blueprint_string,
        results_are_stale, view, goToTarget, goToCheckError, showResults, cancelRestore, withdrawUndo, isEditing,
        validate, cancel, runSimulation, updateOverrides, captureBuildMutation, commitBuildReplacement,
        offerUndo, offerUndoOfBuild, onBuildReplaced: handleBuildReplaced,
    });
    useLayoutEffect(() => { retire_conversion_ref.current = retireConversion; }, [retireConversion]);
    useLayoutEffect(() => { validation_issues_ref.current = validation_issues; }, [validation_issues]);
    const fixOutputRoute = useCallback((machine_id: number, item: ItemRef) => {
        if (!checked_coverage?.refusal
            && navigateToOutputRouteRepair({ kind: 'missing_output_inserter', machine_id, item_name: item },
                validation_issues, chest_issues, config.inserters, closeDiagramFullscreen, goToTarget)) return;
        const connected = config.inserters.find(inserter => inserter.source.type === 'machine' && inserter.source.id === machine_id);
        if (connected) return editOutputInserter(connected.id);
        goToTarget({ kind: 'add-inserter' });
    }, [checked_coverage, validation_issues, chest_issues, config.inserters, closeDiagramFullscreen, editOutputInserter, goToTarget]);

    const { undoable, duplicate, updateInsertersUndoable } = useUndoableActions({
        offerUndo, removeEntity, reorderEntity, switchChestType, enableChestRemoval, duplicateEntity, updateInserters, updateSetpoint,
    });
    const error_advisories = useMemo(() => advisoriesOfError(error, validation_issues), [error, validation_issues]);
    const drill_configs = useMemo(() => config.drills?.configs ?? [], [config.drills]);
    // the build as the install dialog draws it, a small picture beside each row of its wiring reference
    const install_build = useMemo(() => ({ machines: config.machines, drills: drill_configs, inserters: config.inserters, belts: config.belts, chests: config.chests }),
        [config.machines, drill_configs, config.inserters, config.belts, config.chests]);

    // The diagram and the layout share the selection and the diagram's detail, which the build's view keeps
    const selectEntity = (selection: Parameters<typeof selectBuildEntity>[1]) => patchContext({ entity: selectBuildEntity(config, selection), entityConfigKey: context_form_key });
    const setDiagramDetailed = (diagram_detailed: boolean) => patchContext({ diagramDetailed: diagram_detailed });

    const stopImport = useCallback(() => build_entry_ref.current?.stopImport(), []);
    const builds = useBuildLibrary({
        library, is_initialized, is_untouched, itemLabel, retireConversion, stopImport, beginIncomingLoad: incoming_load.begin, current_form: config, saveDeparture,
        cancelRestore, forgetBuild, withdrawUndo, emptyLayout, closeIntro, offerUndoOfBuild,
        clearForBuildChange, handleBuildReplaced, handleBuildSwitched,
    });
    const { openBeside, retireLibraryLoad } = builds;
    useLayoutEffect(() => { retire_library_load_ref.current = retireLibraryLoad; }, [retireLibraryLoad]);
    const handleEntryStart = useCallback(() => { retire_library_load_ref.current(); if (conversion_pending) retireConversion(); }, [conversion_pending, retireConversion]);
    // One rule: a touched build stays whenever a Layout build is open or incoming (the new one opens beside it);
    // an untouched build, or form over form, takes the new one in place with Undo.
    const openIncomingBuild = useCallback((incoming: IncomingBuild): boolean => {
        if (!isUntouchedNow() && (layout !== null || incoming.kind === 'layout')) {
            if (!openBeside(incoming.form, incoming.name)) return false;
            notify({ severity: incoming.notice ? 'warning' : 'info', text: incoming.notice ? `${OPENED_BESIDE_MESSAGE} ${incoming.notice}` : OPENED_BESIDE_MESSAGE });
            return true;
        }
        const { name: name_before } = library.current_meta;
        const renames = incoming.name !== null && incoming.name !== name_before;
        const next_view: BuildView | undefined = incoming.kind === 'layout' ? 'layout' : layout !== null ? 'list' : undefined;
        offerUndoOfBuild(incoming.notice ? `${incoming.message} ${incoming.notice}` : incoming.message, {
            revert: before => {
                incoming.onUndo?.();
                if (renames) library.renameBuild(name_before);
                replaceConfig(before);
            },
        });
        if (incoming.apply) incoming.apply();
        else replaceConfig(incoming.form);
        if (incoming.name !== null) library.renameBuild(incoming.name);
        handleBuildReplaced(next_view);
        return true;
    }, [isUntouchedNow, layout, openBeside, notify, library, offerUndoOfBuild, replaceConfig, handleBuildReplaced]);
    const handleBuildInLayout = useCallback(() => {
        if (layout !== null && isUntouchedNow()) {
            closeIntro();
            return;
        }
        if (openIncomingBuild({ kind: 'layout', form: emptyLayout(), name: null, message: UNDO_EMPTY_LAYOUT_MESSAGE })) closeIntro();
    }, [layout, isUntouchedNow, openIncomingBuild, emptyLayout, closeIntro]);
    const target_rate = typeof config.setpoint.items_per_second === 'number'
        ? formatNumberText(config.setpoint.items_per_second)
        : rateText(config.setpoint.items_per_second);
    const setpoint_summary = config.setpoint.item ? <>
        <ItemIcon item={config.setpoint.item} size={16} alt="" titled />
        <Box component="span" sx={VISUALLY_HIDDEN}>{itemLabel(config.setpoint.item)} </Box>
        <Typography component="span" sx={{ fontSize: 12.5, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: 'var(--studio-title)' }}>
            {target_rate}{fluid_setpoint ? ' fluid/s' : '/s'}
        </Typography>
        <Typography component="span" sx={{ fontSize: 12, color: 'var(--studio-quiet)' }}>
            · {config.setpoint.copies} {config.setpoint.copies === 1 ? 'copy' : 'copies'}
        </Typography>
    </> : null;

    const configuration_state: ConfigurationState = {
        view, config_view: configView, section, load_notice, config, layout, layout_editor_ref, engine_config, error, generation_recovery, validation,
        check_status, intro_visible, blank_build, build_entry_ref, show_configure_side_layout, show_advanced, advanced_open,
        library, target_counts, machines_max, item_names_composite, eligible_outputs: eligibleOutputs,
        destroyed_item_names: destroyedItemNames, mined_item_names, recipe_names, setpoint_reason,
        checked_coverage, layout_wait, busy, note, input_ends, lane_facts, drill_configs, validation_issues, output_transfers,
        output_generation_issues, output_transfers_loading, conversion_recovery, conversion_pending, refused_inserter_ids,
        region_orbits, entity_selection: build_context.entity, diagram_detailed: build_context.diagramDetailed, layout_install, replaced_count, getRecipeInfo, fixUnavailable,
        // the edit dialog's belt shows the Lanes fields of the Belts section, with the engine's facts of the belt it edits
        laneFactsOf: (draft: BeltFormData) => draftLaneFactsOf(draft, config.belts, lane_roles, config.overrides),
    };
    const configuration_actions: ConfigurationActions = {
        updateSetpoint, updateOverrides, addMachine, updateMachine, patchMachine, addInserter, updateInserter, addBelt,
        updateBelt, addChest, updateChest, addDrill, updateDrill, undoable, duplicate, updateInsertersUndoable,
        dismissLoadNotice, handleBuildByHand, handleBuildInLayout, dismissIntro, reviewPickup, editOutputInserter, applyResearchProfile,
        setConfigView, chooseSection, setAdvancedOpen, handleInserterFix, goToTarget, handleConvertRepeatedUnit,
        fixOutputRoute, openDiagramFullscreen, handleCheckOnly, selectEntity, setDiagramDetailed,
    };

    const diagram_dialog = {
        open: diagram_fullscreen,
        onClose: closeDiagramFullscreen,
        onEnter: () => {
            onDiagramEnter();
            pending_diagram_target.current = null;
            if (diagram_target_frame.current !== null) cancelAnimationFrame(diagram_target_frame.current);
            diagram_target_frame.current = null;
        },
        onExited: () => {
            onDiagramExited();
            const target = pending_diagram_target.current;
            pending_diagram_target.current = null;
            // Transition callbacks run inside React's commit; navigation
            // must wait until that commit and modal cleanup have finished.
            if (target) diagram_target_frame.current = requestAnimationFrame(() => {
                diagram_target_frame.current = null;
                focusTargetOnPage(target);
            });
        },
    };

    return (
        <BuildSectionsContext value={section_context}>
        <EditingDialogContext value={registerEditor}>
        <ConfigurationProvider state={configuration_state} actions={configuration_actions}>
        <PageProviders game_names={game_names} search_only_recipes={search_only_recipes} no_quality_recipes={no_quality_recipes} crafting_machines={crafting_machines} item_stack_sizes={item_stack_sizes} rule_timing={rule_timing}>
            <LiveBuildCoverage key={output_lines_key} config={engine_config} ready={is_initialized && rows_wait === null} attempt={retry_state.coverage} limit_ms={layout === null ? undefined : QUERY_LIMIT_MS} wait_again={retry_state.wait} onCoverage={onCoverage} />
            <CssBaseline />
            <Box sx={{ display: 'flex', flexDirection: 'column', minHeight: '100vh', '--footer-height': { xs: '56px', sm: '30px' }, '--preview-bar-height': IS_PREVIEW_BUILD ? `calc(${PREVIEW_BAR_LINE} + env(safe-area-inset-top, 0px))` : '0px' }}>
                <PreviewBanner />
                <AppBar position="sticky" ref={header_ref}>
                    {is_initialized ? (
                        <TouchTargets active={is_layout_build}>
                        <ConfigImportExport
                            profile_storage={page_local}
                            onEntryStart={handleEntryStart}
                            onBeginIncomingLoad={incoming_load.begin}
                            current_form={config}
                            ref={build_entry_ref}
                            config={exportable_config}
                            target={config.setpoint}
                            onImport={importConfig}
                            layout_build={layout_file}
                            onOpenIncoming={openIncomingBuild}
                            watchEdits={watchEdits}
                            onApplyPaste={replaceConfig}
                            onReset={handleReset}
                            onBuildReplaced={handleBuildReplaced}
                            onUndoable={offerUndoOfBuild}
                            onShowIntro={showIntro}
                            paste_is_next_step={blank_build && !intro_visible}
                            build_title={builds.current_title}
                            tools_menu_items={tools_menu_items}
                            onInstall={blueprint_string ? () => setInstallOpen(true) : undefined}
                            onCheckOnly={handleCheckOnly}
                            check_disabled={busy || invalid_rate || layout_blocked_reason !== null || layout_read_failed}
                            onOpenResearchProfiles={() => research[1](true)}
                            item_names={item_names_composite}
                            mined_item_names={mined_item_names}
                            renderControls={(paste, menu) => (
                                <GenerationProvider
                                    state={{
                                        is_loading: is_running, generation_failed: error !== null, progress_store,
                                        primary_action: conversion_is_next_step ? null : primary_action, invalid_rate, busy, checking, check_status, checked_for_generate,
                                        chip: checkChipOf({ check_status, clocks_are_for_this_build }),
                                        blueprint_string: workflow_blueprint, selected_label: selected_name,
                                        selected_line: selected_clock ? familyCopyOf(selected_clock)?.line ?? null : null, selected_id: selected_clock?.id ?? null,
                                        selected_recommended: selected_clock !== undefined && selected_alternative_index === recommended_index,
                                        selection_quiet: false, rate_warning: workflow_rate_warning, copy_label: workflow_label,
                                        stale_for, copied: workflow_copied, problems, refused, layout_blocked_reason, layout_read_failed, incoming_loading: incoming_load.loading, incoming_loading_visible: incoming_load.visible, note,
                                        start_here: blank_build && problems.length > 0, running: is_running || checking_for !== null || conversion_pending,
                                        last_stop, restored_id, pick_gone: pick_gone?.label ?? null,
                                    }}
                                    actions={{
                                        generate: handleGenerate, checkOnly: handleCheckOnly, copy: () => { cancelRestore(); workflow_copy.request(); },
                                        goToProblem, cancel: handleCancel,
                                    }}>
                                    <WorkflowBar
                                        entry_action={paste}
                                        menu={menu}
                                        setpoint_summary={setpoint_summary}
                                        hide_start_note={intro_visible}
                                        identity={
                                            <Box sx={{ display: 'flex', flexWrap: { xs: 'nowrap', md: 'wrap' }, gap: 0.5, alignItems: 'center', minWidth: 0 }}>
                                                <Typography variant="subtitle1" component="h1" sx={theme => ({ minWidth: 0, fontWeight: 600, [theme.breakpoints.down('md')]: { fontSize: 14, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } })}>
                                                    Clock Generator
                                                </Typography>
                                                <BuildSwitcher {...builds.switcher} />
                                            </Box>
                                        }
                                        view={view}
                                        onViewChange={setView}
                                        view_switch={is_layout_build && view === 'configure' ? <LayoutViewSwitch /> : undefined}
                                        build_state={is_layout_build ? <BuildStateButton /> : undefined}
                                    />
                                </GenerationProvider>
                            )}
                        />
                        </TouchTargets>
                    ) : <Box sx={{ px: 2, py: 1, display: 'flex', alignItems: 'center', gap: 1 }}>
                        <Typography component="h1" variant="subtitle1">Clock Generator</Typography>
                    </Box>}
                    {/* outside the condition: a message can come before the workflow bar is there */}
                    <MessageSlot active={!diagram_fullscreen} />
                </AppBar>

                <Container component="main" maxWidth={results_active || show_configure_side_layout || is_layout_build ? false : 'xl'}
                    // the layout goes to the edges of the page
                    sx={is_layout_build && !results_active ? { '&&': { p: 0 }, flexGrow: 1 } : { py: results_active ? 0.75 : 1, px: { xs: 1, sm: 1.25 }, flexGrow: 1 }}>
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
                        <AppConfigureView />
                        </ConfigurationFocusContext>

                        <Box data-build-view="results" data-build-anchor="results" sx={{ display: results_active ? 'block' : 'none' }}>
                            <ResultsProvider key={library.current_id} active={results_active} simulation={simulation} layout={layout}
                                install={{ open: install_open, build: install_build, orbits: region_orbits, onOpen: () => setInstallOpen(true), onClose: () => setInstallOpen(false) }}
                                copy={{ label: copy_label, copied, onCopy: () => { cancelRestore(); copy.request(); } }}
                                search={{ kept_on: config.overrides?.search_for_fewer_wake_ups === true, can_search_deeper: !busy, blocked_by: note, onSearchDeeper: handleSearchDeeper }}
                                stale={{ stale_for, changes: stale_changes, can_generate: !busy && !invalid_rate, onGenerate: handleGenerate }}
                                developer={{ tools: developer_tools, stream_logs, onStreamLogsChange: setStreamLogs }}
                                error_advisories={error_advisories} onReviewInserter={editOutputInserter}>
                                <ResultsWorkspace />
                            </ResultsProvider>
                        </Box>
                        </>
                    )}
                </Container>

                <AppFooter onOpenChangelog={() => changelog[1](true)} />
            </Box>

            <AppDialogs builds={builds} clock_copy={clock_copy} stale_changes={stale_changes}
                terms={terms} changelog={changelog} research={research} diagram={diagram_dialog} />
        </PageProviders>
        </ConfigurationProvider>
        </EditingDialogContext>
        </BuildSectionsContext>
    );
}

export default App;
