import type { RequestStats } from '../utils/nerdStats';
import type { FinishedClock, ItemRef, PrismClockCounts, PrismClockEstimate, RatedClockLoss, SelectedClockCheck, TightenSelectedInput, WindowMergeCost } from 'clock-generator/light';
import type { AlwaysOnReasons, AsBuiltStabilityCheck, BuildLane, LocalFeedEntry, CheckedLanes, ClockAssessment, ClockRanking, ClockVerdict, ClockBelt, ClockInsight, FuelLevelSeries, FuelPlan, MachineToName, ClockAlternativeRun, ClockStrategy, Config, SerializableClockWindows, PortableStateTransitionHistory, SerializableTransferHistory, SwingBackoffReport, RecordTimelineRequest } from 'clock-generator/browser';
import type { TimingMetadata } from './timingMetadata';
import type { ClockInstallFacts } from './installFacts';
import type { TargetCounts } from '../utils/targetCounts';
import type { LaneTakers } from '../utils/laneTakers';
import type { ProofIdentity } from './types';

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
    /** The tick the clocks stand at when the run starts; missing from views kept before it was carried */
    clockTickAtStart?: number;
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
interface CheckedShift {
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


/** Explicit outcome of the automatic longer stability check, stored outside assessment and ranking. */
export type LongerCheckOutcome = SelectedClockCheck<RatedClockLoss> | { answer: 'unchecked' };

/**
 * A generated clock alternative, flattened to plain data so it can be posted from the worker.
 */
export interface ClockAlternativeView {
    /** Canonical controls, routes and timing of this listing. */
    readonly output_binding?: string;
    /** What the requests that made the clock simulated, for "Stats for nerds"; set on the page, never by the worker */
    madeBy?: RequestStats[];
    tightenInput?: TightenSelectedInput;
    /** What the check of the selected clock reads of this one */
    finished?: FinishedClock;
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
    qualification?: import("clock-generator/browser").FindQualification;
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
    /**
     * `terminalSwingCount`, where every output machine makes this same whole count in each part of the period (the engine's
     * `evenOutputSwings`). Missing where the machines differ, where something stands
     * between a machine and its output inserters, for a fraction, for a fluid, and from
     * clocks kept before it was carried: the page then shows no count.
     */
    evenOutputSwings?: number;
    /** Inserters where the clock counts the setpoint. Absent in results kept before this field. */
    outputInserterIds?: readonly string[];
    /** Length of one output cycle; the window cycle is a whole number of them */
    cycleTicks: number;
    blueprintString: string;
    /** What installing the blueprint takes: whether it is a book, and which inserters each combinator is wired to */
    install: ClockInstallFacts;
    timing?: TimingMetadata;
    /** Only present on clocks saved before the worker began sending timing metadata. */
    transferHistory?: SerializableTransferHistory;
    stateTransitionHistory?: PortableStateTransitionHistory;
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
    /** Prism 1.0 counts over the same starts as Axiom and exported clock wiring; null when required counts are missing. */
    prism_counts?: PrismClockCounts | null;
    /** Prism 1.0 cost estimate in ns per tick for one copy; null when counts are missing. */
    prism_estimate?: PrismClockEstimate | null;
    /** Explicit outcome of the automatic longer stability check, kept outside assessment and ranking. */
    longer_check?: LongerCheckOutcome;
    /** Whether this alternative was made for backed-up belts (its belt), not the belts the build states. */
    backedUpBelts?: boolean;
    /**
     * True for a clock of an engine that gives each lane its end from the config alone (a lane that states none, by its
     * role or by the config's switch), so that its replay reads the saved config as it is; missing from clocks kept before
     */
    replayReadsConfig?: true;
}

/**
 * The drops onto one belt: every drop stated on its inserter ('shared-lanes'); all, some or none of them run together where the
 * build's output belt or output lines put them ('checked-belt', 'partly-checked-belt', 'alone-belt'), the others each on a belt
 * of its own; put on the belt by the build but not run there ('unchecked-belt'); or not given at all ('free-lane')
 */
export interface OutputDrops {
    beltId: number;
    inserterIds: number[];
    mode: 'shared-lanes' | 'checked-belt' | 'partly-checked-belt' | 'alone-belt' | 'unchecked-belt' | 'free-lane';
    /** Of 'partly-checked-belt': the inserters whose drops ran on a belt of their own, with the copies where not in every copy */
    alone?: { inserterId: number; copies?: number[] }[];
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
    /** The belts inserters drop onto, each with how the drops onto it were run */
    outputDrops: OutputDrops[];
    overrides: Config['overrides'];
    machineFuel: { machineId: number; fuel: ItemRef }[];
}


/** Requested checks and completion belong to the generation; actual outcomes remain on each assessment. */
export interface GenerationAssumptions {
    startDependenceRequested: boolean;
    complete: boolean;
}


export type ClockAlternativeRunView = ClockAlternativeRun<ClockAlternativeView>;
