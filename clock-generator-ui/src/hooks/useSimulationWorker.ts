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
    runStats: RunStats | undefined;
    generationAssumptions: GenerationAssumptions | null;
    isInitialized: boolean;
    isRunning: boolean;
    /** Progress lives outside React state so its frequent updates only re-render what reads it */
    progressStore: GenerationProgressStore;
    recipeNames: string[];
    noQualityRecipes: string[];
    /** Recipes the open list leaves out and a typed search finds */
    searchOnlyRecipes: string[];
    itemNames: string[];
    resourceNames: string[];
    /** The in-game names of the ids above */
    gameNames: GameNames;
    /** The crafting machines a machine can be, and the categories of the recipes they make */
    craftingMachines: CraftingMachineData;
    logs: LogMessage[];
    blueprintString: string | null;
    transferHistory: SerializableTransferHistory | null;
    stateTransitionHistory: PortableStateTransitionHistory | null;
    /** The selected clock's fuel use and exported fuel clocks; null when no inserter only fills a fuel slot */
    fuelView: FuelViewData | null;
    clockWindows: SerializableClockWindows | null;
    /** Places tried for the cycle or output swing the selected clock moved; null for other clocks */
    shiftOptions: ShiftOptionsView | null;
    simulationDurationTicks: number | null;
    swingBackoffReport: SwingBackoffReport | null;
    alternatives: ClockAlternativeView[];
    selectedAlternativeIndex: number;
    selectAlternative: (index: number) => void;
    /** Index of the clock the selection rule picks, whichever is selected; null while there are no clocks */
    recommendedIndex: number | null;
    /** Selects the recommended clock and lets the selection follow it again */
    selectRecommended: () => void;
    /** What the selection rule was given by the config of the latest generation; null before one */
    pickRule: PickRule | null;
    /** Labels of alternatives still being generated; the finished ones are already in `alternatives` */
    pendingAlternatives: string[];
    findPreviews: FindPreviewEntry[];
    /** Labels of the searches deferred once a stable clock was on offer */
    skippedSearches: string[];
    /** The alternatives that could not be made, with the generator's reasons, in the order of their tasks */
    notMade: NotMadeClock[];
    /**
     * True when the searches ran because the run asked for them, by the switch or by Search deeper, not because they
     * were needed
     */
    searchedDeeper: boolean;
    validation: ValidationState;
    /**
     * Checks the config and plans its transfers in a worker, without generating a clock. Resolves when the check ends;
     * `dropped` when Import, Paste, Reset or a newer check replaced it. Never rejects
     */
    validate: (config: Config) => Promise<CheckOutcome>;
    error: string | null;
    errorRecovery: RepeatedUnitsRecovery | null;
    initialize: () => void;
    /** How far the start has come, for naming the step that failed or did not answer */
    startup: SimulatorStartup;
    /** Generates clocks for `config`; `searchDeeper` runs the slower searches this once, without changing what is recorded */
    runSimulation: (config: Config, streamLogs: boolean, searchDeeper?: boolean) => void;
    /** What the last Generate was for; null when nothing is generated */
    generatedFor: GeneratedFor | null;
    /**
     * Drops the clocks, the log, the check's result and any generation still running (its workers are stopped), for
     * when the build is replaced as a whole (Import, Paste, Reset). The clocks on screen are set aside for the build
     * with `formKey`, so that an Undo, which puts that build back, brings them back too.
     */
    clearResults: (options?: { formKey?: string }) => void;
    /**
     * Stops the generation or the check that is running, at once: the workers doing it are replaced. What shows after
     * it is `afterCancel`'s; nothing happens when nothing runs.
     */
    cancel: () => void;
    /** The last Cancel and what it left on screen; null before one */
    lastStop: RunStop | null;
    /** The results on screen are of a run the player stopped */
    stoppedEarly: boolean;
    /** The clock the player picked, which the last run did not make; null when it did, or there was no pick */
    pickGone: { label: string } | null;
    /** Bumped each time kept results come back on an empty Results (not on load) */
    restoredId: number;
    /**
     * Shows the results kept for the build with `key` (`keyToShow`): on load, or, `replace`, when Results is empty.
     * Resolves whether something was shown; a restore overtaken by a run, a clear or another restore shows nothing.
     * `announce: false` keeps a `replace` from bumping `restoredId`, for a switch of build that announces itself.
     */
    restoreResultsFor: (key: string, mode: 'load' | 'replace', options?: { announce?: boolean }) => Promise<boolean>;
    /** The kept results can be looked up (IndexedDB is open, or memory is used instead) */
    resultsStoreReady: boolean;
    clearLogs: () => void;
    getRecipeInfo: RecipeLookup;
}

const PRIMARY_STEP = 'First clock';

/** The startup steps this hook takes (see StartupProgress) */
type SimulatorStartup = Pick<StartupProgress, 'dataLoaded' | 'engineReady' | 'workersReady'>;
const NOT_STARTED: SimulatorStartup = { dataLoaded: false, engineReady: false, workersReady: false };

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

function generationRequest({ runId, config, streamLogs, capture }: Generation, canReuse = false) {
    return { runId, config, streamLogs, ...(fillsAreObserved() && { streamFills: true as const }),
        ...(canReuse && capture !== undefined && { keepProofReplay: true as const }) };
}

interface KeptSlot<Response> {
    response: Response;
    findConfirmation?: string;
}

interface KeptPass {
    listing: PlanListing;
    planned: PlannedResponse;
    primary?: KeptSlot<PrimaryCompletedResponse>;
    tasks: Map<string, KeptSlot<TaskCompletedResponse> & { assessment: TaskAssessment }>;
    confirmedSignatures: Set<string>;
}

interface DeeperSearchSource {
    generatedFor: GeneratedFor;
    passes: Map<PlanWait, KeptPass>;
    shortPeriod?: ShortPeriodCompletedResponse;
}

/**
 * One generation: a plan on one worker, then its tasks spread over the pool. The searches that only run when needed
 * wait for the other tasks, and are then queued or left out.
 */
interface Generation {
    assumptions: GenerationAssumptions | null;
    runId: number;
    findPass: number;
    findConfirmed: Set<string>;
    findConfirmationsByWorker: Map<Worker, string>;
    findConfirmedListed: boolean;
    findPreviews: FindPreviewTracker;
    findPromotions: Map<Worker, Extract<FindPreviewEvent, { type: 'promoted' }>[]>;
    config: Config;
    streamLogs: boolean;
    context: ClockAlternativeContext | null;
    outputSwingWaits: Set<number>;
    outputSwingSkipped: Set<number>;
    outputSwingReport?: OutputSwingReport;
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
    regionLast: ClockAlternativeTask[];
    regionDeferred: boolean;
    /** Default progress saved before the listing or tightening can mutate its clocks. */
    capture?: DeeperSearchSource;
    /** A completed default generation for the same form, available for this one-run deeper search. */
    resume?: DeeperSearchSource;
    planWait: PlanWait;
    planListing: PlanListing;
    reusedPass?: KeptPass;
    reusedProofs: WeakMap<ProofIdentity, NonNullable<PricedProofRequest['replay']>['recipes']>;
    deeperSignatures: Map<string, string>;
    taskAssessments: Map<string, TaskAssessment>;
    /** Primary run first, then ordinary tasks, then the smaller Time Study slot, then composition/region/witness */
    runs: (ClockAlternativeRunView | null)[];
    smallerTimeStudySlot: number;
    /** Carried across output-swing passes so `derived` spends at most one smaller Time Study allowance per generation. */
    smallerTimeStudyAllowance?: SmallerTimeStudyAllowanceState;
    compositionParts: TaskCompletedResponse['compositionParts'][];
    /** The alternatives of each run that could not be made, in the order of `runs` */
    notMade: NotMadeClock[][];
    running: Map<Worker, ClockAlternativeTask>;
    done: Set<string>;
    idle: Worker[];
    completed: number;
    /** The planning worker is still assessing the primary alternative, after it sent the tasks */
    primaryPending: boolean;
    planner?: Worker;
    shortPeriodStarted: boolean;
    shortPeriodClock?: ClockAlternativeView;
    /** Clocks the primary alternative assesses, which a task that makes one again need not assess */
    assessedSignatures: string[];
    /** The stable clock on offer when the stage of searches started, which each of its searches is cut against; none before it */
    incumbent?: StableClockOnOffer;
    detail?: string;
    /** What was on screen when it started, for a Cancel to bring back */
    previous: ShownResults | null;
    generatedFor: GeneratedFor;
    pickRule: PickRule;
    searchedDeeper: boolean;
    core: CoreTally;
    /** Each worker's counts of the request it finished, posted just before that request's result */
    counted: Map<Worker, CoreTaskCounts>;
}

/** End the generation and release its worker sessions. */
function endCore(generation: Generation, workers: Worker[], outcome: 'done' | 'stopped' | 'failed', proofWorker?: Worker): void {
    workers.forEach(worker => worker.postMessage({ type: 'core-end', ...(worker === proofWorker && { keepProof: true }) } satisfies WorkerRequest));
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
        generation.reusedProofs.set(replay.identity, replay.recipes);
    }
}

function sameProofIdentity(a: ProofIdentity | undefined, b: ProofIdentity): boolean {
    return a?.id === b.id && a.clock_sha256 === b.clock_sha256;
}

/** The result fields published together, including the clocks of an in-progress run. */
type ResultsView = Pick<UseSimulationWorkerResult,
    'runStats' | 'generationAssumptions' | 'alternatives' | 'selectedAlternativeIndex' | 'pendingAlternatives' |
    'skippedSearches' | 'notMade' | 'searchedDeeper' | 'pickRule' | 'generatedFor' | 'stoppedEarly' | 'pickGone'>;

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
    ...(generation.regionDeferred ? [REGION_LAYER_LABEL] : []),
];

const emptyResults = (): ResultsView => ({
    runStats: undefined, generationAssumptions: null, alternatives: [], selectedAlternativeIndex: 0, pendingAlternatives: [],
    skippedSearches: [], notMade: [], searchedDeeper: false, pickRule: null, generatedFor: null, stoppedEarly: false, pickGone: null,
});

function withdrawFindPreviews(generation: Generation, reason: FindWithdrawal): void {
    for (const preview of generation.findPreviews.entries()) {
        if (preview.reason === undefined) generation.findPreviews.accept({ type: 'withdrawn', id: preview.id, reason });
    }
}

function takeFindConfirmation(generation: Generation, worker: Worker, runs: readonly (ClockAlternativeRunView | null)[]): string | undefined {
    const confirmation = generation.findConfirmationsByWorker.get(worker);
    generation.findConfirmationsByWorker.delete(worker);
    const signatures = generation.capture?.passes.get(generation.planWait)?.confirmedSignatures;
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
    if (confirmation !== undefined) generation.findConfirmed.add(confirmation);
    const signatures = generation.reusedPass?.confirmedSignatures;
    if (run === null || signatures === undefined || signatures.size === 0) return;
    const restore = (part: ClockAlternativeRunView): void => {
        if (signatures.has(part.signature)) {
            part.alternatives.forEach(clock => generation.findConfirmed.add(clock.id));
        }
        part.also?.forEach(restore);
    };
    restore(run);
}

function visibleFindPreviews(generation: Generation): FindPreviewEntry[] {
    return generation.findPreviews.visible(!generation.findConfirmedListed);
}

function finishFindPreview(generation: Generation, worker: Worker, runs: readonly (ClockAlternativeRunView | null)[]): void {
    const promotions = generation.findPromotions.get(worker);
    if (promotions === undefined) return;
    generation.findPromotions.delete(worker);
    const listed = rankedGeneration(generation).alternatives;
    for (const promotion of promotions) {
        const kept = (attempt: ClockAlternativeRunView | null): boolean => attempt !== null
            && (attempt.alternatives.some(clock => clock.id === promotion.clock && listed.includes(clock)) || (attempt.also?.some(kept) ?? false));
        generation.findPreviews.accept(runs.some(kept) ? promotion : { type: 'withdrawn', id: promotion.id, reason: 'deduplicated' });
    }
}

/**
 * What the region step is given (the engine's `regionLayerInputOf`): the repeated groups of machines, and the clock every run so far
 * recommends, read as the step reads a listed clock; null where no clock was made to start from
 */
function rankedGeneration(generation: Generation, useMergedWindows = false) {
    const pass = generation.context?.output_swing_pass;
    return combineClockAlternativeRuns(generation.runs, clock => outputSwingRanking(clock, pass), useMergedWindows,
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
    const stableSignatures = [...new Set(before.flatMap(run => run !== null && run.alternatives.length > 0 && listsOnlyStable(run) ? [run.signature] : []))];
    return { confirmationCut: { incumbent: generation.incumbent, stableSignatures } };
}

/** A replay uses the display order so earlier slots have arrived before their signatures are read. */
function queueOf(generation: Generation, tasks: ClockAlternativeTask[]): ClockAlternativeTask[] {
    return generation.resume ? tasks : orderAlternativeTasks(tasks);
}

function runSlotOf(generation: Generation, taskId: string): number {
    const index = generation.tasks.findIndex(task => task.id === taskId);
    const slot = 1 + index;
    return slot >= generation.smallerTimeStudySlot ? slot + 1 : slot;
}

function acceptPlan(generation: Generation, response: PlannedResponse): void {
    generation.assumptions = { ...response.assumptions, complete: false };
    generation.context = response.context;
    const tasks = response.tasks.filter(task => task.id !== TAKT_WITNESS_MAKER).map(task =>
        generation.reusedPass && task.only_when_needed && !task.fallback ? { ...task, only_when_needed: false } : task);
    generation.tasks = tasks;
    generation.smallerTimeStudySlot = 1 + tasks.filter(task => !task.coordinated_sources && !task.region_layer).length;
    generation.runs = [null, ...tasks.map(() => null), null];
    generation.compositionParts = [];
    generation.notMade = [[], ...tasks.map(() => []), []];
    generation.waiting = tasks.filter(task => task.only_when_needed && !task.coordinated_sources && !task.region_layer);
    generation.last = tasks.filter(task => task.coordinated_sources === true);
    generation.regionLast = tasks.filter(task => task.region_layer === true);
    generation.queue = queueOf(generation, tasks.filter(task => !task.only_when_needed && !task.coordinated_sources && !task.region_layer));
    generation.primaryPending = true;
    generation.assessedSignatures = response.primarySignature === null ? [] : [response.primarySignature];
}

function acceptPrimary(generation: Generation, response: PrimaryCompletedResponse): void {
    generation.runs[0] = response.primary;
    generation.compositionParts[0] = response.compositionParts;
    generation.notMade[0] = response.notMade ?? [];
    generation.primaryPending = false;
    generation.planner = undefined;
    generation.completed++;
}

function acceptTask(generation: Generation, response: TaskCompletedResponse): void {
    const index = runSlotOf(generation, response.taskId);
    generation.runs[index] = response.run;
    generation.compositionParts[index] = response.compositionParts;
    generation.notMade[index] = response.notMade ?? [];
    if (response.smallerTimeStudy !== undefined) {
        generation.runs[generation.smallerTimeStudySlot] = response.smallerTimeStudy.run;
        generation.compositionParts[generation.smallerTimeStudySlot] = response.smallerTimeStudy.compositionParts;
    }
    if (response.smallerTimeStudyAllowance !== undefined) {
        generation.smallerTimeStudyAllowance = response.smallerTimeStudyAllowance;
    }
}

function signatureForDeeperSearch(generation: Generation, original: string): string {
    const known = generation.deeperSignatures.get(original);
    if (known !== undefined) return known;
    const signature = deeperVerificationSignature(original);
    generation.deeperSignatures.set(original, signature);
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
    const kept = generation.resume?.passes.get(generation.planWait);
    if (kept?.primary === undefined) return false;
    const before = kept.listing;
    const now = generation.planListing;
    if (before?.swings !== now?.swings || before?.planned_swings !== now?.planned_swings
        || before?.window_cycle_ticks !== now?.window_cycle_ticks) return false;
    generation.reusedPass = kept;
    const { primarySignature } = kept.planned;
    acceptPlan(generation, { ...kept.planned,
        primarySignature: primarySignature === null ? null : signatureForDeeperSearch(generation, primarySignature) });
    reportProgress(generation);
    const primary = structuredClone(kept.primary.response);
    restoreFindConfirmation(generation, primary.primary, kept.primary.findConfirmation);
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
let sharedResultsStore: Promise<ResultsStore> | null = null;
const resultsStore = () => (sharedResultsStore ??= openResultsStore());

export function useSimulationWorker(): UseSimulationWorkerResult {
    const [isInitialized, setIsInitialized] = useState(false);
    const [startup, setStartup] = useState<SimulatorStartup>(NOT_STARTED);
    const [isRunning, setIsRunning] = useState(false);
    const [progressStore] = useState(createProgressStore);
    const [recipeNames, setRecipeNames] = useState<string[]>([]);
    const [noQualityRecipes, setNoQualityRecipes] = useState<string[]>([]);
    const [searchOnlyRecipes, setSearchOnlyRecipes] = useState<string[]>([]);
    const [itemNames, setItemNames] = useState<string[]>([]);
    const [resourceNames, setResourceNames] = useState<string[]>([]);
    const [gameNames, setGameNames] = useState<GameNames>(NO_NAMES);
    const [craftingMachines, setCraftingMachines] = useState<CraftingMachineData>(NO_CRAFTING_MACHINES);
    const [recipeVariants, setRecipeVariants] = useState<FactorioLookups['recipeVariants'] | null>(null);
    const [logs, setLogs] = useState<LogMessage[]>([]);
    const [resultsView, setResultsView] = useState(emptyResults);
    // Worker messages and selection clicks can arrive before React renders the last publication.
    const resultsViewRef = useRef(resultsView);
    const updateResults = useCallback((patch: Partial<ResultsView>) => {
        const next = { ...resultsViewRef.current, ...patch };
        resultsViewRef.current = next;
        setResultsView(next);
    }, []);
    const {
        runStats, generationAssumptions, alternatives, selectedAlternativeIndex, pendingAlternatives, skippedSearches, notMade,
        searchedDeeper, pickRule, generatedFor, stoppedEarly, pickGone,
    } = resultsView;
    const [lastStop, setLastStop] = useState<RunStop | null>(null);
    const [findPreviews, setFindPreviews] = useState<FindPreviewEntry[]>([]);
    const [restoredId, setRestoredId] = useState(0);
    const [resultsStoreReady, setResultsStoreReady] = useState(false);
    // The explicit pick survives streaming updates; a new generation follows its recommendation again.
    const userSelectionRef = useRef<KeptPick>(null);
    const [error, setError] = useState<string | null>(null);
    const [errorRecovery, setErrorRecovery] = useState<RepeatedUnitsRecovery | null>(null);
    const workersRef = useRef<Worker[]>([]);
    // startup failures stay in their slots until an explicit Check only or Generate retries them
    const unusableWorkersRef = useRef(new Set<Worker>());
    const generationRef = useRef<Generation | null>(null);
    const deeperSourceRef = useRef<DeeperSearchSource | undefined>(undefined);
    const runIdRef = useRef(0);
    const proofOwnersRef = useRef(new WeakMap<ProofIdentity, Worker>());
    const finishedProofRef = useRef<{ worker: Worker; runId: number; identity: ProofIdentity } | null>(null);
    const [validation, setValidation] = useState<ValidationState>({ status: 'none' });
    // the check state as rendered, and as it was before the running check, which a Cancel puts back
    const validationStateRef = useRef(validation);
    const validationBeforeRef = useRef<ValidationState>({ status: 'none' });
    // the latest validate request; answers to earlier ones are dropped
    const validationRef = useRef<{ requestId: number; config: Config } | null>(null);
    // the promises of the checks still waiting for an answer
    const [pendingChecks] = useState(() => new PendingChecks());
    // whether a check is waiting for its answer, for a worker crash or a Cancel to end it
    const checkRunningRef = useRef(false);
    // the complete (or stopped) results on screen with their pick; a run's clocks while it goes are not in it
    const shownRef = useRef<ShownResults | null>(null);
    // the results set aside by the last Import, Paste or Reset, for its Undo
    const droppedRef = useRef<DroppedResults | null>(null);
    const storeRef = useRef<ResultsStore | null>(null);
    // bumped by every restore, run and clear: a restore that resolves after a newer one of these shows nothing
    const restoreTokenRef = useRef(0);
    const stopIdRef = useRef(0);
    // starts a worker in place of one that is replaced; set once the handlers it needs exist
    const startWorkerRef = useRef<() => Worker>(() => {
        throw new Error('Not initialized');
    });

    useEffect(() => {
        validationStateRef.current = validation;
    }, [validation]);

    useEffect(() => {
        let mounted = true;
        void resultsStore().then((store) => {
            storeRef.current = store;
            if (mounted) setResultsStoreReady(true);
        });
        return () => {
            mounted = false;
        };
    }, []);

    const terminateWorkers = useCallback(() => {
        finishedProofRef.current = null;
        workersRef.current.forEach(worker => worker.terminate());
        workersRef.current = [];
        unusableWorkersRef.current.clear();
    }, []);

    useEffect(() => terminateWorkers, [terminateWorkers]);

    /**
     * Terminates `busy` and starts a worker in each of their places. A check still waiting for its answer on the first
     * worker is sent again to the one that takes its place (which holds it until it has loaded the data)
     */
    const replace = useCallback((busy: Worker[]) => {
        const before = workersRef.current;
        workersRef.current = replaceWorkers(before, busy, () => startWorkerRef.current());
        busy.forEach(worker => unusableWorkersRef.current.delete(worker));
        const resend = checkToResend(before, workersRef.current, checkRunningRef.current ? validationRef.current : null);
        if (resend) {
            workersRef.current[0].postMessage({ type: 'validate', requestId: resend.requestId, config: resend.config } satisfies WorkerRequest);
        }
    }, []);

    const prepareWorkers = useCallback((needed: Worker[]) => {
        const proofWorker = finishedProofRef.current?.worker;
        finishedProofRef.current = null;
        // A proof runs synchronously on its worker. Queuing new work there would make it wait for the proof.
        replace(workersRef.current.filter(worker => worker === proofWorker
            || (needed.includes(worker) && unusableWorkersRef.current.has(worker))));
    }, [replace]);

    /** What is on screen, kept for a Cancel and, by its key, for a reload of this tab */
    const setShown = useCallback((shown: ShownResults | null) => {
        shownRef.current = shown;
        writeShownMarker(shown?.results.generatedFor.key ?? null);
    }, []);

    /** The workers the generation keeps busy: every one running a task, and the first one while it plans */
    const busyWorkersFor = useCallback((generation: Generation) => busyWorkersOf(workersRef.current, {
        running: [...generation.running.keys(), ...(generation.planner === undefined ? [] : [generation.planner])],
        planning: false,
        checking: false,
    }), []);

    const reportProgress = useCallback((generation: Generation, reused?: ClockAlternativeTask) => {
        const running = Array.from(generation.running.values(), pendingClockName);
        if (reused !== undefined) running.push(pendingClockName(reused));
        if (generation.primaryPending) {
            running.unshift(PRIMARY_STEP);
        }
        progressStore.set({
            step: generation.context ? running.join(', ') : PRIMARY_STEP,
            detail: generation.detail,
            completed: generation.completed,
            // the searches are counted once it is known that they run
            total: generation.context ? 1 + generation.tasks.length - generation.waiting.length - generation.skipped.length : null,
        });
    }, [progressStore]);

    const publishAlternatives = useCallback((generation: Generation, useMergedWindows = false) => {
        const combined = rankedGeneration(generation, useMergedWindows);
        const insight = generation.outputSwingReport === undefined ? [] : outputSwingLimitInsights(generation.outputSwingReport);
        const wait = generation.outputSwingReport?.wait;
        const runStats = runStatsOf(generation.core, performance.now());
        const alternatives = combined.alternatives.map((clock, index) => ({
            ...clock,
            ...(typeof wait === "number" && { outputSwingQualified: qualifiesAtOutputWait(clock, wait) }),
            ...(index === combined.selected_index && insight.length > 0 && { insights: [...clock.insights, ...insight] }),
        }));
        const legacy = withOtherClocksOf(alternatives, combined.selected_index);
        const listed = generation.shortPeriodClock === undefined ? legacy : [...legacy, generation.shortPeriodClock];
        generation.findConfirmedListed ||= listed.some(clock => generation.findConfirmed.has(clock.id));
        setFindPreviews(visibleFindPreviews(generation));
        const recommended = alternatives.length === 0 ? recommendedIndexOf(listed) : combined.selected_index;
        const selection = selectionAfterRun(listed, userSelectionRef.current, recommended);
        const not_started = [...generation.waiting, ...generation.skipped];
        updateResults({
            runStats,
            generationAssumptions: generation.assumptions,
            // a cause's "what changes it" names another clock of the generation, as the engine's result does
            alternatives: listed,
            selectedAlternativeIndex: selection.index,
            pendingAlternatives: generation.tasks.filter(task => !generation.done.has(task.id) && !not_started.includes(task)).map(pendingClockName),
            skippedSearches: skippedSearchesOf(generation),
            notMade: generation.notMade.flat(),
        });
    }, [updateResults]);

    /** The generation's clocks so far, as they are kept */
    const keptResultsOf = useCallback((generation: Generation, stopped: boolean): KeptResults => ({
        generatedFor: generation.generatedFor,
        generationAssumptions: generation.assumptions === null ? null : { ...generation.assumptions, complete: !stopped },
        alternatives: resultsViewRef.current.alternatives,
        runStats: resultsViewRef.current.runStats,
        pickRule: generation.pickRule,
        skippedSearches: skippedSearchesOf(generation),
        notMade: generation.notMade.flat(),
        searchedDeeper: generation.searchedDeeper,
        stopped,
        lean: false,
    }), []);

    /** Keeps results that are on screen now, for a reload and a Cancel to bring back */
    const keepShown = useCallback((shown: ShownResults) => {
        setShown(shown);
        if (shown.results.alternatives.length > 0) {
            void storeRef.current?.put(shown.results, shown.pick, Date.now());
        }
    }, [setShown]);

    /** Puts results on screen as a run would leave them, the pick selected when they have it */
    const showResults = useCallback((shown: ShownResults) => {
        setFindPreviews([]);
        const { results } = shown;
        const { index, pickGone: lost } = selectionAfterRun(results.alternatives, shown.pick, recommendedIndexOf(results.alternatives));
        const pick = lost ? null : shown.pick;
        userSelectionRef.current = pick;
        setShown({ results, pick });
        updateResults({
            runStats: results.runStats ?? results.alternatives.find(clock => clock.runStats !== undefined)?.runStats,
            generationAssumptions: results.generationAssumptions,
            alternatives: results.alternatives,
            selectedAlternativeIndex: index,
            pendingAlternatives: [],
            skippedSearches: results.skippedSearches,
            notMade: results.notMade ?? [],
            searchedDeeper: results.searchedDeeper,
            pickRule: results.pickRule,
            generatedFor: results.generatedFor,
            stoppedEarly: results.stopped,
            pickGone: null,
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
        generationRef.current = null;
        endCore(generation, workersRef.current, 'stopped');
        progressStore.set(null);
        updateResults({ pendingAlternatives: [] });
        setIsRunning(false);
        const outcome = afterCancel({ runKey: generation.generatedFor.key, clocksMade: resultsViewRef.current.alternatives.length, previous: generation.previous });
        switch (outcome.kind) {
            case 'previous':
                showResults(outcome.shown);
                break;
            case 'partial':
                updateResults({ stoppedEarly: true });
                keepShown({ results: keptResultsOf(generation, true), pick: userSelectionRef.current });
                break;
            case 'none':
                showNothing();
                break;
        }
        return outcome.kind;
    }, [busyWorkersFor, keepShown, keptResultsOf, progressStore, replace, showNothing, showResults, updateResults]);

    /** A generation that failed or lost a worker ends with its error; its other busy workers are replaced */
    const endRunWithError = useCallback((message: string, except?: Worker, recovery?: RepeatedUnitsRecovery, reason: FindWithdrawal = 'exception') => {
        const generation = generationRef.current;
        if (!generation) {
            return;
        }
        withdrawFindPreviews(generation, reason);
        setFindPreviews([]);
        replace(busyWorkersFor(generation).filter(worker => worker !== except));
        generationRef.current = null;
        endCore(generation, workersRef.current, 'failed');
        // the clocks on screen are part of a failed run: a pick among them is not kept for the build shown before it
        setShown(null);
        setError(message);
        setErrorRecovery(recovery ?? null);
        progressStore.set(null);
        updateResults({ pendingAlternatives: [] });
        setIsRunning(false);
    }, [busyWorkersFor, progressStore, replace, setShown, updateResults]);

    const dispatchTasks = useCallback(function dispatch(generation: Generation) {
        if (!generation.primaryPending && generation.running.size === 0) generation.detail = undefined;
        const startShortPeriod = () => {
            if (generation.shortPeriodStarted) return;
            const task = { id: SHORT_PERIOD_CLOCK_ID, label: 'Short-period clock', only_when_needed: false };
            const kept = fillsAreObserved() ? undefined : generation.resume?.shortPeriod;
            if (kept !== undefined) {
                // The ordinary clock triggers the short attempt, but the worker only uses the build config.
                reportProgress(generation, task);
                generation.shortPeriodStarted = true;
                const saved = structuredClone(kept);
                rememberReusedProofs(generation, [saved.run], saved.proofReplays);
                generation.shortPeriodClock = saved.run?.alternatives[0];
                if (generation.shortPeriodClock !== undefined) setDeeperOverrides(generation.shortPeriodClock);
                publishAlternatives(generation);
                return;
            }
            const worker = generation.idle.pop();
            if (worker === undefined) return;
            generation.shortPeriodStarted = true;
            generation.running.set(worker, task);
            worker.postMessage({ type: 'short-period', ...generationRequest(generation, true) } satisfies WorkerRequest);
        };
        if (!generation.shortPeriodStarted && resultsViewRef.current.alternatives.some(isListedOrdinaryClock)) {
            startShortPeriod();
        }
        const pass = generation.context?.output_swing_pass;
        const ranking = (clock: ClockAlternativeView) => outputSwingRanking(clock, pass);
        while (generation.waiting.length > 0 && generation.queue.length === 0 && generation.running.size === 0 && !generation.primaryPending) {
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
            && !generation.primaryPending) {
            const combined = rankedGeneration(generation);
            const last = generation.last;
            generation.last = [];
            if (combined.alternatives.length > 0) generation.queue = last;
            else generation.skipped = [...generation.skipped, ...last];
        }
        // then the region step, once the per-branch clock is in: from the clock every run before it recommends
        if (generation.regionLast.length > 0 && generation.last.length === 0 && generation.waiting.length === 0 && generation.queue.length === 0
            && generation.running.size === 0 && !generation.primaryPending) {
            const last = generation.regionLast;
            generation.regionLast = [];
            const applicable = regionInputOf(generation) !== null;
            generation.regionDeferred = applicable && !regionSearchIsNeeded(generation.runs, ranking, generation.searchedDeeper);
            if (applicable && !generation.regionDeferred) generation.queue = last;
            else generation.skipped = [...generation.skipped, ...last];
        }
        if (generationRef.current === generation && generation.context !== null && !generation.primaryPending
            && generation.running.size === 0 && generation.queue.length === 0 && generation.waiting.length === 0
            && generation.last.length === 0 && generation.regionLast.length === 0 && !generation.done.has(TIGHTEN_SELECTED_MAKER)) {
            const shipped = rankedGeneration(generation);
            const witness = generation.done.has(TAKT_WITNESS_MAKER) ? null : taktWitnessTaskOf(generation.config, shipped.alternatives);
            if (witness !== null) {
                generation.tasks = [...generation.tasks, witness];
                generation.runs.push(null);
                generation.notMade.push([]);
                generation.queue.push(witness);
                publishAlternatives(generation);
            } else {
                if (pass !== undefined) {
                    for (const count of generation.context.output_swing_skipped ?? []) generation.outputSwingSkipped.add(count);
                    if (!shipped.alternatives.some(clock => qualifiesAtOutputWait(clock, pass.wait))) {
                        const next = nextOutputSwingPass(pass, shipped.alternatives, generation.outputSwingWaits);
                        const worker = generation.idle.pop();
                        if (worker !== undefined) {
                            if (next === null) generation.outputSwingReport = { wait: null, skipped: [], placement: pass.limit.placement };
                            const listing = pass.listing ?? outputSwingListingOf(generation.context);
                            generation.primaryPending = true;
                            generation.context = null;
                            generation.completed = 0;
                            generation.done.clear();
                            generation.compositionParts = [];
                            generation.skipped = [];
                            generation.regionDeferred = false;
                            generation.incumbent = undefined;
                            withdrawFindPreviews(generation, 'replaced');
                            setFindPreviews(visibleFindPreviews(generation));
                            generation.findPass++;
                            generation.taskAssessments.clear();
                            generation.reusedPass = undefined;
                            generation.planWait = next;
                            generation.planListing = listing;
                            if (reusePlan(generation, reportProgress)) {
                                generation.idle.push(worker);
                                publishAlternatives(generation);
                                dispatch(generation);
                                return;
                            }
                            generation.planner = worker;
                            worker.postMessage({ type: 'plan', ...generationRequest(generation, true),
                                outputSwingWait: next, outputSwingListing: listing,
                                findPreviewPass: generation.findPass } satisfies WorkerRequest);
                            reportProgress(generation);
                            return;
                        }
                    } else {
                        generation.outputSwingReport = { wait: pass.wait, skipped: [...generation.outputSwingSkipped].sort((a, b) => a - b),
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
            && (!generation.resume || (!generation.primaryPending && generation.running.size === 0))) {
            const task = generation.queue.shift()!;
            if (task.id === TAKT_WITNESS_MAKER) {
                const worker = generation.idle.pop()!;
                generation.running.set(worker, task);
                worker.postMessage({ type: 'takt-witness', ...generationRequest(generation),
                    ...(generation.findConfirmed.size === 0 && { findPreviewPass: generation.findPass }),
                    assessedSignatures: [...new Set([...generation.assessedSignatures,
                        ...generation.runs.flatMap(run => run === null ? [] : signaturesOf(run))])] } satisfies WorkerRequest);
                continue;
            }
            const before = generation.runs.slice(0, runSlotOf(generation, task.id));
            // An earlier display entry can replace this task only after it has replied.
            const assessedSignatures = [...new Set([...generation.assessedSignatures,
                ...before.flatMap(run => task.coordinated_sources === true || task.region_layer === true ? (run === null ? [] : signaturesOf(run)) : run?.alternatives.length ? [run.signature] : [])])];
            const assessment: TaskAssessment = {
                assessedSignatures,
                ...confirmationCutFor(generation, task, before),
                ...(task.id === 'derived' && generation.smallerTimeStudyAllowance !== undefined && {
                    smallerTimeStudyAllowance: generation.smallerTimeStudyAllowance,
                }),
            };
            const kept = generation.reusedPass?.tasks.get(task.id);
            const previousSignatures = kept?.assessment.assessedSignatures;
            if (!fillsAreObserved() && !task.fallback && !task.coordinated_sources && !task.region_layer && kept !== undefined
                && kept.assessment.confirmationCut === undefined && assessment.confirmationCut === undefined
                && sameSmallerTimeStudyAllowance(kept.assessment.smallerTimeStudyAllowance, assessment.smallerTimeStudyAllowance)
                && previousSignatures?.length === assessedSignatures.length
                && previousSignatures.every((signature, index) => signatureForDeeperSearch(generation, signature) === assessedSignatures[index])) {
                reportProgress(generation, task);
                const response = structuredClone(kept.response);
                restoreFindConfirmation(generation, response.run, kept.findConfirmation);
                restoreFindConfirmation(generation, response.smallerTimeStudy?.run ?? null, kept.findConfirmation);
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
            if (generation.capture !== undefined) generation.taskAssessments.set(task.id, assessment);
            const worker = generation.idle.pop()!;
            generation.running.set(worker, task);
            const listedIds = task.id === 'derived' ? [...new Set(before.flatMap(listedIdsOf))] : [];
            worker.postMessage({
                type: 'task',
                ...generationRequest(generation, !task.fallback && !task.coordinated_sources && !task.region_layer),
                context: generation.context!,
                taskId: task.id,
                ...(generation.findConfirmed.size === 0 && { findPreviewPass: generation.findPass }),
                ...assessment,
                ...(listedIds.length > 0 && { listedIds }),
                ...(task.coordinated_sources === true && { coordinatedSources: coordinatedSourcesInputOf(generation.runs.map(withStrategies),
                    (({ alternatives, order }) => order.map(index => alternatives[index].id))(rankedGeneration(generation)), generation.compositionParts) }),
                ...(task.region_layer === true && { regionLayer: regionInputOf(generation)! }),
            } satisfies WorkerRequest);
        }
        // Start the short attempt at the end if it hasn't started yet. No clock with enable windows may have
        // arrived, or all workers may have been busy when one arrived.
        if (generation.running.size === 0 && generation.queue.length === 0 && !generation.primaryPending) startShortPeriod();
        if (generation.running.size > 0 || generation.queue.length > 0 || generation.primaryPending) {
            reportProgress(generation);
            return;
        }
        generationRef.current = null;
        deeperSourceRef.current = skippedSearchesOf(generation).length > 0 ? generation.capture : undefined;
        progressStore.set(null);
        setIsRunning(false);
        if (generation.assumptions) {
            generation.assumptions = { ...generation.assumptions, complete: true };
            updateResults({ generationAssumptions: generation.assumptions });
        }
        // A completed generation always opens its new recommendation, including after inspecting a clock mid-run.
        publishAlternatives(generation, true);
        withdrawFindPreviews(generation, 'dropped');
        setFindPreviews([]);
        const made = resultsViewRef.current.alternatives;
        userSelectionRef.current = null;
        const legacy = pass === undefined ? undefined : rankedGeneration(generation, true);
        const recommended = legacy?.alternatives.length ? legacy.selected_index : recommendedIndexOf(made);
        const picked = selectionAfterRun(made, null, recommended).index;
        updateResults({ pickGone: null, selectedAlternativeIndex: picked });
        keepShown({ results: keptResultsOf(generation, false), pick: null });
        const selected = made[picked];
        const identity = proofRequested(generation.config, {}) ? selected?.proofIdentity : undefined;
        const owner = identity === undefined ? undefined : proofOwnersRef.current.get(identity);
        const recipes = identity === undefined ? undefined : generation.reusedProofs.get(identity);
        const ledger = selected?.assessment.proof_ledger;
        const replay = recipes !== undefined && ledger !== undefined ? { ledger, recipes } : undefined;
        const proofWorker = owner ?? (replay === undefined ? undefined : workersRef.current[0]);
        endCore(generation, workersRef.current, 'done', owner);
        if (identity !== undefined && proofWorker !== undefined) {
            finishedProofRef.current = { worker: proofWorker, runId: generation.runId, identity };
            proofWorker.postMessage({ type: 'priced-proof', runId: generation.runId, identity, ...(replay !== undefined && { replay }) } satisfies WorkerRequest);
        }
    }, [keepShown, keptResultsOf, progressStore, publishAlternatives, reportProgress, updateResults]);

    const handleResponse = useCallback((worker: Worker, response: WorkerResponse) => {
        if (response.type === 'priced-proof-completed') {
            const finished = finishedProofRef.current;
            if (finished?.worker !== worker || finished.runId !== response.runId || runIdRef.current !== response.runId
                || !sameProofIdentity(finished.identity, response.identity)) return;
            finishedProofRef.current = null;
            const view = resultsViewRef.current;
            const index = view.selectedAlternativeIndex;
            const clock = view.alternatives[index];
            if (response.proof === undefined || !sameProofIdentity(clock?.proofIdentity, response.identity)) return;
            const alternatives = [...view.alternatives];
            alternatives[index] = { ...clock, assessment: { ...clock.assessment, ...response.proof } };
            updateResults({ alternatives });
            const shown = shownRef.current;
            if (shown?.results.alternatives === view.alternatives) {
                keepShown({ ...shown, results: { ...shown.results, alternatives } });
            }
            return;
        }
        if (response.type === 'validated' || response.type === 'validation-failed') {
            const requested = validationRef.current;
            if (requested && requested.requestId === response.requestId) {
                checkRunningRef.current = false;
                setValidation(response.type === 'validated'
                    ? { status: 'valid', config: requested.config, validation: response.validation, ...(response.recovery && { recovery: response.recovery }) }
                    : { status: 'invalid', config: requested.config, message: response.message, recovery: response.recovery, diagnostics: response.diagnostics,
                        ...(response.internal ? { crashed: true, internal: response.internal } : {}) });
                pendingChecks.settle(response.requestId, response.type === 'validated'
                    ? { kind: 'valid', validation: response.validation }
                    : { kind: 'invalid', message: response.message, recovery: response.recovery });
            }
            return;
        }
        // queries go to the query worker (see askEngine), not to the pool
        if (response.type === 'answer' || response.type === 'query-failed') {
            return;
        }
        const generation = generationRef.current;
        // what the core did in a plan or task, posted just before its result; one of a generation that ended counts nowhere
        if (response.type === 'core-counts') {
            if (generation?.core !== undefined && response.runId === generation.runId) {
                addCoreCounts(generation.core, response.counts);
                generation.counted.set(worker, response.counts);
            }
            return;
        }
        if (response.type === 'initialized' || !generation || response.runId !== generation.runId) {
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
                if (preview.id.pass !== generation.findPass || preview.id.task !== expected) break;
                if (preview.type === 'promoted') {
                    const promotions = generation.findPromotions.get(worker) ?? [];
                    promotions.push(preview);
                    generation.findPromotions.set(worker, promotions);
                } else if (preview.type !== 'issued' || generation.findConfirmed.size === 0) {
                    generation.findPreviews.accept(preview);
                    setFindPreviews(visibleFindPreviews(generation));
                }
                break;
            }
            case 'find-confirmed': {
                const { clock } = response.confirmation;
                generation.findConfirmed.add(clock);
                if (generation.capture !== undefined) generation.findConfirmationsByWorker.set(worker, clock);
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
                generation.capture?.passes.set(generation.planWait, { listing: generation.planListing, planned: structuredClone(response),
                    tasks: new Map(), confirmedSignatures: new Set() });
                // the planning worker goes on with the primary alternative
                generation.idle = workersRef.current.filter(it => it !== worker);
                dispatchTasks(generation);
                break;
            }
            case 'short-period-completed': {
                const counts = takeCounts(generation, worker);
                withRequestStats(response.run, counts);
                if (generation.capture !== undefined) generation.capture.shortPeriod = structuredClone(response);
                generation.shortPeriodClock = response.run?.alternatives[0];
                generation.running.delete(worker);
                generation.idle.push(worker);
                publishAlternatives(generation);
                dispatchTasks(generation);
                break;
            }
            case 'primary-completed': {
                setProofOwners(proofOwnersRef.current, worker, response.primary);
                const counts = takeCounts(generation, worker);
                withRequestStats(response.primary, counts, { planning: true });
                const findConfirmation = takeFindConfirmation(generation, worker, [response.primary]);
                const kept = generation.capture?.passes.get(generation.planWait);
                if (kept !== undefined) kept.primary = { response: structuredClone(response), findConfirmation };
                acceptPrimary(generation, response);
                finishFindPreview(generation, worker, [response.primary]);
                generation.idle.push(worker);
                publishAlternatives(generation);
                dispatchTasks(generation);
                break;
            }
            case 'task-completed': {
                const taskRuns = [response.run, response.smallerTimeStudy?.run ?? null];
                taskRuns.forEach(run => setProofOwners(proofOwnersRef.current, worker, run));
                const counts = takeCounts(generation, worker);
                const findConfirmation = takeFindConfirmation(generation, worker, taskRuns);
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
                    taskRuns.forEach(run => withRequestStats(run, counts));
                    const assessment = generation.taskAssessments.get(response.taskId);
                    if (assessment !== undefined) generation.capture?.passes.get(generation.planWait)?.tasks.set(response.taskId,
                        { assessment, response: structuredClone(response), findConfirmation });
                    acceptTask(generation, response);
                    finishFindPreview(generation, worker, taskRuns);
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
    }, [dispatchTasks, endRunWithError, keepShown, pendingChecks, publishAlternatives, reportProgress, updateResults]);

    /**
     * A worker that stopped unexpectedly: a check it was running ends as failed (and Generate checks again), a
     * generation running ends with an error, and the worker is replaced once it had started (one that never loaded the
     * data waits for the next explicit Check only or Generate, so a failed startup cannot keep trying). The player is
     * told it was not their build; the browser's own words go to the Log.
     */
    const handleCrash = useCallback((worker: Worker, detail: string, started: boolean) => {
        if (!workersRef.current.includes(worker) || unusableWorkersRef.current.has(worker)) {
            return;
        }
        if (finishedProofRef.current?.worker === worker) finishedProofRef.current = null;
        if (!started) {
            unusableWorkersRef.current.add(worker);
            worker.terminate();
        }
        setLogs(previous => [...previous, { level: 'error', message: `The simulator stopped: ${detail}`, timestamp: Date.now() }]);
        console.error('Simulation worker stopped:', detail);
        const check = validationRef.current;
        const outcome = crashOutcome({
            started,
            isCheckWorker: worker === workersRef.current[0],
            checkRunning: checkRunningRef.current && check !== null,
            runOnScreen: generationRef.current !== null,
        });
        if (outcome.settleCheck && check) {
            checkRunningRef.current = false;
            setValidation({ status: 'invalid', config: check.config, message: CHECK_TEXT.crashText, crashed: true });
            pendingChecks.settle(check.requestId, { kind: 'invalid', message: CHECK_TEXT.crashText });
        }
        // any crash ends a generation on screen (one dropped by Import, Paste or Reset is not on screen)
        if (outcome.endRun) {
            endRunWithError(CHECK_TEXT.generationCrashed, worker, undefined, 'stale worker');
        }
        if (outcome.replace) {
            replace([worker]);
        }
    }, [endRunWithError, pendingChecks, replace]);

    /**
     * Starts a worker and hands it the game data; `ready` resolves once it has loaded it. A worker started in place of
     * another is used at once: it holds its requests until it is ready.
     */
    const startWorker = useCallback((replacement: boolean): { worker: Worker; ready: Promise<void> } => {
        const worker = createSimulationWorker();
        let started = false;
        const current = () => workersRef.current.includes(worker) && !unusableWorkersRef.current.has(worker);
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
                ([factorioData, core]) => {
                    if (current()) worker.postMessage({ type: 'initialize', factorioData, core } satisfies WorkerRequest);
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
        startWorkerRef.current = () => startWorker(true).worker;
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
            loadFactorioData().then(() => done('dataLoaded'), () => {});
            const pool = Array.from({ length: workerPoolSize() }, () => startWorker(false));
            workersRef.current = pool.map(it => it.worker);
            const workersReady = Promise.all(pool.map(it => it.ready));
            void workersReady.then(() => done('workersReady'), () => {});

            const lookups = await askEngine({ kind: 'lookups' });
            done('engineReady');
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
            await workersReady;

            setIsInitialized(true);
        } catch (err) {
            console.error('Failed to initialize:', err);
            setError(startupFailureText(err instanceof Error ? err.message : 'Failed to initialize', pendingStartupStep(progress)));
            setErrorRecovery(null);
        }
    }, [startWorker, terminateWorkers]);

    const runSimulation = useCallback((config: Config, streamLogs: boolean, searchDeeper = false) => {
        prepareWorkers(workersRef.current);
        const worker = workersRef.current[0];
        if (!worker) {
            setError('Not initialized');
            setErrorRecovery(null);
            return;
        }

        // the engine may get the deeper search for this run; the results are recorded as made for the form's config
        const run = planGenerationRun(config, searchDeeper);
        const engineConfig = run.engineConfig;
        const rule = pickRuleOf(engineConfig);
        const source = deeperSourceRef.current;
        // Saved slots have no fill rows. An observer needs each slot's worker to run again.
        const resume = searchDeeper && !fillsAreObserved() && !generationRef.current && source !== undefined && source.generatedFor.key === run.generatedFor.key
            && source.generatedFor === resultsViewRef.current.generatedFor ? source : undefined;
        if (resume === undefined) deeperSourceRef.current = undefined;
        restoreTokenRef.current++;
        // the build is accepted: an Undo of a replace is not offered any more, so what it set aside goes
        droppedRef.current = null;
        updateResults({ ...emptyResults(), generatedFor: run.generatedFor, searchedDeeper: run.searchedDeeper, pickRule: rule });
        setIsRunning(true);
        progressStore.set(null);
        // The previous ShownResults still owns its pick, so Cancel can restore it.
        userSelectionRef.current = null;
        setError(null);
        setErrorRecovery(null);
        setLogs([]);
        const runId = ++runIdRef.current;
        setFindPreviews([]);
        const generation: Generation = {
            runId, findPass: 0, findConfirmed: new Set(), findConfirmationsByWorker: new Map(), findConfirmedListed: false,
            findPreviews: new FindPreviewTracker(), findPromotions: new Map(),
            config: engineConfig, streamLogs, context: null, outputSwingWaits: new Set(), outputSwingSkipped: new Set(), tasks: [], queue: [], waiting: [], skipped: [], last: [], regionLast: [], regionDeferred: false, runs: [], smallerTimeStudySlot: 1, compositionParts: [], notMade: [], assumptions: null,
            running: new Map(), done: new Set(), idle: [], completed: 0, primaryPending: false, shortPeriodStarted: false, assessedSignatures: [],
            previous: shownRef.current, generatedFor: run.generatedFor, pickRule: rule, searchedDeeper: run.searchedDeeper,
            capture: run.searchedDeeper ? undefined : { generatedFor: run.generatedFor, passes: new Map() },
            resume, planWait: undefined, planListing: undefined, taskAssessments: new Map(), deeperSignatures: new Map(), reusedProofs: new WeakMap(),
            core: newCoreTally(performance.now()),
            counted: new Map(),
        };
        generationRef.current = generation;
        if (reusePlan(generation, reportProgress)) {
            generation.idle = [...workersRef.current];
            publishAlternatives(generation);
            dispatchTasks(generation);
        } else {
            generation.planner = worker;
            worker.postMessage({ type: 'plan', ...generationRequest(generation, true), findPreviewPass: generation.findPass } satisfies WorkerRequest);
        }
    }, [dispatchTasks, prepareWorkers, progressStore, publishAlternatives, reportProgress, updateResults]);

    const validate = useCallback((config: Config): Promise<CheckOutcome> => {
        setErrorRecovery(null);
        prepareWorkers(workersRef.current.slice(0, 1));
        const worker = workersRef.current[0];
        if (!worker) {
            setError('Not initialized');
            setErrorRecovery(null);
            return Promise.resolve({ kind: 'dropped' });
        }
        const requestId = (validationRef.current?.requestId ?? 0) + 1;
        validationRef.current = { requestId, config };
        // what a Cancel puts back: the state before the first of checks that follow each other
        if (!checkRunningRef.current) {
            validationBeforeRef.current = validationStateRef.current;
        }
        checkRunningRef.current = true;
        const outcome = pendingChecks.begin(requestId);
        setValidation({ status: 'running', config });
        worker.postMessage({ type: 'validate', requestId, config } satisfies WorkerRequest);
        return outcome;
    }, [pendingChecks, prepareWorkers]);

    /** The check waiting for its answer is dropped: its promise resolves `dropped`, and a late answer matches nothing */
    const dropCheck = useCallback(() => {
        validationRef.current = validationRef.current && { ...validationRef.current, requestId: validationRef.current.requestId + 1 };
        checkRunningRef.current = false;
        pendingChecks.dropAll();
    }, [pendingChecks]);

    const cancel = useCallback(() => {
        setErrorRecovery(null);
        const generation = generationRef.current;
        if (generation) {
            const kept = stopGeneration(generation);
            setLastStop({ id: ++stopIdRef.current, kept });
            return;
        }
        if (checkRunningRef.current) {
            dropCheck();
            // a passed check for this build stays passed, its swing plan in Advanced
            setValidation(validationBeforeRef.current);
            replace(workersRef.current.slice(0, 1));
            setLastStop({ id: ++stopIdRef.current, kept: 'check' });
        }
    }, [dropCheck, replace, stopGeneration]);

    const clearResults = useCallback((options?: { formKey?: string }) => {
        setErrorRecovery(null);
        deeperSourceRef.current = undefined;
        restoreTokenRef.current++;
        // a run still going stops now, and what it leaves is what is set aside
        const generation = generationRef.current;
        if (generation) {
            stopGeneration(generation);
        }
        const shown = shownRef.current;
        droppedRef.current = options?.formKey !== undefined && shown ? { formKey: options.formKey, shown } : null;
        progressStore.set(null);
        setIsRunning(false);
        showNothing();
        setFindPreviews([]);
        userSelectionRef.current = null;
        setLogs([]);
        setValidation({ status: 'none' });
        // a check answer still on its way matches no request, and a Generate waiting on a check does not start after the
        // build was replaced
        dropCheck();
        // until the workers are ready, the error is one that stopped them starting, and stays
        if (isInitialized) {
            setError(null);
        }
    }, [dropCheck, progressStore, isInitialized, showNothing, stopGeneration]);

    /** The pick changed: kept with the results on screen, unless a run is going (it keeps it when it ends) */
    const keepPick = useCallback((pick: KeptPick) => {
        userSelectionRef.current = pick;
        const shown = shownRef.current;
        if (!generationRef.current && shown) {
            setShown({ ...shown, pick });
            void storeRef.current?.setPick(shown.results.generatedFor.key, pick);
        }
    }, [setShown]);

    const selectAlternative = useCallback((index: number) => {
        const clock = alternatives[index];
        keepPick(clock ? { id: clock.id, label: fullClockName(clock) } : null);
        updateResults({ selectedAlternativeIndex: index });
    }, [alternatives, keepPick, updateResults]);

    const recommendedIndex = useMemo(() => recommendedIndexOf(alternatives), [alternatives]);

    const selectRecommended = useCallback(() => {
        keepPick(null);
        // from the latest list, not the rendered one: a clock that arrived just before the click can move the pick
        const offered = resultsViewRef.current.alternatives;
        updateResults({ selectedAlternativeIndex: selectionAfterRun(offered, null, recommendedIndexOf(offered)).index });
    }, [keepPick, updateResults]);

    const restoreResultsFor = useCallback(async (key: string, mode: 'load' | 'replace', options?: { announce?: boolean }): Promise<boolean> => {
        const token = ++restoreTokenRef.current;
        const store = storeRef.current;
        const entries = store?.entries() ?? [];
        const dropped = droppedRef.current;
        const choice = keyToShow({ currentKey: key, mode, entries, dropped, shownKey: mode === 'load' ? readShownMarker() : null });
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
        if (!shown && dropped !== null && dropped.formKey === key) {
            shown = dropped.shown;
        }
        if (!shown || token !== restoreTokenRef.current || generationRef.current) {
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
        recipeVariants?.get(recipe.name)?.get(recipe.quality) ?? null, [recipeVariants]);

    const selected: ClockAlternativeView | undefined = alternatives[selectedAlternativeIndex];

    return {
        runStats,
        generationAssumptions,
        isInitialized,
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
        // a clock with no enable windows is no clock: no blueprint, so no Install guide, blueprint panel or Copy
        blueprintString: selected?.ranking.no_enable_windows === true ? null : selected?.blueprintString ?? null,
        transferHistory: selected?.transferHistory ?? null,
        stateTransitionHistory: selected?.stateTransitionHistory ?? null,
        fuelView: selected?.fuelView ?? null,
        clockWindows: selected?.clockWindows ?? null,
        shiftOptions: selected?.shiftOptions ?? null,
        simulationDurationTicks: selected?.simulationDurationTicks ?? null,
        swingBackoffReport: selected?.swingBackoffReport ?? null,
        alternatives,
        selectedAlternativeIndex,
        selectAlternative,
        recommendedIndex,
        selectRecommended,
        pickRule,
        pendingAlternatives,
        findPreviews,
        skippedSearches,
        notMade,
        searchedDeeper,
        validation,
        validate,
        error,
        errorRecovery,
        initialize,
        startup,
        runSimulation,
        generatedFor,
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
    };
}
