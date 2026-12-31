import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Config, LogMessage, FindPreviewEntry, FindWithdrawal } from 'clock-generator/browser';
import { CHECK_SELECTED_MAKER, DISPLACED_CLOCK_MAKER, isKnownRankingModel, NEIGHBOUR_CLOCKS_MAKER, ORDINARY_MODEL_VERSION, RANKING_MODEL, fillsAreObserved, inLastStep, TIGHTEN_SELECTED_MAKER, FindPreviewTracker, outputSwingLimitInsights, qualifiesAtOutputWait, type RankingModelId } from 'clock-generator/light';
import type { CraftingMachineData, FactorioLookups, ProofIdentity, RecipeLookup, WorkerRequest, WorkerResponse, RepeatedUnitsRecovery } from '@/worker/types';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { askEngine, createSimulationWorker, loadFactorioData } from '@/worker/engineClient';
import { generationCore } from '@/worker/coreClient';
import { newCoreTally } from '@/worker/coreTally';
import { runStatsOf } from '@/utils/nerdStats';
import { CHECK_TEXT, PendingChecks, type CheckOutcome } from '@/utils/checkThenGenerate';
import { ordinaryListing, pickOf, selectionAfterRun, type KeptPick } from '@/features/results/selection';
import { defaultSelectionIndexOf, displayedRecommendedIndexOf, pickRuleOf, recommendedIndexOf, restoredRecommendation, type OrdinaryRow } from '@/features/results';
import { planGenerationRun } from '@/utils/deeperSearch';
import type { KeptBuildPicture } from '@/utils/layoutBuildPicture';
import { NO_NAMES, pickerIds, type GameNames } from '@/utils/gameNames';
import { NO_CRAFTING_MACHINES } from '@/utils/machinePrototype';
import { fullClockName, pendingClockName } from '@/utils/strategyNames';
import { afterCancel, keyToShow, ordinaryResults, type ResultsStorage, type ResultsStore, type DroppedResults, type KeptResults, type RunStop, type ShownResults } from '@/features/results/storage/keptResults';
import { pendingStartupStep, startupFailureText } from '@/utils/startupSteps';
import { busyWorkersOf, crashOutcome, replaceWorkers } from '@/worker/pool';
import { withOtherClocksOf } from '@/utils/checkedLanes';
import { axiomDefaultOf, longerCheckOf, recordCrash, NOT_STARTED, emptyResults, endCore, generationRequest, rankedGeneration, reusePlan, skippedSearchesOf, visibleFindPreviews, withdrawFindPreviews, workerPoolSize } from './simulationWorkerState';
import type { DeeperSearchSource, FinishedProof, Generation, ResultsView, SimulatorStartup, UseSimulationWorkerResult, ValidationState } from './simulationWorkerState';
import { heldClockFromShown, heldConfigKey, type HeldClock } from './heldClock';
import { continueGeneration } from './simulationWorkerDispatch';
import { handleWorkerResponse, type ResponseDeps } from './replies/workerReplies';
import { createProgressStore } from './progress/generationProgress';

/** `without_last_step` leaves out the strategy that runs after all the others */
export function useSimulationWorker(storage: ResultsStorage, find = false, without_last_step = false): UseSimulationWorkerResult {
    const [is_initialized, setIsInitialized] = useState(false);
    // A ref, so that a read of the kept clocks that began before the workers were ready is not started again.
    const initialized_ref = useRef(false);
    const [startup, setStartup] = useState<SimulatorStartup>(NOT_STARTED);
    const [is_running, setIsRunning] = useState(false);
    const [progress_store] = useState(createProgressStore);
    const [recipe_names, setRecipeNames] = useState<string[]>([]);
    const [no_quality_recipes, setNoQualityRecipes] = useState<string[]>([]);
    const [search_only_recipes, setSearchOnlyRecipes] = useState<string[]>([]);
    const [item_names, setItemNames] = useState<string[]>([]);
    const [resource_names, setResourceNames] = useState<string[]>([]);
    const [game_names, setGameNames] = useState<GameNames>(NO_NAMES);
    const [crafting_machines, setCraftingMachines] = useState<CraftingMachineData>(NO_CRAFTING_MACHINES);
    const [item_stack_sizes, setItemStackSizes] = useState<Readonly<Record<string, number>>>({});
    const [recipe_variants, setRecipeVariants] = useState<FactorioLookups['recipeVariants'] | null>(null);
    const [logs, setLogs] = useState<LogMessage[]>([]);
    const [results_view, setResultsView] = useState(emptyResults);
    // Displayed ranking model is always Axiom on open/reopen and never persisted or passed to search.
    const [display_ranking_model, setDisplayRankingModel] = useState<RankingModelId>(RANKING_MODEL.short_name);
    const display_model_ref = useRef<RankingModelId>(RANKING_MODEL.short_name);
    const resetDisplayModel = useCallback(() => {
        display_model_ref.current = RANKING_MODEL.short_name;
        setDisplayRankingModel(RANKING_MODEL.short_name);
    }, []);
    // Worker messages and selection clicks can arrive before React renders the last publication.
    const results_view_ref = useRef(results_view);
    const updateResults = useCallback((patch: Partial<ResultsView>) => {
        const next = { ...results_view_ref.current, ...patch };
        results_view_ref.current = next;
        setResultsView(next);
    }, []);
    const {
        run_stats: current_run_stats, generation_assumptions, alternatives, selected_alternative_index, pending_alternatives, skipped_searches, not_made,
        searched_deeper, pick_rule, generated_for, stopped_early, pick_gone,
    } = results_view;
    const [last_stop, setLastStop] = useState<RunStop | null>(null);
    const [find_previews, setFindPreviews] = useState<FindPreviewEntry[]>([]);
    const [restored_id, setRestoredId] = useState(0);
    const [results_store_ready, setResultsStoreReady] = useState(false);
    // The explicit pick survives streaming updates; a new generation follows its recommendation again.
    const user_selection_ref = useRef<KeptPick>(null);
    const [error, setError] = useState<string | null>(null);
    const [error_recovery, setErrorRecovery] = useState<RepeatedUnitsRecovery | null>(null);
    const workers_ref = useRef<Worker[]>([]);
    // startup failures stay in their slots until an explicit Check only or Generate retries them
    const unusable_workers_ref = useRef(new Set<Worker>());
    const generation_ref = useRef<Generation | null>(null);
    const data_ref = useRef<string>('');
    const deeper_source_ref = useRef<DeeperSearchSource | undefined>(undefined);
    const held_clock_ref = useRef<HeldClock | undefined>(undefined);
    const run_id_ref = useRef(0);
    const proof_owners_ref = useRef(new WeakMap<ProofIdentity, Worker>());
    const finished_proof_ref = useRef<FinishedProof | null>(null);
    const [validation, setValidation] = useState<ValidationState>({ status: 'none' });
    // the check state as rendered, and as it was before the running check, which a Cancel puts back
    const validation_state_ref = useRef(validation);
    const validation_before_ref = useRef<ValidationState>({ status: 'none' });
    const [pending_checks] = useState(() => new PendingChecks<Worker>());
    // the complete (or stopped) results on screen with their pick; a run's clocks while it goes are not in it
    const shown_ref = useRef<ShownResults | null>(null);
    // the results set aside by the last Import, Paste or Reset, for its Undo
    const dropped_ref = useRef<DroppedResults | null>(null);
    const store_ref = useRef<ResultsStore | null>(null);
    // Only the current read may restore a clock. A new read, run, pick, clear or unmount retires it.
    const restore_token_ref = useRef<symbol | null>(null);
    const stop_id_ref = useRef(0);
    // starts a worker in place of one that is replaced; set once the handlers it needs exist
    const start_worker_ref = useRef<() => Worker>(() => {
        throw new Error('Not initialized');
    });

    useEffect(() => {
        validation_state_ref.current = validation;
    }, [validation]);

    useEffect(() => {
        let mounted = true;
        void storage.open().then(store => {
            if (!mounted) return;
            store_ref.current = store;
            setResultsStoreReady(true);
        });
        return () => {
            mounted = false;
            restore_token_ref.current = null;
        };
    }, [storage]);

    const terminateWorkers = useCallback(() => {
        pending_checks.dropAll();
        finished_proof_ref.current = null;
        const active = generation_ref.current;
        generation_ref.current = null;
        if (active) endCore(active, [], 'stopped');
        workers_ref.current.forEach(worker => worker.terminate());
        workers_ref.current = [];
        unusable_workers_ref.current.clear();
    }, [pending_checks]);

    useEffect(() => terminateWorkers, [terminateWorkers]);

    /**
     * Terminates `busy` and starts a worker in each of their places. A check still waiting for its answer on the first
     * worker is sent again to the one that takes its place (which holds it until it has loaded the data)
     */
    const replace = useCallback((busy: Worker[]) => {
        const before = workers_ref.current;
        workers_ref.current = replaceWorkers(before, busy, () => start_worker_ref.current());
        busy.forEach(worker => unusable_workers_ref.current.delete(worker));
        const resend = pending_checks.transfer(workers_ref.current[0]);
        if (resend) {
            resend.worker.postMessage({ type: 'validate', requestId: resend.request_id, config: resend.config } satisfies WorkerRequest);
        }
    }, [pending_checks]);

    const prepareWorkers = useCallback((needed: Worker[]) => {
        const proof_worker = finished_proof_ref.current?.worker;
        finished_proof_ref.current = null;
        // A proof runs synchronously on its worker. Queuing new work there would make it wait for the proof.
        replace(workers_ref.current.filter(worker => worker === proof_worker
            || (needed.includes(worker) && unusable_workers_ref.current.has(worker))));
    }, [replace]);

    /** What is on screen, kept for a Cancel and, by its key, for a reload of this tab */
    const setShown = useCallback((shown: ShownResults | null) => {
        shown_ref.current = shown;
        storage.writeShownMarker(shown?.results.generatedFor.key ?? null);
    }, [storage]);

    const publishAlternatives = useCallback((generation: Generation, use_merged_windows = false) => {
        // every other clock is complete when the strategy that runs last starts, so its merged windows do not wait for that strategy
        const others_are_complete = generation.search !== undefined && inLastStep(generation.search);
        const combined = rankedGeneration(generation, use_merged_windows || others_are_complete);
        const insight = generation.output_swing_report === undefined ? [] : outputSwingLimitInsights(generation.output_swing_report);
        const wait = generation.output_swing_report?.wait;
        // Apply effective output wait (report if present, else active pass wait before report) directly to display rows so it travels through cloned and reduced saves.
        const effective_wait = generation.output_swing_report === undefined ? generation.context?.output_swing_pass?.wait : wait;
        const run_stats = runStatsOf(generation.core, performance.now());
        const alternatives = combined.alternatives.map((clock, index) => {
            const { outputSwingQualified: _stale_qualified, ...base_clock } = clock;
            void _stale_qualified;
            return {
                ...base_clock,
                ...(typeof effective_wait === 'number' && { outputSwingQualified: qualifiesAtOutputWait(clock, effective_wait) }),
                ...(index === combined.selected_index && insight.length > 0 && { insights: [...clock.insights, ...insight] }),
            };
        });
        const raw = withOtherClocksOf(alternatives, combined.selected_index);
        const preferred = combined.preferred;
        const listed = raw.map((clock, index) => {
            const occurrence = combined.occurrences[index];
            const ordinary: OrdinaryRow = {
                occurrence, rank: combined.ranks[index], recommended: index === preferred,
                recommendation: index === combined.recommendation, ranking_model: combined.ranking_model,
            };
            // Preserve the worker's output_binding and never relabel a foreign row.
            return { ...(ordinaryListing(clock) && { planner: 'ordinary' as const }), ...clock, occurrence, ordinary, longer_check: longerCheckOf(clock, generation.search?.checks) };
        });
        generation.find_confirmed_listed ||= listed.some(clock => generation.find_confirmed.has(clock.id));
        setFindPreviews(visibleFindPreviews(generation));
        const axiom_default = combined.display ?? preferred;
        const default_index = defaultSelectionIndexOf(listed, display_model_ref.current, axiom_default);
        const pick = user_selection_ref.current;
        const selection = selectionAfterRun(listed, pick, default_index);
        if (selection.pick_gone) user_selection_ref.current = null;
        // Merging or tightening its windows changes a clock's output and occurrence, but the clock stays in the list.
        const lost = selection.pick_gone && pick && !listed.some(clock => clock.id === pick.id) ? pick : null;
        const not_started = [...generation.waiting, ...generation.skipped];
        updateResults({
            run_stats,
            generation_assumptions: generation.assumptions,
            output_wait: wait,
            // a cause's "what changes it" names another clock of the generation, as the engine's result does
            alternatives: listed,
            ranking_model: combined.ranking_model,
            recommendation: combined.recommendation,
            selected_alternative_index: selection.index,
            axiom_default_index: axiom_default,
            has_explicit_selection: user_selection_ref.current !== null,
            pending_alternatives: generation.tasks.filter(task => ![TIGHTEN_SELECTED_MAKER, CHECK_SELECTED_MAKER, DISPLACED_CLOCK_MAKER, NEIGHBOUR_CLOCKS_MAKER].includes(task.id) && !generation.done.has(task.id) && !not_started.includes(task)).map(pendingClockName),
            skipped_searches: skippedSearchesOf(generation),
            not_made: generation.not_made.flat(),
            // a pick lost earlier in the run stays named
            ...(lost && { pick_gone: { label: lost.label } }),
        });
    }, [updateResults]);

    /** The generation's clocks so far, as they are kept */
    const keptResultsOf = useCallback((generation: Generation, stopped: boolean): KeptResults => ({
        planner: 'ordinary',
        ranking_model: results_view_ref.current.ranking_model ?? generation.search?.request.model ?? ORDINARY_MODEL_VERSION,
        generatedFor: generation.generated_for,
        generationAssumptions: generation.assumptions === null ? null : { ...generation.assumptions, complete: !stopped },
        alternatives: results_view_ref.current.alternatives,
        runStats: results_view_ref.current.run_stats,
        pickRule: generation.pick_rule,
        skippedSearches: skippedSearchesOf(generation),
        notMade: generation.not_made.flat(),
        searchedDeeper: generation.searched_deeper,
        stopped,
        lean: false,
    }), []);

    /** Keeps results that are on screen now, for a reload and a Cancel to bring back */
    const keepShown = useCallback((shown: ShownResults) => {
        if (!ordinaryResults(shown.results)) {
            setShown(null);
            return;
        }
        setShown(shown);
        if (shown.results.alternatives.length > 0) {
            void store_ref.current?.put(shown.results, shown.pick, Date.now());
        }
    }, [setShown]);

    /** Until the workers are ready, the error is one that stopped them starting, and stays */
    const clearError = useCallback(() => {
        if (initialized_ref.current) setError(null);
    }, []);

    /** Puts results on screen as a run would leave them, the pick selected when they have it */
    const showResults = useCallback((shown: ShownResults) => {
        resetDisplayModel();
        setFindPreviews([]);
        const { results } = shown;
        const restored_default = recommendedIndexOf(results.alternatives);
        const { index, pick_gone: lost } = selectionAfterRun(results.alternatives, shown.pick, restored_default);
        const pick = lost ? null : shown.pick;
        user_selection_ref.current = pick;
        setShown({ results, pick });
        if (lost) void store_ref.current?.setPick(results.generatedFor.key, null);
        updateResults({
            run_stats: results.runStats,
            generation_assumptions: results.generationAssumptions,
            output_wait: undefined,
            alternatives: results.alternatives,
            ranking_model: isKnownRankingModel(results.ranking_model) ? results.ranking_model : null,
            recommendation: restoredRecommendation(results.alternatives),
            selected_alternative_index: index,
            axiom_default_index: restored_default,
            has_explicit_selection: pick !== null,
            pending_alternatives: [],
            skipped_searches: results.skippedSearches,
            not_made: results.notMade ?? [],
            searched_deeper: results.searchedDeeper,
            pick_rule: results.pickRule,
            generated_for: results.generatedFor,
            stopped_early: results.stopped,
            pick_gone: lost && shown.pick ? { label: shown.pick.label } : null,
        });
        setLogs([]);
        clearError();
        setErrorRecovery(null);
    }, [clearError, resetDisplayModel, setShown, updateResults]);

    /** Empties Results */
    const showNothing = useCallback(() => {
        resetDisplayModel();
        setShown(null);
        updateResults(emptyResults());
    }, [resetDisplayModel, setShown, updateResults]);

    /** Ends the generation where it stands: its workers are replaced, and the screen is what `afterCancel` says */
    const stopGeneration = useCallback((generation: Generation, reason: 'cancel' | 'edit' = 'cancel'): RunStop['kept'] => {
        withdrawFindPreviews(generation, 'stopped');
        setFindPreviews([]);
        generation.attempt?.stop(reason);
        replace(busyWorkersOf(workers_ref.current, generation));
        generation_ref.current = null;
        endCore(generation, workers_ref.current, 'stopped');
        progress_store.set(null);
        updateResults({ pending_alternatives: [] });
        setIsRunning(false);
        const outcome = afterCancel({ run_key: generation.generated_for.key, clocks_made: results_view_ref.current.alternatives.length, previous: generation.previous });
        switch (outcome.kind) {
            case 'previous':
                held_clock_ref.current = generation.previous_held;
                showResults(outcome.shown);
                break;
            case 'partial': {
                updateResults({ stopped_early: true });
                const view = results_view_ref.current;
                const visible = view.has_explicit_selection ? view.alternatives[view.selected_alternative_index] : undefined;
                const kept_pick = visible ? pickOf(visible, fullClockName(visible)) : null;
                user_selection_ref.current = kept_pick;
                keepShown({ results: keptResultsOf(generation, true), pick: kept_pick });
                break;
            }
            case 'none':
                showNothing();
                break;
        }
        return outcome.kind;
    }, [keepShown, keptResultsOf, progress_store, replace, showNothing, showResults, updateResults]);

    /** A generation that failed or lost a worker ends with its error; its other busy workers are replaced */
    const endRunWithError = useCallback((message: string, except?: Worker, recovery?: RepeatedUnitsRecovery, reason: FindWithdrawal = 'exception') => {
        const generation = generation_ref.current;
        if (!generation) {
            return;
        }
        withdrawFindPreviews(generation, reason);
        setFindPreviews([]);
        replace(busyWorkersOf(workers_ref.current, generation).filter(worker => worker !== except));
        generation_ref.current = null;
        endCore(generation, workers_ref.current, 'failed', message);
        // the clocks on screen are part of a failed run: a pick among them is not kept for the build shown before it
        setShown(null);
        user_selection_ref.current = null;
        deeper_source_ref.current = undefined;
        held_clock_ref.current = undefined;
        setError(message);
        setErrorRecovery(recovery ?? null);
        progress_store.set(null);
        updateResults({ pending_alternatives: [] });
        setIsRunning(false);
    }, [progress_store, replace, setShown, updateResults]);

    // Dispatch and replies share one set of run refs and publishers; replies also read the check and log setters.
    const generation_deps = useMemo<ResponseDeps>(() => ({
        endRunWithError,
        results_view_ref, display_model_ref, generation_ref, deeper_source_ref, held_clock_ref, user_selection_ref, proof_owners_ref,
        workers_ref, finished_proof_ref, progress_store, publishAlternatives,
        setFindPreviews, setIsRunning, updateResults, keepShown, keptResultsOf,
        run_id_ref, shown_ref, pending_checks, setValidation, setError, setErrorRecovery, setLogs,
    }), [endRunWithError, keepShown, keptResultsOf, pending_checks, progress_store, publishAlternatives, updateResults]);

    const handleResponse = useCallback((worker: Worker, response: WorkerResponse) => {
        handleWorkerResponse(generation_deps, worker, response);
    }, [generation_deps]);

    /**
     * A worker that stopped unexpectedly: a check it was running ends as failed (and Generate checks again), a
     * generation running ends with an error, and the worker is replaced once it had started (one that never loaded the
     * data waits for the next explicit Check only or Generate, so a failed startup cannot keep trying). The player is
     * told it was not their build; the browser's own words go to the Log.
     */
    const handleCrash = useCallback((worker: Worker, detail: string, started: boolean) => {
        if (!workers_ref.current.includes(worker) || unusable_workers_ref.current.has(worker)) {
            return;
        }
        if (finished_proof_ref.current?.worker === worker) finished_proof_ref.current = null;
        if (!started) {
            unusable_workers_ref.current.add(worker);
            worker.terminate();
        }
        setLogs(previous => [...previous, { level: 'error', message: `The simulator stopped: ${detail}`, timestamp: Date.now() }]);
        console.error('Simulation worker stopped:', detail);
        const check = pending_checks.current;
        const outcome = crashOutcome({
            started,
            is_check_worker: worker === check?.worker,
            run_on_screen: generation_ref.current !== null,
        });
        if (outcome.settle_check && check) {
            setValidation({ status: 'invalid', config: check.config, message: CHECK_TEXT.crashText, crashed: true });
            pending_checks.settle(worker, check.request_id, { kind: 'invalid', message: CHECK_TEXT.crashText });
        }
        // any crash ends a generation on screen (one dropped by Import, Paste or Reset is not on screen)
        if (outcome.end_run) {
            if (generation_ref.current) recordCrash(generation_ref.current, worker, detail);
            endRunWithError(CHECK_TEXT.generationCrashed, worker, undefined, 'stale worker');
        }
        if (outcome.replace) {
            replace([worker]);
        }
    }, [endRunWithError, pending_checks, replace]);

    /**
     * Starts a worker and hands it the game data; `ready` resolves once it has loaded it. A worker started in place of
     * another is used at once: it holds its requests until it is ready.
     */
    const startWorker = useCallback((replacement: boolean): { worker: Worker; ready: Promise<void> } => {
        const worker = createSimulationWorker();
        let started = false;
        const current = () => workers_ref.current.includes(worker) && !unusable_workers_ref.current.has(worker);
        const ready = new Promise<void>((resolve, reject) => {
            worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
                if (!current()) return;
                const response = event.data;
                if (response.type === 'initialized') {
                    started = true;
                    resolve();
                } else if (!started && response.type === 'error' && response.runId === undefined) {
                    reject(new Error(response.message));
                    return;
                }
                if (response.type === 'error' && response.runId === undefined && generation_ref.current) {
                    if ('ticket' in response && response.ticket !== undefined) return;
                    handleCrash(worker, response.message, started);
                    return;
                }
                handleResponse(worker, response);
            };
            worker.onerror = (event) => {
                if (!current()) return;
                const message = event.message || 'The simulator stopped unexpectedly';
                if (!started) {
                    reject(new Error(message));
                    return;
                }
                handleCrash(worker, message, started);
            };
            Promise.all([loadFactorioData(), generationCore()]).then(
                ([factorio_data, core]) => {
                    if (!current()) return;
                    if (data_ref.current !== '' && data_ref.current !== factorio_data) {
                        reject(new Error('Game data changed during worker replacement'));
                        return;
                    }
                    data_ref.current = factorio_data;
                    worker.postMessage({ type: 'initialize', factorioData: factorio_data, core } satisfies WorkerRequest);
                },
                reject,
            );
        });
        // all startup failures end what a replacement was given, without starting an automatic retry loop
        ready.catch((error: Error) => {
            if (replacement && current()) handleCrash(worker, error.message, false);
        });
        return { worker, ready };
    }, [handleCrash, handleResponse]);

    useEffect(() => {
        start_worker_ref.current = () => startWorker(true).worker;
    }, [startWorker]);

    const initialize = useCallback(async () => {
        // the steps done so far, read when one fails, as the render may not have caught up
        let progress = NOT_STARTED;
        const done = (step: keyof SimulatorStartup) => {
            progress = { ...progress, [step]: true };
            setStartup(progress);
        };
        try {
            // Generation runs in a pool of workers; the names and recipes for the forms come from the query worker
            terminateWorkers();
            data_ref.current = '';
            deeper_source_ref.current = undefined;
            setStartup(NOT_STARTED);
            loadFactorioData().then(() => done('data_loaded'), () => {});
            const pool = Array.from({ length: workerPoolSize() }, () => startWorker(false));
            workers_ref.current = pool.map(it => it.worker);
            const workers_ready = Promise.all(pool.map(it => it.ready));
            void workers_ready.then(() => done('workers_ready'), () => {});

            const lookups = await askEngine({ kind: 'lookups' });
            done('engine_ready');
            // the pickers offer no mod, internal or hidden entry; a build that holds one still shows it
            setRecipeNames(pickerIds(lookups.recipeNames, new Set(lookups.hiddenRecipes)));
            // recycling recipes stay out of the open list, and a typed search finds them
            setSearchOnlyRecipes(pickerIds(lookups.hiddenRecipes.filter(name => name.endsWith('-recycling'))));
            setItemNames(pickerIds(lookups.itemNames));
            setResourceNames(pickerIds(lookups.resourceNames));
            setGameNames(lookups.names);
            setCraftingMachines(lookups.craftingMachines);
            setItemStackSizes(lookups.itemStackSizes ?? {});
            setRecipeVariants(lookups.recipeVariants);
            setNoQualityRecipes(lookups.noQualityRecipes);
            await workers_ready;

            initialized_ref.current = true;
            setIsInitialized(true);
        } catch (err) {
            console.error('Failed to initialize:', err);
            setError(startupFailureText(err instanceof Error ? err.message : 'Failed to initialize', pendingStartupStep(progress)));
            setErrorRecovery(null);
        }
    }, [startWorker, terminateWorkers]);

    const runSimulation = useCallback((config: Config, stream_logs: boolean, search_deeper = false, picture: KeptBuildPicture | null = null) => {
        const retiring = generation_ref.current;
        if (retiring) {
            generation_ref.current = null;
            deeper_source_ref.current = undefined;
            held_clock_ref.current = undefined;
            withdrawFindPreviews(retiring, 'replaced');
            retiring.attempt?.stop('edit');
            replace(busyWorkersOf(workers_ref.current, retiring));
            endCore(retiring, workers_ref.current, 'stopped');
            user_selection_ref.current = null;
            setFindPreviews([]);
            progress_store.set(null);
            setIsRunning(false);
        }
        prepareWorkers(workers_ref.current);
        const worker = workers_ref.current[0];
        if (!worker) {
            setError('Not initialized');
            setErrorRecovery(null);
            return;
        }

        // the engine may get the deeper search for this run; the results are recorded as made for the form's config
        const original = structuredClone(config);
        const run = planGenerationRun(original, search_deeper, picture);
        const engine_config = run.engine_config;
        const rule = pickRuleOf(engine_config);
        const source = deeper_source_ref.current;
        // Saved slots have no fill rows. An observer needs each slot's worker to run again.
        const resume = !retiring && search_deeper && !fillsAreObserved() && !generation_ref.current && source !== undefined && source.generated_for.key === run.generated_for.key
            && source.data_revision === data_ref.current && JSON.stringify(source.original) === JSON.stringify(original)
            && source.generated_for === results_view_ref.current.generated_for ? source : undefined;
        if (resume === undefined) deeper_source_ref.current = undefined;
        const saved_held = held_clock_ref.current;
        const held = !retiring && run.searched_deeper
            ? (saved_held !== undefined && saved_held.data_revision === data_ref.current && saved_held.config_key === heldConfigKey(original)
                ? saved_held
                : heldClockFromShown(shown_ref.current, original, data_ref.current))
            : undefined;
        if (!run.searched_deeper) held_clock_ref.current = undefined;
        restore_token_ref.current = null;
        // the build is accepted: an Undo of a replace is not offered any more, so what it set aside goes
        dropped_ref.current = null;
        resetDisplayModel();
        updateResults({ ...emptyResults(), generated_for: run.generated_for, searched_deeper: run.searched_deeper, pick_rule: rule });
        setIsRunning(true);
        progress_store.set(null);
        // The previous ShownResults still owns its pick, so Cancel can restore it.
        user_selection_ref.current = null;
        setError(null);
        setErrorRecovery(null);
        setLogs([]);
        const run_id = ++run_id_ref.current;
        setFindPreviews([]);
        const generation: Generation = {
            original, data_revision: data_ref.current, tickets: new Map(),
            finding: find && !run.searched_deeper, run_id, find_pass: 0, followed_changes: 0, find_confirmed: new Set(), find_confirmations_by_worker: new Map(), find_confirmed_listed: false,
            find_previews: new FindPreviewTracker(), find_promotions: new Map(),
            config: engine_config, stream_logs, context: null, tasks: [], waiting: [], skipped: [], composition_deferred: false, region_deferred: false, runs: [], smaller_time_study_slot: 1, composition_parts: [], not_made: [], assumptions: null,
            running: new Map(), done: new Set(), idle: [], completed: 0, primary_pending: false,
            previous: shown_ref.current, previous_held: saved_held, generated_for: run.generated_for, pick_rule: rule, searched_deeper: run.searched_deeper, without_last_step,
            capture: run.searched_deeper ? undefined : { original, effective: engine_config, observed: fillsAreObserved(), data_revision: data_ref.current, generated_for: run.generated_for, passes: new Map() },
            resume, held, plan_wait: undefined, plan_listing: undefined, task_assessments: new Map(), reused_proofs: new WeakMap(), proof_replays: new WeakMap(),
            core: newCoreTally(performance.now()),
            counted: new Map(),
        };
        generation_ref.current = generation;
        if (reusePlan(generation, progress_store)) {
            generation.idle = [...workers_ref.current];
            continueGeneration(generation_deps, generation);
        } else {
            generation.planner = worker;
            worker.postMessage({ type: 'plan', ...generationRequest(generation, worker, true), findPreviewPass: generation.find_pass } satisfies WorkerRequest);
        }
    }, [find, without_last_step, replace, generation_deps, prepareWorkers, progress_store, resetDisplayModel, updateResults]);

    const validate = useCallback((config: Config): Promise<CheckOutcome> => {
        setErrorRecovery(null);
        prepareWorkers(workers_ref.current.slice(0, 1));
        const worker = workers_ref.current[0];
        if (!worker) {
            setError('Not initialized');
            setErrorRecovery(null);
            return Promise.resolve({ kind: 'dropped' });
        }
        // Cancel restores the state before the first of several consecutive checks.
        if (!pending_checks.current) validation_before_ref.current = validation_state_ref.current;
        const { request_id, outcome } = pending_checks.begin(worker, config);
        setValidation({ status: 'running', config });
        worker.postMessage({ type: 'validate', requestId: request_id, config } satisfies WorkerRequest);
        return outcome;
    }, [pending_checks, prepareWorkers]);

    const cancel = useCallback(() => {
        setErrorRecovery(null);
        const generation = generation_ref.current;
        if (generation) {
            const kept = stopGeneration(generation);
            setLastStop({ id: ++stop_id_ref.current, kept });
            return;
        }
        const check = pending_checks.current;
        if (check) {
            pending_checks.dropAll();
            // a passed check for this build stays passed, its transfer plan in Advanced
            setValidation(validation_before_ref.current);
            replace([check.worker]);
            setLastStop({ id: ++stop_id_ref.current, kept: 'check' });
        }
    }, [pending_checks, replace, stopGeneration]);

    const discardDroppedResults = useCallback(() => { dropped_ref.current = null; }, []);
    const clearResults = useCallback<UseSimulationWorkerResult['clearResults']>((options) => {
        setErrorRecovery(null);
        deeper_source_ref.current = undefined;
        held_clock_ref.current = undefined;
        restore_token_ref.current = null;
        // Revoke before replacing any worker. A restored clock may have exactly the old output.
        const check = pending_checks.current;
        pending_checks.dropAll();
        // A check runs synchronously on its worker. The next build must not wait for it or end with its crash.
        if (check) replace([check.worker]);
        prepareWorkers([]);
        // a run still going stops now, and what it leaves is what is set aside
        const generation = generation_ref.current;
        if (generation) {
            stopGeneration(generation, 'edit');
        }
        if (options !== 'undo') {
            const shown = shown_ref.current;
            dropped_ref.current = options?.form_key !== undefined && shown ? { form_key: options.form_key, shown } : null;
        }
        progress_store.set(null);
        setIsRunning(false);
        showNothing();
        setFindPreviews([]);
        user_selection_ref.current = null;
        setLogs([]);
        setValidation({ status: 'none' });
        clearError();
    }, [clearError, pending_checks, prepareWorkers, progress_store, replace, showNothing, stopGeneration]);

    /** The pick changed: kept with the results on screen, unless a run is going (it keeps it when it ends) */
    const keepPick = useCallback((pick: KeptPick) => {
        restore_token_ref.current = null;
        user_selection_ref.current = pick;
        const generation = generation_ref.current;
        if (generation) generation.pick_in_last_step = generation.search && inLastStep(generation.search) ? pick : null;
        const shown = shown_ref.current;
        if (!generation && shown) {
            setShown({ ...shown, pick });
            void store_ref.current?.setPick(shown.results.generatedFor.key, pick);
        }
    }, [setShown]);

    const selectAlternative = useCallback((index: number) => {
        const clock = alternatives[index];
        if (!clock) return;
        const pick = pickOf(clock, fullClockName(clock));
        if (!pick) return;
        const current = selectionAfterRun(results_view_ref.current.alternatives, pick, null);
        if (current.pick_gone) return;
        keepPick(pick);
        updateResults({ selected_alternative_index: current.index, has_explicit_selection: true, pick_gone: null });
    }, [alternatives, keepPick, updateResults]);

    const selectDisplayRankingModel = useCallback((model: RankingModelId) => {
        if (!isKnownRankingModel(model) || model === display_model_ref.current) return;
        display_model_ref.current = model;
        setDisplayRankingModel(model);
        // Without a deliberate choice on the visible listing follow the new model's first clock; otherwise keep the chosen clock and Copy intact.
        const view = results_view_ref.current;
        if (!view.has_explicit_selection) {
            const next_default = defaultSelectionIndexOf(view.alternatives, model, axiomDefaultOf(view));
            updateResults({ selected_alternative_index: selectionAfterRun(view.alternatives, null, next_default).index });
        }
    }, [updateResults]);

    const recommended_index = useMemo(
        () => displayedRecommendedIndexOf(alternatives, display_ranking_model, { is_running }),
        [alternatives, display_ranking_model, is_running],
    );

    const selectRecommended = useCallback(() => {
        keepPick(null);
        // from the latest list, not the rendered one: a clock that arrived just before the click can move the pick
        const view = results_view_ref.current;
        const next_default = defaultSelectionIndexOf(view.alternatives, display_model_ref.current, axiomDefaultOf(view));
        updateResults({ selected_alternative_index: selectionAfterRun(view.alternatives, null, next_default).index, has_explicit_selection: false, pick_gone: null });
    }, [keepPick, updateResults]);

    const restoreResultsFor = useCallback<UseSimulationWorkerResult['restoreResultsFor']>(async (key, mode, options) => {
        const token = Symbol();
        restore_token_ref.current = token;
        const store = store_ref.current;
        const entries = store?.entries() ?? [];
        const dropped = dropped_ref.current;
        const choice = keyToShow({ current_key: key, mode, entries, dropped, shown_key: mode === 'load' ? storage.readShownMarker() : null });
        if (choice === null) {
            return false;
        }
        let shown: ShownResults | null = null;
        if (choice.from === 'kept' && store) {
            const results = await store.get(choice.key).catch(() => null);
            const pick = entries.find(entry => entry.key === choice.key)?.pick ?? null;
            if (results && results.generatedFor.key === choice.key && ordinaryResults(results)) {
                shown = { results, pick };
            }
        }
        const from_store = shown !== null;
        if (token !== restore_token_ref.current || generation_ref.current) return 'superseded';
        // A dismissed Undo cannot supply its fallback to a pending read.
        if (!shown && dropped !== null && dropped === dropped_ref.current && dropped.form_key === key) {
            shown = dropped.shown;
        }
        if (!shown || !ordinaryResults(shown.results)) {
            return false;
        }
        showResults(shown);
        if (from_store && choice.from === 'kept' && store?.has(choice.key)) {
            void store.touch(choice.key, Date.now());
        }
        if (mode === 'replace' && options?.announce !== false) {
            setRestoredId(id => id + 1);
        }
        return true;
    }, [showResults, storage]);

    const clearLogs = useCallback(() => {
        setLogs([]);
    }, []);

    const getRecipeInfo = useCallback<RecipeLookup>(recipe =>
        recipe_variants?.get(recipe.name)?.get(recipe.quality) ?? null, [recipe_variants]);

    const selected: ClockAlternativeView | undefined = alternatives[selected_alternative_index];

    return {
        run_stats: current_run_stats,
        generation_assumptions,
        is_initialized,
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
        logs,
        // a clock with no enable windows is no clock: no blueprint, so no Install guide, blueprint panel or Copy
        blueprint_string: selected?.ranking.no_enable_windows === true ? null : selected?.blueprintString ?? null,
        transfer_history: selected?.transferHistory ?? null,
        state_transition_history: selected?.stateTransitionHistory ?? null,
        fuel_view: selected?.fuelView ?? null,
        clock_windows: selected?.clockWindows ?? null,
        shift_options: selected?.shiftOptions ?? null,
        simulation_duration_ticks: selected?.simulationDurationTicks ?? null,
        swing_backoff_report: selected?.swingBackoffReport ?? null,
        alternatives,
        ranking_model: results_view.ranking_model,
        display_ranking_model,
        selectDisplayRankingModel,
        selected_alternative_index,
        recommendation: results_view.recommendation,
        find_note: results_view.find_note,
        deferred_find: results_view.deferred_find,
        selectAlternative,
        recommended_index,
        selectRecommended,
        pick_rule,
        pending_alternatives,
        output_wait: results_view.output_wait,
        find_previews,
        skipped_searches,
        not_made,
        searched_deeper,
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
        stopped_early,
        pick_gone,
        restored_id,
        restoreResultsFor,
        results_store_ready,
        clearLogs,
        getRecipeInfo,
    };
}
