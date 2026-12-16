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
function PageProviders({ gameNames, searchOnlyRecipes, noQualityRecipes, craftingMachines, ruleTiming, children }: { gameNames: GameNames; searchOnlyRecipes: string[]; noQualityRecipes: string[]; craftingMachines: CraftingMachineData; ruleTiming: RuleTiming; children: ReactNode }) {
    return (
        <DisplayPreferencesProvider>
            <DisplayThemeProvider>
                <GameNamesContext value={gameNames}>
                    <SearchOnlyRecipesContext value={searchOnlyRecipes}>
                        <NoQualityRecipesContext value={noQualityRecipes}>
                            <CraftingMachinesContext value={craftingMachines}>
                                <RuleTimingContext value={ruleTiming}>{children}</RuleTimingContext>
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
        isInitialized: workersReady,
        isRunning,
        progressStore,
        recipeNames,
        noQualityRecipes,
        searchOnlyRecipes,
        resourceNames,
        itemNames,
        gameNames,
        craftingMachines,
        logs,
        blueprintString,
        fuelView,
        shiftOptions,
        swingBackoffReport,
        alternatives,
        selectedAlternativeIndex,
        selectAlternative,
        recommendedIndex,
        pendingAlternatives,
        findPreviews,
        skippedSearches,
        searchedDeeper,
        validation,
        validate,
        error,
        errorRecovery,
        initialize,
        startup,
        runSimulation,
        generatedFor,
        runStats,
        generationAssumptions,
        clearResults,
        cancel,
        lastStop,
        stoppedEarly,
        pickGone,
        restoredId,
        restoreResultsFor,
        resultsStoreReady,
        clearLogs,
        getRecipeInfo,
    } = useSimulationWorker();

    const {
        config,
        isLoaded: isConfigLoaded,
        loadError: configLoadError,
        loadNotice,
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
        updateIgnoredIngredients,
        importConfig,
        engineConfig,
        exportableConfig,
        resetConfig,
        reorderMachines,
        reorderInserters,
        reorderBelts,
        reorderChests,
        reorderDrills,
    } = useConfigForm();

    const { offerUndo, withdrawUndo } = useUndo(config, setConfig, isConfigLoaded, library.currentId);
    const fixUnavailable = useCallback((fix: InserterFixOption, issue?: InserterCoverageIssue) => inserterFixProblem({ belts: config.belts, inserters: config.inserters }, fix, issue), [config.belts, config.inserters]);

    // nothing entered yet: the intro card shows above Target Output (its ways in are the app bar's), and the bar says
    // where to start instead of counting problems
    const blankBuild = isBlankBuild(config);
    const { visible: introVisible, builtByHand, dismiss: dismissIntro, buildByHand, show: showIntro, afterReset } = useIntroCard(blankBuild);
    const buildEntryRef = useRef<BuildEntryHandle>(null);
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
    const [resultsRestored, setResultsRestored] = useState(false);
    // the page waits for the workers, for the saved config, which the engine's worker checks, and for its kept clocks
    const isInitialized = workersReady && isConfigLoaded && resultsRestored;
    // a step that never answers fires no error: after a time limit the alert names the first one not done
    const startupTimedOut = useStartupTimeout({ ...startup, configLoaded: isConfigLoaded, storeOpened: resultsStoreReady, resultsRestored });
    // until the workers are ready, an error is one that stopped them starting
    const startupError = (!workersReady && error) || configLoadError || startupTimedOut;

    const [streamLogs, setStreamLogs] = useState(false);
    // ⋮ > Developer tools, or `?debug`: logging controls. While they are off their switches are out of sight,
    // so a generation runs without them
    const [developerTools, setDeveloperTools] = useState(() => developerToolsInitial(window.location.search, readDeveloperTools()));
    const runStreamLogs = developerTools && streamLogs;
    // ⋮ > Terms: the popover hangs from the ⋮ button
    const [termsAnchor, setTermsAnchor] = useState<HTMLElement | null>(null);

    const replacementRevisionRef = useRef(0);
    const [replacedCount, setReplacedCount] = useState(0);
    const [contextReady, setContextReady] = useState<BuildContextReady | null>(null);
    const contextFormKey = useMemo(() => serializeConfig(config), [config]);
    const contextIdentity = useRef({ buildId: library.currentId, formKey: contextFormKey, replacementRevision: replacedCount });
    useLayoutEffect(() => { contextIdentity.current = { buildId: library.currentId, formKey: contextFormKey, replacementRevision: replacedCount }; }, [library.currentId, contextFormKey, replacedCount]);
    const { context: buildContext, patch: patchContext, cancelRestore, saveDeparture, resetForReplacement, forgetBuild } = useBuildViewContext({
        buildId: library.currentId, ready: isInitialized ? contextReady : null, form: config, formKey: contextFormKey, hasResults: alternatives.length > 0, hasFuel: fuelView !== null, replacementRevision: replacedCount,
        insightIds: alternatives.flatMap(clock => clock.insights.map(insight => insight.id)),
    });
    const { configView, view } = buildContext;
    const advancedOpen = buildContext.sections.advanced ?? false;
    const configureWide = useMediaQuery('(min-width: 1280px)', { noSsr: true });
    const hasLayoutPositions = useMemo(() => (
        config.machines.some(machine => machine.position != null)
        || config.inserters.some(inserter => inserter.position != null)
        || config.chests.some(chest => chest.position != null)
        || Boolean(config.drills?.configs.some(drill => drill.position != null))
    ), [config.machines, config.inserters, config.chests, config.drills]);
    const [layoutZoomSlot, setLayoutZoomSlot] = useState<HTMLDivElement | null>(null);
    const showConfigureSideLayout = view === 'configure' && configureWide && configView === 'list' && hasLayoutPositions && !blankBuild;
    const [filter, setFilter] = useState<{ build: string; revision: number; section: BuildSection } | null>(null);
    const activeFilter = filter?.build === library.currentId && filter.revision === replacedCount ? filter : null;
    // Keep every section visible as the user fills in a build that started blank.
    if (isInitialized && blankBuild && !activeFilter) {
        setFilter({ build: library.currentId, revision: replacedCount, section: 'all' });
    }
    const section = activeFilter?.section ?? (blankBuild || !hasLayoutPositions ? 'all' : 'machines');
    const showAdvanced = section === 'advanced' || (!(blankBuild && introVisible)
        && (configView !== 'list' || section === 'machines' || section === 'all'));
    const selectSection = useCallback((next: BuildSection) => {
        setFilter({ build: library.currentId, revision: replacedCount, section: next });
    }, [library.currentId, replacedCount]);
    const chooseSection = useCallback((next: BuildSection) => {
        selectSection(next);
        patchContext({ configView: 'list', ...(next === 'advanced' && { sections: { ...buildContext.sections, advanced: true } }) });
    }, [selectSection, patchContext, buildContext.sections]);
    const setConfigView = useCallback((configView: BuildView) => patchContext({ configView }), [patchContext]);
    const setView = useCallback((view: WorkflowView) => patchContext({ view }), [patchContext]);
    const setAdvancedOpen = useCallback((open: boolean) => patchContext({ sections: { ...buildContext.sections, advanced: open } }), [patchContext, buildContext.sections]);
    const sectionContext = useMemo(() => ({ sections: buildContext.sections, onSectionChange: (key: string, open: boolean) => patchContext({ sections: { ...buildContext.sections, [key]: open } }) }), [buildContext.sections, patchContext]);
    const [diagramFullscreen, setDiagramFullscreen] = useState(false);
    const pendingDiagramTarget = useRef<FocusTarget | null>(null);
    const diagramTargetFrame = useRef<number | null>(null);
    useEffect(() => () => {
        if (diagramTargetFrame.current !== null) cancelAnimationFrame(diagramTargetFrame.current);
    }, []);
    const [inserterFocusRequest, setInserterFocusRequest] = useState<{ id: number; filters: boolean; pickup?: boolean } | null>(null);
    const [beltFocusRequest, setBeltFocusRequest] = useState<{ id: number } | null>(null);
    useEffect(() => {
        if (!beltFocusRequest) return;
        const frame = requestAnimationFrame(() => {
            const row = document.getElementById(`entity-belt-${beltFocusRequest.id}`);
            row?.querySelector<HTMLElement>('[role="combobox"]')?.focus();
            row?.scrollIntoView({ block: 'center' });
            setBeltFocusRequest(null);
        });
        return () => cancelAnimationFrame(frame);
    }, [beltFocusRequest]);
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
    const [changelogOpen, setChangelogOpen] = useState(false);

    const configKey = useMemo(() => configKeyOf(engineConfig), [engineConfig]);
    const outputLinesKey = useMemo(() => JSON.stringify(engineConfig.output_lines), [engineConfig.output_lines]);
    const [liveCoverage, setLiveCoverage] = useState<{ key: string; value: LiveCoverage | null } | null>(null);
    const onCoverage = useCallback((value: LiveCoverage | null) => setLiveCoverage({ key: configKey, value }), [configKey]);
    const checkedCoverage = liveCoverage?.key === configKey ? liveCoverage.value : null;
    const { transfers: outputTransfers, generationIssues: outputGenerationIssues, updating: outputTransfersLoading } = useOutputTransfers(engineConfig, isInitialized);
    // asked only while the Layout view or the install dialog is open: they are the ones that tint the regions
    const [installOpen, setInstallOpen] = useState(false);
    const [researchProfilesOpen, setResearchProfilesOpen] = useState(false);
    const regionOrbits = useRegionOrbits(engineConfig, isInitialized && (configView === 'layout' || installOpen || showConfigureSideLayout));
    // the lanes as the engine reads them: each lane's role, and the end of a lane that states none
    const { facts: laneFacts, roles: laneRoles } = useLaneFacts(engineConfig, isInitialized);
    const inputEnds = inputLaneEnds(laneFacts);
    // the header's height, so that what is focused and scrolled to is not left under it
    const headerRef = useRef<HTMLElement>(null);
    useStickyHeaderHeight(headerRef);
    const chestIssues = useMemo(() => outputChestIssues(config.chests, config.inserters, config.belts), [config.chests, config.inserters, config.belts]);

    // Initialize worker on mount
    useEffect(() => {
        initialize();
    }, [initialize]);

    // Extract IDs for dropdown population

    // The items, in the order of their in-game names: no resource that is not an item (a vent, a geyser), as nothing carries one
    const itemNamesComposite = useMemo(() => {
        const nameOf = (id: string) => itemName(gameNames, id);
        return [...new Set(itemNames)].sort((a, b) => nameOf(a).localeCompare(nameOf(b)) || a.localeCompare(b));
    }, [itemNames, gameNames]);

    // the clocks on screen are for the build as it was when Generate was pressed
    const resultsAreStale = isStale(generatedFor, configKey);
    const staleFor = resultsAreStale ? generatedFor : null;
    // what changed since the clocks on screen were made, for the stale banner and the Copy-old dialog
    const itemLabel = useCallback((id: string | ItemRef) => itemName(gameNames, id), [gameNames]);
    const staleChanges = useMemo(
        () => (staleFor?.config ? buildChangesText(staleFor.config, engineConfig, 3, (item) => itemName(gameNames, item)) : []),
        [staleFor, engineConfig, gameNames],
    );
    // the key of the form as last rendered: a build replaced as a whole still has it when its replacement is handled
    const configKeyRef = useRef(configKey);
    useEffect(() => {
        configKeyRef.current = configKey;
    }, [configKey]);

    // on load: the clocks kept for the saved build, else the ones shown last (out of date, as they were on screen)
    useEffect(() => {
        if (isConfigLoaded && resultsStoreReady && !resultsRestored) {
            const requested = contextIdentity.current;
            void restoreResultsFor(configKeyRef.current, 'load').finally(() => {
                const current = contextIdentity.current;
                if (current.buildId === requested.buildId && current.formKey === requested.formKey && current.replacementRevision === requested.replacementRevision) setContextReady(requested);
                setResultsRestored(true);
            });
        }
    }, [isConfigLoaded, resultsStoreReady, resultsRestored, restoreResultsFor]);
    // an empty Results shows the clocks kept for the build it now has: after an Undo of Import, Paste or Reset, a
    // build switched back to, or an edit back to a build that has them
    const resultsEmpty = alternatives.length === 0 && !isRunning && error === null;
    // set by a switch to another build (Open, New, Duplicate) to what it says ("Opened build: …"): said once the restore
    // is known, with "Its clocks are back." when they are, so one message says both. Good for the render right after the
    // switch only
    const announce = useAnnounce();
    const switchMessageRef = useRef<string | ((restored: boolean) => void) | null>(null);
    const mountedRef = useRef(false);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);
    // bumped by every replace of the build, which drops a restore still on its way: the one for the build that is now
    // in the form starts again, even when the form already had it (a switch that set the form before it was handled)
    useEffect(() => {
        const requested = contextIdentity.current;
        const switched = switchMessageRef.current;
        const revision = replacementRevisionRef.current;
        const complete = (back: boolean) => {
            // The cache's own render does not cancel its completion. A newer replacement, edit or unmount does.
            if (!mountedRef.current || revision !== replacementRevisionRef.current || configKey !== configKeyRef.current) return;
            const current = contextIdentity.current;
            if (current.buildId !== requested.buildId || current.formKey !== requested.formKey || current.replacementRevision !== requested.replacementRevision) return;
            setContextReady(previous => previous?.buildId === requested.buildId && previous.formKey === requested.formKey && previous.replacementRevision === requested.replacementRevision ? previous : requested);
            if (typeof switched === 'function') switched(back);
            else if (switched !== null) announce(back ? `${switched} ${ANNOUNCEMENTS.itsClocksBack}` : switched);
        };
        const navigationNeedsCache = contextReady?.buildId !== requested.buildId || contextReady.replacementRevision !== requested.replacementRevision;
        if (isInitialized && (resultsEmpty || navigationNeedsCache)) {
            void restoreResultsFor(configKey, 'replace', { announce: switched === null }).then(complete, () => complete(false));
        } else if (switched !== null) {
            complete(false);
        }
    }, [configKey, contextFormKey, library.currentId, contextReady, isInitialized, resultsEmpty, replacedCount, restoreResultsFor, announce]);
    useEffect(() => {
        switchMessageRef.current = null;
    });
    // likewise a check, except that the switches only the clock search reads leave it current
    const checkKey = useMemo(() => checkKeyOf(engineConfig), [engineConfig]);
    const checkStatus = checkStatusOf(validation, checkKey);
    // a build of several identical copies, which Check clocks as given: the Build check note, with one copy where it can be offered
    const repeatedCopies = validation.status === 'valid' && checkStatus === 'valid' && validation.recovery?.sourceConfigKey === configKey
        ? validation.recovery : undefined;
    const repeatedCopiesText = useMemo(() => {
        if (repeatedCopies === undefined) return null;
        const conversion = repeatedCopies.conversion;
        if (conversion.kind === 'available') return `This build holds ${conversion.multiplicity} identical copies.`;
        const text = importedAsOneUnitText({ stage: conversion.stage, reason: { code: conversion.code, message: conversion.message },
            repeatedGroups: repeatedCopies.detectedCopies }, engineConfig);
        return `${text.what} ${text.next}`;
    }, [repeatedCopies, engineConfig]);

    // the selected clock as the bar, the card and the announcements name it
    const selectedClock = alternatives[selectedAlternativeIndex];
    const selectedName = selectedClock ? fullClockName(selectedClock) : null;
    const rateWarning = rateWarningOf(selectedClock);
    const bestIndex = recommendedIndex ?? -1;
    const bestClock = alternatives[bestIndex];
    const copyBestSeparately = isRunning && bestIndex !== selectedAlternativeIndex;
    const copySelectedWhileRunning = isRunning && !copyBestSeparately;
    const copyLabel = copyBlueprintLabelOf(selectedClock, resultsAreStale, copySelectedWhileRunning);
    const bestBlueprint = bestClock?.ranking.no_enable_windows === true ? null : bestClock?.blueprintString ?? null;
    const bestRateWarning = rateWarningOf(bestClock);
    const workflowBlueprint = copyBestSeparately ? bestBlueprint : blueprintString;
    const showDisabledBest = isRunning && workflowBlueprint === null && alternatives.some(clock => clock.id === SHORT_PERIOD_CLOCK_ID);

    // what the rule editor checks a rule against: the selected clock while it is for this build, else the last check
    const timingClock = generatedFor !== null && !resultsAreStale ? selectedClock ?? null : null;
    const checkedPlan = validation.status === 'valid' && checkStatus === 'valid' ? validation.validation : null;
    const checkedCycle = checkedPlan?.cycle_ticks ?? null;
    const checkedWindowCycle = checkedPlan?.window_cycle_ticks ?? null;
    const ruleTiming = useMemo(
        () => ruleTimingOf({
            results: timingClock
                ? { cycleTicks: timingClock.cycleTicks, windowCycleTicks: timingClock.simulationDurationTicks, windows: timingClock.clockWindows }
                : null,
            check: checkedCycle !== null && checkedWindowCycle !== null ? { cycleTicks: checkedCycle, windowCycleTicks: checkedWindowCycle } : null,
        }),
        [timingClock, checkedCycle, checkedWindowCycle],
    );

    const notify = useNotify();
    const dismiss = useDismissMessage();
    const [manualCopy, setManualCopy] = useState<BlueprintCopyFailure | null>(null);
    const copyFailureMessage = useRef<number | null>(null);
    const retireCopyFailure = useCallback(() => {
        if (copyFailureMessage.current !== null) dismiss(copyFailureMessage.current);
        copyFailureMessage.current = null;
        setManualCopy(null);
    }, [dismiss, setManualCopy]);
    const handleCopyFailed = useCallback((failure: BlueprintCopyFailure) => {
        copyFailureMessage.current = notify({
            severity: 'error',
            text: 'Could not copy the blueprint. Select the string to copy it yourself.',
            action: { label: 'Select blueprint string', onClick: () => setManualCopy(failure) },
        });
    }, [notify, setManualCopy]);
    const copyIdentity = useMemo(() => ({ build: library.currentId, generatedFor, clock: selectedClock?.id, blueprintString, staleFor }),
        [library.currentId, generatedFor, selectedClock?.id, blueprintString, staleFor]);
    const bestCopyIdentity = useMemo(() => ({ build: library.currentId, generatedFor, clock: bestClock?.id, blueprintString: bestBlueprint, staleFor }),
        [library.currentId, generatedFor, bestClock?.id, bestBlueprint, staleFor]);
    const handleCopied = useCallback((warning: string | null, whileRunning: boolean, name: string | null) => {
        // the best clock so far stays selected: said, with its name
        const copied = whileRunning && name ? ANNOUNCEMENTS.copiedCurrentBest(name) : null;
        if (warning !== null) {
            // the warning's own message says that it was copied
            notify({ severity: 'warning', text: `${copied ?? 'Copied.'} ${warning}` });
        } else {
            announce(copied ?? ANNOUNCEMENTS.copied);
        }
    }, [notify, announce]);
    // copying the best clock so far picks it, as a click on its row does
    const pinSelected = useCallback(() => selectAlternative(selectedAlternativeIndex), [selectAlternative, selectedAlternativeIndex]);
    const copy = useCopyBlueprint({ blueprintString, rateWarning, staleFor, running: copySelectedWhileRunning, copyIdentity,
        onCopied: (warning, running) => handleCopied(warning, running, selectedName),
        onPinned: pinSelected, onCopyFailed: handleCopyFailed, onCopyAttempt: retireCopyFailure });
    const bestCopy = useCopyBlueprint({ blueprintString: isRunning ? bestBlueprint : null, rateWarning: bestRateWarning,
        staleFor, running: isRunning, copyIdentity: isRunning ? bestCopyIdentity : null,
        onCopied: (warning, running) => handleCopied(warning, running, bestClock ? fullClockName(bestClock) : null),
        onPinned: () => selectAlternative(bestIndex), onCopyFailed: handleCopyFailed, onCopyAttempt: retireCopyFailure });
    const workflowCopy = copyBestSeparately ? bestCopy : copy;
    const staleCopy = bestCopy.confirmingStale ? bestCopy : copy;

    // ⋮ > Terms and ⋮ > Developer tools; the setting is kept for the next visit, and said, as the section it adds is at
    // the end of Results
    const toggleDeveloperTools = useCallback(() => {
        const next = !developerTools;
        setDeveloperTools(next);
        writeDeveloperTools(next);
        announce(next ? ANNOUNCEMENTS.developerToolsOn : ANNOUNCEMENTS.developerToolsOff);
    }, [developerTools, announce]);
    const toolsMenuItems = useMemo<ToolsMenuItem[]>(() => [
        { key: 'terms', label: TOOLS_MENU.terms, icon: <Abc fontSize="small" />, onClick: setTermsAnchor },
        {
            key: 'developer-tools',
            label: TOOLS_MENU.developerTools,
            icon: <Code fontSize="small" />,
            checked: developerTools,
            onClick: toggleDeveloperTools,
        },
    ], [developerTools, toggleDeveloperTools]);

    // the most the machines making the target recipe can make (or destroy, for a target that counts the item destroyed): a target above it is a problem
    const targetCounts = countsOf(config.setpoint);
    const machinesWithReturn = useMemo(() => config.machines.map(machine => ({ ...machine,
        comesBack: resultComesBack(machine, config.inserters, config.setpoint.item) })), [config.machines, config.inserters, config.setpoint.item]);
    const machinesOnlyMax = useMachinesMax(config.setpoint.item, machinesWithReturn, targetCounts);
    // the engine's own limit, which counts the inserters and belts too, as the check that refuses a target above it does
    const feasibleMax = useTargetRateMax(engineConfig, isInitialized);
    const machinesMax = useMemo(() => rateMaxOf(machinesOnlyMax, feasibleMax, config.setpoint.items_per_second), [machinesOnlyMax, feasibleMax, config.setpoint.items_per_second]);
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
    const fluidSetpoint = targetCounts === 'made' && config.setpoint.item !== null && FLUIDS.has(config.setpoint.item.name);
    // a setpoint item the machines make, but not as the output the engine counts, is refused with the one it counts
    const setpointReason = targetCounts === 'made' && config.setpoint.item !== null ? refusalOfPickIn(config.setpoint.item, machineRecipes, recipeOutputOf) : null;
    // what a drill can mine: the resources that are items
    const minedItemNames = useMemo(() => minedItemNamesOf(resourceNames, itemNames), [resourceNames, itemNames]);
    // what keeps the build from being clocked, and so where Generate goes instead
    const validationIssues = useMemo(() => buildValidationIssues({
        fieldProblems: problemsOf({
            setpoint: config.setpoint,
            machines: config.machines,
            machinesMax,
            fluid: fluidSetpoint,
        }).concat(outputGenerationIssues.map(issue => ({ text: issue.message,
                    target: { kind: 'machine-result-target', machineId: issue.machine_id } as FocusTarget }))),
        coverage: checkedCoverage?.issues ?? [], scopeRefusal: checkedCoverage?.refusal, scopeRefusalInserters: checkedCoverage?.refusal_inserters, pickupsNotTested: checkedCoverage?.pickupsNotTested,
        laneSharedByCopies: checkedCoverage?.laneSharedByCopies, laneSharedByCopiesInserters: checkedCoverage?.laneSharedByCopiesInserters, sideLoadedDrops: checkedCoverage?.sideLoadedDrops,
        outputLineFallbacks: checkedCoverage?.outputLineFallbacks,
        splitterRouteNote: checkedPlan?.splitter_route_note,
        groundInserters: config._ground_inserters,
        lanesExactlyFull: checkedCoverage?.lanesExactlyFull, lanesExactlyFullInserters: checkedCoverage?.lanesExactlyFullInserters, copyGapNeeded: checkedCoverage?.copyGapNeeded,
        machinePrototypes: checkedCoverage?.machinePrototypes?.map(issue => ({ ...issue, message: nameIdsInText(gameNames, issue.message) })), repeatedCopies: repeatedCopiesText, chests: config.chests, inserters: config.inserters, machines: config.machines, belts: config.belts, chestIssues,
        names: gameNames,
        coverageText: issue => (issue.kind === 'missing_input_inserter' ? PROBLEM_TEXT.missingInput : PROBLEM_TEXT.missingOutput)(
            issue.machine_id, issue.item_name, id => itemName(gameNames, id)),
        failure: validation.status === 'invalid' && checkStatus === 'invalid' && !validation.crashed
            ? { message: validation.message, diagnostics: validation.diagnostics }
            : error && errorRecovery?.sourceConfigKey === configKey ? { message: error } : undefined,
    }).map(issue => ({
        ...issue,
        text: nameIdsInText(gameNames, issue.text),
        lead: issue.lead === undefined ? undefined : nameIdsInText(gameNames, issue.lead),
    })), [config.setpoint, config.machines, config.chests, config.inserters, config.belts, config._ground_inserters, checkedCoverage, checkedPlan, chestIssues, machinesMax, fluidSetpoint, gameNames, validation, checkStatus, error, errorRecovery, configKey, outputGenerationIssues, repeatedCopiesText]);
    const problems = useMemo(() => validationIssues.filter(issue => issue.blocksGeneration), [validationIssues]);
    const invalid_rate = problems.some(problem => problem.fieldTarget?.kind === 'target-rate');
    // the inserters the engine's refusal names, live or from the last check: their rows are outlined while it stands
    const refusedInserterIds = useMemo(() => refusedInserterIdsOf(problems), [problems]);
    // the engine's refusal is for the build as the last check saw it: any change to the build takes it away
    const refused = isRefused(problems);

    // set while a check Generate started runs, which goes on to generate
    const [checkingFor, setCheckingFor] = useState<'generate' | null>(null);
    const [conversionPending, setConversionPending] = useState(false);
    const conversionTokenRef = useRef(0);
    const conversionPendingRef = useRef(false);
    const conversionRecheckRef = useRef<{
        token: number; owner: BuildMutationSnapshot; key: string; complete?: (suffix?: string) => void;
    } | null>(null);
    const retireConversion = useCallback(() => {
        conversionTokenRef.current++;
        conversionPendingRef.current = false;
        conversionRecheckRef.current = null;
        setConversionPending(false);
    }, []);
    useEffect(() => () => { conversionTokenRef.current++; }, []);
    // both buttons are off while a check or a generation runs
    const busy = isRunning || validation.status === 'running' || checkingFor !== null || conversionPending;
    // a check the swing plan's Exclude chips start shows on Check only, as one of its own
    const checking = conversionPending ? 'generate' : validation.status === 'running' ? (checkingFor ?? 'check-only') : null;
    const note = blankBuild ? barNoteOf({ problems, busy, checkStatus, blank: true, entryRoute: builtByHand ? 'manual' : 'routes' }) : null;
    // the one filled button of the bar and the card: Generate, or the Copy of the clocks it made
    const primaryAction = nextStepOf({
        problemCount: problems.length,
        // a generation, with the check Generate starts first; Check only alone leaves fresh clocks the next step
        isRunning: isRunning || checkingFor !== null,
        hasBlueprint: blueprintString !== null,
        stale: resultsAreStale,
        view,
        // Copy stays in the sticky toolbar on both Configure and Results.
        pageHasCopy: false,
    });
    // who started the running or last check, for the announcements: Generate leads on by itself
    const [checkedForGenerate, setCheckedForGenerate] = useState(false);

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
        if (diagramFullscreen) {
            pendingDiagramTarget.current = target;
            setDiagramFullscreen(false);
            return;
        }
        focusTargetOnPage(target);
    }, [cancelRestore, diagramFullscreen, focusTargetOnPage]);
    const fixOutputRoute = useCallback((machineId: number, item: ItemRef) => {
        if (!checkedCoverage?.refusal) {
            // The panel's output facts may settle before coverage. Resolve the
            // requested item against diagnostics already rendered on the page.
            if (navigateToOutputRouteRepair({ kind: 'missing_output_inserter', machine_id: machineId, item_name: item },
                validationIssues, chestIssues, config.inserters, setDiagramFullscreen, goToTarget)) return;
        }
        const connected = config.inserters.find(inserter => inserter.source.type === 'machine' && inserter.source.id === machineId);
        if (connected) {
            cancelRestore();
            setDiagramFullscreen(false);
            chooseSection('all');
            setView('configure');
            setInserterFocusRequest({ id: connected.id, filters: false });
            return;
        }
        goToTarget({ kind: 'add-inserter' });
    }, [checkedCoverage, validationIssues, chestIssues, config.inserters, cancelRestore, chooseSection, setDiagramFullscreen, setView, goToTarget]);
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
    const [focusRequest, setFocusRequest] = useState<{ target: FocusTarget } | null>(null);
    useEffect(() => {
        if (focusRequest) {
            if (!focusProblemTarget(focusRequest.target) && focusRequest.target.kind === 'validation-panel')
                focusProblemTarget({ kind: 'validation-error' });
        }
    }, [focusRequest]);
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
        const config = engineConfig;
        // a check whose worker crashed did not judge the build: Generate checks again instead of going to its error
        const lastCheckCrashed = validation.status === 'invalid' && validation.crashed === true;
        const decision = decideGenerate({ initialized: isInitialized, generating: isRunning || checkingFor !== null || conversionPendingRef.current, checkStatus, problems, lastCheckCrashed });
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
                    if (next === 'generate' && configKeyOf(config) === configKeyRef.current) {
                        start(config);
                    } else if (next === 'go-to-check-error') {
                        goToCheckError();
                    }
                });
                return;
        }
    }, [cancelRestore, engineConfig, isInitialized, isRunning, checkingFor, checkStatus, validation, problems, withdrawUndo, goToTarget, goToCheckError, validate, setCheckingFor]);

    // stops the generation, or the check Generate started (whose Generate then does not start)
    const handleCancel = useCallback(() => {
        retireConversion();
        cancel();
        setCheckingFor(null);
    }, [cancel, setCheckingFor, retireConversion]);

    // checks without moving the page: the result shows as the chip, the alert and the swing plan
    const handleCheckOnly = useCallback(() => {
        cancelRestore();
        const liveProblems = problems.filter(issue => issue.source !== 'engine');
        const decision = decideCheckOnly({ initialized: isInitialized, generating: isRunning || checkingFor !== null || conversionPendingRef.current, checkStatus, problems: liveProblems });
        if (startsRun(decision)) withdrawUndo();
        if (decision.kind === 'show-problems') {
            if (blankBuild) focusBarNote();
            else if (liveProblems[0]?.target) goToTarget(liveProblems[0].target);
        } else if (decision.kind === 'check') {
            setCheckedForGenerate(false);
            validate(engineConfig);
        }
    }, [cancelRestore, isInitialized, isRunning, checkingFor, checkStatus, problems, withdrawUndo, validate, engineConfig, blankBuild, goToTarget]);

    // excluding an ingredient from the LCM is done inside the validated plan, so it refreshes that plan itself
    const revalidateOnChangeRef = useRef(false);
    useEffect(() => {
        const conversion = conversionRecheckRef.current;
        if (conversion) {
            conversionRecheckRef.current = null;
            const current = captureBuildMutation();
            if (conversion.token !== conversionTokenRef.current || current.buildId !== conversion.owner.buildId
                || current.revision !== conversion.owner.revision || current.form !== conversion.owner.form
                || configKeyOf(engineConfig) !== conversion.key) return;
            setCheckedForGenerate(true); // D10 owns the single deferred announcement and focus.
            // The accepted action has disappeared; move focus only while this committed owner is current.
            cancelRestore();
            focusProblemTarget({ kind: 'target-rate' });
            // Internal Check intentionally retains whole-build Undo; it never starts Generate.
            void validate(formDataToConfig(current.form)).then(outcome => {
                const owner = captureBuildMutation();
                if (!mountedRef.current || conversion.token !== conversionTokenRef.current || outcome.kind === 'dropped'
                    || owner.buildId !== current.buildId || owner.revision !== current.revision || owner.form !== current.form) return;
                conversion.complete?.(outcome.kind === 'valid' ? 'Check passed.' : 'The check failed. Review the reason in Configure.');
                if (outcome.kind === 'invalid') goToCheckError();
            });
            return;
        }
        if (revalidateOnChangeRef.current) {
            revalidateOnChangeRef.current = false;
            validate(engineConfig);
        }
    }, [cancelRestore, engineConfig, validate, captureBuildMutation, goToCheckError]);

    const handleGenerate = useCallback(() => runChecked((config) => {
        runSimulation(config, runStreamLogs);
        // progress and the clocks arrive there
        setView('results');
    }), [runChecked, runSimulation, runStreamLogs, setView]);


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
    const replacedKeyRef = useRef<string | null>(null);
    const offerUndoOfBuild = useCallback((message: string, options?: Parameters<typeof offerUndo>[1], sourceKey?: string) => {
        replacedKeyRef.current = sourceKey ?? configKeyRef.current;
        return offerUndo(message, options);
    }, [offerUndo]);
    const offerUndoOfReplace = useCallback((message: string) => offerUndoOfBuild(message), [offerUndoOfBuild]);

    const drillConfigs = useMemo(() => config.drills?.configs ?? [], [config.drills]);
    // the build as the install dialog draws it, a small picture beside each row of its wiring reference
    const installBuild = useMemo(() => ({ machines: config.machines, drills: drillConfigs, inserters: config.inserters, belts: config.belts, chests: config.chests }),
        [config.machines, drillConfigs, config.inserters, config.belts, config.chests]);
    const openDiagramFullscreen = useCallback(() => setDiagramFullscreen(true), []);

    // The edit dialog of an entity, which the diagrams and the Layout view open
    const entityDialogProps = {
        machines: config.machines,
        inserters: config.inserters,
        belts: config.belts,
        chests: config.chests,
        drills: drillConfigs,
        outputTransfers,
        outputGenerationIssues,
        outputTransfersLoading,
        onFixOutput: fixOutputRoute,
        onEditInserter: editOutputInserter,
        recipeNames,
        itemNames: itemNamesComposite,
        minedItemNames,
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
        laneFactsOf: (draft: BeltFormData) => draftLaneFactsOf(draft, config.belts, laneRoles, config.overrides),
        copies: config.setpoint.copies,
    };
    // Shared by the inline and fullscreen diagrams
    const flowDiagramProps = {
        selection: buildContext.entity,
        onSelectionChange: (selection: Parameters<typeof selectBuildEntity>[1]) => patchContext({ entity: selectBuildEntity(config, selection), entityConfigKey: contextFormKey }),
        detailedMode: buildContext.diagramDetailed,
        onDetailedModeChange: (diagramDetailed: boolean) => patchContext({ diagramDetailed }),
        ...entityDialogProps,
        onAddMachine: addMachine,
        onAddInserter: addInserter,
        onAddBelt: addBelt,
        onAddChest: addChest,
        onAddDrill: addDrill,
    };
    const handleExcludeChange = useCallback((items: ItemRef[]) => {
        // an out-of-date plan numbers the inserters as they were, which a delete or reorder has since moved
        if (validation.status === 'valid' && checkStatus === 'valid') {
            revalidateOnChangeRef.current = true;
            setCheckedForGenerate(false);
            updateIgnoredIngredients(items, validation.validation.transfer_plan);
        }
    }, [validation, checkStatus, updateIgnoredIngredients]);

    const handleImportConfig = useCallback((imported: Config, prototypeSource?: 'sample') => {
        importConfig(imported, prototypeSource);
    }, [importConfig]);

    // Import, a Paste that replaced something, and Reset land on Configure, where the build's problems are shown. The
    // clocks are set aside for the Undo offered just before, if any
    const clearForBuildChange = useCallback(() => {
        cancelRestore();
        retireConversion();
        replacementRevisionRef.current++;
        const formKey = replacedKeyRef.current ?? undefined;
        replacedKeyRef.current = null;
        clearResults({ formKey });
        setReplacedCount((count) => count + 1);
    }, [cancelRestore, clearResults, retireConversion]);
    const handleBuildReplaced = useCallback(() => {
        resetForReplacement();
        clearForBuildChange();
    }, [resetForReplacement, clearForBuildChange]);

    // A conversion capability belongs to the complete current input, including generation-only settings.
    const checkRecovery = validation.status === 'invalid' && checkStatus === 'invalid' && !validation.crashed
        && validation.recovery?.sourceConfigKey === configKey ? validation.recovery : undefined;
    const generationRecovery = errorRecovery?.sourceConfigKey === configKey ? errorRecovery : undefined;
    const conversionRecovery = checkRecovery ?? generationRecovery ?? repeatedCopies;
    // only a build that cannot be clocked as it is has the conversion as its next step: one of copies is clocked as given
    const conversionIsNextStep = view === 'configure' && !busy && (checkRecovery ?? generationRecovery)?.conversion.kind === 'available'
        && !(validation.status === 'invalid' && validation.crashed === true);
    const handleConvertRepeatedUnit = useCallback(async () => {
        if (!isInitialized || busy || conversionPendingRef.current || conversionRecovery?.conversion.kind !== 'available'
            || document.querySelector('[data-edits-build]')) return;
        const snapshot = captureBuildMutation();
        const capturedConfig = formDataToConfig(snapshot.form), oldKey = configKeyOf(capturedConfig);
        if (oldKey !== conversionRecovery.sourceConfigKey) return;
        const token = ++conversionTokenRef.current;
        conversionPendingRef.current = true;
        setConversionPending(true);
        try {
            const checked = await askEngine({ kind: 'repeated-unit-conversion', config: capturedConfig });
            if (!mountedRef.current || token !== conversionTokenRef.current) return;
            const current = captureBuildMutation();
            if (current.buildId !== snapshot.buildId || current.revision !== snapshot.revision || current.form !== snapshot.form
                || document.querySelector('[data-edits-build]')) return;
            if (checked.kind === 'unavailable') {
                notify({ severity: 'warning', text: checked.stage === 'check'
                    ? `One complete copy was identified, but its check failed: ${checked.reason.message} Your build has not changed.`
                    : `${checked.reason.message} Your build has not changed. Select one complete copy in Factorio and paste it again. Keep Items per Second as the total rate.` });
                return;
            }
            if (checked.plan.sourceConfigKey !== oldKey) throw new Error('The conversion answer does not match this build.');
            const next = applyRepeatedUnitConversion(snapshot.form, checked.plan);
            if (!next) throw new Error('The conversion answer could not be applied completely.');
            let complete: ((suffix?: string) => void) | undefined;
            const committed = commitBuildReplacement(snapshot, next, () => {
                complete = offerUndoOfBuild(`Using one complete modeled copy with ${checked.plan.copies} copies. Items per Second is still the total.`,
                    { deferAnnouncement: true, snapshot: snapshot.form }, oldKey);
            });
            if (!committed) return;
            handleBuildReplaced();
            const committedToken = conversionTokenRef.current;
            conversionRecheckRef.current = { token: committedToken, owner: captureBuildMutation(), key: configKeyOf(formDataToConfig(next)), complete };
        } catch (failure) {
            const current = captureBuildMutation();
            if (mountedRef.current && token === conversionTokenRef.current && current.buildId === snapshot.buildId
                && current.revision === snapshot.revision && current.form === snapshot.form) {
                notify({ severity: 'error', text: `Could not check the conversion: ${failure instanceof Error ? failure.message : 'The engine did not answer.'} Your build has not changed. Try again, or select one complete copy in Factorio and paste it again. Keep Items per Second as the total rate.` });
            }
        } finally {
            if (mountedRef.current && token === conversionTokenRef.current) {
                conversionPendingRef.current = false;
                setConversionPending(false);
            }
        }
    }, [isInitialized, busy, conversionRecovery, captureBuildMutation, commitBuildReplacement, offerUndoOfBuild, handleBuildReplaced, notify]);
    // the same for a switch to another build, which says `message` once it is known whether its clocks come back
    const handleBuildSwitched = useCallback((message: string | ((restored: boolean) => void)) => {
        switchMessageRef.current = message;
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
    const currentTitle = titleOf(library.currentId);
    const switcherBuilds = useMemo(() => [...library.builds]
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
    const switcherRef = useRef<HTMLButtonElement>(null);
    const focusSwitcher = useCallback(() => switcherRef.current?.focus(), []);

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
    const automaticName = library.currentMeta.item === null ? UNTITLED_BUILD : itemTitle(library.currentMeta.item, itemLabel);
    const handleRenameSave = useCallback((text: string) => {
        const typed = cleanName(text);
        const name = typed === automaticName ? null : typed;
        const id = library.currentId;
        library.renameBuild(name);
        closeRename();
        const renamed = renameBuild({ version: 1, builds: [library.currentMeta] }, id, name).builds[0];
        announce(renamedAnnouncement(titleOf(id, renamed)));
    }, [library, automaticName, closeRename, announce, titleOf]);
    // Delete offers Undo, which brings the build back and opens it
    const handleDeleteBuild = useCallback(async () => {
        retireConversion();
        saveDeparture();
        cancelRestore();
        const deleted = library.currentMeta;
        // Only offer Undo and clear this build's results if the checked deletion is still current.
        let deleting: ReturnType<typeof library.deleteBuild> | null = null;
        deleting = library.deleteBuild(() => {
            offerUndoOfBuild(deletedBuildMessage(currentTitle), {
                revert: (form) => {
                    void deleting?.then(result => {
                        if (result) library.restore({ meta: deleted, form, removeId: result.madeId ?? undefined });
                    });
                },
            });
            forgetBuild(deleted.id);
            clearForBuildChange();
        });
        await deleting;
    }, [retireConversion, saveDeparture, cancelRestore, forgetBuild, library, currentTitle, offerUndoOfBuild, clearForBuildChange]);

    // another tab saved this build: one warning per episode, whose action loads that tab's version (with Undo)
    const conflictStatus = library.conflict.status;
    const { loadOtherTabVersion, closeConflict } = library;
    const conflictMessageRef = useRef<number | null>(null);
    useEffect(() => {
        if (conflictStatus === 'raised' && conflictMessageRef.current === null) {
            conflictMessageRef.current = notify({
                severity: 'warning',
                durationMs: null,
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
        } else if (conflictStatus === 'none' && conflictMessageRef.current !== null) {
            // ended here (an edit, another build): the warning goes, as its action would now throw that away
            dismiss(conflictMessageRef.current);
            conflictMessageRef.current = null;
        }
    }, [conflictStatus, notify, dismiss, loadOtherTabVersion, closeConflict, offerUndoOfBuild, handleBuildReplaced, focusSwitcher]);

    // a share link: asked first, then added as a new build (or in the place of an empty one), with Undo
    const shared = useSharedBuildLink(isInitialized);
    // kept while the dialog closes, so its text does not go blank
    const [sharedShown, setSharedShown] = useState<SharedBuild | null>(null);
    if (shared.pending !== null && shared.pending !== sharedShown) {
        setSharedShown(shared.pending);
    }
    const sharedReplacesBlank = blankBuild && library.currentMeta.name === null;
    const sharedTitle = (build: SharedBuild) => build.name
        ?? (build.config.setpoint.item === null ? UNTITLED_BUILD : itemTitle(build.config.setpoint.item, itemLabel));
    const handleOpenShared = useCallback(() => {
        const build = shared.accept();
        if (!build) return;
        saveDeparture();
        const previous = library.currentMeta;
        const replaceId = sharedReplacesBlank ? previous.id : undefined;
        const title = build.name
            ?? (build.config.setpoint.item === null ? UNTITLED_BUILD : itemTitle(build.config.setpoint.item, itemLabel));
        // the build the link added, which its Undo takes out again (none when it took the empty build's place)
        const added: { id?: string } = {};
        const complete = offerUndoOfBuild(sharedOpenedMessage(title), {
            deferAnnouncement: true,
            revert: (form) => library.restore({ meta: previous, form, removeId: replaceId === undefined ? added.id : undefined }),
        });
        added.id = library.addBuild(configToFormData(build.config), build.name, { replaceId }).id;
        forgetBuild(added.id);
        handleBuildSwitched((back) => complete?.(back ? ANNOUNCEMENTS.itsClocksBack : undefined));
    }, [saveDeparture, forgetBuild, shared, library, sharedReplacesBlank, itemLabel, offerUndoOfBuild, handleBuildSwitched]);

    // Generate with the slower searches, checked first as Generate is: for this run only, or, kept on, by turning the
    // switch on in the form (one the check does not read, so it stays current)
    const handleSearchDeeper = useCallback((keepOn: boolean) => runChecked((config) => {
        if (keepOn) {
            // the form's key once the switch is on, so the results are not taken for out of date
            const kept = withDeeperSearch(config);
            updateOverrides('search_for_fewer_wake_ups', true);
            runSimulation(kept, runStreamLogs);
        } else {
            runSimulation(config, runStreamLogs, true);
        }
        setView('results');
    }), [runChecked, updateOverrides, runSimulation, runStreamLogs, setView]);

    const targetRate = typeof config.setpoint.items_per_second === 'number'
        ? formatNumberText(config.setpoint.items_per_second)
        : rateText(config.setpoint.items_per_second);
    const setpointSummary = config.setpoint.item ? <>
        <ItemIcon item={config.setpoint.item} size={16} alt="" titled />
        <Box component="span" sx={VISUALLY_HIDDEN}>{itemName(gameNames, config.setpoint.item)} </Box>
        <Typography component="span" sx={{ fontSize: 12.5, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: 'var(--studio-title)' }}>
            {targetRate}{fluidSetpoint ? ' fluid/s' : '/s'}
        </Typography>
        <Typography component="span" sx={{ fontSize: 12, color: 'var(--studio-quiet)' }}>
            · {config.setpoint.copies} {config.setpoint.copies === 1 ? 'copy' : 'copies'}
        </Typography>
    </> : null;

    return (
        <BuildSectionsContext value={sectionContext}>
        <PageProviders gameNames={gameNames} searchOnlyRecipes={searchOnlyRecipes} noQualityRecipes={noQualityRecipes} craftingMachines={craftingMachines} ruleTiming={ruleTiming}>
            <LiveBuildCoverage key={outputLinesKey} config={engineConfig} ready={isInitialized} onCoverage={onCoverage} />
            <CssBaseline />
            <Box sx={{ display: 'flex', flexDirection: 'column', minHeight: '100vh', '--footer-height': { xs: '56px', sm: '30px' } }}>
                <PreviewBanner />
                <AppBar position="sticky" ref={headerRef}>
                    {isInitialized && (
                        <ConfigImportExport
                            currentForm={config}
                            ref={buildEntryRef}
                            config={exportableConfig}
                            target={config.setpoint}
                            onImport={handleImportConfig}
                            onApplyPaste={setConfig}
                            onReset={handleReset}
                            onBuildReplaced={handleBuildReplaced}
                            onUndoable={offerUndoOfReplace}
                            onShowIntro={showIntro}
                            pasteIsNextStep={blankBuild && !introVisible}
                            buildName={library.currentMeta.name}
                            buildTitle={currentTitle}
                            toolsMenuItems={toolsMenuItems}
                            onInstall={blueprintString ? () => setInstallOpen(true) : undefined}
                            onCheckOnly={handleCheckOnly}
                            checkDisabled={busy || invalid_rate}
                            onOpenResearchProfiles={() => setResearchProfilesOpen(true)}
                            itemNames={itemNamesComposite}
                            minedItemNames={minedItemNames}
                            renderControls={(paste, menu) => (
                                <WorkflowBar
                                    entryAction={paste}
                                    menu={menu}
                                    setpointSummary={setpointSummary}
                                    hideStartNote={introVisible}
                                    identity={
                                        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, alignItems: 'center', minWidth: 0 }}>
                                            <Typography variant="subtitle1" component="h1" sx={{ minWidth: 0, fontWeight: 600 }}>
                                                Clock Generator
                                            </Typography>
                                            <BuildSwitcher
                                                ref={switcherRef}
                                                builds={switcherBuilds}
                                                currentId={library.currentId}
                                                currentTitle={currentTitle}
                                                onOpen={handleOpenBuild}
                                                onNew={handleNewBuild}
                                                onDuplicate={handleDuplicateBuild}
                                                onRename={handleRenameBuild}
                                                onDelete={handleDeleteBuild}
                                                onDownloadRefused={handleDownloadRefused}
                                                onRemoveRefused={library.removeRefused}
                                                readOnly={!library.writable}
                                            />
                                        </Box>
                                    }
                                    view={view}
                                    onViewChange={setView}
                                    isLoading={isRunning}
                                    generationFailed={error !== null}
                                    progressStore={progressStore}
                                    onGenerate={handleGenerate}
                                    onCheckOnly={handleCheckOnly}
                                    primaryAction={conversionIsNextStep ? null : primaryAction}
                                    invalid_rate={invalid_rate}
                                    busy={busy}
                                    checking={checking}
                                    checkStatus={checkStatus}
                                    checkedForGenerate={checkedForGenerate}
                                    chip={checkChipOf({ checkStatus, clocksAreForThisBuild: generatedFor !== null && !resultsAreStale })}
                                    blueprintString={workflowBlueprint}
                                    copyDisabled={showDisabledBest}
                                    selectedLabel={selectedName}
                                    selectedLine={selectedClock ? familyCopyOf(selectedClock)?.line ?? null : null}
                                    selectedId={selectedClock?.id ?? null}
                                    selectionQuiet={false}
                                    rateWarning={copyBestSeparately ? bestRateWarning : rateWarning}
                                    copyLabel={copyBestSeparately || showDisabledBest ? copyBlueprintLabelOf(bestClock, resultsAreStale, true) : copyLabel}
                                    staleFor={staleFor}
                                    copied={workflowCopy.copied || !copyBestSeparately && bestCopy.copied}
                                    onCopy={() => { cancelRestore(); workflowCopy.request(); }}
                                    problems={problems}
                                    refused={refused}
                                    note={note}
                                    startHere={blankBuild && problems.length > 0}
                                    onGoToProblem={handleGoToProblem}
                                    running={isRunning || checkingFor !== null || conversionPending}
                                    onCancel={handleCancel}
                                    lastStop={lastStop}
                                    restoredId={restoredId}
                                    pickGone={pickGone?.label ?? null}
                                />
                            )}
                        />
                    )}
                    {!isInitialized && <Box sx={{ px: 2, py: 1, display: 'flex', alignItems: 'center', gap: 1 }}>
                        <Typography component="h1" variant="subtitle1">Clock Generator</Typography>
                    </Box>}
                    {/* outside the condition: a message can come before the workflow bar is there */}
                    <MessageSlot active={!diagramFullscreen} />
                </AppBar>

                <Container component="main" maxWidth={view === 'results' || showConfigureSideLayout ? false : 'xl'} sx={view === 'results' ? { py: 0.75, px: { xs: 1, sm: 1.25 }, flexGrow: 1 } : { py: 1, px: { xs: 1, sm: 1.25 }, flexGrow: 1 }}>
                    {startupError ? (
                        <Alert severity="error" sx={{ mb: 2 }}>
                            The page could not start: {startupError}. Reload the page to try again.
                        </Alert>
                    ) : !isInitialized ? (
                        <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', py: 8 }}>
                            <CircularProgress aria-label={PROGRESS_NAMES.loadingData} />
                            <Typography sx={{ ml: 2 }}>Loading Factorio data...</Typography>
                        </Box>
                    ) : (
                        <>
                        {/* both views stay mounted so switching keeps what was expanded, filtered or scrolled */}
                        <Box data-build-view="configure" data-build-anchor="configure" sx={{ display: view === 'configure' ? 'block' : 'none' }}>
                            {loadNotice && (
                                <Alert severity="warning" sx={{ mb: 2 }} onClose={dismissLoadNotice}>
                                    {loadNotice}
                                </Alert>
                            )}
                            {config.fluid_topology !== undefined && engineConfig.fluid_topology === undefined && (
                                <Alert severity="warning" sx={{ mb: 2 }}>
                                    Dropped the imported fluid connections and storage because the machines changed.
                                </Alert>
                            )}
                            {error && !generationRecovery && (
                                <Alert severity="error" sx={{ mb: 2 }}>
                                    {error}
                                </Alert>
                            )}
                            <CheckErrorAlert message={validation.status === 'invalid' && checkStatus === 'invalid' && validation.crashed ? validation.message : null} crashed internal={validation.status === 'invalid' ? validation.internal : undefined} />

                            {introVisible && (
                                <IntroCard
                                    onPaste={() => buildEntryRef.current?.pasteFromFactorio()}
                                    onTryExample={() => buildEntryRef.current?.openExamples()}
                                    onBuildByHand={handleBuildByHand}
                                    onDismiss={dismissIntro}
                                />
                            )}

                            <Box sx={{
                                display: showConfigureSideLayout ? 'grid' : 'block',
                                gridTemplateColumns: showConfigureSideLayout ? 'minmax(0, 1fr) clamp(340px, 31vw, 520px)' : undefined,
                                gap: showConfigureSideLayout ? 1.25 : undefined,
                                alignItems: 'start',
                            }}>
                            <Box sx={{ minWidth: 0 }}>
                            <SetpointForm key={library.currentId}
                                item={config.setpoint.item}
                                itemsPerSecond={config.setpoint.items_per_second}
                                copies={config.setpoint.copies}
                                counts={targetCounts}
                                machinesMax={machinesMax}
                                itemNames={itemNamesComposite}
                                madeItems={eligibleOutputs}
                                usedItems={destroyedItemNames}
                                fluid={fluidSetpoint}
                                reason={setpointReason}
                                modeledFluid={modeledFluidProducts(engineConfig.fluid_topology).some(fluid => sameItem(fluid, engineConfig.setpoint.item))}
                                onItemChange={(item) => updateSetpoint('item', item)}
                                onItemsPerSecondChange={(value) => updateSetpoint('items_per_second', value)}
                                onCountsChange={(counts) => {
                                    updateSetpoint('counts', counts === 'made' ? undefined : counts);
                                    // an item destroyed is never a fluid: the field asks for an item again
                                    if (counts === 'destroyed' && config.setpoint.item !== null && FLUIDS.has(config.setpoint.item.name)) updateSetpoint('item', null);
                                }}
                                onCopiesChange={(value) => updateSetpoint('copies', value)}
                                copyOffset={config.setpoint.copy_offset}
                                showCopyOffset={asksCopyOffset(config.setpoint)}
                                onCopyOffsetChange={(value) => updateSetpoint('copy_offset', value)}
                                copyOffsetNote={checkedCoverage?.dropRoom}
                                researchSlot={<>
                                    <PickupGeometrySummary compact build={config} onEdit={reviewPickup} busy={busy}
                                        backedUp={inputEnds === null ? null : inputEnds.infinite + inputEnds.unknown === 0 && inputEnds.dead_end > 0} />
                                    <BuildResearchLine form={config} onApply={applyResearchProfile} compact />
                                </>}
                            />

                            <BuildPanel view={configView} onViewChange={setConfigView}
                                section={section} onSectionChange={chooseSection} docked={showConfigureSideLayout}
                                counts={{ machines: config.machines.length, storage: config.belts.length + config.chests.length,
                                    inserters: config.inserters.length, drills: drillConfigs.length }}>
                                {!(introVisible && blankBuild) && <BuildValidationPanel issues={validationIssues} machines={config.machines} belts={config.belts} chests={config.chests} inserters={config.inserters} outputTransfers={outputTransfers}
                                    onApplyFix={handleInserterFix} fixUnavailable={fixUnavailable} onSwitchType={undoable.switchChestType} onEnableRemoval={undoable.enableChestRemoval}
                                    onReview={goToTarget} onReviewInserter={editOutputInserter} recovery={conversionRecovery} conversionPending={conversionPending} onConvert={handleConvertRepeatedUnit} counts={targetCounts} />}
                                {/* in the order a row's sources are made in: an inserter's machines, belts and chests are above it */}
                                {configView === 'list' ? (
                                    <>
                                        <Box data-section="machines" hidden={section !== 'all' && section !== 'machines'}>
                                        <MachinesForm
                                            engineConfig={engineConfig}
                                            machines={config.machines}
                                            belts={config.belts}
                                            chests={config.chests}
                                            inserters={config.inserters}
                                            drills={drillConfigs}
                                            getRecipeInfo={getRecipeInfo}
                                            outputTransfers={outputTransfers}
                                            outputGenerationIssues={outputGenerationIssues}
                                            outputTransfersLoading={outputTransfersLoading}
                                            onFixOutput={fixOutputRoute}
                                            onEditInserter={editOutputInserter}
                                            recipeNames={recipeNames}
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
                                                geometryBeltIds={config.belts.filter(belt => hasImportedBeltDrops(config.inserters, belt.id)).map(belt => belt.id)}
                                                belts={config.belts}
                                                itemNames={itemNamesComposite}
                                                onAdd={addBelt}
                                                onUpdate={updateBelt}
                                                onRemove={undoable.removeBelt}
                                                onReorder={undoable.reorderBelts}
                                                onDuplicate={duplicate.belts}
                                                laneFacts={laneFacts}
                                                copies={config.setpoint.copies}
                                                outputBelt={config.output_belt}
                                            />
                                            <ChestsForm
                                                chests={config.chests}
                                                itemNames={itemNamesComposite}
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
                                            key={library.currentId}
                                            focusRequest={inserterFocusRequest}
                                            onFocusHandled={finishInserterFocus}
                                            refusedIds={refusedInserterIds}
                                            inserters={config.inserters}
                                            machines={config.machines}
                                            belts={config.belts}
                                            chests={config.chests}
                                            drills={drillConfigs}
                                            itemNames={itemNamesComposite}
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
                                        drills={drillConfigs}
                                        groundInserters={config._ground_inserters}
                                        orbits={regionOrbits}
                                        selection={flowDiagramProps.selection}
                                        onSelectionChange={flowDiagramProps.onSelectionChange}
                                        install={staleFor === null ? selectedClock?.install ?? null : null}
                                        edit={entityDialogProps}
                                    />
                                ) : (
                                    <Box sx={{ mb: 3 }}>
                                        <ConfigFlowDiagram
                                            key={`${library.currentId}:${replacedCount}`}
                                            {...flowDiagramProps}
                                            onRequestFullscreen={openDiagramFullscreen}
                                        />
                                    </Box>
                                )}

                                {/* outside the toggle: the diagram does not show the drills' settings */}
                                <Box data-section="drills" hidden={configView === 'list' && section !== 'all' && section !== 'machines'}>
                                <DrillsForm
                                    drills={drillConfigs}
                                    minedItemNames={minedItemNames}
                                    machines={config.machines}
                                    belts={config.belts}
                                    chests={config.chests}
                                    inserters={config.inserters}
                                    getRecipeInfo={getRecipeInfo}
                                    outputTransfers={outputTransfers}
                                    outputTransfersLoading={outputTransfersLoading}
                                    onAdd={addDrill}
                                    onUpdate={updateDrill}
                                    onRemove={undoable.removeDrill}
                                    onReorder={undoable.reorderDrills}
                                    onDuplicate={duplicate.drills}
                                />
                                </Box>
                            </BuildPanel>

                            <Box data-build-anchor="advanced" hidden={!showAdvanced}
                                sx={{ mt: 0.75, scrollMarginTop: 64 }}>
                                <OverridesForm
                                    importedChecks={config.overrides}
                                    lcm={config.overrides?.lcm}
                                    terminalSwingCount={config.overrides?.terminal_swing_count}
                                    counts={targetCounts}
                                    searchForFewerWakeUps={config.overrides?.search_for_fewer_wake_ups}
                                    judgedStart={config.overrides?.judged_start}
                                    onUpdate={updateOverrides}
                                    expanded={advancedOpen || section === 'advanced'}
                                    onExpandedChange={open => {
                                        setAdvancedOpen(open);
                                        if (!open && section === 'advanced') chooseSection('machines');
                                    }}
                                    setCount={advancedSetCount(config.overrides)}
                                    planSlot={(
                                        <CheckPlanSection
                                            validation={validation}
                                            checkStatus={checkStatus}
                                            busy={busy}
                                            onCheckOnly={handleCheckOnly}
                                            note={note}
                                            excludedIngredients={config.overrides?.ignored_lcm_ingredients ?? []}
                                            onExcludeChange={handleExcludeChange}
                                        />
                                    )}
                                />
                            </Box>
                            </Box>

                            {showConfigureSideLayout && (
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
                                        drills={drillConfigs}
                                        groundInserters={config._ground_inserters}
                                        orbits={regionOrbits}
                                        selection={flowDiagramProps.selection}
                                        onSelectionChange={flowDiagramProps.onSelectionChange}
                                        install={staleFor === null ? selectedClock?.install ?? null : null}
                                        edit={entityDialogProps}
                                        zoomSlot={layoutZoomSlot}
                                        height={500}
                                    />
                                </Paper>
                            )}
                            </Box>

                        </Box>

                        <Box data-build-view="results" data-build-anchor="results" sx={{ display: view === 'results' ? 'block' : 'none' }}>
                            <ResultsWorkspace key={library.currentId}
                                installOpen={installOpen}
                                installBuild={installBuild}
                                installOrbits={regionOrbits}
                                onInstallClose={() => setInstallOpen(false)}
                                onInstall={() => setInstallOpen(true)}
                                copyLabel={copyLabel}
                                generatedFor={generatedFor}
                                runStats={runStats}
                                generationAssumptions={generationAssumptions}
                                isRunning={isRunning}
                                error={error}
                                alternatives={alternatives}
                                selectedIndex={selectedAlternativeIndex}
                                onSelect={selectAlternative}
                                recommendedIndex={recommendedIndex}
                                pending={pendingAlternatives}
                                findPreviews={findPreviews}
                                skippedSearches={skippedSearches}
                                searchedDeeper={searchedDeeper}
                                keptOn={config.overrides?.search_for_fewer_wake_ups === true}
                                canSearchDeeper={!busy}
                                searchDeeperBlockedBy={note}
                                onSearchDeeper={handleSearchDeeper}
                                blueprintString={blueprintString}
                                fuelView={fuelView}
                                shiftOptions={shiftOptions}
                                swingBackoffReport={swingBackoffReport}
                                onReviewInserter={editOutputInserter}
                                developerTools={developerTools}
                                logs={logs}
                                streamLogs={streamLogs}
                                onStreamLogsChange={setStreamLogs}
                                onClearLogs={clearLogs}
                                staleFor={staleFor}
                                changes={staleChanges}
                                onGenerate={handleGenerate}
                                canGenerate={!busy && !invalid_rate}
                                stoppedEarly={stoppedEarly}
                                pickGone={pickGone}
                                copied={copy.copied || !copyBestSeparately && bestCopy.copied}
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
                        sx={{ color: 'var(--studio-pulse)' }}>v{__APP_VERSION__} · Changelog</Button>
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

            <ChangelogDialog open={changelogOpen} onClose={() => setChangelogOpen(false)} />
            <RenameBuildDialog
                key={renaming.key}
                open={renaming.open}
                initialName={library.currentMeta.name ?? automaticName}
                onSave={handleRenameSave}
                onClose={closeRename}
                onExited={focusSwitcher}
            />
            <OpenSharedBuildDialog
                open={shared.pending !== null}
                title={sharedShown ? sharedTitle(sharedShown) : ''}
                summary={sharedShown ? sharedBuildSummary(sharedShown.config, itemLabel, { withItem: sharedShown.name !== null }) : ''}
                placeNote={sharedPlaceNote(sharedReplacesBlank, currentTitle)}
                onOpen={handleOpenShared}
                onCancel={shared.cancel}
                onExited={focusSwitcher}
            />
            <RefusedConfigDialog kind={shared.refused} onPaste={() => buildEntryRef.current?.pasteFromFactorio()} onClose={shared.closeRefused} />
            <TermsPopover anchorEl={termsAnchor} onClose={() => setTermsAnchor(null)} />

            {/* Fullscreen diagram dialog */}
            <Dialog
                fullScreen
                aria-labelledby="diagram-fullscreen-title"
                open={diagramFullscreen}
                onClose={() => setDiagramFullscreen(false)}
                slotProps={{ transition: {
                    onEnter: () => {
                        pendingDiagramTarget.current = null;
                        if (diagramTargetFrame.current !== null) cancelAnimationFrame(diagramTargetFrame.current);
                        diagramTargetFrame.current = null;
                    },
                    onExited: () => {
                        const target = pendingDiagramTarget.current;
                        pendingDiagramTarget.current = null;
                        // Transition callbacks run inside React's commit; navigation
                        // must wait until that commit and modal cleanup have finished.
                        if (target) diagramTargetFrame.current = requestAnimationFrame(() => {
                            diagramTargetFrame.current = null;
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
                        <MessageSlot active={diagramFullscreen} inBar />
                        <IconButton onClick={() => setDiagramFullscreen(false)} size="small" aria-label="Exit fullscreen">
                            <FullscreenExit />
                        </IconButton>
                    </Box>
                    <Box sx={{ px: 2, pt: 1, flexShrink: 0 }}>
                        <BuildValidationPanel issues={validationIssues} machines={config.machines} belts={config.belts} chests={config.chests} inserters={config.inserters} outputTransfers={outputTransfers}
                            onApplyFix={handleInserterFix} fixUnavailable={fixUnavailable} onSwitchType={undoable.switchChestType} onEnableRemoval={undoable.enableChestRemoval}
                            onReview={target => { setDiagramFullscreen(false); goToTarget(target); }} onReviewInserter={editOutputInserter} recovery={conversionRecovery} conversionPending={conversionPending} onConvert={handleConvertRepeatedUnit} counts={targetCounts} focusTargets={false} />
                    </Box>
                    <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                        <ConfigFlowDiagram
                            {...flowDiagramProps}
                            height="100%"
                        />
                    </Box>
                </Box>
            </Dialog>

            {staleFor && (
                <StaleCopyDialog
                    open={staleCopy.confirmingStale}
                    generatedFor={staleFor}
                    changes={staleChanges}
                    onCancel={staleCopy.cancel}
                    onConfirm={staleCopy.confirm}
                />
            )}

            {manualCopy && <ManualBlueprintDialog failure={manualCopy} onClose={() => setManualCopy(null)} />}

            <ResearchProfilesDialog open={researchProfilesOpen} onClose={() => setResearchProfilesOpen(false)} recipeOptions={recipeNames} />

            <MessageHost />
        </PageProviders>
        </BuildSectionsContext>
    );
}

export default App;
