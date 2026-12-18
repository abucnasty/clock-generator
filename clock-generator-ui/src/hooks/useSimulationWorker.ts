import type { InternalError } from '../utils/internalError';
import type { ValidationDiagnostic } from '../utils/buildValidation';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Config, ConfigValidation, LogMessage, SerializableClockWindows, SerializableTransferHistory, PortableStateTransitionHistory, SwingBackoffReport, GenerationProgress } from 'clock-generator/browser';
import { combineClockAlternativeRuns, coordinatedSourcesInputOf, deeperVerificationSignature, fillsAreObserved, mergedWindowReplacementOf, isListedOrdinaryClock, proofRequested, REGION_LAYER_LABEL, regionSearchIsNeeded, reportFill, searchesAreNeeded, searchesToRun, SHORT_PERIOD_CLOCK_ID, stableClockOnOffer, TAKT_WITNESS_MAKER, taktWitnessTaskOf, TIGHTEN_SELECTED_MAKER, tightenSelectedTaskOf, replaceAlternativeInRuns } from 'clock-generator/light';
import type { ClockAlternativeContext, ClockAlternativeTask, NotMadeClock, OutputSwingReport, RegionLayerInput, SmallerTimeStudyAllowanceState, StableClockOnOffer } from 'clock-generator/browser';
import type { FindPreviewEntry, FindPreviewEvent, FindWithdrawal } from 'clock-generator/browser';
import { FindPreviewTracker } from 'clock-generator/light';
import type { ClockAlternativeRunView, ClockAlternativeView, CraftingMachineData, FactorioLookups, FuelViewData, PricedProofRequest, ProofIdentity, ProofReplays, RecipeLookup, ShiftOptionsView, TaskRequest, WorkerRequest, WorkerResponse } from '../worker/types';
import { nextOutputSwingPass, outputSwingLimitInsights, outputSwingListingOf, outputSwingRanking, qualifiesAtOutputWait } from 'clock-generator/light';
import { proofClocksOf } from '../worker/types';
import { askEngine, createSimulationWorker, loadFactorioData } from '../worker/engineClient';
import { generationCore } from '../worker/coreClient';
import { addCoreCounts, CORE_LOG_PREFIX, coreSummaryOf, newCoreTally, type CoreTally, type CoreTaskCounts } from '../worker/coreTally';
import { runStatsOf, withRequestStats, withTriedTightening, type RunStats } from '../utils/nerdStats';
import type { GeneratedFor } from '../utils/resultsStaleness';
import { CHECK_TEXT, PendingChecks, type CheckOutcome } from '../utils/checkThenGenerate';
import { pickRuleOf, recommendedIndexOf, type PickRule } from '../utils/recommendedClock';
import { planGenerationRun } from '../utils/deeperSearch';
import { NO_NAMES, pickerIds, type GameNames } from '../utils/gameNames';
import { NO_CRAFTING_MACHINES } from '../utils/machinePrototype';
import { fullClockName, pendingClockName } from '../utils/strategyNames';
import { afterCancel, keyToShow, selectionAfterRun, type DroppedResults, type KeptPick, type KeptResults, type RunStop, type ShownResults } from '../utils/resultsCache';
import { openResultsStore, readShownMarker, writeShownMarker, type ResultsStore } from '../utils/resultsStore';
import { pendingStartupStep, startupFailureText, type StartupProgress } from '../utils/startupSteps';
import { busyWorkersOf, checkToResend, crashOutcome, replaceWorkers } from '../worker/pool';
import { orderAlternativeTasks } from '../worker/alternativeQueue';
import { withOtherClocksOf } from '../utils/checkedLanes';
import type { GenerationAssumptions, PlannedResponse, PrimaryCompletedResponse, RepeatedUnitsRecovery, ShortPeriodCompletedResponse, TaskCompletedResponse } from '../worker/types';

export type { ClockAlternativeView } from '../worker/types';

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

interface UseSimulationWorkerResult {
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

const PRIMARY_STEP = 'First clock';

/** The startup steps this hook takes (see StartupProgress) */
type SimulatorStartup = Pick<StartupProgress, 'data_loaded' | 'engine_ready' | 'workers_ready'>;
const NOT_STARTED: SimulatorStartup = { data_loaded: false, engine_ready: false, workers_ready: false };

export interface GenerationProgressStore {
    get: () => GenerationProgress | null;
    set: (progress: GenerationProgress | null) => void;
    subscribe: (listener: () => void) => () => void;
}

function createProgressStore(): GenerationProgressStore {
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

function workerPoolSize(): number {
    return Math.max(1, Math.min((navigator.hardwareConcurrency || 2) - 1, 6));
}

type PlanRequest = Extract<WorkerRequest, { type: 'plan' }>;
type PlanWait = PlanRequest['outputSwingWait'];
type PlanListing = PlanRequest['outputSwingListing'];

type TaskAssessment = Pick<TaskRequest, 'assessedSignatures' | 'confirmationCut' | 'smallerTimeStudyAllowance'>;

function sameSmallerTimeStudyAllowance(
    a: SmallerTimeStudyAllowanceState | undefined,
    b: SmallerTimeStudyAllowanceState | undefined,
): boolean {
    if (a === b) return true;
    if (a === undefined || b === undefined) return false;
    return a.decided === b.decided && a.tried.length === b.tried.length && a.tried.every((pair, index) => pair === b.tried[index]);
}

function generationRequest({ run_id, config, stream_logs, capture }: Generation, can_reuse = false) {
    return { runId: run_id, config, streamLogs: stream_logs, ...(fillsAreObserved() && { streamFills: true as const }),
        ...(can_reuse && capture !== undefined && { keepProofReplay: true as const }) };
}

interface KeptSlot<Response> {
    response: Response;
    find_confirmation?: string;
}

interface KeptPass {
    listing: PlanListing;
    planned: PlannedResponse;
    primary?: KeptSlot<PrimaryCompletedResponse>;
    tasks: Map<string, KeptSlot<TaskCompletedResponse> & { assessment: TaskAssessment }>;
    confirmed_signatures: Set<string>;
}

interface DeeperSearchSource {
    generated_for: GeneratedFor;
    passes: Map<PlanWait, KeptPass>;
    short_period?: ShortPeriodCompletedResponse;
}

/**
 * One generation: a plan on one worker, then its tasks spread over the pool. The searches that only run when needed
 * wait for the other tasks, and are then queued or left out.
 */
interface Generation {
    assumptions: GenerationAssumptions | null;
    run_id: number;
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
    deeper_signatures: Map<string, string>;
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
    short_period_clock?: ClockAlternativeView;
    /** Clocks the primary alternative assesses, which a task that makes one again need not assess */
    assessed_signatures: string[];
    /** The stable clock on offer when the stage of searches started, which each of its searches is cut against; none before it */
    incumbent?: StableClockOnOffer;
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
function endCore(generation: Generation, workers: Worker[], outcome: 'done' | 'stopped' | 'failed', proof_worker?: Worker): void {
    workers.forEach(worker => worker.postMessage({ type: 'core-end', ...(worker === proof_worker && { keepProof: true }) } satisfies WorkerRequest));
    console.info(`${CORE_LOG_PREFIX} ${JSON.stringify(coreSummaryOf(generation.core, performance.now(), outcome))}`);
}

function setProofOwners(owners: WeakMap<ProofIdentity, Worker>, worker: Worker, run: ClockAlternativeRunView | null): void {
    for (const clock of proofClocksOf(run)) {
        if (clock.proofIdentity !== undefined) owners.set(clock.proofIdentity, worker);
    }
}

function rememberReusedProofs(generation: Generation, runs: readonly (ClockAlternativeRunView | null)[], replays: ProofReplays | undefined): void {
    if (replays === undefined || !proofRequested(generation.config, {})) return;
    const clocks = runs.flatMap(proofClocksOf);
    for (const [index, clock] of clocks.entries()) {
        const replay = replays[index];
        if (replay === undefined) continue;
        clock.proofIdentity = replay.identity;
        generation.reused_proofs.set(replay.identity, replay.recipes);
    }
}

function sameProofIdentity(a: ProofIdentity | undefined, b: ProofIdentity): boolean {
    return a?.id === b.id && a.clock_sha256 === b.clock_sha256;
}

/** The result fields published together, including the clocks of an in-progress run. */
type ResultsView = Pick<UseSimulationWorkerResult,
    'run_stats' | 'generation_assumptions' | 'alternatives' | 'selected_alternative_index' | 'pending_alternatives' |
    'skipped_searches' | 'not_made' | 'searched_deeper' | 'pick_rule' | 'generated_for' | 'stopped_early' | 'pick_gone'>;

/** The counts a worker posted for the request whose result it posts now, taken so that no later result reads them */
function takeCounts(generation: Generation, worker: Worker): CoreTaskCounts | undefined {
    const counts = generation.counted.get(worker);
    generation.counted.delete(worker);
    return counts;
}

/** The signatures of a run and of the runs listed after it: the clocks the per-branch clock does not list again */
const signaturesOf = (run: ClockAlternativeRunView): string[] => [run.signature, ...(run.also ?? []).flatMap(signaturesOf)];

/** The clock IDs listed by a run and the runs listed after it, for smaller Time Study ID-collision checks. */
const listedIdsOf = (run: ClockAlternativeRunView | null): string[] =>
    run === null ? [] : [...run.alternatives.map(clock => clock.id), ...(run.also ?? []).flatMap(listedIdsOf)];

/** The labels of the searches a generation did not run; a fallback that was not needed is not one of them */
const skippedSearchesOf = (generation: Generation): string[] => [
    ...generation.skipped.filter(task => !task.fallback && !task.coordinated_sources && !task.region_layer && task.id !== TAKT_WITNESS_MAKER).map(pendingClockName),
    ...(generation.region_deferred ? [REGION_LAYER_LABEL] : []),
];

const emptyResults = (): ResultsView => ({
    run_stats: undefined, generation_assumptions: null, alternatives: [], selected_alternative_index: 0, pending_alternatives: [],
    skipped_searches: [], not_made: [], searched_deeper: false, pick_rule: null, generated_for: null, stopped_early: false, pick_gone: null,
});

function withdrawFindPreviews(generation: Generation, reason: FindWithdrawal): void {
    for (const preview of generation.find_previews.entries()) {
        if (preview.reason === undefined) generation.find_previews.accept({ type: 'withdrawn', id: preview.id, reason });
    }
}

function takeFindConfirmation(generation: Generation, worker: Worker, runs: readonly (ClockAlternativeRunView | null)[]): string | undefined {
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

function visibleFindPreviews(generation: Generation): FindPreviewEntry[] {
    return generation.find_previews.visible(!generation.find_confirmed_listed);
}

function finishFindPreview(generation: Generation, worker: Worker, runs: readonly (ClockAlternativeRunView | null)[]): void {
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
 * What the region step is given (the engine's `regionLayerInputOf`): the repeated groups of machines, and the clock every run so far
 * recommends, read as the step reads a listed clock; null where no clock was made to start from
 */
function rankedGeneration(generation: Generation, use_merged_windows = false) {
    const pass = generation.context?.output_swing_pass;
    return combineClockAlternativeRuns(generation.runs, clock => outputSwingRanking(clock, pass), use_merged_windows,
        pass === undefined ? undefined : clock => qualifiesAtOutputWait(clock, pass.wait));
}

function regionInputOf(generation: Generation): RegionLayerInput | null {
    const regions = generation.context?.regions;
    const so_far = rankedGeneration(generation);
    const clock = so_far.alternatives[so_far.selected_index];
    if (regions === undefined || clock === undefined || clock.id === SHORT_PERIOD_CLOCK_ID) return null;
    return { regions, recommended: { id: clock.id, wake_ups: clock.assessment.wake_ups_per_minute, window_cycle_ticks: clock.simulationDurationTicks,
        windows: clock.clockWindows } };
}

/**
 * What a search of the stage of searches is sent for the confirmation cut (the engine's confirmation-cut.ts), as Node's
 * generation cuts it: the stable clock on offer when the stage started, and of the runs before the task (`before`) the
 * signatures of those that list only stable clocks. Nothing for any other task, or where no clock was stable then.
 */
function confirmationCutFor(generation: Generation, task: ClockAlternativeTask, before: (ClockAlternativeRunView | null)[]): Pick<TaskRequest, 'confirmationCut'> {
    if (generation.incumbent === undefined || !task.only_when_needed || task.fallback === true || task.coordinated_sources === true
        || task.region_layer === true || task.id === TAKT_WITNESS_MAKER) return {};
    const listsOnlyStable = (run: ClockAlternativeRunView): boolean => run.alternatives.every(it => it.verdict === 'stable') && (run.also ?? []).every(listsOnlyStable);
    const stable_signatures = [...new Set(before.flatMap(run => run !== null && run.alternatives.length > 0 && listsOnlyStable(run) ? [run.signature] : []))];
    return { confirmationCut: { incumbent: generation.incumbent, stableSignatures: stable_signatures } };
}

/** A replay uses the display order so earlier slots have arrived before their signatures are read. */
function queueOf(generation: Generation, tasks: ClockAlternativeTask[]): ClockAlternativeTask[] {
    return generation.resume ? tasks : orderAlternativeTasks(tasks);
}

function runSlotOf(generation: Generation, task_id: string): number {
    const index = generation.tasks.findIndex(task => task.id === task_id);
    const slot = 1 + index;
    return slot >= generation.smaller_time_study_slot ? slot + 1 : slot;
}

function acceptPlan(generation: Generation, response: PlannedResponse): void {
    generation.assumptions = { ...response.assumptions, complete: false };
    generation.context = response.context;
    const tasks = response.tasks.filter(task => task.id !== TAKT_WITNESS_MAKER).map(task =>
        generation.reused_pass && task.only_when_needed && !task.fallback ? { ...task, only_when_needed: false } : task);
    generation.tasks = tasks;
    generation.smaller_time_study_slot = 1 + tasks.filter(task => !task.coordinated_sources && !task.region_layer).length;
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

function acceptPrimary(generation: Generation, response: PrimaryCompletedResponse): void {
    generation.runs[0] = response.primary;
    generation.composition_parts[0] = response.compositionParts;
    generation.not_made[0] = response.notMade ?? [];
    generation.primary_pending = false;
    generation.planner = undefined;
    generation.completed++;
}

function acceptTask(generation: Generation, response: TaskCompletedResponse): void {
    const index = runSlotOf(generation, response.taskId);
    generation.runs[index] = response.run;
    generation.composition_parts[index] = response.compositionParts;
    generation.not_made[index] = response.notMade ?? [];
    if (response.smallerTimeStudy !== undefined) {
        generation.runs[generation.smaller_time_study_slot] = response.smallerTimeStudy.run;
        generation.composition_parts[generation.smaller_time_study_slot] = response.smallerTimeStudy.compositionParts;
    }
    if (response.smallerTimeStudyAllowance !== undefined) {
        generation.smaller_time_study_allowance = response.smallerTimeStudyAllowance;
    }
}

function signatureForDeeperSearch(generation: Generation, original: string): string {
    const known = generation.deeper_signatures.get(original);
    if (known !== undefined) return known;
    const signature = deeperVerificationSignature(original);
    generation.deeper_signatures.set(original, signature);
    return signature;
}

/** Updates worker metadata on a cloned slot to match how a fresh deeper worker reports the same verified clock. */
function setDeeperOverrides(clock: ClockAlternativeView): void {
    clock.assumptions.overrides = { ...clock.assumptions.overrides, search_for_fewer_wake_ups: true };
}

function rebaseReusedRun(generation: Generation, run: ClockAlternativeRunView | null): void {
    if (run === null) return;
    run.signature = signatureForDeeperSearch(generation, run.signature);
    run.alternatives.forEach(setDeeperOverrides);
    Object.values(run.merged_windows ?? {}).forEach(setDeeperOverrides);
    if (run.wider_composition !== undefined) {
        run.wider_composition = { ...run.wider_composition, signature: signatureForDeeperSearch(generation, run.wider_composition.signature) };
    }
    run.also?.forEach(child => rebaseReusedRun(generation, child));
}

/** Starts the requested output pass from its original plan only when its inputs match. */
function reusePlan(generation: Generation, reportProgress: (generation: Generation) => void): boolean {
    if (fillsAreObserved()) return false;
    const kept = generation.resume?.passes.get(generation.plan_wait);
    if (kept?.primary === undefined) return false;
    const before = kept.listing;
    const now = generation.plan_listing;
    if (before?.swings !== now?.swings || before?.planned_swings !== now?.planned_swings
        || before?.window_cycle_ticks !== now?.window_cycle_ticks) return false;
    generation.reused_pass = kept;
    const { primarySignature } = kept.planned;
    acceptPlan(generation, { ...kept.planned,
        primarySignature: primarySignature === null ? null : signatureForDeeperSearch(generation, primarySignature) });
    reportProgress(generation);
    const primary = structuredClone(kept.primary.response);
    restoreFindConfirmation(generation, primary.primary, kept.primary.find_confirmation);
    rebaseReusedRun(generation, primary.primary);
    rememberReusedProofs(generation, [primary.primary], primary.proofReplays);
    acceptPrimary(generation, primary);
    return true;
}

/** A run for `coordinatedSourcesInputOf`: its alternatives that carry a strategy (a live generation's all do; a clock kept before it was carried does not) */
function withStrategies(run: ClockAlternativeRunView | null): Parameters<typeof coordinatedSourcesInputOf>[0][number] {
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
const resultsStore = () => (shared_results_store ??= openResultsStore());

export function useSimulationWorker(): UseSimulationWorkerResult {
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
    const deeper_source_ref = useRef<DeeperSearchSource | undefined>(undefined);
    const run_id_ref = useRef(0);
    const proof_owners_ref = useRef(new WeakMap<ProofIdentity, Worker>());
    const finished_proof_ref = useRef<{ worker: Worker; run_id: number; identity: ProofIdentity } | null>(null);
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
        const listed = generation.short_period_clock === undefined ? legacy : [...legacy, generation.short_period_clock];
        generation.find_confirmed_listed ||= listed.some(clock => generation.find_confirmed.has(clock.id));
        setFindPreviews(visibleFindPreviews(generation));
        const recommended = alternatives.length === 0 ? recommendedIndexOf(listed) : combined.selected_index;
        const selection = selectionAfterRun(listed, user_selection_ref.current, recommended);
        const not_started = [...generation.waiting, ...generation.skipped];
        updateResults({
            run_stats,
            generation_assumptions: generation.assumptions,
            // a cause's "what changes it" names another clock of the generation, as the engine's result does
            alternatives: listed,
            selected_alternative_index: selection.index,
            pending_alternatives: generation.tasks.filter(task => !generation.done.has(task.id) && !not_started.includes(task)).map(pendingClockName),
            skipped_searches: skippedSearchesOf(generation),
            not_made: generation.not_made.flat(),
        });
    }, [updateResults]);

    /** The generation's clocks so far, as they are kept */
    const keptResultsOf = useCallback((generation: Generation, stopped: boolean): KeptResults => ({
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
        updateResults({
            run_stats: results.runStats ?? results.alternatives.find(clock => clock.runStats !== undefined)?.runStats,
            generation_assumptions: results.generationAssumptions,
            alternatives: results.alternatives,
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
        endCore(generation, workers_ref.current, 'failed');
        // the clocks on screen are part of a failed run: a pick among them is not kept for the build shown before it
        setShown(null);
        setError(message);
        setErrorRecovery(recovery ?? null);
        progress_store.set(null);
        updateResults({ pending_alternatives: [] });
        setIsRunning(false);
    }, [busyWorkersFor, progress_store, replace, setShown, updateResults]);

    const dispatchTasks = useCallback(function dispatch(generation: Generation) {
        if (!generation.primary_pending && generation.running.size === 0) generation.detail = undefined;
        const startShortPeriod = () => {
            if (generation.short_period_started) return;
            const task = { id: SHORT_PERIOD_CLOCK_ID, label: 'Short-period clock', only_when_needed: false };
            const kept = fillsAreObserved() ? undefined : generation.resume?.short_period;
            if (kept !== undefined) {
                // The ordinary clock triggers the short attempt, but the worker only uses the build config.
                reportProgress(generation, task);
                generation.short_period_started = true;
                const saved = structuredClone(kept);
                rememberReusedProofs(generation, [saved.run], saved.proofReplays);
                generation.short_period_clock = saved.run?.alternatives[0];
                if (generation.short_period_clock !== undefined) setDeeperOverrides(generation.short_period_clock);
                publishAlternatives(generation);
                return;
            }
            const worker = generation.idle.pop();
            if (worker === undefined) return;
            generation.short_period_started = true;
            generation.running.set(worker, task);
            worker.postMessage({ type: 'short-period', ...generationRequest(generation, true) } satisfies WorkerRequest);
        };
        if (!generation.short_period_started && results_view_ref.current.alternatives.some(isListedOrdinaryClock)) {
            startShortPeriod();
        }
        const pass = generation.context?.output_swing_pass;
        const ranking = (clock: ClockAlternativeView) => outputSwingRanking(clock, pass);
        while (generation.waiting.length > 0 && generation.queue.length === 0 && generation.running.size === 0 && !generation.primary_pending) {
            // every clock made before them is in: the searches run when none of them can be selected as stable, or
            // those that can still improve on the stable one (searchesToRun), and after them the fallbacks (a clock for
            // another belt than the config's), when still none can; last the swing counts whose wake-ups the long run
            // cannot count, when no stable clock with counted wake-ups is on offer (the engine's wakeLessFallbacksToRun)
            const searches = generation.waiting.filter(task => !task.fallback);
            const fallbacks = generation.waiting.filter(task => task.fallback === true && task.wake_less_fallback !== true);
            const stage = searches.length > 0 ? searches : fallbacks.length > 0 ? fallbacks : generation.waiting;
            generation.waiting = generation.waiting.filter(task => !stage.includes(task));
            const run = searches.length > 0
                ? searchesToRun(generation.runs, ranking, stage, generation.context!.window_cycle_ticks)
                : fallbacks.length > 0 ? (searchesAreNeeded(generation.runs, ranking) ? stage : [])
                : stableClockOnOffer(generation.runs, ranking) === undefined ? stage : [];
            // the searches are cut against the stable clock on offer now, whatever order they finish in (none for the fallbacks)
            generation.incumbent = searches.length > 0 ? stableClockOnOffer(generation.runs, ranking) : undefined;
            generation.queue = queueOf(generation, run);
            generation.skipped = [...generation.skipped, ...stage.filter(task => !run.includes(task))];
            publishAlternatives(generation);
        }
        // the per-branch clock, once every other clock is in: from their parts, on the window cycle of the one they recommend; with no
        // clock to start from it is not made
        if (generation.last.length > 0 && generation.waiting.length === 0 && generation.queue.length === 0 && generation.running.size === 0
            && !generation.primary_pending) {
            const combined = rankedGeneration(generation);
            const last = generation.last;
            generation.last = [];
            if (combined.alternatives.length > 0) generation.queue = last;
            else generation.skipped = [...generation.skipped, ...last];
        }
        // then the region step, once the per-branch clock is in: from the clock every run before it recommends
        if (generation.region_last.length > 0 && generation.last.length === 0 && generation.waiting.length === 0 && generation.queue.length === 0
            && generation.running.size === 0 && !generation.primary_pending) {
            const last = generation.region_last;
            generation.region_last = [];
            const applicable = regionInputOf(generation) !== null;
            generation.region_deferred = applicable && !regionSearchIsNeeded(generation.runs, ranking, generation.searched_deeper);
            if (applicable && !generation.region_deferred) generation.queue = last;
            else generation.skipped = [...generation.skipped, ...last];
        }
        if (generation_ref.current === generation && generation.context !== null && !generation.primary_pending
            && generation.running.size === 0 && generation.queue.length === 0 && generation.waiting.length === 0
            && generation.last.length === 0 && generation.region_last.length === 0 && !generation.done.has(TIGHTEN_SELECTED_MAKER)) {
            const shipped = rankedGeneration(generation);
            const witness = generation.done.has(TAKT_WITNESS_MAKER) ? null : taktWitnessTaskOf(generation.config, shipped.alternatives);
            if (witness !== null) {
                generation.tasks = [...generation.tasks, witness];
                generation.runs.push(null);
                generation.not_made.push([]);
                generation.queue.push(witness);
                publishAlternatives(generation);
            } else {
                if (pass !== undefined) {
                    for (const count of generation.context.output_swing_skipped ?? []) generation.output_swing_skipped.add(count);
                    if (!shipped.alternatives.some(clock => qualifiesAtOutputWait(clock, pass.wait))) {
                        const next = nextOutputSwingPass(pass, shipped.alternatives, generation.output_swing_waits);
                        const worker = generation.idle.pop();
                        if (worker !== undefined) {
                            if (next === null) generation.output_swing_report = { wait: null, skipped: [], placement: pass.limit.placement };
                            const listing = pass.listing ?? outputSwingListingOf(generation.context);
                            generation.primary_pending = true;
                            generation.context = null;
                            generation.completed = 0;
                            generation.done.clear();
                            generation.composition_parts = [];
                            generation.skipped = [];
                            generation.region_deferred = false;
                            generation.incumbent = undefined;
                            withdrawFindPreviews(generation, 'replaced');
                            setFindPreviews(visibleFindPreviews(generation));
                            generation.find_pass++;
                            generation.task_assessments.clear();
                            generation.reused_pass = undefined;
                            generation.plan_wait = next;
                            generation.plan_listing = listing;
                            if (reusePlan(generation, reportProgress)) {
                                generation.idle.push(worker);
                                publishAlternatives(generation);
                                dispatch(generation);
                                return;
                            }
                            generation.planner = worker;
                            worker.postMessage({ type: 'plan', ...generationRequest(generation, true),
                                outputSwingWait: next, outputSwingListing: listing,
                                findPreviewPass: generation.find_pass } satisfies WorkerRequest);
                            reportProgress(generation);
                            return;
                        }
                    } else {
                        generation.output_swing_report = { wait: pass.wait, skipped: [...generation.output_swing_skipped].sort((a, b) => a - b),
                            placement: pass.limit.placement };
                    }
                }
                generation.done.add(TIGHTEN_SELECTED_MAKER);
                const selected = shipped.alternatives[shipped.selected_index];
                const merged = selected === undefined ? undefined : mergedWindowReplacementOf(generation.runs, selected);
                const task = tightenSelectedTaskOf(selected, merged?.windowMergeCost);
                const worker = task === null ? undefined : generation.idle.pop();
                if (task !== null && worker !== undefined) {
                    generation.tasks = [...generation.tasks, task];
                    generation.running.set(worker, task);
                    worker.postMessage({ type: 'tighten-selected', ...generationRequest(generation),
                        input: { ...task.input, output_swing_wait: pass?.wait } } satisfies WorkerRequest);
                }
            }
        }
        while (generation.idle.length > 0 && generation.queue.length > 0
            && (!generation.resume || (!generation.primary_pending && generation.running.size === 0))) {
            const task = generation.queue.shift()!;
            if (task.id === TAKT_WITNESS_MAKER) {
                const worker = generation.idle.pop()!;
                generation.running.set(worker, task);
                worker.postMessage({ type: 'takt-witness', ...generationRequest(generation),
                    ...(generation.find_confirmed.size === 0 && { findPreviewPass: generation.find_pass }),
                    assessedSignatures: [...new Set([...generation.assessed_signatures,
                        ...generation.runs.flatMap(run => run === null ? [] : signaturesOf(run))])] } satisfies WorkerRequest);
                continue;
            }
            const before = generation.runs.slice(0, runSlotOf(generation, task.id));
            // An earlier display entry can replace this task only after it has replied.
            const assessed_signatures = [...new Set([...generation.assessed_signatures,
                ...before.flatMap(run => task.coordinated_sources === true || task.region_layer === true ? (run === null ? [] : signaturesOf(run)) : run?.alternatives.length ? [run.signature] : [])])];
            const assessment: TaskAssessment = {
                assessedSignatures: assessed_signatures,
                ...confirmationCutFor(generation, task, before),
                ...(task.id === 'derived' && generation.smaller_time_study_allowance !== undefined && {
                    smallerTimeStudyAllowance: generation.smaller_time_study_allowance,
                }),
            };
            const kept = generation.reused_pass?.tasks.get(task.id);
            const previous_signatures = kept?.assessment.assessedSignatures;
            if (!fillsAreObserved() && !task.fallback && !task.coordinated_sources && !task.region_layer && kept !== undefined
                && kept.assessment.confirmationCut === undefined && assessment.confirmationCut === undefined
                && sameSmallerTimeStudyAllowance(kept.assessment.smallerTimeStudyAllowance, assessment.smallerTimeStudyAllowance)
                && previous_signatures?.length === assessed_signatures.length
                && previous_signatures.every((signature, index) => signatureForDeeperSearch(generation, signature) === assessed_signatures[index])) {
                reportProgress(generation, task);
                const response = structuredClone(kept.response);
                restoreFindConfirmation(generation, response.run, kept.find_confirmation);
                restoreFindConfirmation(generation, response.smallerTimeStudy?.run ?? null, kept.find_confirmation);
                rebaseReusedRun(generation, response.run);
                rebaseReusedRun(generation, response.smallerTimeStudy?.run ?? null);
                rememberReusedProofs(generation, [response.run, response.smallerTimeStudy?.run ?? null], response.proofReplays);
                acceptTask(generation, response);
                generation.done.add(task.id);
                generation.completed++;
                publishAlternatives(generation);
                if (generation.queue.length === 0) {
                    dispatch(generation);
                    return;
                }
                continue;
            }
            if (generation.capture !== undefined) generation.task_assessments.set(task.id, assessment);
            const worker = generation.idle.pop()!;
            generation.running.set(worker, task);
            const listed_ids = task.id === 'derived' ? [...new Set(before.flatMap(listedIdsOf))] : [];
            worker.postMessage({
                type: 'task',
                ...generationRequest(generation, !task.fallback && !task.coordinated_sources && !task.region_layer),
                context: generation.context!,
                taskId: task.id,
                ...(generation.find_confirmed.size === 0 && { findPreviewPass: generation.find_pass }),
                ...assessment,
                ...(listed_ids.length > 0 && { listedIds: listed_ids }),
                ...(task.coordinated_sources === true && { coordinatedSources: coordinatedSourcesInputOf(generation.runs.map(withStrategies),
                    (({ alternatives, order }) => order.map(index => alternatives[index].id))(rankedGeneration(generation)), generation.composition_parts) }),
                ...(task.region_layer === true && { regionLayer: regionInputOf(generation)! }),
            } satisfies WorkerRequest);
        }
        // Start the short attempt at the end if it hasn't started yet. No clock with enable windows may have
        // arrived, or all workers may have been busy when one arrived.
        if (generation.running.size === 0 && generation.queue.length === 0 && !generation.primary_pending) startShortPeriod();
        if (generation.running.size > 0 || generation.queue.length > 0 || generation.primary_pending) {
            reportProgress(generation);
            return;
        }
        generation_ref.current = null;
        deeper_source_ref.current = skippedSearchesOf(generation).length > 0 ? generation.capture : undefined;
        progress_store.set(null);
        setIsRunning(false);
        if (generation.assumptions) {
            generation.assumptions = { ...generation.assumptions, complete: true };
            updateResults({ generation_assumptions: generation.assumptions });
        }
        // A completed generation always opens its new recommendation, including after inspecting a clock mid-run.
        publishAlternatives(generation, true);
        withdrawFindPreviews(generation, 'dropped');
        setFindPreviews([]);
        const made = results_view_ref.current.alternatives;
        user_selection_ref.current = null;
        const legacy = pass === undefined ? undefined : rankedGeneration(generation, true);
        const recommended = legacy?.alternatives.length ? legacy.selected_index : recommendedIndexOf(made);
        const picked = selectionAfterRun(made, null, recommended).index;
        updateResults({ pick_gone: null, selected_alternative_index: picked });
        keepShown({ results: keptResultsOf(generation, false), pick: null });
        const selected = made[picked];
        const identity = proofRequested(generation.config, {}) ? selected?.proofIdentity : undefined;
        const owner = identity === undefined ? undefined : proof_owners_ref.current.get(identity);
        const recipes = identity === undefined ? undefined : generation.reused_proofs.get(identity);
        const ledger = selected?.assessment.proof_ledger;
        const replay = recipes !== undefined && ledger !== undefined ? { ledger, recipes } : undefined;
        const proof_worker = owner ?? (replay === undefined ? undefined : workers_ref.current[0]);
        endCore(generation, workers_ref.current, 'done', owner);
        if (identity !== undefined && proof_worker !== undefined) {
            finished_proof_ref.current = { worker: proof_worker, run_id: generation.run_id, identity };
            proof_worker.postMessage({ type: 'priced-proof', runId: generation.run_id, identity, ...(replay !== undefined && { replay }) } satisfies WorkerRequest);
        }
    }, [keepShown, keptResultsOf, progress_store, publishAlternatives, reportProgress, updateResults]);

    const handleResponse = useCallback((worker: Worker, response: WorkerResponse) => {
        if (response.type === 'priced-proof-completed') {
            const finished = finished_proof_ref.current;
            if (finished?.worker !== worker || finished.run_id !== response.runId || run_id_ref.current !== response.runId
                || !sameProofIdentity(finished.identity, response.identity)) return;
            finished_proof_ref.current = null;
            const view = results_view_ref.current;
            const index = view.selected_alternative_index;
            const clock = view.alternatives[index];
            if (response.proof === undefined || !sameProofIdentity(clock?.proofIdentity, response.identity)) return;
            const alternatives = [...view.alternatives];
            alternatives[index] = { ...clock, assessment: { ...clock.assessment, ...response.proof } };
            updateResults({ alternatives });
            const shown = shown_ref.current;
            if (shown?.results.alternatives === view.alternatives) {
                keepShown({ ...shown, results: { ...shown.results, alternatives } });
            }
            return;
        }
        if (response.type === 'validated' || response.type === 'validation-failed') {
            const requested = validation_ref.current;
            if (requested && requested.request_id === response.requestId) {
                check_running_ref.current = false;
                setValidation(response.type === 'validated'
                    ? { status: 'valid', config: requested.config, validation: response.validation, ...(response.recovery && { recovery: response.recovery }) }
                    : { status: 'invalid', config: requested.config, message: response.message, recovery: response.recovery, diagnostics: response.diagnostics,
                        ...(response.internal ? { crashed: true, internal: response.internal } : {}) });
                pending_checks.settle(response.requestId, response.type === 'validated'
                    ? { kind: 'valid', validation: response.validation }
                    : { kind: 'invalid', message: response.message, recovery: response.recovery });
            }
            return;
        }
        // queries go to the query worker (see askEngine), not to the pool
        if (response.type === 'answer' || response.type === 'query-failed') {
            return;
        }
        const generation = generation_ref.current;
        // what the core did in a plan or task, posted just before its result; one of a generation that ended counts nowhere
        if (response.type === 'core-counts') {
            if (generation?.core !== undefined && response.runId === generation.run_id) {
                addCoreCounts(generation.core, response.counts);
                generation.counted.set(worker, response.counts);
            }
            return;
        }
        if (response.type === 'initialized' || !generation || response.runId !== generation.run_id) {
            if (response.type === 'error' && response.runId === undefined) {
                setError(response.message);
                setErrorRecovery(null);
            }
            return;
        }
        switch (response.type) {
            case 'find-preview': {
                const { preview } = response;
                const expected = generation.running.get(worker)?.id ?? (worker === generation.planner ? 'primary' : undefined);
                if (preview.id.pass !== generation.find_pass || preview.id.task !== expected) break;
                if (preview.type === 'promoted') {
                    const promotions = generation.find_promotions.get(worker) ?? [];
                    promotions.push(preview);
                    generation.find_promotions.set(worker, promotions);
                } else if (preview.type !== 'issued' || generation.find_confirmed.size === 0) {
                    generation.find_previews.accept(preview);
                    setFindPreviews(visibleFindPreviews(generation));
                }
                break;
            }
            case 'find-confirmed': {
                const { clock } = response.confirmation;
                generation.find_confirmed.add(clock);
                if (generation.capture !== undefined) generation.find_confirmations_by_worker.set(worker, clock);
                break;
            }
            case 'fill-report':
                reportFill(response.report);
                break;
            case 'log':
                setLogs(previous => [...previous, ...response.messages]);
                break;
            case 'progress': {
                const task = generation.running.get(worker);
                const label = task ? pendingClockName(task) : undefined;
                generation.detail = label ? `${label}: ${response.detail}` : response.detail;
                reportProgress(generation);
                break;
            }
            case 'planned': {
                acceptPlan(generation, response);
                generation.capture?.passes.set(generation.plan_wait, { listing: generation.plan_listing, planned: structuredClone(response),
                    tasks: new Map(), confirmed_signatures: new Set() });
                // the planning worker goes on with the primary alternative
                generation.idle = workers_ref.current.filter(it => it !== worker);
                dispatchTasks(generation);
                break;
            }
            case 'short-period-completed': {
                const counts = takeCounts(generation, worker);
                withRequestStats(response.run, counts);
                if (generation.capture !== undefined) generation.capture.short_period = structuredClone(response);
                generation.short_period_clock = response.run?.alternatives[0];
                generation.running.delete(worker);
                generation.idle.push(worker);
                publishAlternatives(generation);
                dispatchTasks(generation);
                break;
            }
            case 'primary-completed': {
                setProofOwners(proof_owners_ref.current, worker, response.primary);
                const counts = takeCounts(generation, worker);
                withRequestStats(response.primary, counts, { planning: true });
                const find_confirmation = takeFindConfirmation(generation, worker, [response.primary]);
                const kept = generation.capture?.passes.get(generation.plan_wait);
                if (kept !== undefined) kept.primary = { response: structuredClone(response), find_confirmation };
                acceptPrimary(generation, response);
                finishFindPreview(generation, worker, [response.primary]);
                generation.idle.push(worker);
                publishAlternatives(generation);
                dispatchTasks(generation);
                break;
            }
            case 'task-completed': {
                const task_runs = [response.run, response.smallerTimeStudy?.run ?? null];
                task_runs.forEach(run => setProofOwners(proof_owners_ref.current, worker, run));
                const counts = takeCounts(generation, worker);
                const find_confirmation = takeFindConfirmation(generation, worker, task_runs);
                if (response.taskId === TIGHTEN_SELECTED_MAKER) {
                    const combined = rankedGeneration(generation);
                    const selected = combined.alternatives[combined.selected_index];
                    const runs = response.run === null ? generation.runs : replaceAlternativeInRuns(generation.runs, response.run, selected);
                    if (runs !== generation.runs) {
                        withRequestStats(response.run, counts, { tightening: true }, selected?.madeBy);
                        generation.runs = runs;
                    } else {
                        // a tightening that found no change, or one not taken: its work stays on the clock it was tried on
                        withTriedTightening(selected, counts);
                    }
                } else {
                    task_runs.forEach(run => withRequestStats(run, counts));
                    const assessment = generation.task_assessments.get(response.taskId);
                    if (assessment !== undefined) generation.capture?.passes.get(generation.plan_wait)?.tasks.set(response.taskId,
                        { assessment, response: structuredClone(response), find_confirmation });
                    acceptTask(generation, response);
                    finishFindPreview(generation, worker, task_runs);
                }
                generation.running.delete(worker);
                generation.idle.push(worker);
                generation.completed++;
                generation.done.add(response.taskId);
                publishAlternatives(generation);
                dispatchTasks(generation);
                break;
            }
            case 'error':
                console.error('Simulation error:', response.message, response.stack);
                // the other tasks of the run are thrown away: their workers stop now, not when they are done
                endRunWithError(response.message, worker, response.recovery);
                break;
        }
    }, [dispatchTasks, endRunWithError, keepShown, pending_checks, publishAlternatives, reportProgress, updateResults]);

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
                    if (current()) worker.postMessage({ type: 'initialize', factorioData: factorio_data, core } satisfies WorkerRequest);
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
    }, [startWorker, terminateWorkers]);

    const runSimulation = useCallback((config: Config, stream_logs: boolean, search_deeper = false) => {
        prepareWorkers(workers_ref.current);
        const worker = workers_ref.current[0];
        if (!worker) {
            setError('Not initialized');
            setErrorRecovery(null);
            return;
        }

        // the engine may get the deeper search for this run; the results are recorded as made for the form's config
        const run = planGenerationRun(config, search_deeper);
        const engine_config = run.engine_config;
        const rule = pickRuleOf(engine_config);
        const source = deeper_source_ref.current;
        // Saved slots have no fill rows. An observer needs each slot's worker to run again.
        const resume = search_deeper && !fillsAreObserved() && !generation_ref.current && source !== undefined && source.generated_for.key === run.generated_for.key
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
            run_id, find_pass: 0, find_confirmed: new Set(), find_confirmations_by_worker: new Map(), find_confirmed_listed: false,
            find_previews: new FindPreviewTracker(), find_promotions: new Map(),
            config: engine_config, stream_logs, context: null, output_swing_waits: new Set(), output_swing_skipped: new Set(), tasks: [], queue: [], waiting: [], skipped: [], last: [], region_last: [], region_deferred: false, runs: [], smaller_time_study_slot: 1, composition_parts: [], not_made: [], assumptions: null,
            running: new Map(), done: new Set(), idle: [], completed: 0, primary_pending: false, short_period_started: false, assessed_signatures: [],
            previous: shown_ref.current, generated_for: run.generated_for, pick_rule: rule, searched_deeper: run.searched_deeper,
            capture: run.searched_deeper ? undefined : { generated_for: run.generated_for, passes: new Map() },
            resume, plan_wait: undefined, plan_listing: undefined, task_assessments: new Map(), deeper_signatures: new Map(), reused_proofs: new WeakMap(),
            core: newCoreTally(performance.now()),
            counted: new Map(),
        };
        generation_ref.current = generation;
        if (reusePlan(generation, reportProgress)) {
            generation.idle = [...workers_ref.current];
            publishAlternatives(generation);
            dispatchTasks(generation);
        } else {
            generation.planner = worker;
            worker.postMessage({ type: 'plan', ...generationRequest(generation, true), findPreviewPass: generation.find_pass } satisfies WorkerRequest);
        }
    }, [dispatchTasks, prepareWorkers, progress_store, publishAlternatives, reportProgress, updateResults]);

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
    }, [dropCheck, replace, stopGeneration]);

    const clearResults = useCallback((options?: { form_key?: string }) => {
        setErrorRecovery(null);
        deeper_source_ref.current = undefined;
        restore_token_ref.current++;
        // a run still going stops now, and what it leaves is what is set aside
        const generation = generation_ref.current;
        if (generation) {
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
    }, [dropCheck, progress_store, is_initialized, showNothing, stopGeneration]);

    /** The pick changed: kept with the results on screen, unless a run is going (it keeps it when it ends) */
    const keepPick = useCallback((pick: KeptPick) => {
        user_selection_ref.current = pick;
        const shown = shown_ref.current;
        if (!generation_ref.current && shown) {
            setShown({ ...shown, pick });
            void store_ref.current?.setPick(shown.results.generatedFor.key, pick);
        }
    }, [setShown]);

    const selectAlternative = useCallback((index: number) => {
        const clock = alternatives[index];
        keepPick(clock ? { id: clock.id, label: fullClockName(clock) } : null);
        updateResults({ selected_alternative_index: index });
    }, [alternatives, keepPick, updateResults]);

    const recommended_index = useMemo(() => recommendedIndexOf(alternatives), [alternatives]);

    const selectRecommended = useCallback(() => {
        keepPick(null);
        // from the latest list, not the rendered one: a clock that arrived just before the click can move the pick
        const offered = results_view_ref.current.alternatives;
        updateResults({ selected_alternative_index: selectionAfterRun(offered, null, recommendedIndexOf(offered)).index });
    }, [keepPick, updateResults]);

    const restoreResultsFor = useCallback(async (key: string, mode: 'load' | 'replace', options?: { announce?: boolean }): Promise<boolean> => {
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
            shown = results && { results, pick };
        }
        // set aside by Import, Paste or Reset: also when the kept copy could not be read (or is not written yet)
        if (!shown && dropped !== null && dropped.form_key === key) {
            shown = dropped.shown;
        }
        if (!shown || token !== restore_token_ref.current || generation_ref.current) {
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
    }, [showResults]);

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
