import { settleSlot, type TaskAssessment } from '@/worker/ordinaryTasks';
import { reusable, stageOf, pendingTicket } from './workerReplay';
import { admitBrowser, validateAdmission, type Admission, type BrowserInput } from 'clock-generator/search-route';
import { BrowserAttempt } from './browserAttempt';
import { heldMatchesWait, type HeldClock } from './heldClock';
import type { InternalError } from '@/utils/internalError';
import type { ValidationDiagnostic } from '@/utils/buildValidation';
import type { Config, ConfigValidation, LogMessage, SerializableClockWindows, SerializableTransferHistory, PortableStateTransitionHistory, SwingBackoffReport, ClockAlternativeContext, ClockAlternativeTask, NotMadeClock, OutputSwingReport, RegionLayerInput, FindPreviewEntry, FindPreviewEvent, FindWithdrawal } from 'clock-generator/browser';
import { followChange, withLongerRun, canonicalVerificationJson, ORDINARY_MODEL_VERSION, openOrdinary, advanceOrdinary, taktWitnessTaskOf, ordinaryListing, continueOrdinaryPass, outputSwingLimitInsights, qualifiesAtOutputWait, type OrdinaryState, type OrdinaryTicket, type RankingModelId, type RatedClockLoss, type SelectedClockCheck, deeperVerificationSignature, fillsAreObserved, proofRequested, REGION_LAYER_LABEL, TAKT_WITNESS_MAKER } from 'clock-generator/light';
import type { FindPreviewTracker } from 'clock-generator/light';
import type { CraftingMachineData, DispatchTicket, PricedProofRequest, ProofIdentity, ProofReplays, RecipeLookup, WorkerRequest, PlannedResponse, PrimaryCompletedResponse, RepeatedUnitsRecovery, TaskCompletedResponse } from '@/worker/types';
import type { ClockAlternativeRunView, ClockAlternativeView, FuelViewData, ShiftOptionsView, GenerationAssumptions, LongerCheckOutcome } from '@/worker/resultTypes';
import { proofClocksOf } from '@/worker/types';
import { totalTicks, CORE_LOG_PREFIX, coreSummaryOf, type CoreTally, type CoreTaskCounts } from '@/worker/coreTally';
import type { RunStats } from '@/utils/nerdStats';
import type { KeptBuildPicture } from '@/utils/layoutBuildPicture';
import type { GeneratedFor } from '@/utils/resultsStaleness';
import type { CheckOutcome } from '@/utils/checkThenGenerate';
import { recommendedIndexOf, type OrdinaryRow, type PickRule } from '@/features/results';
import { withOtherClocksOf } from '@/utils/checkedLanes';
import type { GameNames } from '@/utils/gameNames';
import { pendingClockName } from '@/utils/strategyNames';
import { ordinaryListing as isOrdinaryListing, type KeptPick } from '@/features/results/selection';
import type { LongerCheckRun } from './manualLongerCheck';
import type { KeptResults, RunStop, ShownResults } from '@/features/results/storage/keptResults';
import type { StartupProgress } from '@/utils/startupSteps';
import { reportProgress, type GenerationProgressStore } from './progress/generationProgress';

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
    /** Stack sizes of all items from the game data */
    item_stack_sizes: Readonly<Record<string, number>>;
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
    /** Ranking model identifier that led the generation and search; null before any result */
    ranking_model: string | null;
    /** Ranking model currently ordering the displayed list; always opens on Axiom and is never persisted */
    display_ranking_model: RankingModelId;
    selectDisplayRankingModel: (model: RankingModelId) => void;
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
    /** The longest wait of an output inserter that the generation worked with, null where no clock keeps to one; undefined where it set none */
    output_wait?: number | null;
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
    runSimulation: (config: Config, streamLogs: boolean, searchDeeper?: boolean, picture?: KeptBuildPicture | null) => void;
    /** What the last Generate was for; null when nothing is generated */
    generated_for: GeneratedFor | null;
    /**
     * Drops the clocks, the log, the check's result and any generation still running (its workers are stopped), for
     * when the build is replaced as a whole (Import, Paste, Reset). The clocks on screen are set aside for the build
     * with `form_key`. Clearing the outgoing build during Undo preserves that fallback.
     */
    clearResults: (options?: { form_key?: string } | 'undo') => void;
    discardDroppedResults: () => void;
    /**
     * Stops the generation or the check that is running, at once: the workers doing it are replaced. What shows after
     * it is `afterCancel`'s; nothing happens when nothing runs.
     */
    cancel: () => void;
    /** The last Cancel and what it left on screen; null before one */
    last_stop: RunStop | null;
    /** The results on screen are of a run the player stopped */
    stopped_early: boolean;
    /**
     * The clock the player picked, once a change of the list during a run or the return of kept results left it out. Kept
     * after the run ends, until the next pick, Select recommended, run or clear; null when no pick was lost
     */
    pick_gone: { label: string } | null;
    /** Bumped each time kept results come back on an empty Results (not on load) */
    restored_id: number;
    /**
     * Shows the results kept for the build with `key` (`keyToShow`): on load, or, `replace`, when Results is empty.
     * Resolves whether something was shown; an overtaken read cannot signal that the view is ready.
     * `announce: false` keeps a `replace` from bumping `restoredId`, for a switch of build that announces itself.
     */
    restoreResultsFor: (key: string, mode: 'load' | 'replace', options?: { announce?: boolean }) => Promise<boolean | 'superseded'>;
    /** The kept results can be looked up (IndexedDB is open, or memory is used instead) */
    results_store_ready: boolean;
    /** Active or recently failed manual longer stability check; null when idle. */
    longer_check_run: LongerCheckRun | null;
    /** Runs the independent longer stability check on one unchecked clock after generation or reload. */
    runLongerCheck: (index: number) => void;
    /** Stops the running manual longer stability check, leaving the clock unchecked. */
    stopLongerCheck: () => void;
    clearLogs: () => void;
    getRecipeInfo: RecipeLookup;
}


/** The startup steps this hook takes (see StartupProgress) */
export type SimulatorStartup = Pick<StartupProgress, 'data_loaded' | 'engine_ready' | 'workers_ready'>;

export const NOT_STARTED: SimulatorStartup = { data_loaded: false, engine_ready: false, workers_ready: false };


export function workerPoolSize(): number {
    return Math.max(1, Math.min((navigator.hardwareConcurrency || 2) - 1, 6));
}


type PlanRequest = Extract<WorkerRequest, { type: 'plan' }>;

export type PlanWait = PlanRequest['outputSwingWait'];

export type PlanListing = PlanRequest['outputSwingListing'];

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


export type SavedResponse = PrimaryCompletedResponse | TaskCompletedResponse;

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
}

export function rememberProofReplays(generation: Generation, runs: readonly (ClockAlternativeRunView | null)[], replays: ProofReplays | undefined): void {
    if (!replays) return;
    for (const [index, clock] of runs.flatMap(proofClocksOf).entries()) {
        const replay = replays[index];
        if (replay) generation.proof_replays.set(clock, replay);
    }
}

export function taskRunsViewOf(generation: Generation): (ClockAlternativeRunView | null)[] {
    const held = generation.search?.held_slot;
    return held === undefined ? generation.runs : generation.runs.map((run, index) => index === held ? null : run);
}

/** The priced proof a finished generation asked for, with the selected clock it belongs to */
export interface FinishedProof {
    worker: Worker;
    run_id: number;
    identity: ProofIdentity;
    occurrence: string;
    output: string;
    held?: HeldClock;
}


/**
 * One generation: a plan on one worker, then its tasks spread over the pool. The searches that only run when needed
 * wait for the other tasks, and are then queued or left out.
 */
export interface Generation {
    attempt?: BrowserAttempt;
    original: Config;
    data_revision: string;
    tickets: Map<Worker, { ticket: DispatchTicket; planned: boolean }>;
    search?: OrdinaryState;
    assumptions: GenerationAssumptions | null;
    run_id: number;
    finding?: boolean;
    find_note?: UseSimulationWorkerResult['find_note'];
    find_pass: number;
    find_confirmed: Set<string>;
    find_confirmations_by_worker: Map<Worker, string>;
    find_confirmed_listed: boolean;
    find_previews: FindPreviewTracker;
    find_promotions: Map<Worker, Extract<FindPreviewEvent, { type: 'promoted' }>[]>;
    config: Config;
    stream_logs: boolean;
    context: ClockAlternativeContext | null;
    output_swing_report?: OutputSwingReport;
    tasks: ClockAlternativeTask[];
    /**
     * The searches that wait for every other task, and the fallbacks that wait for them too: whether they run is
     * decided from the runs before them
     */
    waiting: ClockAlternativeTask[];
    /** The searches and fallbacks that were not run */
    skipped: ClockAlternativeTask[];
    composition_deferred: boolean;
    region_deferred: boolean;
    /** Default progress saved before the listing or tightening can mutate its clocks. */
    capture?: DeeperSearchSource;
    /** A completed default generation for the same form, available for this one-run deeper search. */
    resume?: DeeperSearchSource;
    /** Checked recommendation from a completed default generation for the same build, carried into a deeper search. */
    held?: HeldClock;
    /** Previous in-memory held clock before this run started, restored if Cancel brings back the previous results. */
    previous_held?: HeldClock;
    plan_wait: PlanWait;
    plan_listing: PlanListing;
    reused_pass?: KeptPass;
    reused_proofs: WeakMap<ProofIdentity, NonNullable<PricedProofRequest['replay']>['recipes']>;
    /** Proof replays returned by worker replies in this generation, keyed by clock view for carrying a sampled held clock. */
    proof_replays: WeakMap<ClockAlternativeView, NonNullable<ProofReplays[number]>>;
    task_assessments: Map<string, TaskAssessment>;
    /** Primary run first, then ordinary tasks, then the smaller Time Study slot, then composition/region/witness */
    runs: (ClockAlternativeRunView | null)[];
    smaller_time_study_slot: number;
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
    tightening_target?: ClockAlternativeView;
    /** The runs before the tightening, which come back where its clock is refused */
    untightened?: (ClockAlternativeRunView | null)[];
    /** The clocks next to the settings of Coordinated Sources, which the planner may take one of */
    neighbours?: ClockAlternativeRunView[];
    /** The clock that Coordinated Sources displaced, shortened, which the planner may take */
    displaced?: ClockAlternativeRunView | null;
    /** The best pre-composition clock shortened to 0 wakeups before Coordinated Sources */
    pre_tightened?: ClockAlternativeRunView | null;
    /** How many of the planner's changes `runs` has (`followChecks`) */
    followed_changes: number;
    detail?: string;
    /** What was on screen when it started, for a Cancel to bring back */
    previous: ShownResults | null;
    generated_for: GeneratedFor;
    pick_rule: PickRule;
    searched_deeper: boolean;
    /** The strategy that runs last is left out: the comparison runs it alone beside this generation */
    without_last_step: boolean;
    /** The clock that the user picked while only the strategy that runs last was left. It stays open at the end. */
    pick_in_last_step?: KeptPick;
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
    const ranking_model = search?.request.model ?? ORDINARY_MODEL_VERSION;
    console.info(`${CORE_LOG_PREFIX} ${JSON.stringify(coreSummaryOf(generation.core, performance.now(), outcome, ranking_model))}`);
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

/** The result fields published together, including the clocks of an in-progress run. */
export type ResultsView = Pick<UseSimulationWorkerResult,
    'ranking_model' | 'recommendation' | 'deferred_find' | 'find_note' | 'run_stats' | 'generation_assumptions' | 'alternatives' | 'selected_alternative_index' | 'pending_alternatives' | 'output_wait' |
    'skipped_searches' | 'not_made' | 'searched_deeper' | 'pick_rule' | 'generated_for' | 'stopped_early' | 'pick_gone'> & {
    /** Engine-published Axiom default index for the current `alternatives` listing (e.g. live output-swing `display`). */
    axiom_default_index: number | null;
    /** Whether the currently visible selection was explicitly chosen; preserved across pass transitions and errors until the listing changes. */
    has_explicit_selection: boolean;
};


/** The counts a worker posted for the request whose result it posts now, taken so that no later result reads them */
export function takeCounts(generation: Generation, worker: Worker): CoreTaskCounts | undefined {
    const counts = generation.counted.get(worker);
    generation.counted.delete(worker);
    return counts;
}


/** The labels of the searches a generation did not run; a fallback or deferred lower swing count that was not needed is not one of them */
export const skippedSearchesOf = (generation: Generation): string[] => [
    ...generation.skipped.filter(task => !task.fallback && task.deferred_lower_swings !== true && !task.coordinated_sources && !task.copies_layer && !task.region_layer && task.id !== TAKT_WITNESS_MAKER).map(pendingClockName),
    ...(generation.region_deferred ? [REGION_LAYER_LABEL] : []),
];


export const emptyResults = (): ResultsView => ({
    ranking_model: null, recommendation: undefined, find_note: undefined, deferred_find: undefined,
    run_stats: undefined, generation_assumptions: null, alternatives: [], selected_alternative_index: 0, axiom_default_index: null, has_explicit_selection: false, pending_alternatives: [], output_wait: undefined,
    skipped_searches: [], not_made: [], searched_deeper: false, pick_rule: null, generated_for: null, stopped_early: false, pick_gone: null,
});

/** Resolve the explicit automatic longer-check outcome without mutating assessment or ranking. */
function longerCheckOf(
    clock: ClockAlternativeView,
    checks: readonly { clock: string; check: SelectedClockCheck<RatedClockLoss> }[] | undefined,
): LongerCheckOutcome {
    if (clock.assessment?.longer_run !== undefined) return clock.assessment.longer_run;
    if (clock.finished !== undefined && checks !== undefined && checks.length > 0) {
        const key = JSON.stringify(clock.finished);
        const match = checks.find(entry => entry.clock === key);
        if (match !== undefined) return match.check;
    }
    return { answer: 'unchecked' };
}

/** Reuse the engine-published Axiom default for the current listing, falling back safely if unset or out of range. */
export function axiomDefaultOf(view: ResultsView): number | null {
    const index = view.axiom_default_index;
    if (index !== null && index >= 0 && index < view.alternatives.length) return index;
    return recommendedIndexOf(view.alternatives);
}

/** Build the annotated display rows for a live or finished generation listing. */
export function buildPublishedListing(
    generation: Generation,
    combined: ReturnType<typeof rankedGeneration>,
): { listed: ClockAlternativeView[]; wait: number | null | undefined; axiom_default: number | null } {
    const insight = generation.output_swing_report === undefined ? [] : outputSwingLimitInsights(generation.output_swing_report);
    const wait = generation.output_swing_report?.wait;
    // Apply effective output wait directly to display rows so it travels through cloned and reduced saves.
    const effective_wait = generation.output_swing_report === undefined ? generation.context?.output_swing_pass?.wait : wait;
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
        return { ...(isOrdinaryListing(clock) && { planner: 'ordinary' as const }), ...clock, occurrence, ordinary, longer_check: longerCheckOf(clock, generation.search?.checks) };
    });
    return { listed, wait, axiom_default: combined.display ?? preferred };
}

/** Snapshot the generation's clocks so far into the persisted `KeptResults` shape. */
export function buildKeptResults(generation: Generation, view: ResultsView, stopped: boolean): KeptResults {
    return {
        planner: 'ordinary',
        ranking_model: view.ranking_model ?? generation.search?.request.model ?? ORDINARY_MODEL_VERSION,
        generatedFor: generation.generated_for,
        generationAssumptions: generation.assumptions === null ? null : { ...generation.assumptions, complete: !stopped },
        alternatives: view.alternatives,
        runStats: view.run_stats,
        pickRule: generation.pick_rule,
        skippedSearches: skippedSearchesOf(generation),
        notMade: generation.not_made.flat(),
        searchedDeeper: generation.searched_deeper,
        stopped,
        lean: false,
    };
}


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

export function rankedGeneration(generation: Generation, use_merged_windows = false) {
    const search = generation.search!;
    const result = use_merged_windows && search.result ? search.result : ordinaryListing(search, use_merged_windows);
    const slots = generation.runs.map(proofClocksOf);
    const alternatives: ClockAlternativeView[] = [];
    const occurrences = result.occurrences.map(row => {
        alternatives.push(slots[row.slot][row.offset]);
        return JSON.stringify([row.run, row.attempt, row.stage, row.pass, row.slot, row.task, row.origin, row.lineage, row.ordinal]);
    });
    const ranks: number[] = [];
    result.table_order.forEach((index, place) => { ranks[index] = place + 1; });
    return { alternatives, order: result.order, ranking_model: result.ranking_model,
        selected_index: result.display ?? 0, recommendation: result.recommendation, ranks, occurrences,
        preferred: result.preferred, display: result.display };
}


export function regionInputOf(generation: Generation): RegionLayerInput | null {
    const regions = generation.context?.regions;
    const so_far = rankedGeneration(generation);
    const clock = so_far.alternatives[so_far.selected_index];
    if (regions === undefined || clock === undefined) return null;
    return { regions, recommended: { id: clock.id, wake_ups: clock.assessment.wake_ups_per_minute, window_cycle_ticks: clock.simulationDurationTicks,
        windows: clock.clockWindows } };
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
    const held = heldMatchesWait(generation.held, generation.plan_wait) ? generation.held!.planner : undefined;
    const pass = {
        tasks: generation.without_last_step ? response.tasks.filter(task => !task.runs_last) : response.tasks, cycle: response.context.window_cycle_ticks, initial: response.context.initial_task_ids,
        primary_signature: response.primarySignature ?? undefined, reused_plan: reused,
        witness: taktWitnessTaskOf(generation.config, []) ?? undefined,
        output: response.context.output_swing_pass, skipped: response.context.output_swing_skipped,
        ...(held !== undefined && { held }),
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
    generation.context = response.context;
    const tasks = generation.search.slots.map(({ slot, group, ...task }) => {
        void slot;
        void group;
        return task;
    });
    generation.tasks = tasks;
    generation.smaller_time_study_slot = generation.search.smaller;
    const held_slot = generation.search.held_slot;
    const held_matches = held_slot !== undefined && heldMatchesWait(generation.held, generation.plan_wait);
    const held_view = held_matches ? generation.held!.view : null;
    if (held_matches && generation.held?.proof_replay) {
        generation.reused_proofs.set(generation.held.proof_replay.identity, generation.held.proof_replay.recipes);
    }
    generation.runs = generation.search.names.map((_, index) => index === held_slot ? held_view : null);
    generation.untightened = undefined;
    generation.neighbours = undefined;
    generation.displaced = undefined;
    generation.pre_tightened = undefined;
    generation.followed_changes = 0;
    generation.composition_parts = [];
    generation.not_made = generation.search.names.map(() => []);
    generation.waiting = tasks.filter(task => task.only_when_needed && !task.coordinated_sources && !task.region_layer);
    generation.primary_pending = true;
}

/** Takes over what the planner changed in its runs after it checked the selected clock */
export function followChecks(generation: Generation): void {
    const changes = generation.search?.changes ?? [];
    for (; generation.followed_changes < changes.length; generation.followed_changes++) {
        const change = changes[generation.followed_changes];
        const { runs, untightened } = followChange(generation, change, withLongerRun);
        // Coordinated Sources has a clock now, whether or not it had one before
        if (change.kind === 'neighbour') generation.not_made[change.slot] = [];
        generation.runs = runs;
        generation.untightened = untightened;
    }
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
    if (generation.untightened) generation.untightened[index] = response.run;
    generation.composition_parts[index] = response.compositionParts;
    generation.not_made[index] = response.notMade ?? [];
    const search = generation.search!;
    // A Find winner already present at child arrival suppresses that arrival.
    if (response.smallerTimeStudy !== undefined && response.taskId === 'derived' && !search.request.nested
        && (search.request.stage !== 'find' || !search.found || search.found.slot === search.smaller)) {
        generation.runs[generation.smaller_time_study_slot] = response.smallerTimeStudy.run;
        generation.composition_parts[generation.smaller_time_study_slot] = response.smallerTimeStudy.compositionParts;
    }
}


// Copy only metadata paths touched by replay. Proof ledgers, histories and bytes stay shared.
function replayRun(run: ClockAlternativeRunView): ClockAlternativeRunView {
    const row = (clock: ClockAlternativeView) => ({
        ...clock, assumptions: { ...clock.assumptions,
            overrides: { ...clock.assumptions.overrides, search_for_fewer_wake_ups: true } },
    });
    return {
        ...run, signature: deeperVerificationSignature(run.signature),
        alternatives: run.alternatives.map(row),
        ...(run.merged_windows && { merged_windows: Object.fromEntries(Object.entries(run.merged_windows)
            .map(([key, clock]) => [key, row(clock)])) }),
        ...(run.wider_composition && { wider_composition: { ...run.wider_composition,
            signature: deeperVerificationSignature(run.wider_composition.signature) } }),
        ...(run.also && { also: run.also.map(child => replayRun(child)) }),
    };
}

// Invalid saved inputs are cache misses. Keep planner errors outside this boundary.
function prepareReplay(g: Generation, response: SavedResponse, task: ClockAlternativeTask,
    assessment?: TaskAssessment, previous?: TaskAssessment) {
    try {
        if (!reusable(g, response, task, assessment, previous)) return;
        const source = response.type === 'primary-completed' ? response.primary : response.run;
        const child = response.type === 'task-completed' ? response.smallerTimeStudy : undefined;
        const run = source === null ? null : replayRun(source);
        const smaller = child && { ...child, run: child.run === null ? null : replayRun(child.run) };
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
    response: TaskCompletedResponse, assessment?: TaskAssessment,
    previous?: TaskAssessment, confirmation?: string): boolean {
    const prepared = prepareReplay(g, response, task, assessment, previous);
    if (!prepared || !g.search || !settleSlot(g.search, task.id, prepared.run, undefined, prepared.smaller,
        true, response.smallerTimeStudyAllowance)) return false;
    rememberReusedProofs(g, response.proofReplays);
    restoreFindConfirmation(g, response.run, confirmation);
    restoreFindConfirmation(g, response.smallerTimeStudy?.run ?? null, confirmation);
    acceptTask(g, { ...response, run: prepared.run, smallerTimeStudy: prepared.smaller });
    return true;
}

export function reusePlan(generation: Generation, progress: GenerationProgressStore): boolean {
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
        // The staged replay has no worker dispatch. Admit only after it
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
    reportProgress(progress, generation);
    acceptPrimary(generation, { ...primary, primary: prepared.run });
    return true;
}
