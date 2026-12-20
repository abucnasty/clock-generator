import { keplerClient } from '../worker/keplerClient';
import { useKepler } from './useKepler';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Config, LogMessage } from 'clock-generator/browser';
import { fillsAreObserved, TIGHTEN_SELECTED_MAKER } from 'clock-generator/light';
import type { ClockAlternativeTask } from 'clock-generator/browser';
import type { FindPreviewEntry, FindWithdrawal } from 'clock-generator/browser';
import { FindPreviewTracker } from 'clock-generator/light';
import type { ClockAlternativeView, CraftingMachineData, FactorioLookups, ProofIdentity, RecipeLookup, WorkerRequest, WorkerResponse } from '../worker/types';
import { outputSwingLimitInsights, qualifiesAtOutputWait } from 'clock-generator/light';
import { askEngine, createSimulationWorker, loadFactorioData } from '../worker/engineClient';
import { generationCore } from '../worker/coreClient';
import { newCoreTally } from '../worker/coreTally';
import { runStatsOf } from '../utils/nerdStats';
import { CHECK_TEXT, PendingChecks, type CheckOutcome } from '../utils/checkThenGenerate';
import { pickRuleOf, recommendedIndexOf, pickOf, restoredRecommendation, type OrdinaryRow } from '../utils/recommendedClock';
import { planGenerationRun } from '../utils/deeperSearch';
import { NO_NAMES, pickerIds, type GameNames } from '../utils/gameNames';
import { NO_CRAFTING_MACHINES } from '../utils/machinePrototype';
import { fullClockName, pendingClockName } from '../utils/strategyNames';
import { afterCancel, keyToShow, selectionAfterRun, type DroppedResults, type KeptPick, type KeptResults, type RunStop, type ShownResults } from '../utils/resultsCache';
import { ordinaryListing } from '../utils/resultsView';
import { readShownMarker, writeShownMarker, type ResultsStore } from '../utils/resultsStore';
import { pendingStartupStep, startupFailureText } from '../utils/startupSteps';
import { busyWorkersOf, checkToResend, crashOutcome, replaceWorkers } from '../worker/pool';
import { withOtherClocksOf } from '../utils/checkedLanes';
import type { RepeatedUnitsRecovery } from '../worker/types';
import { recordCrash, NOT_STARTED, PRIMARY_STEP, createProgressStore, emptyResults, endCore, generationRequest, rankedGeneration, resultsStore, reusePlan, skippedSearchesOf, visibleFindPreviews, withdrawFindPreviews, workerPoolSize } from './simulationWorkerState';
import type { DeeperSearchSource, Generation, ResultsView, SimulatorStartup, UseSimulationWorkerResult, ValidationState } from './simulationWorkerState';
import { dispatchGenerationTasks, handleWorkerResponse } from './simulationWorkerDispatch';

export { useGenerationProgress } from './simulationWorkerState';
export type { GenerationProgressStore, ValidationState } from './simulationWorkerState';

export type { ClockAlternativeView } from '../worker/types';


function ordinaryResults(results: KeptResults): boolean {
    return (results.planner === undefined || results.planner === 'ordinary')
        && results.alternatives.every(ordinaryListing);
}

// A resumed plan may already carry the original parsed input. A fresh one includes the one-run flag.
function comparisonConfig(parsed: Config, search_deeper: boolean, original: boolean | undefined): Config {
    if (!search_deeper || original === true || parsed.overrides?.search_for_fewer_wake_ups !== true) return parsed;
    const { overrides, ...rest } = parsed;
    const kept = { ...overrides };
    if (original === undefined) delete kept.search_for_fewer_wake_ups;
    else kept.search_for_fewer_wake_ups = original;
    return Object.keys(kept).length ? { ...rest, overrides: kept } : rest;
}

export function useSimulationWorker(find = false): UseSimulationWorkerResult {
    const [is_initialized, setIsInitialized] = useState(false);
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
    const [recipe_variants, setRecipeVariants] = useState<FactorioLookups['recipeVariants'] | null>(null);
    const [logs, setLogs] = useState<LogMessage[]>([]);
    const [results_view, setResultsView] = useState(emptyResults);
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
    const enabled = import.meta.env.VITE_KEPLER_COMPARE === '1';
    const [comparison] = useState(keplerClient);
    const { kepler, complete, invalidate } = useKepler(enabled, comparison);
    const invalidateKepler = useCallback(() => {
        if (generation_ref.current) delete generation_ref.current.onQualifiedCompletion;
        invalidate();
    }, [invalidate]);
    useLayoutEffect(() => { if (!enabled) invalidateKepler(); }, [enabled, invalidateKepler]);
    const deeper_source_ref = useRef<DeeperSearchSource | undefined>(undefined);
    const run_id_ref = useRef(0);
    const proof_owners_ref = useRef(new WeakMap<ProofIdentity, Worker>());
    const finished_proof_ref = useRef<{ worker: Worker; run_id: number; identity: ProofIdentity; occurrence: string; output: string } | null>(null);
    const [validation, setValidation] = useState<ValidationState>({ status: 'none' });
    // the check state as rendered, and as it was before the running check, which a Cancel puts back
    const validation_state_ref = useRef(validation);
    const validation_before_ref = useRef<ValidationState>({ status: 'none' });
    // the latest validate request; answers to earlier ones are dropped
    const validation_ref = useRef<{ request_id: number; config: Config } | null>(null);
    // the promises of the checks still waiting for an answer
    const [pending_checks] = useState(() => new PendingChecks());
    // whether a check is waiting for its answer, for a worker crash or a Cancel to end it
    const check_running_ref = useRef(false);
    // the complete (or stopped) results on screen with their pick; a run's clocks while it goes are not in it
    const shown_ref = useRef<ShownResults | null>(null);
    // the results set aside by the last Import, Paste or Reset, for its Undo
    const dropped_ref = useRef<DroppedResults | null>(null);
    const store_ref = useRef<ResultsStore | null>(null);
    // bumped by every restore, run and clear: a restore that resolves after a newer one of these shows nothing
    const restore_token_ref = useRef(0);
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
        void resultsStore().then((store) => {
            store_ref.current = store;
            if (mounted) setResultsStoreReady(true);
        });
        return () => {
            mounted = false;
        };
    }, []);

    const terminateWorkers = useCallback(() => {
        finished_proof_ref.current = null;
        const active = generation_ref.current;
        generation_ref.current = null;
        if (active) endCore(active, [], 'stopped');
        workers_ref.current.forEach(worker => worker.terminate());
        workers_ref.current = [];
        unusable_workers_ref.current.clear();
    }, []);

    useEffect(() => terminateWorkers, [terminateWorkers]);

    /**
     * Terminates `busy` and starts a worker in each of their places. A check still waiting for its answer on the first
     * worker is sent again to the one that takes its place (which holds it until it has loaded the data)
     */
    const replace = useCallback((busy: Worker[]) => {
        const before = workers_ref.current;
        workers_ref.current = replaceWorkers(before, busy, () => start_worker_ref.current());
        busy.forEach(worker => unusable_workers_ref.current.delete(worker));
        const resend = checkToResend(before, workers_ref.current, check_running_ref.current ? validation_ref.current : null);
        if (resend) {
            workers_ref.current[0].postMessage({ type: 'validate', requestId: resend.request_id, config: resend.config } satisfies WorkerRequest);
        }
    }, []);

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
        writeShownMarker(shown?.results.generatedFor.key ?? null);
    }, []);

    /** The workers the generation keeps busy: every one running a task, and the first one while it plans */
    const busyWorkersFor = useCallback((generation: Generation) => busyWorkersOf(workers_ref.current, {
        running: [...generation.running.keys(), ...(generation.planner === undefined ? [] : [generation.planner])],
        planning: false,
        checking: false,
    }), []);

    const reportProgress = useCallback((generation: Generation, reused?: ClockAlternativeTask) => {
        const running = Array.from(generation.running.values(), pendingClockName);
        if (reused !== undefined) running.push(pendingClockName(reused));
        if (generation.primary_pending) {
            running.unshift(PRIMARY_STEP);
        }
        progress_store.set({
            step: generation.context ? running.join(', ') : PRIMARY_STEP,
            detail: generation.detail,
            completed: generation.completed,
            // the searches are counted once it is known that they run
            total: generation.context ? 1 + generation.tasks.length - generation.waiting.length - generation.skipped.length : null,
        });
    }, [progress_store]);

    const publishAlternatives = useCallback((generation: Generation, use_merged_windows = false) => {
        const combined = rankedGeneration(generation, use_merged_windows);
        const insight = generation.output_swing_report === undefined ? [] : outputSwingLimitInsights(generation.output_swing_report);
        const wait = generation.output_swing_report?.wait;
        const run_stats = runStatsOf(generation.core, performance.now());
        const alternatives = combined.alternatives.map((clock, index) => ({
            ...clock,
            ...(typeof wait === "number" && { outputSwingQualified: qualifiesAtOutputWait(clock, wait) }),
            ...(index === combined.selected_index && insight.length > 0 && { insights: [...clock.insights, ...insight] }),
        }));
        const legacy = withOtherClocksOf(alternatives, combined.selected_index);
        const raw = [...legacy, ...combined.extra];
        const preferred = combined.preferred;
        const listed = raw.map((clock, index) => {
            const occurrence = combined.occurrences[index];
            const ordinary: OrdinaryRow = {
                occurrence, rank: combined.ranks[index], recommended: index === preferred,
                recommendation: index === combined.recommendation,
            };
            // Preserve the worker's output_binding and never relabel a foreign row.
            return { ...(ordinaryListing(clock) && { planner: 'ordinary' as const }), ...clock, occurrence, ordinary };
        });
        generation.find_confirmed_listed ||= listed.some(clock => generation.find_confirmed.has(clock.id));
        setFindPreviews(visibleFindPreviews(generation));
        const recommended = combined.display ?? preferred;
        const selection = selectionAfterRun(listed, user_selection_ref.current, recommended);
        if (selection.pick_gone) user_selection_ref.current = null;
        const not_started = [...generation.waiting, ...generation.skipped];
        updateResults({
            run_stats,
            generation_assumptions: generation.assumptions,
            // a cause's "what changes it" names another clock of the generation, as the engine's result does
            alternatives: listed,
            recommendation: combined.recommendation,
            selected_alternative_index: selection.index,
            pending_alternatives: generation.tasks.filter(task => task.id !== TIGHTEN_SELECTED_MAKER && !generation.done.has(task.id) && !not_started.includes(task)).map(pendingClockName),
            skipped_searches: skippedSearchesOf(generation),
            not_made: generation.not_made.flat(),
        });
    }, [updateResults]);

    /** The generation's clocks so far, as they are kept */
    const keptResultsOf = useCallback((generation: Generation, stopped: boolean): KeptResults => ({
        planner: 'ordinary',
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

    /** Puts results on screen as a run would leave them, the pick selected when they have it */
    const showResults = useCallback((shown: ShownResults) => {
        setFindPreviews([]);
        const { results } = shown;
        const { index, pick_gone: lost } = selectionAfterRun(results.alternatives, shown.pick, recommendedIndexOf(results.alternatives));
        const pick = lost ? null : shown.pick;
        user_selection_ref.current = pick;
        setShown({ results, pick });
        if (lost) void store_ref.current?.setPick(results.generatedFor.key, null);
        updateResults({
            run_stats: results.runStats ?? results.alternatives.find(clock => clock.runStats !== undefined)?.runStats,
            generation_assumptions: results.generationAssumptions,
            alternatives: results.alternatives,
            recommendation: restoredRecommendation(results.alternatives),
            selected_alternative_index: index,
            pending_alternatives: [],
            skipped_searches: results.skippedSearches,
            not_made: results.notMade ?? [],
            searched_deeper: results.searchedDeeper,
            pick_rule: results.pickRule,
            generated_for: results.generatedFor,
            stopped_early: results.stopped,
            pick_gone: null,
        });
        setLogs([]);
        setError(null);
        setErrorRecovery(null);
    }, [setShown, updateResults]);

    /** Empties Results */
    const showNothing = useCallback(() => {
        setShown(null);
        updateResults(emptyResults());
    }, [setShown, updateResults]);

    /** Ends the generation where it stands: its workers are replaced, and the screen is what `afterCancel` says */
    const stopGeneration = useCallback((generation: Generation): RunStop['kept'] => {
        withdrawFindPreviews(generation, 'stopped');
        setFindPreviews([]);
        generation.attempt?.stop('cancel');
        replace(busyWorkersFor(generation));
        generation_ref.current = null;
        endCore(generation, workers_ref.current, 'stopped');
        progress_store.set(null);
        updateResults({ pending_alternatives: [] });
        setIsRunning(false);
        const outcome = afterCancel({ run_key: generation.generated_for.key, clocks_made: results_view_ref.current.alternatives.length, previous: generation.previous });
        switch (outcome.kind) {
            case 'previous':
                showResults(outcome.shown);
                break;
            case 'partial':
                updateResults({ stopped_early: true });
                keepShown({ results: keptResultsOf(generation, true), pick: user_selection_ref.current });
                break;
            case 'none':
                showNothing();
                break;
        }
        return outcome.kind;
    }, [busyWorkersFor, keepShown, keptResultsOf, progress_store, replace, showNothing, showResults, updateResults]);

    /** A generation that failed or lost a worker ends with its error; its other busy workers are replaced */
    const endRunWithError = useCallback((message: string, except?: Worker, recovery?: RepeatedUnitsRecovery, reason: FindWithdrawal = 'exception') => {
        const generation = generation_ref.current;
        if (!generation) {
            return;
        }
        withdrawFindPreviews(generation, reason);
        setFindPreviews([]);
        replace(busyWorkersFor(generation).filter(worker => worker !== except));
        generation_ref.current = null;
        endCore(generation, workers_ref.current, 'failed', message);
        // the clocks on screen are part of a failed run: a pick among them is not kept for the build shown before it
        setShown(null);
        user_selection_ref.current = null;
        deeper_source_ref.current = undefined;
        setError(message);
        setErrorRecovery(recovery ?? null);
        progress_store.set(null);
        updateResults({ pending_alternatives: [] });
        setIsRunning(false);
    }, [busyWorkersFor, progress_store, replace, setShown, updateResults]);

    const dispatchTasks = useCallback((generation: Generation) => {
        dispatchGenerationTasks({
            endRunWithError,
            results_view_ref, generation_ref, deeper_source_ref, user_selection_ref, proof_owners_ref,
            workers_ref, finished_proof_ref, progress_store, reportProgress, publishAlternatives,
            setFindPreviews, setIsRunning, updateResults, keepShown, keptResultsOf,
        }, generation);
    }, [endRunWithError, keepShown, keptResultsOf, progress_store, publishAlternatives, reportProgress, updateResults]);

    const handleResponse = useCallback((worker: Worker, response: WorkerResponse) => {
        handleWorkerResponse({
            results_view_ref, generation_ref, deeper_source_ref, user_selection_ref, proof_owners_ref,
            workers_ref, finished_proof_ref, progress_store, reportProgress, publishAlternatives,
            setFindPreviews, setIsRunning, updateResults, keepShown, keptResultsOf,
            run_id_ref, shown_ref, validation_ref, check_running_ref, pending_checks,
            setValidation, setError, setErrorRecovery, setLogs, dispatchTasks, endRunWithError,
        }, worker, response);
    }, [dispatchTasks, endRunWithError, keepShown, keptResultsOf, pending_checks, progress_store, publishAlternatives, reportProgress, updateResults]);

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
        const check = validation_ref.current;
        const outcome = crashOutcome({
            started,
            is_check_worker: worker === workers_ref.current[0],
            check_running: check_running_ref.current && check !== null,
            run_on_screen: generation_ref.current !== null,
        });
        if (outcome.settle_check && check) {
            check_running_ref.current = false;
            setValidation({ status: 'invalid', config: check.config, message: CHECK_TEXT.crashText, crashed: true });
            pending_checks.settle(check.request_id, { kind: 'invalid', message: CHECK_TEXT.crashText });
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
        invalidateKepler();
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
            setRecipeVariants(lookups.recipeVariants);
            setNoQualityRecipes(lookups.noQualityRecipes);
            await workers_ready;

            setIsInitialized(true);
        } catch (err) {
            console.error('Failed to initialize:', err);
            setError(startupFailureText(err instanceof Error ? err.message : 'Failed to initialize', pendingStartupStep(progress)));
            setErrorRecovery(null);
        }
    }, [invalidateKepler, startWorker, terminateWorkers]);

    const runSimulation = useCallback((config: Config, stream_logs: boolean, search_deeper = false) => {
        invalidateKepler();
        const retiring = generation_ref.current;
        if (retiring) {
            generation_ref.current = null;
            deeper_source_ref.current = undefined;
            withdrawFindPreviews(retiring, 'replaced');
            retiring.attempt?.stop('edit');
            replace(busyWorkersFor(retiring));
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
        const run = planGenerationRun(original, search_deeper);
        const engine_config = run.engine_config;
        const rule = pickRuleOf(engine_config);
        const source = deeper_source_ref.current;
        // Saved slots have no fill rows. An observer needs each slot's worker to run again.
        const resume = !retiring && search_deeper && !fillsAreObserved() && !generation_ref.current && source !== undefined && source.generated_for.key === run.generated_for.key
            && source.data_revision === data_ref.current && JSON.stringify(source.original) === JSON.stringify(original)
            && source.generated_for === results_view_ref.current.generated_for ? source : undefined;
        if (resume === undefined) deeper_source_ref.current = undefined;
        restore_token_ref.current++;
        // the build is accepted: an Undo of a replace is not offered any more, so what it set aside goes
        dropped_ref.current = null;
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
            finding: find && !run.searched_deeper, run_id, find_pass: 0, find_confirmed: new Set(), find_confirmations_by_worker: new Map(), find_confirmed_listed: false,
            find_previews: new FindPreviewTracker(), find_promotions: new Map(),
            config: engine_config, stream_logs, context: null, output_swing_waits: new Set(), output_swing_skipped: new Set(), tasks: [], queue: [], waiting: [], skipped: [], last: [], region_last: [], region_deferred: false, runs: [], smaller_time_study_slot: 1, composition_parts: [], not_made: [], assumptions: null,
            running: new Map(), done: new Set(), idle: [], completed: 0, primary_pending: false, short_period_started: false, assessed_signatures: [],
            previous: shown_ref.current, generated_for: run.generated_for, pick_rule: rule, searched_deeper: run.searched_deeper,
            capture: run.searched_deeper ? undefined : { original, effective: engine_config, observed: fillsAreObserved(), data_revision: data_ref.current, generated_for: run.generated_for, passes: new Map() },
            resume, plan_wait: undefined, plan_listing: undefined, task_assessments: new Map(), reused_proofs: new WeakMap(),
            core: newCoreTally(performance.now()),
            counted: new Map(),
        };
        if (enabled) {
            const original = config.overrides?.search_for_fewer_wake_ups;
            generation.onQualifiedCompletion = ({ assessment, ranking, id, verdict, qualification }) => {
                if (!generation.comparison_config) return;
                const parsed = comparisonConfig(generation.comparison_config, search_deeper, original);
                complete(run_id, parsed, {
                    rate: assessment.items_per_second, periodTicks: ranking.window_cycle_ticks,
                    wakesPerMinute: assessment.wake_ups_per_minute, signalsPerMinute: assessment.signals_per_minute,
                    recoveryTicks: ranking.recovery_ticks,
                }, { id, verdict, qualification, ranking });
            };
        }
        generation_ref.current = generation;
        if (reusePlan(generation, reportProgress)) {
            generation.idle = [...workers_ref.current];
            publishAlternatives(generation);
            dispatchTasks(generation);
        } else {
            generation.planner = worker;
            worker.postMessage({ type: 'plan', ...generationRequest(generation, worker, true), findPreviewPass: generation.find_pass } satisfies WorkerRequest);
        }
    }, [complete, enabled, find, replace, busyWorkersFor, invalidateKepler, dispatchTasks, prepareWorkers, progress_store, publishAlternatives, reportProgress, updateResults]);

    const validate = useCallback((config: Config): Promise<CheckOutcome> => {
        setErrorRecovery(null);
        prepareWorkers(workers_ref.current.slice(0, 1));
        const worker = workers_ref.current[0];
        if (!worker) {
            setError('Not initialized');
            setErrorRecovery(null);
            return Promise.resolve({ kind: 'dropped' });
        }
        const request_id = (validation_ref.current?.request_id ?? 0) + 1;
        validation_ref.current = { request_id, config };
        // what a Cancel puts back: the state before the first of checks that follow each other
        if (!check_running_ref.current) {
            validation_before_ref.current = validation_state_ref.current;
        }
        check_running_ref.current = true;
        const outcome = pending_checks.begin(request_id);
        setValidation({ status: 'running', config });
        worker.postMessage({ type: 'validate', requestId: request_id, config } satisfies WorkerRequest);
        return outcome;
    }, [pending_checks, prepareWorkers]);

    /** The check waiting for its answer is dropped: its promise resolves `dropped`, and a late answer matches nothing */
    const dropCheck = useCallback(() => {
        validation_ref.current = validation_ref.current && { ...validation_ref.current, request_id: validation_ref.current.request_id + 1 };
        check_running_ref.current = false;
        pending_checks.dropAll();
    }, [pending_checks]);

    const cancel = useCallback(() => {
        invalidateKepler();
        setErrorRecovery(null);
        const generation = generation_ref.current;
        if (generation) {
            const kept = stopGeneration(generation);
            setLastStop({ id: ++stop_id_ref.current, kept });
            return;
        }
        if (check_running_ref.current) {
            dropCheck();
            // a passed check for this build stays passed, its swing plan in Advanced
            setValidation(validation_before_ref.current);
            replace(workers_ref.current.slice(0, 1));
            setLastStop({ id: ++stop_id_ref.current, kept: 'check' });
        }
    }, [invalidateKepler, dropCheck, replace, stopGeneration]);

    const clearResults = useCallback((options?: { form_key?: string }) => {
        invalidateKepler();
        setErrorRecovery(null);
        deeper_source_ref.current = undefined;
        restore_token_ref.current++;
        // a run still going stops now, and what it leaves is what is set aside
        const generation = generation_ref.current;
        if (generation) {
            generation.attempt?.stop('edit');
            stopGeneration(generation);
        }
        const shown = shown_ref.current;
        dropped_ref.current = options?.form_key !== undefined && shown ? { form_key: options.form_key, shown } : null;
        progress_store.set(null);
        setIsRunning(false);
        showNothing();
        setFindPreviews([]);
        user_selection_ref.current = null;
        setLogs([]);
        setValidation({ status: 'none' });
        // a check answer still on its way matches no request, and a Generate waiting on a check does not start after the
        // build was replaced
        dropCheck();
        // until the workers are ready, the error is one that stopped them starting, and stays
        if (is_initialized) {
            setError(null);
        }
    }, [invalidateKepler, dropCheck, progress_store, is_initialized, showNothing, stopGeneration]);

    /** The pick changed: kept with the results on screen, unless a run is going (it keeps it when it ends) */
    const keepPick = useCallback((pick: KeptPick) => {
        invalidate();
        restore_token_ref.current++;
        user_selection_ref.current = pick;
        const shown = shown_ref.current;
        if (!generation_ref.current && shown) {
            setShown({ ...shown, pick });
            void store_ref.current?.setPick(shown.results.generatedFor.key, pick);
        }
    }, [invalidate, setShown]);

    const selectAlternative = useCallback((index: number) => {
        const clock = alternatives[index];
        if (!clock) return;
        const pick = pickOf(clock, fullClockName(clock));
        if (!pick) return;
        const current = selectionAfterRun(results_view_ref.current.alternatives, pick, null);
        if (current.pick_gone) return;
        keepPick(pick);
        updateResults({ selected_alternative_index: current.index });
    }, [alternatives, keepPick, updateResults]);

    const recommended_index = useMemo(() => recommendedIndexOf(alternatives), [alternatives]);

    const selectRecommended = useCallback(() => {
        keepPick(null);
        // from the latest list, not the rendered one: a clock that arrived just before the click can move the pick
        const offered = results_view_ref.current.alternatives;
        updateResults({ selected_alternative_index: selectionAfterRun(offered, null, recommendedIndexOf(offered)).index });
    }, [keepPick, updateResults]);

    const restoreResultsFor = useCallback(async (key: string, mode: 'load' | 'replace', options?: { announce?: boolean }): Promise<boolean> => {
        invalidateKepler();
        const token = ++restore_token_ref.current;
        const store = store_ref.current;
        const entries = store?.entries() ?? [];
        const dropped = dropped_ref.current;
        const choice = keyToShow({ current_key: key, mode, entries, dropped, shown_key: mode === 'load' ? readShownMarker() : null });
        if (choice === null) {
            return false;
        }
        let shown: ShownResults | null = null;
        if (choice.from === 'kept' && store) {
            const results = await store.get(choice.key);
            const pick = entries.find(entry => entry.key === choice.key)?.pick ?? null;
            if (results && results.generatedFor.key === choice.key && ordinaryResults(results)) {
                shown = { results, pick };
            }
        }
        // set aside by Import, Paste or Reset: also when the kept copy could not be read (or is not written yet)
        if (!shown && dropped !== null && dropped.form_key === key) {
            shown = dropped.shown;
        }
        if (!shown || !ordinaryResults(shown.results) || token !== restore_token_ref.current || generation_ref.current) {
            return false;
        }
        showResults(shown);
        if (choice.from === 'kept' && store?.has(choice.key)) {
            void store.touch(choice.key, Date.now());
        }
        if (mode === 'replace' && options?.announce !== false) {
            setRestoredId(id => id + 1);
        }
        return true;
    }, [invalidateKepler, showResults]);

    const clearLogs = useCallback(() => {
        setLogs([]);
    }, []);

    const getRecipeInfo = useCallback<RecipeLookup>(recipe =>
        recipe_variants?.get(recipe.name)?.get(recipe.quality) ?? null, [recipe_variants]);

    const selected: ClockAlternativeView | undefined = alternatives[selected_alternative_index];

    return {
        kepler, invalidateKepler,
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
        selected_alternative_index,
        recommendation: results_view.recommendation,
        find_note: results_view.find_note,
        deferred_find: results_view.deferred_find,
        selectAlternative,
        recommended_index,
        selectRecommended,
        pick_rule,
        pending_alternatives,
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
    };
}
