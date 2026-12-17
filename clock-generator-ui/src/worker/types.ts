import type { InternalError } from '../utils/internalError';
import type { ValidationDiagnostic } from '../utils/buildValidation';
import type { CoreTaskCounts } from './coreTally';
import type { RequestStats } from '../utils/nerdStats';
import type { z } from 'zod';
import type { ConfigFormatProblem, ItemQuality, ItemRef, RecipeRef, OutputLineFallbackFact, SetpointOutput, TightenSelectedInput, WindowMergeCost } from 'clock-generator/light';
import type {
    CheckedGroupedPart,
    CoordinatedSourcesInput,
    RegionLayerInput,
    AlwaysOnReasons,
    AsBuiltStabilityCheck,
    BeltConfigSchema,
    BuildLane,
    LocalFeedEntry,
    CheckedLanes,
    ChestConfigSchema,
    ClockAssessment,
    ClockRanking,
    ClockVerdict,
    ClockBelt,
    ClockInsight,
    ConfigValidation,
    FuelLevelSeries,
    FuelPlan,
    InserterCoverageIssue,
    MachineConfigurationSchema,
    MachinePrototypeIssue,
    MachineToName,
    MiningDrillConfigSchema,
    Option,
    ClockAlternativeContext,
    SmallerTimeStudyAllowanceState,
    PreflightResult,
    ClockAlternativeRun,
    ClockAlternativeTask,
    ClockStrategy,
    ConfirmationCutEvent,
    NotMadeClock,
    StableClockOnOffer,
    ComputeMachineFactsParams,
    Config,
    LogMessage,
    SerializableClockWindows,
    SerializableMachineFacts,
    MachineTargetRate,
    TargetRateMax,
    OutputTransferSummary,
    FoundOrbit,
    OutputTransferGenerationIssue,
    PortableStateTransitionHistory,
    SerializableTransferHistory,
    SuggestedTarget,
    SwingBackoffReport,
    RepeatedUnitConversionPlan,
    RepeatedUnitConversionReason,
    RepeatedUnitConversionReasonCode,
    RepeatedUnitSource,
    RepeatedUnitStructure,
    RecordTimelineRequest,
    TimelineRecording,
    UncalibratedBeltPickup,
    ImportBuild,
    ImportInputs,
    ImportProblem,
    ResearchBase,
    ResearchBlock,
    ResearchBuild,
    ResearchChoice,
    ResearchDifferences,
    PasteRefusal,
} from 'clock-generator/browser';
import type { SideLoadedDropFact } from '../utils/advisory';
import type { ClockInstallFacts } from './installFacts';
import type { GameNames } from '../utils/gameNames';
import type { TargetCounts } from '../utils/targetCounts';
import type { LaneRole } from 'clock-generator/light';
import type { LaneTakers } from '../utils/laneTakers';

/** One swing of a fuel inserter into a fuel slot, in ticks of the fuel run */
export interface FuelSwing {
    start: number;
    end: number;
    amount: number;
}

/** The exported clock run over several window cycles, long enough to show the burner machines being refilled */
export interface FuelRunView {
    /** Window cycles of the clock the run covers; the clock itself stays one window cycle */
    window_cycles: number;
    durationTicks: number;
    /** Whether a fuel inserter swung in the run; false when none did even over the longest run tried */
    fuelSwingsRecorded: boolean;
    ranOutOfFuel: boolean;
    /** The fuel each burner machine held over the run */
    levels: FuelLevelSeries[];
    /** The swings of each fuel inserter, by inserter id */
    swings: Record<string, FuelSwing[]>;
}

/** Fuel is outside the transfer plan: what the burner machines use, the fuel clocks exported for them, and a run of them */
export interface FuelViewData {
    plan: FuelPlan;
    /** The machines of the build, which the texts name by their kind and recipe; missing from views kept before they were carried */
    machines?: MachineToName[];
    /**
     * The names a sentence gives the build's belts, inserters, chests and drills by entity id ("inserter:3"), by their items in
     * the game's names (the engine's entityNamesInSentence); missing from views kept before they were carried
     */
    entityNames?: Record<string, string>;
    /** Null when the run was not made */
    run: FuelRunView | null;
}

/** One place tried for a moved output cycle or output swing, in ticks from its planned start (negative is earlier) */
export interface CheckedShift {
    shift_ticks: number;
    /** Passed the quick trial; only the shift that is used is confirmed from more clock start phases */
    holds: boolean;
}

/** Every place tried for one output cycle or output swing (1-based `index`), in shift order */
export interface CheckedShiftRow {
    index: number;
    shifts: CheckedShift[];
}

/** One end of the unbroken range of shifts that work around the shift in use */
export interface ShiftRangeEdge {
    shift_ticks: number;
    /** No place further out was tried: the moved windows would meet the same inserters' other windows or the end of the window cycle */
    is_search_limit: boolean;
    /** What the inserters and machines are waiting on at this shift, the limits that stop the swings from going further */
    notes: string[];
}

/** Every place tried for the swings a clock moved off their planned start */

export interface ShiftOptionsView {
    moved: 'swings' | 'output-swing';
    /** Row (see `rows`) this clock moved, and by how many ticks (negative is earlier) */
    chosenIndex: number;
    chosenShiftTicks: number;
    /** What was moved, e.g. "inserter 1: flying-robot-frame; inserter 3: battery, electronic-circuit" */
    movedDescription: string;
    /** Clock ticks the moved swings were planned in; null for a single output swing */
    plannedTicks: { start: number; end: number } | null;
    rows: CheckedShiftRow[];
    /** Ends of the range that works around the chosen shift, with what limits them; null when not worked out */
    earliest: ShiftRangeEdge | null;
    latest: ShiftRangeEdge | null;
}

/**
 * A generated clock alternative, flattened to plain data so it can be posted from the worker.
 */
export interface ClockAlternativeView {
    /** What the requests that made the clock simulated, for "Stats for nerds"; set on the page, never by the worker */
    madeBy?: RequestStats[];
    tightenInput?: TightenSelectedInput;
    /** Sent by the worker for verified merges so tightening can compare against the clock that would ship. */
    windowMergeCost?: WindowMergeCost;
    proofIdentity?: ProofIdentity;
    outputWitness?: import('clock-generator/browser').WitnessSummary;
    id: string;
    label: string;
    description: string;
    inserterWindowCount: number;
    /** The decider combinators that switch inserters and drills on and off in the clock's blueprint, the clock's own not counted */
    deciders: number;
    /** The windows the selection compares last: the count without the windows of the output feeders */
    rankingWindowCount: number;
    /** What the trial of the clock found: holds, survives backpressure loss, rate, wake-ups */
    assessment: ClockAssessment;
    /** Facts captured by the worker for this candidate, never read from a later edited form. */
    assumptions: ClockModelAssumptions;
    /** Copies of the build the target rate is shared over; the rate in the assessment is the total for all of them */
    copies: number;
    /** What the rate counts: the item made (none set, as before) or the item destroyed, which the results say in their words */
    counts?: TargetCounts;
    /** The one word for the clock: stable, no recovery, or unstable */
    verdict: ClockVerdict;
    judged_output_wait?: import("clock-generator/browser").JudgedOutputWait;
    outputSwingQualified?: boolean;
    /** How the clock ranks against the others; the selection compares these, in order */
    ranking: ClockRanking;
    /**
     * What to say of a build with a deadlock risk, the same for every clock of it: which two inserters bring the same
     * item to a machine, and what can come of it. Null for a build without one.
     */
    deadlockRisk: string | null;
    /**
     * What was checked on each lane the copies share (the engine's `checked_lanes`): the rows, the line and, for a clock that is
     * not stable on a shared lane, the parts of its cause; its "what changes it" names another clock of the generation once the
     * page has them all (`withOtherClocks`). Absent for a build of one copy, and from clocks kept before it was carried.
     */
    checkedLanes?: CheckedLanes;
    /**
     * The sentences of `description` on a loss on the lanes the copies share, word for word (the engine's
     * `shared_lane_loss_note`); missing where it has none, and from clocks kept before it was carried
     */
    sharedLaneLossNote?: string;
    /** The belt the clock is made for: "moving (+4 ticks)" or "backed-up"; empty when no clocked inserter picks up from a belt */
    beltLabel: string;
    /** The same belt as the engine gives it; missing from clocks kept before it was carried */
    belt?: ClockBelt | null;
    asBuilt: AsBuiltStabilityCheck | null;
    expectedOutputItems: number;
    terminalSwingCount: number;
    /** Inserters where the clock counts the setpoint. Absent in results kept before this field. */
    outputInserterIds?: readonly string[];
    /** Length of one output cycle; the window cycle is a whole number of them */
    cycleTicks: number;
    blueprintString: string;
    /** What installing the blueprint takes: whether it is a book, and which inserters each combinator is wired to */
    install: ClockInstallFacts;
    transferHistory: SerializableTransferHistory;
    /** The state transitions in columns, with a table of their reasons; read them with expandStateTransitionHistory */
    stateTransitionHistory: PortableStateTransitionHistory;
    /** Fuel use and the exported fuel clocks; null when no inserter only fills a fuel slot */
    fuelView: FuelViewData | null;
    /** Decider windows in the blueprint, per entity id */
    clockWindows: SerializableClockWindows;
    /** Why the clock leaves an inserter or drill always on, by entity id; missing from clocks kept before it was carried */
    alwaysOnReasons?: AlwaysOnReasons;
    /** What the simulation found that is worth explaining about the build and this clock */
    insights: ClockInsight[];
    /** Null unless this clock moved a output cycle or an output swing */
    shiftOptions: ShiftOptionsView | null;
    simulationDurationTicks: number;
    /**
     * The ticks the blueprint counts when the window cycle is not a whole number of ticks and the clock runs it rounded down;
     * missing for any other clock, and from clocks kept before it was carried
     */
    roundedWindowCycleTicks?: number;
    /** How much faster than the setpoint a clock rounded down to whole ticks runs, as a share; missing like `roundedWindowCycleTicks` */
    roundedRunsFast?: number;
    /** Which strategy the clock follows, its tuning method and settings, and its router, as ids; missing from clocks kept before it was carried */
    strategy?: ClockStrategy;
    swingBackoffReport: SwingBackoffReport | null;
    /** Exact independent inserter clocks exported with this alternative, including measured fuel clocks. */
    inserterClocks?: RecordTimelineRequest['inserter_clocks'];
    /** Whether this alternative was made for backed-up belts (its belt), not the belts the build states. */
    backedUpBelts?: boolean;
    /**
     * True for a clock of an engine that gives each lane its end from the config alone (a lane that states none, by its
     * role or by the config's switch), so that its replay reads the saved config as it is; missing from clocks kept before
     */
    replayReadsConfig?: true;
}

export interface ClockModelAssumptions {
    /** The machines of the build, which the texts name by their kind and recipe; missing from views kept before they were carried */
    machines?: MachineToName[];
    /**
     * The names a sentence gives the build's belts, inserters, chests and drills by entity id ("inserter:3"), by their items in
     * the game's names (the engine's entityNamesInSentence); missing from views kept before they were carried
     */
    entityNames?: Record<string, string>;
    /**
     * The infinity chests that keep the one item a belt pickup gives them (the engine's beltBufferChestIdsOf): the note on
     * a full output chest advises no infinity chest for one; missing from views kept before they were carried
     */
    beltBufferChests?: number[];
    /**
     * Every lane of the build, once: its item, role, end and where the end comes from, sharing and supply (the engine's
     * `buildLanesOf`); missing from views kept before they were carried
     */
    lanes?: BuildLane[];
    /**
     * The lanes where each copy has a feed of its own that the check of the shared lanes does not run (the engine's
     * `localFeedsOf`, the result's `local_feeds`): each shown as not modelled; missing where the build has none, and from views
     * kept before they were carried
     */
    localFeeds?: LocalFeedEntry[];
    /**
     * The machine each inserter that puts into one puts into, by the inserter's number: what the texts on a build of one copy
     * name an inserter with ("Inserter 8 into machine 2"); missing from views kept before it was carried
     */
    machineOfInserter?: Record<number, number>;
    /**
     * The inserters that take each lane's item from its belt, in order along the belt with their places (laneTakers.ts): what a
     * build of one copy draws a bar for, beside the takers the engine's result names (those that miss swings); missing from
     * views kept before it was carried
     */
    laneTakers?: LaneTakers[];
    kickStarts: { machineId: string; item: ItemRef; items: number }[];
    outputDrops: { beltId: number; inserterIds: number[]; mode: 'shared-lanes' | 'free-lane' }[];
    overrides: Config['overrides'];
    machineFuel: { machineId: number; fuel: ItemRef }[];
}

/** Requested checks and completion belong to the generation; actual outcomes remain on each assessment. */
export interface GenerationAssumptions {
    startDependenceRequested: boolean;
    complete: boolean;
}

export type ClockAlternativeRunView = ClockAlternativeRun<ClockAlternativeView>;

/**
 * Messages sent from the main thread to the worker. A generation is one plan request followed by its tasks,
 * spread over a pool of workers; runId lets the main thread ignore messages from an earlier generation.
 */
export type WorkerRequest =
    | InitializeRequest
    | ValidateRequest
    | PlanRequest
    | ShortPeriodRequest
    | TaskRequest
    | TightenSelectedRequest
    | TaktWitnessRequest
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

interface GenerationRequest {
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
    /** Null requests the ordinary unpruned fallback. */
    outputSwingWait?: number | null;
    outputSwingListing?: import("clock-generator/browser").OutputSwingListing;
}

export interface ShortPeriodRequest extends GenerationRequest {
    type: 'short-period';
}

/** The final whole-build task, sent after the ordinary tasks have settled without a hold. */
export interface TightenSelectedRequest extends GenerationRequest {
    type: 'tighten-selected';
    input: TightenSelectedInput;
}

export interface TaktWitnessRequest extends GenerationRequest, FindObservationRequest {
    type: 'takt-witness';
    assessedSignatures: string[];
}

export interface TaskRequest extends GenerationRequest, FindObservationRequest {
    type: 'task';
    context: ClockAlternativeContext;
    taskId: string;
    /** Signatures of clocks other runs assess (see PlannedResponse.primarySignature) */
    assessedSignatures?: string[];
    /** For the per-branch clock's task: the parts of every run before it and the clock they recommend */
    coordinatedSources?: CoordinatedSourcesInput;
    /** For the region step's task: the repeated groups of machines and the clock every run before it recommends */
    regionLayer?: RegionLayerInput;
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
    | ShortPeriodCompletedResponse
    | TaskCompletedResponse
    | PricedProofCompletedResponse
    | AnswerResponse
    | QueryFailedResponse
    | ErrorResponse
    | { type: 'find-preview'; runId: number; preview: import('clock-generator/browser').FindPreviewEvent }
    | { type: 'find-confirmed'; runId: number; confirmation: import('clock-generator/browser').FindConfirmation }
    | CoreCountsResponse;

export interface PricedProofCompletedResponse {
    type: 'priced-proof-completed';
    runId: number;
    identity: ProofIdentity;
    proof?: NonNullable<ReturnType<typeof import('clock-generator/browser').priceClockLedger>>;
    elapsed_ms?: number;
}

interface FillReportResponse {
    type: 'fill-report';
    runId: number;
    report: import('clock-generator/light').FillReport;
}

/** What the Rust core did in a plan or task, posted just before its result by a worker that was given the core */
export interface CoreCountsResponse {
    type: 'core-counts';
    runId: number;
    counts: CoreTaskCounts;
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

export interface LogResponse {
    type: 'log';
    runId: number;
    messages: LogMessage[];
}

/** The current sub-step of the plan or task this worker is running */
export interface ProgressResponse {
    type: 'progress';
    runId: number;
    detail: string;
}

/**
 * The tasks of a plan, posted as soon as the primary clock is made; the planning worker goes on to assess it and posts
 * PrimaryCompletedResponse
 */
export interface PlannedResponse {
    type: 'planned';
    runId: number;
    context: ClockAlternativeContext;
    tasks: ClockAlternativeTask[];
    assumptions: Pick<GenerationAssumptions, 'startDependenceRequested'>;
    /** Signature of the primary clock: a task that makes the same clock is merged away, so it skips assessing it; null where the primary is refused */
    primarySignature: string | null;
    /**
     * The verification preflight of the build as submitted (shadow mode: reported only): on the first plan of a generation,
     * never on a plan of a later output-swing pass
     */
    preflight?: PreflightResult;
}

export interface PrimaryCompletedResponse {
    proofReplays?: ProofReplays;
    type: 'primary-completed';
    runId: number;
    primary: ClockAlternativeRunView | null;
    /** Independently checked grouped windows for composition when the listing is refused. */
    compositionParts?: CheckedGroupedPart[];
    /** The primary alternative, when it could not be made, with the generator's reason; none when absent */
    notMade?: NotMadeClock[];
}

export interface ShortPeriodCompletedResponse {
    proofReplays?: ProofReplays;
    type: 'short-period-completed';
    runId: number;
    run: ClockAlternativeRunView | null;
}

export interface TaskCompletedResponse {
    proofReplays?: ProofReplays;
    type: 'task-completed';
    runId: number;
    taskId: string;
    run: ClockAlternativeRunView | null;
    compositionParts?: CheckedGroupedPart[];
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

export interface ErrorResponse {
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
    & Pick<ImportBuild, 'questions' | 'notes' | 'read' | 'ignored' | 'research' | 'copy_offset' | 'layout' | 'entities' | 'speeds' | 'units' | 'parts' | 'products' | 'selection' | 'missing_circuit_recipes' | 'requester_blockers' | 'fluid_products' | 'paste_causes' | 'setpoint_refusal'>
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
    /** The clock generator's refusals of the inserters of the build an import would make */
    | { kind: 'paste-refusals'; config: Config }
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
    /** Another research profile put on a build, from the base its research block holds */
    | { kind: 'apply-research'; build: ResearchBuild; base: ResearchBase; choice: ResearchChoice }
    /** The values of a build that were changed by hand since its research was put on, and the rows research leaves alone */
    | { kind: 'research-differences'; build: ResearchBuild & { research?: ResearchBlock } };

/** A lane of a belt of the config and its role, as the engine reads it (the light entry's `laneRolesOf`) */
export interface LaneRoleOfLane {
    belt_id: number;
    lane: 1 | 2;
    role: LaneRole | null;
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
    /** The engine's drops marked as side-loading onto another belt, a known limit, which the site words; they do not block */
    sideLoadedDrops: SideLoadedDropFact[];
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

export interface EngineAnswers {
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
    'saved-config': { problem: string | null; form: unknown; refused?: ConfigFormatProblem };
    /** The checked build of a file or share link; one whose format is not read fails with `REFUSED_CONFIG_ERRORS`' message */
    'config-file': Config;
    'pasted-blueprint': { kind: 'problem'; problem: ImportProblem } | ({ kind: 'build' } & PastedBlueprint);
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
export const REFUSED_CONFIG_ERRORS: Readonly<Record<ConfigFormatProblem, string>> = {
    old: 'The configuration has no format key: it was made before this format.',
    newer: 'The configuration has a format newer than this site reads.',
};

/** Why a failed `config-file` query was refused for the file's format; null when it failed for another reason */
export function refusedConfigOf(error: unknown): ConfigFormatProblem | null {
    const message = error instanceof Error ? error.message : null;
    return (Object.keys(REFUSED_CONFIG_ERRORS) as ConfigFormatProblem[]).find(problem => REFUSED_CONFIG_ERRORS[problem] === message) ?? null;
}
