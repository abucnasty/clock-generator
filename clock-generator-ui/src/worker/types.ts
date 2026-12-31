import type { OrdinaryBinding, OrdinaryTicket, ItemQuality, ItemRef, RecipeRef, OutputLineFallbackFact, SetpointOutput, TightenSelectedInput, NeighbourClocksInput, SourcesEnd, FinishedClock, RatedClockLoss, SelectedClockCheck, SideLoadedDrop, LaneRole } from 'clock-generator/light';
import type { InternalError } from '../utils/internalError';
import type { ValidationDiagnostic } from '../utils/buildValidation';
import type { CoreTaskCounts } from './coreTally';
import type { z } from 'zod';
import type { CheckedGroupedPart, CoordinatedSourcesInput, RegionLayerInput, BeltConfigSchema, ChestConfigSchema, ConfigValidation, InserterCoverageIssue, MachineConfigurationSchema, MachinePrototypeIssue, MiningDrillConfigSchema, Option, ClockAlternativeContext, SmallerTimeStudyAllowanceState, ClockAlternativeTask, ConfirmationCutEvent, NotMadeClock, StableClockOnOffer, ComputeMachineFactsParams, Config, LogMessage, SerializableMachineFacts, MachineTargetRate, TargetRateMax, OutputTransferSummary, FoundOrbit, OutputTransferGenerationIssue, SuggestedTarget, RepeatedUnitConversionPlan, RepeatedUnitConversionReason, RepeatedUnitConversionReasonCode, RepeatedUnitSource, RepeatedUnitStructure, RecordTimelineRequest, TimelineRecording, UncalibratedBeltPickup, ImportBuild, ImportInputs, ImportProblem, ResearchBase, ResearchBlock, ResearchBuild, ResearchChoice, ResearchDifferences, PasteRefusal, RefusedRows } from 'clock-generator/browser';
import type { GameNames } from '../utils/gameNames';
import type { LayoutAnswers, LayoutQuery } from './layoutTypes';
import type { FormatProblem } from '../utils/formatProblem';
import type { ClockAlternativeRunView, ClockAlternativeView, GenerationAssumptions } from './resultTypes';

/**
 * Messages sent from the main thread to the worker. A generation is one plan request followed by its tasks,
 * spread over a pool of workers; runId lets the main thread ignore messages from an earlier generation.
 */
export type WorkerRequest =
    | InitializeRequest
    | ValidateRequest
    | PlanRequest
    | TaskRequest
    | TightenSelectedRequest
    | CheckSelectedRequest
    | NeighbourClocksRequest
    | TaktWitnessRequest
    | BackwardSchedulingRequest
    | PricedProofRequest
    | QueryRequest
    | CoreEndRequest;


/** Checks a config and plans its transfers without generating a clock; answered by 'validated' or 'validation-failed' */
export interface ValidateRequest {
    type: 'validate';
    requestId: number;
    config: Config;
}


export interface InitializeRequest {
    type: 'initialize';
    /** The text of data-filtered.json; the main thread fetches it once for every worker */
    factorioData: string;
    /** Simulation workers receive the compiled module. A pure lookup worker can receive it on its first simulation query. */
    core?: CoreAssets;
}


/** The simulator module compiled once on the main thread */
export interface CoreAssets {
    module: WebAssembly.Module;
}


/** The generation ended: a worker drops its core session, so that the module's memory goes back to the browser */
export interface CoreEndRequest {
    type: 'core-end';
    keepProof?: true;
}


export interface ProofIdentity {
    id: string;
    clock_sha256: string;
}


export const proofIdentityKey = (identity: ProofIdentity): string => JSON.stringify(identity);


export function proofClocksOf(run: ClockAlternativeRunView | null): ClockAlternativeView[] {
    if (run === null) return [];
    return [...run.alternatives, ...Object.values(run.merged_windows ?? {}), ...(run.also ?? []).flatMap(proofClocksOf)];
}


/** Check that a saved proof replay carries a valid identity, full recipe array and one-copy pilot recovery row. */
export function validProofReplay(
    clock_id: string,
    ledger: ClockAlternativeView['assessment']['proof_ledger'],
    identity: ProofIdentity | undefined,
    recipes: import('clock-generator/browser').ClockProofReplay | undefined,
): boolean {
    if (!ledger || !identity || identity.id !== clock_id || typeof identity.clock_sha256 !== 'string'
        || !identity.clock_sha256.trim() || !Array.isArray(recipes) || recipes.length !== ledger.length) return false;
    return ledger.some((part, i) => {
        const recipe = recipes[i];
        return part.part === 'recovery' && part.status !== 'not_tried' && part.loss === 'none'
            && part.copies_run === undefined && !!recipe && 'witness' in recipe && typeof recipe.witness === 'boolean'
            && typeof recipe.request === 'string' && recipe.request.length > 0;
    });
}


/** Unpriced inputs indexed in the same order as proofClocksOf, for a later Search deeper. */
export type ProofReplays = Record<number, {
    identity: ProofIdentity;
    recipes: import('clock-generator/browser').ClockProofReplay;
}>;


export interface PricedProofRequest {
    type: 'priced-proof';
    runId: number;
    identity: ProofIdentity;
    replay?: {
        ledger: NonNullable<ClockAlternativeView['assessment']['proof_ledger']>;
        recipes: import('clock-generator/browser').ClockProofReplay;
    };
}


interface FindObservationRequest {
    findPreviewPass?: number;
    findConfirmationOnly?: true;
}


type Protocol = Pick<OrdinaryBinding, 'engine' | 'model' | 'rows' | 'plan' | 'wait'>;
export type DispatchTicket = OrdinaryTicket & { dispatch?: number };
interface GenerationTicket { ticket?: DispatchTicket }
interface Completion extends GenerationTicket {
    resumeEvidence?: { saved: Protocol; deeper?: Protocol };
}

interface GenerationRequest extends GenerationTicket {
    runId: number;
    config: Config;
    /** Post generator log messages back; off unless the user turns on the log */
    streamLogs: boolean;
    /** Forward fill observations only while the page has a subscriber. */
    streamFills?: true;
    keepProofReplay?: true;
}


export interface PlanRequest extends GenerationRequest, FindObservationRequest {
    type: 'plan';
    binding?: { original: Config; model: string; continuing?: import('clock-generator/search-route').Admission['owner'] };
    /** Null requests the ordinary unpruned fallback. */
    outputSwingWait?: number | null;
    outputSwingListing?: import("clock-generator/browser").OutputSwingListing;
}


/** The final whole-build task, sent after the ordinary tasks have settled without a hold. */
export interface TightenSelectedRequest extends GenerationRequest {
    type: 'tighten-selected';
    input: TightenSelectedInput;
    /** The clock is the one that Coordinated Sources displaced, not the selected one: the answer names that step */
    displaced?: true;
}


/** The check of the clock the page is about to select, over a longer run */
export interface CheckSelectedRequest extends GenerationRequest {
    type: 'check-selected';
    clock: FinishedClock;
}


/** The step after that check: the clocks next to the settings Coordinated Sources ended on, with their windows shortened */
export interface NeighbourClocksRequest extends GenerationRequest {
    type: 'neighbour-clocks';
    input: NeighbourClocksInput;
}


export interface TaktWitnessRequest extends GenerationRequest, FindObservationRequest {
    type: 'takt-witness';
    assessedSignatures: string[];
}


/** Backward Scheduling alone, without a plan or another task; answered by a 'backward-scheduling-clocks' for each clock, then 'backward-scheduling-completed' */
export interface BackwardSchedulingRequest extends GenerationRequest {
    type: 'backward-scheduling';
}


export interface TaskRequest extends GenerationRequest, FindObservationRequest {
    /** Stop before the smaller Time Study if the parent already qualifies. */
    finding?: boolean;
    type: 'task';
    context: ClockAlternativeContext;
    taskId: string;
    /** Signatures of clocks other runs assess (see PlannedResponse.primarySignature) */
    assessedSignatures?: string[];
    /** For the per-branch clock's task: the parts of every run before it and the clock they recommend */
    coordinatedSources?: CoordinatedSourcesInput;
    /** For the region step's task: the repeated groups of machines and the clock every run before it recommends */
    regionLayer?: RegionLayerInput;
    /** Of the copies step: the same input as the region step's */
    copiesLayer?: RegionLayerInput;
    /**
     * For a search of the stage of searches only: the stable clock on offer when the stage started, which the search's
     * confirmations are cut against, and of the clocks assessed before the task those whose runs list only stable clocks
     * (the engine's confirmation-cut.ts). None where no clock was stable when the stage started.
     */
    confirmationCut?: { incumbent: StableClockOnOffer; stableSignatures: string[] };
    /** For the `derived` task: smaller Time Study allowance carried across output-swing passes. */
    smallerTimeStudyAllowance?: SmallerTimeStudyAllowanceState;
    /** For the `derived` task: clock IDs already listed by earlier runs in this pass, for ID-collision checks. */
    listedIds?: string[];
    findContext?: ReturnType<typeof import('clock-generator/light').findContextOf>;
    /** Asks for the task's cuts in its answer (`TaskCompletedResponse.cuts`); the page never sets it */
    reportCuts?: true;
}


/**
 * Messages sent from the worker to the main thread.
 */
export type WorkerResponse =
    | InitializedResponse
    | ValidatedResponse
    | ValidationFailedResponse
    | LogResponse
    | ProgressResponse
    | FillReportResponse
    | PlannedResponse
    | PrimaryCompletedResponse
    | TaskCompletedResponse
    | PricedProofCompletedResponse
    | BackwardSchedulingClocksResponse
    | BackwardSchedulingCompletedResponse
    | AnswerResponse
    | QueryFailedResponse
    | ErrorResponse
    | { type: 'find-preview'; runId: number; ticket?: DispatchTicket; preview: import('clock-generator/browser').FindPreviewEvent }
    | { type: 'find-confirmed'; runId: number; ticket?: DispatchTicket; confirmation: import('clock-generator/browser').FindConfirmation }
    | CoreCountsResponse;


/** A clock of Backward Scheduling alone, posted as soon as it is checked */
export interface BackwardSchedulingClocksResponse extends GenerationTicket {
    type: 'backward-scheduling-clocks';
    runId: number;
    run: ClockAlternativeRunView;
}


export interface BackwardSchedulingCompletedResponse extends GenerationTicket {
    type: 'backward-scheduling-completed';
    runId: number;
    /** Why the strategy made no clock; null where it made one */
    refusal: string | null;
}


export interface PricedProofCompletedResponse {
    type: 'priced-proof-completed';
    runId: number;
    identity: ProofIdentity;
    proof?: NonNullable<ReturnType<typeof import('clock-generator/browser').priceClockLedger>>;
    elapsed_ms?: number;
}


interface FillReportResponse extends GenerationTicket {
    type: 'fill-report';
    runId: number;
    report: import('clock-generator/light').FillReport;
}


/** What the Rust core did in a plan or task, posted just before its result by a worker that was given the core */
export interface CoreCountsResponse extends GenerationTicket {
    type: 'core-counts';
    runId: number;
    counts: CoreTaskCounts;
    work?: import('clock-generator/search-route').Work;
    inconsistent?: boolean;
}


export interface InitializedResponse {
    type: 'initialized';
}


export interface ValidatedResponse {
    type: 'validated';
    requestId: number;
    validation: ConfigValidation;
    /** The copies a build of several identical copies holds, which Check clocks as given, and whether one copy can be offered */
    recovery?: RepeatedUnitsRecovery;
}


export interface ValidationFailedResponse {
    type: 'validation-failed';
    requestId: number;
    message: string;
    recovery?: RepeatedUnitsRecovery;
    diagnostics?: ValidationDiagnostic[];
    /** Set when the error was not an engine refusal: the build was not judged */
    internal?: InternalError;
}


export interface LogResponse extends GenerationTicket {
    type: 'log';
    runId: number;
    messages: LogMessage[];
}


/** The current sub-step of the plan or task this worker is running */
export interface ProgressResponse extends GenerationTicket {
    type: 'progress';
    runId: number;
    detail: string;
}


/**
 * The tasks of a plan, posted as soon as the primary clock is made; the planning worker goes on to assess it and posts
 * PrimaryCompletedResponse
 */
export interface PlannedResponse extends GenerationTicket {
    comparisonConfig?: Config;
    type: 'planned';
    admission?: import('clock-generator/search-route').Admission;
    runId: number;
    context: ClockAlternativeContext;
    tasks: ClockAlternativeTask[];
    assumptions: Pick<GenerationAssumptions, 'startDependenceRequested'>;
    /** Signature of the primary clock: a task that makes the same clock is merged away, so it skips assessing it; null where the primary is refused */
    primarySignature: string | null;
}


export interface PrimaryCompletedResponse extends Completion {
    proofReplays?: ProofReplays;
    type: 'primary-completed';
    runId: number;
    primary: ClockAlternativeRunView | null;
    /** Independently checked grouped windows for composition when the listing is refused. */
    compositionParts?: CheckedGroupedPart[];
    /** The primary alternative, when it could not be made, with the generator's reason; none when absent */
    notMade?: NotMadeClock[];
}


export interface TaskCompletedResponse extends Completion {
    proofReplays?: ProofReplays;
    type: 'task-completed';
    runId: number;
    taskId: string;
    run: ClockAlternativeRunView | null;
    compositionParts?: CheckedGroupedPart[];
    /** The settings the search of the per-branch clock's task ended on, for the step after the check of the selected clock */
    sourcesEnd?: SourcesEnd;
    /** The clocks of that step, in the order the planner names them by */
    neighbours?: ClockAlternativeRunView[];
    /** Smaller Time Study trial produced by the `derived` task, placed after ordinary definitions and before composition. */
    smallerTimeStudy?: {
        run: ClockAlternativeRunView | null;
        compositionParts?: CheckedGroupedPart[];
    };
    /** Updated smaller Time Study allowance from the `derived` task, carried to later output-swing passes. */
    smallerTimeStudyAllowance?: SmallerTimeStudyAllowanceState;
    /** The task's alternative, when it could not be made, with the generator's reason; none when absent */
    notMade?: NotMadeClock[];
    /** The task's confirmation cuts, a run made again without the cut marked `redone`; only where the request set `reportCuts` */
    cuts?: ConfirmationCutEvent[];
    /** The answer to a `check-selected` request, which makes no run */
    check?: SelectedClockCheck<RatedClockLoss>;
}


export interface AnswerResponse {
    type: 'answer';
    requestId: number;
    answer: EngineAnswers[EngineQuery['kind']];
}


export interface QueryFailedResponse {
    type: 'query-failed';
    requestId: number;
    message: string;
}


export interface ErrorResponse extends GenerationTicket {
    type: 'error';
    runId?: number;
    message: string;
    stack?: string;
    recovery?: RepeatedUnitsRecovery;
}


/** One split of a build the proof finds copies in (`plan.split` copies of `multiplicity / split` units): its plan with Check's
 * validation, or its refusal at the proof or at Check */
export type CheckedRepeatedUnitSplit = { split: number } & RepeatedUnitSplitCheck;

/** A plan of the conversion with Check's validation of its candidate, or its refusal at the proof or at Check */
export type RepeatedUnitSplitCheck =
    | { kind: 'available'; plan: RepeatedUnitConversionPlan; validation: ConfigValidation }
    | { kind: 'unavailable'; stage: 'proof'; reason: RepeatedUnitConversionReason }
    | { kind: 'unavailable'; stage: 'check'; reason: { code: 'candidate-check-failed'; message: string } };


/**
 * `repeatedGroups` on a refusal: how many identical groups the config holds, which is 1 for a build of one copy. Where one unit
 * is available, `splits` holds every divisor of the multiplicity above 1 in ascending order (the last is the one unit of `plan`)
 */
export type CheckedRepeatedUnitConversion =
    | { kind: 'available'; plan: RepeatedUnitConversionPlan; validation: ConfigValidation; splits: CheckedRepeatedUnitSplit[] }
    | { kind: 'unavailable'; stage: 'proof'; reason: RepeatedUnitConversionReason; repeatedGroups: number }
    | { kind: 'unavailable'; stage: 'check'; reason: { code: 'candidate-check-failed'; message: string }; repeatedGroups: number };


export interface RepeatedUnitsRecovery {
    kind: 'repeated-units';
    sourceConfigKey: string;
    detectedCopies: number;
    configuredCopies: number;
    units: { machine_ids: number[] }[];
    conversion:
        | { kind: 'available'; multiplicity: number; copies: number }
        | { kind: 'unavailable'; stage: 'proof' | 'check';
            code: RepeatedUnitConversionReasonCode | 'candidate-check-failed'; message: string };
}


/** A crafting machine of the game data (an assembling machine or a furnace prototype), as the Machine picker offers it */
export interface CraftingMachineInfo {
    name: string;
    /** "furnace" or "assembling-machine" */
    type: string;
    crafting_categories: string[];
    burner_fuel_categories: string[];
    /** The items its burner takes, in the game data's order; only a burner has it */
    burner_fuels?: string[];
    /** Base crafting speed, which picks the machine for a recipe */
    crafting_speed: number;
    /** Where it places its results itself, from its centre in tiles: only a machine that does (the recycler) has it */
    vector_to_place_result?: number[];
}


export interface CraftingMachineData {
    machines: CraftingMachineInfo[];
    /** By recipe id, hidden ones included */
    recipeCategories: Record<string, string[]>;
}


export interface RecipeInfo {
    ingredients: ItemRef[];
    results: ItemRef[];
    /** What a setpoint counts for the recipe, and what it offers to choose from; left out where a test or a recipe has none */
    output?: SetpointOutput;
}


export type RecipeLookup = (recipe: RecipeRef) => RecipeInfo | null;


/** The names the forms offer and what each recipe takes and makes, from the game data */
export interface FactorioLookups {
    recipeNames: string[];
    noQualityRecipes: string[];
    itemNames: string[];
    resourceNames: string[];
    /** By recipe name; a recipe the generator cannot use is left out */
    /** The supported opt-in variants by recipe name and quality */
    recipeVariants: Map<string, Map<ItemQuality, RecipeInfo>>;
    /** The in-game names of the ids, from the data's `names` key (none when the data has no such key) */
    names: GameNames;
    /** The recipes the data marks hidden (recycling, parameters, mod and unused recipes) */
    hiddenRecipes: string[];
    /** The crafting machines a machine can be, in the data's order, and the crafting categories of every recipe */
    craftingMachines: CraftingMachineData;
}


export type MachineConfiguration = z.infer<typeof MachineConfigurationSchema>;

export type MiningDrillConfiguration = z.infer<typeof MiningDrillConfigSchema>;

export type InserterConfiguration = Config['inserters'][number];

export type BeltConfiguration = z.infer<typeof BeltConfigSchema>;

export type ChestConfiguration = z.infer<typeof ChestConfigSchema>;


/** The entities of a paste, each list checked against its schema */
export interface PastedEntities {
    machines: MachineConfiguration[];
    drills: MiningDrillConfiguration[];
    inserters: InserterConfiguration[];
    belts: BeltConfiguration[];
    chests: ChestConfiguration[];
    /** Guidance for the user on the paste; a pasted blueprint gives none */
    guidance: Option.Option<string>;
    /** The target output the paste suggests, worked out from the machines */
    suggested_target: Option.Option<SuggestedTarget>;
    /**
     * The output lines a pasted blueprint's import walked (its `output_lines`) and the item it walked them for; absent or null
     * where the paste has none. Apply attaches them only where it imports the rows they name (pastePreview.ts)
     */
    output_lines?: ImportBuild['output_lines'];
    output_lines_item?: ImportBuild['output_lines_item'];
    fluid_topology?: ImportBuild['fluid_topology'];
    ground_inserters?: ImportBuild['ground_inserters'];
}


/**
 * A pasted blueprint as the import reads it: the five lists, each checked against its schema, and what the dialog asks
 * and shows. It gives no guidance and picks no machine: the blueprint names each one.
 */
export type PastedBlueprint = PastedEntities
    & Pick<ImportBuild, 'questions' | 'notes' | 'read' | 'ignored' | 'research' | 'copy_offset' | 'layout' | 'shared_lanes' | 'single_item_lanes' | 'entities' | 'speeds' | 'units' | 'parts' | 'products' | 'selection' | 'missing_circuit_recipes' | 'circuit_recipe_choices' | 'requester_blockers' | 'silo_blockers' | 'fluid_products' | 'paste_causes' | 'setpoint_refusal' | 'removed_entities'>
    & { whole: PastedWhole | null };


/** The whole paste's lists and layout, each list checked against its schema, kept where a selection is cut: the picture draws these */
export type PastedWhole = Pick<PastedEntities, 'machines' | 'drills' | 'inserters' | 'belts' | 'chests' | 'output_lines' | 'output_lines_item' | 'ground_inserters'> & Pick<ImportBuild, 'layout' | 'entities' | 'paste_causes'>;


/**
 * What the main thread, which loads none of the engine, asks of it. One worker answers these, so they are not held
 * up by a generation running on the others.
 */
export type EngineQuery =
    | { kind: 'timeline-recording'; request: RecordTimelineRequest }
    | { kind: 'lookups' }
    | { kind: 'machine-facts'; params: ComputeMachineFactsParams }
    | { kind: 'machine-row-fuels'; config: Config }
    | { kind: 'machine-target-rates'; config: Config }
    | { kind: 'target-rate-max'; config: Config }
    | { kind: 'output-transfers'; config: Config }
    /** The copied regions of a build, for the Layout view to tint */
    | { kind: 'region-orbits'; config: Config }
    | { kind: 'inserter-coverage'; config: Config }
    /** The clock generator's refusals of the inserters of the build an import would make, without the rows the import refuses itself */
    | { kind: 'paste-refusals'; config: Config; already_refused?: RefusedRows }
    | { kind: 'repeated-unit-conversion'; config: Config }
    | { kind: 'repeated-unit-structure'; source: RepeatedUnitSource }
    /** The role of each lane the belts of a config state, as the engine reads it from what the inserters carry */
    | { kind: 'lane-roles'; config: Config }
    /** The form state saved in localStorage, migrated but not yet checked against the config schema */
    | { kind: 'saved-config'; config: unknown }
    /**
     * An imported config file, with the chests of files from before chest types migrated; like the saved config, it may
     * hold values out of bounds, which the form shows
     */
    | { kind: 'config-file'; config: unknown }
    /** A pasted text that is not JSON, read by the blueprint import, again after each answer and each change of the inputs */
    | { kind: 'pasted-blueprint'; text: string; inputs: ImportInputs }
    /** The blueprint string that a build keeps of a pasted text, without the entities that the import's answer names as removed */
    | { kind: 'stored-blueprint'; text: string; removed_entities: number[] }
    /** Another research profile put on a build, from the base its research block holds */
    | { kind: 'apply-research'; build: ResearchBuild; base: ResearchBase; choice: ResearchChoice }
    /** The values of a build that were changed by hand since its research was put on, and the rows research leaves alone */
    | { kind: 'research-differences'; build: ResearchBuild & { research?: ResearchBlock } }
    | LayoutQuery;


/** A lane of a belt of the config and its role, as the engine reads it (the light entry's `laneRolesOf`) */
export interface LaneRoleOfLane {
    belt_id: number;
    lane: 1 | 2;
    role: LaneRole | null;
    /** Its item is a by-product of the build, so a rate it states has no effect */
    by_product?: true;
    /** The drop spacing of the copies reads the sharing of both lanes of its belt */
    drop_spacing?: true;
}


export interface LiveCoverage {
    issues: InserterCoverageIssue[];
    refusal: string | null;
    /** The ids of the inserters `refusal` names, when it is the one for inserters that take from a belt and drop where a belt pickup cannot; else empty */
    refusal_inserters: number[];
    /** The engine's belt pickups outside 16-item hands on 4-item belt stacks, which the site words; they do not block generation */
    pickupsNotTested: UncalibratedBeltPickup[];
    /** The engine's warning for belt lanes that the copies, summed, would ask for more than they carry; it does not block */
    laneSharedByCopies: string | null;
    /** The inserters that drop onto those lanes; empty without the warning */
    laneSharedByCopiesInserters: number[];
    /** The engine's warning for sides of belts that the inserters of one copy overfill, with those inserters; it does not block. Left out where there is none */
    sideOverfilled?: { text: string; inserters: number[] };
    /** The engine's drops marked as side-loading onto another belt, a known limit, which the site words; they do not block */
    sideLoadedDrops: SideLoadedDrop[];
    outputLineFallbacks?: OutputLineFallbackFact[];
    /** The engine's note for drops that fill the lanes of a belt exactly, which does not block */
    lanesExactlyFull: string | null;
    /** The inserters whose drops fill those lanes; empty without the note */
    lanesExactlyFullInserters: number[];
    /** The engine's note that the copies' gap is needed to check their drops onto a belt, which does not block */
    copyGapNeeded: string | null;
    /** The engine's note on whether the copies' drops fit between each other at the window cycle estimated from the settings, shown under the gap between copies */
    dropRoom: string | null;
    /** The engine's warnings for machines whose prototype disagrees with their type or cannot make their recipe; they do not block */
    machinePrototypes: MachinePrototypeIssue[];
}


export interface EngineAnswers extends LayoutAnswers {
    'timeline-recording': TimelineRecording;
    'lookups': FactorioLookups;
    /** Null when they cannot be worked out, e.g. for an unknown recipe */
    'machine-facts': SerializableMachineFacts | null;
    /** Inferred fuel by machine ID, for rows that omitted fuel. */
    'machine-row-fuels': Partial<Record<number, ItemRef>>;
    'machine-target-rates': MachineTargetRate[];
    /** The most the target can be before the feasibility pass refuses it; null when the pass cannot say */
    'target-rate-max': TargetRateMax | null;
    'output-transfers': { transfers: OutputTransferSummary[]; generation_issues: OutputTransferGenerationIssue[] };
    /** What the finder gives, plain arrays and records that survive a copy between threads; null where the build has none */
    'region-orbits': FoundOrbit[] | null;
    /**
     * The coverage of each machine, or the refusal of the first inserter that is out of scope (a belt pickup by another
     * inserter than the legendary stack inserter, a blacklist, a side-loaded pickup) with no coverage, as Check does; and
     * the warning for belt pickups whose timing is not tested, as generation logs it
     */
    'inserter-coverage': LiveCoverage;
    'paste-refusals': PasteRefusal[];
    'repeated-unit-conversion': CheckedRepeatedUnitConversion;
    'repeated-unit-structure': RepeatedUnitStructure | null;
    /** Each lane the belts state, belt by belt and lane 1 first, with its role; null where no inserter takes or drops its item */
    'lane-roles': LaneRoleOfLane[];
    /** Why the saved config cannot be used; null when it can */
    /**
     * The saved form state, to load in its place, and why it cannot be loaded, or null when it can; `refused` when its
     * format is not read, and then nothing else is checked
     */
    'saved-config': { problem: string | null; form: unknown; refused?: FormatProblem };
    /** The checked build of a file or share link; one whose format is not read fails with `REFUSED_CONFIG_ERRORS`' message */
    'config-file': Config;
    'pasted-blueprint': { kind: 'problem'; problem: ImportProblem } | ({ kind: 'build' } & PastedBlueprint);
    'stored-blueprint': string;
    'apply-research': { build: ResearchBuild; block: ResearchBlock };
    'research-differences': ResearchDifferences;
}


/** Answered by 'answer', or by 'query-failed' with the message of what the engine threw */
export interface QueryRequest {
    type: 'query';
    requestId: number;
    query: EngineQuery;
    core?: CoreAssets;
}


/** The message a `config-file` query fails with when the file's format is not read: the worker's errors carry a message only */
export const REFUSED_CONFIG_ERRORS: Readonly<Record<FormatProblem, string>> = {
    old: 'The configuration has no format key: it was made before this format.',
    newer: 'The configuration has a format newer than this site reads.',
    draft: 'The configuration is a draft from a preview.',
    wrong: 'The configuration has a format that no version writes.',
};


/** Why a failed `config-file` query was refused for the file's format; null when it failed for another reason */
export function refusedConfigOf(error: unknown): FormatProblem | null {
    const message = error instanceof Error ? error.message : null;
    return (Object.keys(REFUSED_CONFIG_ERRORS) as FormatProblem[]).find(problem => REFUSED_CONFIG_ERRORS[problem] === message) ?? null;
}

// Separate channel. These messages must never enter the ordinary task queue.
export type KeplerReason = 'disabled' | 'unsupported' | 'ambiguous' | 'rate' | 'service' | 'arithmetic'
    | 'period' | 'routing' | 'budget' | 'incomplete' | 'rejected' | 'stale' | 'timeout' | 'engine';

export interface KeplerBinding {
    runId: number;
    requestId: string;
    ordinaryRevision: string;
    inputKey: string;
}

export interface KeplerRequest extends KeplerBinding {
    type: 'kepler-compare';
    config: Config;
}

export interface KeplerRef extends KeplerBinding {
    rule: 'kepler_chest_v1';
    controlsKey: string;
    variant: 'plain';
}

export interface KeplerReply extends KeplerBinding {
    type: 'kepler-result';
    outcome: { kind: 'abstain' | 'rejected' | 'error'; reason: KeplerReason }
        | { kind: 'verified'; ref: KeplerRef; periodTicks: number; delivered: number; recoveryTicks: number;
            wakesPerMinute: number; signalsPerMinute: number; comparison: 'better' | 'tie' | 'worse'; exportKey: string };
}

export interface KeplerOrdinary {
    rate: number;
    periodTicks?: number;
    wakesPerMinute: number | null;
    signalsPerMinute?: number | null;
    recoveryTicks?: number | null;
}
