import { admitBrowser, validateAdmission, type Admission, type BrowserInput } from 'search-route';
import { BrowserAttempt } from './browserAttempt';
import type { InternalError } from '../utils/internalError';
import type { ValidationDiagnostic } from '../utils/buildValidation';
import { useSyncExternalStore } from 'react';
import type { Config, ConfigValidation, LogMessage, SerializableClockWindows, SerializableTransferHistory, PortableStateTransitionHistory, SwingBackoffReport, GenerationProgress } from 'clock-generator/browser';
import { canonicalVerificationJson, ORDINARY_MODEL_VERSION, openOrdinary, advanceOrdinary, rebindOrdinary, type OrdinaryBinding, taktWitnessTaskOf, ordinaryListing, continueOrdinaryPass, type OrdinaryState, type OrdinaryTicket, deeperVerificationSignature, fillsAreObserved, proofRequested, REGION_LAYER_LABEL, SHORT_PERIOD_CLOCK_ID, TAKT_WITNESS_MAKER } from 'clock-generator/light';
import type { ClockAlternativeContext, ClockAlternativeTask, NotMadeClock, OutputSwingReport, RegionLayerInput, SmallerTimeStudyAllowanceState } from 'clock-generator/browser';
import type { FindPreviewEntry, FindPreviewEvent, FindWithdrawal } from 'clock-generator/browser';
import type { FindPreviewTracker, coordinatedSourcesInputOf } from 'clock-generator/light';
import type { ClockAlternativeRunView, ClockAlternativeView, CraftingMachineData, FuelViewData, PricedProofRequest, ProofIdentity, ProofReplays, RecipeLookup, ShiftOptionsView, TaskRequest, WorkerRequest } from '../worker/types';
import { proofClocksOf } from '../worker/types';
import { totalTicks, CORE_LOG_PREFIX, coreSummaryOf, type CoreTally, type CoreTaskCounts } from '../worker/coreTally';
import type { RunStats } from '../utils/nerdStats';
import type { GeneratedFor } from '../utils/resultsStaleness';
import type { CheckOutcome } from '../utils/checkThenGenerate';
import type { PickRule } from '../utils/recommendedClock';
import type { GameNames } from '../utils/gameNames';
import { pendingClockName } from '../utils/strategyNames';
import type { RunStop, ShownResults } from '../utils/resultsCache';
import { openResultsStore, type ResultsStore } from '../utils/resultsStore';
import type { StartupProgress } from '../utils/startupSteps';
import { orderAlternativeTasks } from '../worker/alternativeQueue';
import type { GenerationAssumptions, PlannedResponse, PrimaryCompletedResponse, RepeatedUnitsRecovery, ShortPeriodCompletedResponse, TaskCompletedResponse } from '../worker/types';

/**
 * Where the check stands. `config` is the config the result or error is for, so the page can tell when
 * the user has changed something since.
 */
export type ValidationState =
    | { status: 'none' }
    | { status: 'running'; config: Config }
    /** `recovery`: the build holds several identical copies, clocked as given; whether one copy with Copies can be offered */
    | { status: 'valid'; config: Config; validation: ConfigValidation; recovery?: RepeatedUnitsRecovery }
    /** `crashed`: the check's worker stopped, so the build was not judged; Generate checks again */
    | { status: 'invalid'; config: Config; message: string; crashed?: boolean; recovery?: RepeatedUnitsRecovery;
        diagnostics?: ValidationDiagnostic[];
        /** An unexpected error in the check: the build was not judged, so `crashed` is set too and Generate checks again */
        internal?: InternalError };


export interface UseSimulationWorkerResult {
    kepler: import('./useKepler').KeplerCard | null;
    invalidateKepler: () => void;
    run_stats: RunStats | undefined;
    generation_assumptions: GenerationAssumptions | null;
    is_initialized: boolean;
    is_running: boolean;
    /** Progress lives outside React state so its frequent updates only re-render what reads it */
    progress_store: GenerationProgressStore;
    recipe_names: string[];
    no_quality_recipes: string[];
    /** Recipes the open list leaves out and a typed search finds */
    search_only_recipes: string[];
    item_names: string[];
    resource_names: string[];
    /** The in-game names of the ids above */
    game_names: GameNames;
    /** The crafting machines a machine can be, and the categories of the recipes they make */
    crafting_machines: CraftingMachineData;
    logs: LogMessage[];
    blueprint_string: string | null;
    transfer_history: SerializableTransferHistory | null;
    state_transition_history: PortableStateTransitionHistory | null;
    /** The selected clock's fuel use and exported fuel clocks; null when no inserter only fills a fuel slot */
    fuel_view: FuelViewData | null;
    clock_windows: SerializableClockWindows | null;
    /** Places tried for the cycle or output swing the selected clock moved; null for other clocks */
    shift_options: ShiftOptionsView | null;
    simulation_duration_ticks: number | null;
    swing_backoff_report: SwingBackoffReport | null;
    alternatives: ClockAlternativeView[];
    recommendation?: number | null;
    deferred_find?: string[];
    find_note?: { slot: { id: string; index: number }; clock: string; pass: number | null; labels: string[] } | null;
    selected_alternative_index: number;
    selectAlternative: (index: number) => void;
    /** Index of the clock the selection rule picks, whichever is selected; null while there are no clocks */
    recommended_index: number | null;
    /** Selects the recommended clock and lets the selection follow it again */
    selectRecommended: () => void;
    /** What the selection rule was given by the config of the latest generation; null before one */
    pick_rule: PickRule | null;
    /** Labels of alternatives still being generated; the finished ones are already in `alternatives` */
    pending_alternatives: string[];
    find_previews: FindPreviewEntry[];
    /** Labels of the searches deferred once a stable clock was on offer */
    skipped_searches: string[];
    /** The alternatives that could not be made, with the generator's reasons, in the order of their tasks */
    not_made: NotMadeClock[];
    /**
     * True when the searches ran because the run asked for them, by the switch or by Search deeper, not because they
     * were needed
     */
    searched_deeper: boolean;
    validation: ValidationState;
    /**
     * Checks the config and plans its transfers in a worker, without generating a clock. Resolves when the check ends;
     * `dropped` when Import, Paste, Reset or a newer check replaced it. Never rejects
     */
    validate: (config: Config) => Promise<CheckOutcome>;
    error: string | null;
    error_recovery: RepeatedUnitsRecovery | null;
    initialize: () => void;
    /** How far the start has come, for naming the step that failed or did not answer */
    startup: SimulatorStartup;
    /** Generates clocks for `config`; `searchDeeper` runs the slower searches this once, without changing what is recorded */
    runSimulation: (config: Config, streamLogs: boolean, searchDeeper?: boolean) => void;
    /** What the last Generate was for; null when nothing is generated */
    generated_for: GeneratedFor | null;
    /**
     * Drops the clocks, the log, the check's result and any generation still running (its workers are stopped), for
     * when the build is replaced as a whole (Import, Paste, Reset). The clocks on screen are set aside for the build
     * with `formKey`, so that an Undo, which puts that build back, brings them back too.
     */
    clearResults: (options?: { form_key?: string }) => void;
    /**
     * Stops the generation or the check that is running, at once: the workers doing it are replaced. What shows after
     * it is `afterCancel`'s; nothing happens when nothing runs.
     */
    cancel: () => void;
    /** The last Cancel and what it left on screen; null before one */
    last_stop: RunStop | null;
    /** The results on screen are of a run the player stopped */
    stopped_early: boolean;
    /** The clock the player picked, which the last run did not make; null when it did, or there was no pick */
    pick_gone: { label: string } | null;
    /** Bumped each time kept results come back on an empty Results (not on load) */
    restored_id: number;
    /**
     * Shows the results kept for the build with `key` (`keyToShow`): on load, or, `replace`, when Results is empty.
     * Resolves whether something was shown; a restore overtaken by a run, a clear or another restore shows nothing.
     * `announce: false` keeps a `replace` from bumping `restoredId`, for a switch of build that announces itself.
     */
    restoreResultsFor: (key: string, mode: 'load' | 'replace', options?: { announce?: boolean }) => Promise<boolean>;
    /** The kept results can be looked up (IndexedDB is open, or memory is used instead) */
    results_store_ready: boolean;
    clearLogs: () => void;
    getRecipeInfo: RecipeLookup;
}


export const PRIMARY_STEP = 'First clock';


/** The startup steps this hook takes (see StartupProgress) */
export type SimulatorStartup = Pick<StartupProgress, 'data_loaded' | 'engine_ready' | 'workers_ready'>;

export const NOT_STARTED: SimulatorStartup = { data_loaded: false, engine_ready: false, workers_ready: false };


export interface GenerationProgressStore {
    get: () => GenerationProgress | null;
    set: (progress: GenerationProgress | null) => void;
    subscribe: (listener: () => void) => () => void;
}


export function createProgressStore(): GenerationProgressStore {
    let value: GenerationProgress | null = null;
    const listeners = new Set<() => void>();
    return {
        get: () => value,
        set: (progress) => {
            value = progress;
            listeners.forEach(listener => listener());
        },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
}


export function useGenerationProgress(store: GenerationProgressStore): GenerationProgress | null {
    return useSyncExternalStore(store.subscribe, store.get);
}


export function workerPoolSize(): number {
    return Math.max(1, Math.min((navigator.hardwareConcurrency || 2) - 1, 6));
}


type PlanRequest = Extract<WorkerRequest, { type: 'plan' }>;

type PlanWait = PlanRequest['outputSwingWait'];

type PlanListing = PlanRequest['outputSwingListing'];


export type TaskAssessment = Pick<TaskRequest, 'assessedSignatures' | 'confirmationCut' | 'smallerTimeStudyAllowance' | 'listedIds'>;


// The plan request starts before preparation has produced a task list. Its primary
// assessment keeps the same ticket after open. One worker owns one live request.
export function generationRequest(generation: Generation, worker: Worker, can_reuse = false) {
    const { run_id, config, stream_logs, capture } = generation;
    const task = generation.running.get(worker);
    const ticket: OrdinaryTicket = task ? pendingTicket(generation, task.id) : {
        run: String(run_id), attempt: 1, pass: generation.find_pass, stage: stageOf(generation),
        id: 'primary', slot: 0, try: 1, kind: 'execute',
    };
    if (generation.tickets.has(worker)) throw new Error('Worker still owns a search request');
    const owned = { ...ticket, dispatch: (generation.attempt ??= new BrowserAttempt()).issue() };
    generation.tickets.set(worker, { ticket: owned, planned: false });
    const binding = task ? undefined : { original: generation.original, model: ORDINARY_MODEL_VERSION,
        continuing: generation.attempt.route?.owner };
    return { ...(binding && { binding }), ticket: owned, runId: run_id, config, streamLogs: stream_logs, ...(fillsAreObserved() && { streamFills: true as const }),
        ...(can_reuse && capture !== undefined && { keepProofReplay: true as const }) };
}


type SavedResponse = PrimaryCompletedResponse | TaskCompletedResponse | ShortPeriodCompletedResponse;

// A1 resolves the authorized deeper protocol independently for this immutable
// config and proposal. Reject the entire slot if even one attachment is absent.
function reusable(g: Generation, response: SavedResponse, task: ClockAlternativeTask,
    assessment?: TaskAssessment, previous?: TaskAssessment): boolean {
    const { ticket, resumeEvidence: evidence } = response;
    if (response.type === 'task-completed' && (response.taskId !== task.id ||
        (response.smallerTimeStudy !== undefined && task.id !== 'derived'))) return false;
    const source = g.resume;
    if (!source || !ticket || !evidence?.saved || !evidence.deeper || ticket.kind !== 'execute'
        || !/^[a-f0-9]{64}$/.test(ORDINARY_ENGINE_REVISION)
        || evidence.saved.engine !== ORDINARY_ENGINE_REVISION || evidence.deeper.engine !== ORDINARY_ENGINE_REVISION
        || ticket.id !== task.id || ticket.run !== String(response.runId) || evidence.deeper.model !== ORDINARY_MODEL_VERSION) return false;
    const short = task.id === SHORT_PERIOD_CLOCK_ID;
    const primary = task.id === 'primary';
    const pass = source.passes.get(g.plan_wait);
    const owner = short ? source.passes.get(undefined) : pass;
    const plan = owner?.planned.ticket;
    if (!plan || plan.id !== 'primary' || plan.kind !== 'execute' || plan.slot !== 0
        || plan.run !== ticket.run || plan.attempt !== ticket.attempt || plan.stage !== ticket.stage
        || (!short && plan.pass !== ticket.pass) || ticket.try !== 1) return false;
    const original = short || primary ? { id: ticket.id, label: task.label, only_when_needed: false }
        : pass?.planned.tasks.find(item => item.id === task.id);
    if (!original || (task.id === 'derived' && (!previous || !assessment))) return false;
    if (ticket.stage === 'find' && task.id === 'derived'
        && response.type === 'task-completed' && !response.smallerTimeStudy) return false;
    const runs = response.type === 'primary-completed' ? [response.primary] :
        [response.run, response.type === 'task-completed' ? response.smallerTimeStudy?.run ?? null : null];
    const clocks = runs.flatMap(proofClocksOf);
    if (evidence.saved.rows?.length !== clocks.length || evidence.deeper.rows?.length !== clocks.length) return false;
    if (Object.keys(response.proofReplays ?? {}).some(key => String(Number(key)) !== key || !clocks[Number(key)])) return false;
    for (const [index, clock] of clocks.entries()) {
        const replay = response.proofReplays?.[index];
        if (short && (replay || clock.proofIdentity)) return false;
        const row = evidence.saved.rows[index];
        if (!row || !row.origin || !Array.isArray(row.lineage) || !Number.isSafeInteger(row.ordinal) || row.ordinal < 0) return false;
        const ledger = clock.assessment.proof_ledger;
        const proof = ledger === undefined ? null : canonicalVerificationJson(replay
            ? { identity: replay.identity, ledger, recipes: replay.recipes } : ledger);
        if (row.proof !== proof || (clock.proofIdentity && !row.priceable)) return false;
        if (replay) {
            if (!row.priceable || !ledger || replay.identity?.id !== clock.id
                || typeof replay.identity.clock_sha256 !== 'string' || !replay.identity.clock_sha256.trim()
                || !Array.isArray(replay.recipes) || replay.recipes.length !== ledger.length
                || (clock.proofIdentity && !sameProofIdentity(clock.proofIdentity, replay.identity))) return false;
            if (!ledger.some((part, i) => {
                const recipe = replay.recipes[i];
                return part.part === 'recovery' && part.status !== 'not_tried' && part.loss === 'none'
                    && part.copies_run === undefined && !!recipe && 'witness' in recipe && typeof recipe.witness === 'boolean'
                    && typeof recipe.request === 'string' && recipe.request.length > 0;
            })) return false;
        } else if (row.priceable && !short && proofRequested(g.config, {})) return false;
    }
    const current = primary ? { slot: 0, attempt: 1 } : pendingTicket(g, task.id);
    const config = (original: Config, effective: Config) => ({ original, effective: {
        ...effective, overrides: { ...effective.overrides, search_for_fewer_wake_ups: true },
    } });
    const listing = (value: PlanListing) => value && JSON.stringify([value.swings, value.planned_swings, value.window_cycle_ticks]);
    const saved_wait = pass?.planned.context.output_swing_pass?.wait ?? null;
    const expected_wait = short ? null : primary
        ? (g.plan_wait === undefined ? (pass?.planned.context.output_swing_pass ? 0 : null) : g.plan_wait)
        : g.context?.output_swing_pass?.wait ?? null;
    if (evidence.saved.wait !== (short ? null : saved_wait) || evidence.deeper.wait !== expected_wait) return false;
    const saved: OrdinaryBinding = {
        ...evidence.saved, run: ticket.run, attempt: ticket.attempt, stage: ticket.stage, slot: ticket.slot, pass: ticket.pass,
        task: original, config: config(source.original, source.effective), data: source.data_revision,
        wait: short ? null : saved_wait, listing: listing(pass?.listing), observed: source.observed,
        signatures: previous?.assessedSignatures?.map(value => deeperVerificationSignature(value)) ?? [],
        listed_ids: previous?.listedIds ?? [],
        allowance: previous?.smallerTimeStudyAllowance, cut: !!previous?.confirmationCut,
    };
    return rebindOrdinary(saved, {
        ...evidence.deeper, run: String(g.run_id), attempt: current.attempt, stage: stageOf(g),
        slot: current.slot, pass: g.find_pass, task, config: config(g.original, g.config), data: g.data_revision,
        wait: expected_wait,
        listing: listing(g.plan_listing), signatures: assessment?.assessedSignatures ?? [],
        listed_ids: assessment?.listedIds ?? [],
        allowance: assessment?.smallerTimeStudyAllowance, cut: !!assessment?.confirmationCut, observed: fillsAreObserved(),
    }, response.type === 'task-completed' && task.id === 'derived' ? response.smallerTimeStudy?.run ?? null : undefined) !== undefined;
}

interface KeptSlot<Response> {
    response: Response;
    find_confirmation?: string;
}


interface KeptPass {
    stream_logs: boolean;
    listing: PlanListing;
    planned: PlannedResponse & { ticket?: OrdinaryTicket };
    primary?: KeptSlot<PrimaryCompletedResponse>;
    tasks: Map<string, KeptSlot<TaskCompletedResponse> & { assessment: TaskAssessment }>;
    confirmed_signatures: Set<string>;
}


export interface DeeperSearchSource {
    effective: Config;
    observed: boolean;
    data_revision: string;
    original: Config;
    generated_for: GeneratedFor;
    passes: Map<PlanWait, KeptPass>;
    short_period?: ShortPeriodCompletedResponse;
}


/**
 * One generation: a plan on one worker, then its tasks spread over the pool. The searches that only run when needed
 * wait for the other tasks, and are then queued or left out.
 */
export interface Generation {
    attempt?: BrowserAttempt;
    original: Config;
    data_revision: string;
    tickets: Map<Worker, { ticket: import('../worker/types').DispatchTicket; planned: boolean }>;
    search?: OrdinaryState;
    comparison_config?: Config;
    onQualifiedCompletion?: (selected: ClockAlternativeView) => void;
    assumptions: GenerationAssumptions | null;
    run_id: number;
    finding?: boolean;
    find_note?: UseSimulationWorkerResult['find_note'];
    find_winner?: NonNullable<OrdinaryState['found']>['winner'];
    find_pass: number;
    find_confirmed: Set<string>;
    find_confirmations_by_worker: Map<Worker, string>;
    find_confirmed_listed: boolean;
    find_previews: FindPreviewTracker;
    find_promotions: Map<Worker, Extract<FindPreviewEvent, { type: 'promoted' }>[]>;
    config: Config;
    stream_logs: boolean;
    context: ClockAlternativeContext | null;
    output_swing_waits: Set<number>;
    output_swing_skipped: Set<number>;
    output_swing_report?: OutputSwingReport;
    tasks: ClockAlternativeTask[];
    queue: ClockAlternativeTask[];
    /**
     * The searches that wait for every other task, and the fallbacks that wait for them too: whether they run is
     * decided from the runs before them
     */
    waiting: ClockAlternativeTask[];
    /** The searches and fallbacks that were not run */
    skipped: ClockAlternativeTask[];
    /**
     * The per-branch clock's task, which waits for every other task: it is made from their runs and the clock they recommend,
     * so it is queued once nothing else is waiting, queued or running
     */
    last: ClockAlternativeTask[];
    /**
     * The region step's task (one group's clock on every repeated group), which waits for the per-branch clock: it is made from the
     * clock every run before it recommends, so it is queued once the per-branch clock is in
     */
    region_last: ClockAlternativeTask[];
    region_deferred: boolean;
    /** Default progress saved before the listing or tightening can mutate its clocks. */
    capture?: DeeperSearchSource;
    /** A completed default generation for the same form, available for this one-run deeper search. */
    resume?: DeeperSearchSource;
    plan_wait: PlanWait;
    plan_listing: PlanListing;
    reused_pass?: KeptPass;
    reused_proofs: WeakMap<ProofIdentity, NonNullable<PricedProofRequest['replay']>['recipes']>;
    task_assessments: Map<string, TaskAssessment>;
    /** Primary run first, then ordinary tasks, then the smaller Time Study slot, then composition/region/witness */
    runs: (ClockAlternativeRunView | null)[];
    smaller_time_study_slot: number;
    /** Carried across output-swing passes so `derived` spends at most one smaller Time Study allowance per generation. */
    smaller_time_study_allowance?: SmallerTimeStudyAllowanceState;
    composition_parts: TaskCompletedResponse['compositionParts'][];
    /** The alternatives of each run that could not be made, in the order of `runs` */
    not_made: NotMadeClock[][];
    running: Map<Worker, ClockAlternativeTask>;
    done: Set<string>;
    idle: Worker[];
    completed: number;
    /** The planning worker is still assessing the primary alternative, after it sent the tasks */
    primary_pending: boolean;
    planner?: Worker;
    short_period_started: boolean;
    short_run?: ClockAlternativeRunView | null;
    tightening_target?: ClockAlternativeView;
    /** Clocks the primary alternative assesses, which a task that makes one again need not assess */
    assessed_signatures: string[];
    detail?: string;
    /** What was on screen when it started, for a Cancel to bring back */
    previous: ShownResults | null;
    generated_for: GeneratedFor;
    pick_rule: PickRule;
    searched_deeper: boolean;
    core: CoreTally;
    /** Each worker's counts of the request it finished, posted just before that request's result */
    counted: Map<Worker, CoreTaskCounts>;
}


/** End the generation and release its worker sessions. */
export function endCore(generation: Generation, workers: Worker[],
    ...end: [outcome: 'done', proof_worker?: Worker] | [outcome: 'stopped'] | [outcome: 'failed', reason: string]): void {
    const [outcome, detail] = end;
    const proof_worker = outcome === 'done' ? detail : undefined;
    const search = generation.search;
    if (search && (search.status === 'running' || search.status === 'next-pass')) {
        if (outcome === 'stopped') advanceOrdinary(search, { kind: 'cancel' });
        if (outcome === 'failed') advanceOrdinary(search,
            { kind: 'failure', scope: search.request, reason: detail, work: null });
    }
    if (outcome === 'stopped') generation.attempt?.stop('cancel');
    if (outcome === 'failed') generation.attempt?.stop('crash', detail);
    generation.tickets.clear();
    workers.forEach(worker => worker.postMessage({ type: 'core-end', ...(worker === proof_worker && { keepProof: true }) } satisfies WorkerRequest));
    console.info(`${CORE_LOG_PREFIX} ${JSON.stringify(coreSummaryOf(generation.core, performance.now(), outcome))}`);
}


export function setProofOwners(owners: WeakMap<ProofIdentity, Worker>, worker: Worker, run: ClockAlternativeRunView | null): void {
    for (const clock of proofClocksOf(run)) {
        if (clock.proofIdentity !== undefined) owners.set(clock.proofIdentity, worker);
    }
}


function rememberReusedProofs(generation: Generation, replays: ProofReplays | undefined): void {
    if (!replays || !proofRequested(generation.config, {})) return;
    for (const replay of Object.values(replays)) {
        if (replay) generation.reused_proofs.set(replay.identity, replay.recipes);
    }
}


function stageOf(generation: Generation) {
    return generation.finding ? 'find' : generation.searched_deeper ? 'improve' : 'default';
}

export function pendingTicket(generation: Generation, id: string): OrdinaryTicket {
    const ticket = generation.search?.pending.find(item => item.id === id);
    if (!ticket) throw new Error('Task was not issued by ordinary search: ' + id);
    return ticket;
}

export function recordCrash(generation: Generation, worker: Worker, reason: string): void {
    generation.attempt?.stop('crash', reason);
    const ticket = generation.tickets.get(worker)?.ticket;
    const ticks = generation.counted.get(worker)?.ticks;
    const search = generation.search;
    if (!search) return;
    if (ticket) advanceOrdinary(search, { kind: 'crash', ticket, reason,
        work: ticks === undefined ? null : totalTicks(ticks) });
    else advanceOrdinary(search, { kind: 'failure', scope: search.request, reason, work: null });
}

export function sameProofIdentity(a: ProofIdentity | undefined, b: ProofIdentity): boolean {
    return a?.id === b.id && a.clock_sha256 === b.clock_sha256;
}


/** The result fields published together, including the clocks of an in-progress run. */
export type ResultsView = Pick<UseSimulationWorkerResult,
    'recommendation' | 'deferred_find' | 'find_note' | 'run_stats' | 'generation_assumptions' | 'alternatives' | 'selected_alternative_index' | 'pending_alternatives' |
    'skipped_searches' | 'not_made' | 'searched_deeper' | 'pick_rule' | 'generated_for' | 'stopped_early' | 'pick_gone'>;


/** The counts a worker posted for the request whose result it posts now, taken so that no later result reads them */
export function takeCounts(generation: Generation, worker: Worker): CoreTaskCounts | undefined {
    const counts = generation.counted.get(worker);
    generation.counted.delete(worker);
    return counts;
}


/** The labels of the searches a generation did not run; a fallback or deferred lower swing count that was not needed is not one of them */
export const skippedSearchesOf = (generation: Generation): string[] => [
    ...generation.skipped.filter(task => !task.fallback && task.deferred_lower_swings !== true && !task.coordinated_sources && !task.region_layer && task.id !== TAKT_WITNESS_MAKER).map(pendingClockName),
    ...(generation.region_deferred ? [REGION_LAYER_LABEL] : []),
];


export const emptyResults = (): ResultsView => ({
    recommendation: undefined, find_note: undefined, deferred_find: undefined,
    run_stats: undefined, generation_assumptions: null, alternatives: [], selected_alternative_index: 0, pending_alternatives: [],
    skipped_searches: [], not_made: [], searched_deeper: false, pick_rule: null, generated_for: null, stopped_early: false, pick_gone: null,
});


export function withdrawFindPreviews(generation: Generation, reason: FindWithdrawal): void {
    for (const preview of generation.find_previews.entries()) {
        if (preview.reason === undefined) generation.find_previews.accept({ type: 'withdrawn', id: preview.id, reason });
    }
}


export function takeFindConfirmation(generation: Generation, worker: Worker, runs: readonly (ClockAlternativeRunView | null)[]): string | undefined {
    const confirmation = generation.find_confirmations_by_worker.get(worker);
    generation.find_confirmations_by_worker.delete(worker);
    const signatures = generation.capture?.passes.get(generation.plan_wait)?.confirmed_signatures;
    if (confirmation !== undefined && signatures !== undefined) {
        const remember = (part: ClockAlternativeRunView | null): void => {
            if (part === null) return;
            if (part.alternatives.some(clock => clock.id === confirmation)) signatures.add(part.signature);
            part.also?.forEach(remember);
        };
        runs.forEach(remember);
    }
    return confirmation;
}


/** A reordered slot may list the confirmed clock under its own alternative ID. Match before rebasing the signature. */
function restoreFindConfirmation(generation: Generation, run: ClockAlternativeRunView | null, confirmation: string | undefined): void {
    if (confirmation !== undefined) generation.find_confirmed.add(confirmation);
    const signatures = generation.reused_pass?.confirmed_signatures;
    if (run === null || signatures === undefined || signatures.size === 0) return;
    const restore = (part: ClockAlternativeRunView): void => {
        if (signatures.has(part.signature)) {
            part.alternatives.forEach(clock => generation.find_confirmed.add(clock.id));
        }
        part.also?.forEach(restore);
    };
    restore(run);
}


export function visibleFindPreviews(generation: Generation): FindPreviewEntry[] {
    return generation.find_previews.visible(!generation.find_confirmed_listed);
}


export function finishFindPreview(generation: Generation, worker: Worker, runs: readonly (ClockAlternativeRunView | null)[]): void {
    const promotions = generation.find_promotions.get(worker);
    if (promotions === undefined) return;
    generation.find_promotions.delete(worker);
    const listed = rankedGeneration(generation).alternatives;
    for (const promotion of promotions) {
        const kept = (attempt: ClockAlternativeRunView | null): boolean => attempt !== null
            && (attempt.alternatives.some(clock => clock.id === promotion.clock && listed.includes(clock)) || (attempt.also?.some(kept) ?? false));
        generation.find_previews.accept(runs.some(kept) ? promotion : { type: 'withdrawn', id: promotion.id, reason: 'deduplicated' });
    }
}


/**
 * Engine listing of the current prefix. The short clock participates only in table presentation.
 */
function ordinaryRun(run: ClockAlternativeRunView | null, lineage: string[] = []): OrdinaryState['runs'][number] {
    if (!run) return null;
    const parent = [...lineage, run.signature];
    const project = (clock: ClockAlternativeView) => ({
        id: clock.id, label: clock.label, ranking: clock.ranking, qualification: clock.qualification,
        assessment: { holds: clock.assessment.holds }, verdict: clock.verdict, judged_output_wait: clock.judged_output_wait,
        origin: JSON.stringify(clock.strategy ?? clock.id), lineage: parent,
        proof: clock.proofIdentity && JSON.stringify(clock.proofIdentity),
        tightenInput: clock.tightenInput, blueprintString: clock.blueprintString, window_merge_cost: clock.windowMergeCost, outputSwingQualified: clock.outputSwingQualified,
    });
    return {
        signature: run.signature, alternatives: run.alternatives.map(project),
        merged_windows: run.merged_windows && Object.fromEntries(Object.entries(run.merged_windows)
            .map(([index, clock]) => [index, project(clock)])),
        also: run.also?.map(child => ordinaryRun(child, parent)!),
    };
}

export function rankedGeneration(generation: Generation, use_merged_windows = false) {
    const search = generation.search!;
    const result = use_merged_windows && search.result ? search.result : ordinaryListing(search, use_merged_windows);
    const slots = generation.runs.map(proofClocksOf);
    const alternatives: ClockAlternativeView[] = [];
    const short = proofClocksOf(generation.short_run ?? null);
    const extra: ClockAlternativeView[] = [];
    const occurrences = result.occurrences.map(row => {
        if (row.slot === -1) extra.push(short[row.offset]);
        else alternatives.push(slots[row.slot][row.offset]);
        return JSON.stringify([row.run, row.attempt, row.stage, row.pass, row.slot, row.task, row.origin, row.lineage, row.ordinal]);
    });
    const ranks: number[] = [];
    result.table_order.forEach((index, place) => { ranks[index] = place + 1; });
    return { alternatives, order: result.order.filter(index => index < alternatives.length),
        selected_index: result.display ?? 0, recommendation: result.recommendation, ranks, occurrences,
        extra, preferred: result.preferred, display: result.display };
}


export function regionInputOf(generation: Generation): RegionLayerInput | null {
    const regions = generation.context?.regions;
    const so_far = rankedGeneration(generation);
    const clock = so_far.alternatives[so_far.selected_index];
    if (regions === undefined || clock === undefined || clock.id === SHORT_PERIOD_CLOCK_ID) return null;
    return { regions, recommended: { id: clock.id, wake_ups: clock.assessment.wake_ups_per_minute, window_cycle_ticks: clock.simulationDurationTicks,
        windows: clock.clockWindows } };
}


/** A replay uses the display order so earlier slots have arrived before their signatures are read. */
export function queueOf(generation: Generation, tasks: ClockAlternativeTask[]): ClockAlternativeTask[] {
    return generation.resume || generation.finding ? tasks : orderAlternativeTasks(tasks);
}


function runSlotOf(generation: Generation, task_id: string): number {
    return generation.search!.names.indexOf(task_id);
}


function browserInput(g: Generation, record: Admission): BrowserInput {
    return {
        run: String(g.run_id), stage: stageOf(g), pass: g.find_pass, original: g.original,
        effective: g.config, normalized: record.normalized, data: g.data_revision, model: ORDINARY_MODEL_VERSION,
        engine: ORDINARY_ENGINE_REVISION, available: true, verification: true,
        options: { streamLogs: g.stream_logs }, limit: record.limit, wait: g.plan_wait, listing: g.plan_listing,
    };
}

function prepareSearch(generation: Generation, response: PlannedResponse, reused: boolean): OrdinaryState {
    const pass = {
        tasks: response.tasks, cycle: response.context.window_cycle_ticks, initial: response.context.initial_task_ids,
        primary_signature: response.primarySignature ?? undefined, reused_plan: reused,
        witness: taktWitnessTaskOf(generation.config, []) ?? undefined,
        output: response.context.output_swing_pass, skipped: response.context.output_swing_skipped,
    };
    // continuePass marks only the predecessor status. Keep that write local until commit.
    if (generation.search) {
        if (!reused) {
            if (!response.admission) throw new Error('Missing continuation');
            const owner = validateAdmission(browserInput(generation, response.admission), response.admission);
            if (canonicalVerificationJson(owner) !== canonicalVerificationJson(generation.attempt?.route?.owner))
                throw new Error('Changed search owner');
        }
        return continueOrdinaryPass({ ...generation.search }, pass);
    }
    const request: OrdinaryState['request'] = {
        ...pass, run: String(generation.run_id), stage: stageOf(generation), attempt: 1, pass: generation.find_pass,
        original: generation.original, effective: generation.config, data: generation.data_revision,
        options: { streamLogs: generation.stream_logs }, model: ORDINARY_MODEL_VERSION, resume: Boolean(generation.resume),
        deeper: generation.searched_deeper, exhaustive: false, host: 'browser', wait_before_tightening: true,
    };
    // A tentative replay cannot claim the attempt until rebind and settlement succeed.
    if (reused) return openOrdinary(request);
    const record = response.admission;
    if (!record) throw new Error('Missing ordinary admission');
    return (generation.attempt ??= new BrowserAttempt()).start(browserInput(generation, record), record, () => openOrdinary(request));
}

export function acceptPlan(generation: Generation, response: PlannedResponse,
    search = prepareSearch(generation, response, generation.reused_pass !== undefined)): void {
    if (generation.search) generation.search.status = 'advanced';
    generation.search = search;
    generation.assumptions = { ...response.assumptions, complete: false };
    generation.comparison_config = response.comparisonConfig;
    generation.context = response.context;
    const tasks = generation.search.slots.map(({ slot, group, ...task }) => {
        void slot;
        void group;
        return task;
    });
    generation.tasks = tasks;
    generation.smaller_time_study_slot = generation.search.smaller;
    generation.runs = [null, ...tasks.map(() => null), null];
    generation.composition_parts = [];
    generation.not_made = [[], ...tasks.map(() => []), []];
    generation.waiting = tasks.filter(task => task.only_when_needed && !task.coordinated_sources && !task.region_layer);
    generation.last = tasks.filter(task => task.coordinated_sources === true);
    generation.region_last = tasks.filter(task => task.region_layer === true);
    generation.queue = queueOf(generation, tasks.filter(task => !task.only_when_needed && !task.coordinated_sources && !task.region_layer));
    generation.primary_pending = true;
    generation.assessed_signatures = response.primarySignature === null ? [] : [response.primarySignature];
}


export function settleSlot(search: OrdinaryState, id: string, run: ClockAlternativeRunView | null,
    counts?: CoreTaskCounts, smaller?: TaskCompletedResponse['smallerTimeStudy'], reused = false, allowance?: SmallerTimeStudyAllowanceState): boolean {
    const ticket = search.pending.find(item => item.id === id);
    if (!ticket) return false;
    const work = reused ? 0 : counts?.ticks === undefined ? null : totalTicks(counts.ticks);
    return advanceOrdinary(search, { kind: 'reply', ticket, work,
        run: ordinaryRun(run), allowance, smaller: smaller && ordinaryRun(smaller.run) });
}

export function acceptPrimary(generation: Generation, response: PrimaryCompletedResponse): void {
    generation.runs[0] = response.primary;
    generation.composition_parts[0] = response.compositionParts;
    generation.not_made[0] = response.notMade ?? [];
    generation.primary_pending = false;
    generation.planner = undefined;
    generation.completed++;
}


export function acceptTask(generation: Generation, response: TaskCompletedResponse): void {
    const index = runSlotOf(generation, response.taskId);
    generation.runs[index] = response.run;
    generation.composition_parts[index] = response.compositionParts;
    generation.not_made[index] = response.notMade ?? [];
    const search = generation.search!;
    // A Find winner already present at child arrival suppresses that arrival.
    if (response.smallerTimeStudy !== undefined && response.taskId === 'derived' && !search.request.nested
        && (search.request.stage !== 'find' || !search.found || search.found.slot === search.smaller)) {
        generation.runs[generation.smaller_time_study_slot] = response.smallerTimeStudy.run;
        generation.composition_parts[generation.smaller_time_study_slot] = response.smallerTimeStudy.compositionParts;
    }
    if (response.smallerTimeStudyAllowance !== undefined) {
        generation.smaller_time_study_allowance = response.smallerTimeStudyAllowance;
    }
}


// Copy only metadata paths touched by replay. Proof ledgers, histories and bytes stay shared.
function replayRun(run: ClockAlternativeRunView, short: boolean): ClockAlternativeRunView {
    const row = (clock: ClockAlternativeView) => ({
        ...clock, assumptions: { ...clock.assumptions,
            overrides: { ...clock.assumptions.overrides, search_for_fewer_wake_ups: true } },
    });
    return {
        ...run, signature: short ? run.signature : deeperVerificationSignature(run.signature),
        alternatives: run.alternatives.map(row),
        ...(run.merged_windows && { merged_windows: Object.fromEntries(Object.entries(run.merged_windows)
            .map(([key, clock]) => [key, row(clock)])) }),
        ...(!short && run.wider_composition && { wider_composition: { ...run.wider_composition,
            signature: deeperVerificationSignature(run.wider_composition.signature) } }),
        ...(run.also && { also: run.also.map(child => replayRun(child, short)) }),
    };
}

// Invalid saved inputs are cache misses. Keep planner errors outside this boundary.
function prepareReplay(g: Generation, response: SavedResponse, task: ClockAlternativeTask,
    assessment?: TaskAssessment, previous?: TaskAssessment) {
    try {
        if (!reusable(g, response, task, assessment, previous)) return;
        const source = response.type === 'primary-completed' ? response.primary : response.run;
        const child = response.type === 'task-completed' ? response.smallerTimeStudy : undefined;
        const run = source === null ? null : replayRun(source, task.id === SHORT_PERIOD_CLOCK_ID);
        const smaller = child && { ...child, run: child.run === null ? null : replayRun(child.run, false) };
        const runs = [run, smaller?.run ?? null];
        if (response.proofReplays && proofRequested(g.config, {})) {
            for (const [index, clock] of runs.flatMap(proofClocksOf).entries()) {
                const replay = response.proofReplays[index];
                if (replay) clock.proofIdentity = replay.identity;
            }
        }
        return { run, smaller };
    } catch {
        return;
    }
}

export function reuseTask(g: Generation, task: ClockAlternativeTask,
    response: TaskCompletedResponse | ShortPeriodCompletedResponse, assessment?: TaskAssessment,
    previous?: TaskAssessment, confirmation?: string): boolean {
    const prepared = prepareReplay(g, response, task, assessment, previous);
    if (!prepared || !g.search || !settleSlot(g.search, task.id, prepared.run, undefined, prepared.smaller,
        true, response.type === 'task-completed' ? response.smallerTimeStudyAllowance : undefined)) return false;
    rememberReusedProofs(g, response.proofReplays);
    if (response.type === 'task-completed') {
        restoreFindConfirmation(g, response.run, confirmation);
        restoreFindConfirmation(g, response.smallerTimeStudy?.run ?? null, confirmation);
        acceptTask(g, { ...response, run: prepared.run, smallerTimeStudy: prepared.smaller });
    } else {
        g.short_period_started = true;
        g.short_run = prepared.run;
    }
    return true;
}

export function reusePlan(generation: Generation, reportProgress: (generation: Generation) => void): boolean {
    if (fillsAreObserved()) return false;
    const kept = generation.resume?.passes.get(generation.plan_wait);
    if (!kept?.primary) return false;
    const before = kept.listing;
    const now = generation.plan_listing;
    if (before?.swings !== now?.swings || before?.planned_swings !== now?.planned_swings
        || before?.window_cycle_ticks !== now?.window_cycle_ticks) return false;
    const primary = kept.primary.response;
    const prepared = prepareReplay(generation, primary, { id: 'primary', label: 'Primary', only_when_needed: false });
    if (!prepared) return false;
    let plan: PlannedResponse;
    let candidate: OrdinaryState;
    const record = kept.planned.admission;
    const ticket = kept.planned.ticket;
    const source = generation.resume;
    if (!source || !ticket || !record || ticket.dispatch !== primary.ticket?.dispatch || !ticket.dispatch) return false;
    try {
        // prepareReplay has already checked full verification rows and rebound
        // proofs. Check the preparation from that exact source pass as well.
        validateAdmission({ ...browserInput(generation, record), run: ticket.run, stage: ticket.stage,
            pass: ticket.pass, original: source.original, effective: source.effective, data: source.data_revision,
            options: { streamLogs: kept.stream_logs }, listing: kept.listing }, record);
        const signature = kept.planned.primarySignature;
        plan = { ...kept.planned, primarySignature: signature === null ? null : deeperVerificationSignature(signature) };
        candidate = prepareSearch(generation, plan, true);
    } catch {
        return false;
    }
    if (!settleSlot(candidate, 'primary', prepared.run, undefined, undefined, true)) return false;
    if (!generation.search) {
        // The staged A4 replay has no worker dispatch. Admit only after it
        // settles, so rejection cannot leave a live owner before a fresh plan.
        const input = browserInput(generation, record);
        input.normalized = { ...record.normalized, overrides: {
            ...(record.normalized as Config).overrides, search_for_fewer_wake_ups: true,
        } };
        const attempt = new BrowserAttempt();
        try {
            attempt.start(input, admitBrowser(input), () => candidate);
        } catch (error) {
            attempt.stop('crash', error);
            return false;
        }
        generation.attempt = attempt;
    }
    generation.reused_pass = kept;
    acceptPlan(generation, plan, candidate);
    restoreFindConfirmation(generation, primary.primary, kept.primary.find_confirmation);
    rememberReusedProofs(generation, primary.proofReplays);
    reportProgress(generation);
    acceptPrimary(generation, { ...primary, primary: prepared.run });
    return true;
}


/** A run for `coordinatedSourcesInputOf`: its alternatives that carry a strategy (a live generation's all do; a clock kept before it was carried does not) */
export function withStrategies(run: ClockAlternativeRunView | null): Parameters<typeof coordinatedSourcesInputOf>[0][number] {
    if (run === null) return null;
    return {
        signature: run.signature,
        parts: run.parts,
        wider_composition: run.wider_composition,
        alternatives: run.alternatives.flatMap(({ id, strategy, ranking }) => strategy === undefined ? [] : [{ id, strategy, ranking }]),
        also: run.also?.map(withStrategies).filter(also => also !== null),
    };
}


/** The kept results, opened once for the page (StrictMode mounts the hook twice) */
let shared_results_store: Promise<ResultsStore> | null = null;

export const resultsStore = () => (shared_results_store ??= openResultsStore());
